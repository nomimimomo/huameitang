// Isolated IndexedDB store for persisted local BGM ArrayBuffers (never Blob/File or Base64).
export const BGM_DB_NAME = 'hmt_bgm_audio_v1';
export const PER_FILE_CAP = 20 * 1024 * 1024;
export const TOTAL_BGM_CAP = 80 * 1024 * 1024;
export const ORIGIN_SAFETY_MARGIN = 50 * 1024 * 1024;

const DB_VERSION = 1;
const STORE_NAME = 'tracks';
const MAX_TITLE_LENGTH = 120;
const DEFAULT_TITLE = '未命名曲目';
const DEFAULT_MIME = 'audio/mpeg';
const DEGRADING_ERRORS = new Set(['SecurityError', 'VersionError', 'InvalidStateError']);

function recordSize(record) {
    if (Number.isFinite(record?.size) && record.size >= 0) return record.size;
    if (record?.buffer instanceof ArrayBuffer) return record.buffer.byteLength;
    return 0;
}

function toMeta(record) {
    return {
        id: record.id,
        title: record.title,
        name: record.name,
        mimeType: record.mimeType,
        size: recordSize(record),
        duration: Number.isFinite(record.duration) && record.duration > 0 ? record.duration : null,
        playlistId: record.playlistId || null,
        createdAt: Number.isFinite(record.createdAt) ? record.createdAt : 0,
    };
}

function makeError(name, message) {
    const err = new Error(message);
    err.name = name;
    return err;
}

export function createBgmIdbStore({
    dbName = BGM_DB_NAME,
    idb = globalThis.indexedDB,
    storageManager = globalThis.navigator?.storage,
    perFileCap = PER_FILE_CAP,
    totalCap = TOTAL_BGM_CAP,
    safetyMargin = ORIGIN_SAFETY_MARGIN,
    now = () => Date.now(),
} = {}) {
    let opening = null;
    let currentDb = null;
    let connectionEpoch = 0;
    let degraded = !idb || typeof idb.open !== 'function';

    function hasIdb() {
        return Boolean(idb && typeof idb.open === 'function');
    }

    function markIfDegraded(err) {
        if (err && DEGRADING_ERRORS.has(err.name)) {
            degraded = true;
        }
    }

    function resetConnection() {
        currentDb = null;
        opening = null;
        connectionEpoch += 1;
    }

    function close() {
        const db = currentDb;
        resetConnection();
        if (db) {
            try {
                db.close?.();
            } catch {}
        }
    }

    function openDb() {
        if (currentDb) return Promise.resolve(currentDb);
        if (opening) return opening;
        if (!hasIdb()) {
            degraded = true;
            return Promise.reject(makeError('NotSupportedError', 'IndexedDB is unavailable'));
        }
        const epoch = connectionEpoch;
        const promise = new Promise((resolve, reject) => {
            let req;
            try {
                req = idb.open(dbName, DB_VERSION);
            } catch (err) {
                reject(err);
                return;
            }
            req.onupgradeneeded = () => {
                const db = req.result;
                if (
                    !db.objectStoreNames ||
                    typeof db.objectStoreNames.contains !== 'function' ||
                    !db.objectStoreNames.contains(STORE_NAME)
                ) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                }
            };
            req.onblocked = () => {
                reject(makeError('BlockedError', 'IndexedDB open blocked'));
            };
            req.onerror = () => {
                reject(req.error ?? new Error('IndexedDB open failed'));
            };
            req.onsuccess = () => {
                const db = req.result;
                if (epoch !== connectionEpoch) {
                    try {
                        db.close?.();
                    } catch {}
                    reject(makeError('AbortError', 'IndexedDB connection reset'));
                    return;
                }
                currentDb = db;
                // WebKit Bug 273827: background tab disconnects IDB; clear handle so next op reopens.
                const onDisconnect = () => {
                    if (currentDb === db) resetConnection();
                };
                db.onclose = onDisconnect;
                db.addEventListener?.('close', onDisconnect);
                const onVersionChange = () => {
                    if (currentDb !== db) return;
                    try {
                        db.close?.();
                    } catch {}
                    onDisconnect();
                };
                db.addEventListener?.('versionchange', onVersionChange);
                db.onversionchange = onVersionChange;
                resolve(db);
            };
        }).catch((err) => {
            if (epoch === connectionEpoch) {
                currentDb = null;
                opening = null;
            }
            markIfDegraded(err);
            throw err;
        });
        opening = promise;
        return promise;
    }

    async function runTransaction(mode, executor) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            let settled = false;
            const fail = (err) => {
                if (settled) return;
                settled = true;
                reject(err ?? new Error('IndexedDB transaction failed'));
            };
            let tx;
            try {
                tx = db.transaction(STORE_NAME, mode);
            } catch (err) {
                if (err?.name === 'InvalidStateError' && currentDb === db) {
                    resetConnection();
                }
                fail(err);
                return;
            }
            let result;
            let requestFailed = false;
            tx.oncomplete = () => {
                if (settled || requestFailed) return;
                settled = true;
                resolve(result);
            };
            tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'));
            tx.onerror = () => fail(tx.error ?? new Error('IndexedDB transaction error'));
            try {
                const store = tx.objectStore(STORE_NAME);
                executor(store, {
                    setResult(value) {
                        result = value;
                    },
                    fail(err) {
                        requestFailed = true;
                        try {
                            tx.abort?.();
                        } catch {}
                        fail(err);
                    },
                });
            } catch (err) {
                requestFailed = true;
                try {
                    tx.abort?.();
                } catch {}
                fail(err);
            }
        });
    }

    async function readAllRecords() {
        return runTransaction('readonly', (store, ctrl) => {
            const req = store.getAll();
            req.onsuccess = () => ctrl.setResult(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => ctrl.fail(req.error);
        });
    }

    async function checkQuota(byteLength, currentBytes = 0) {
        if (!Number.isFinite(byteLength) || byteLength <= 0) {
            return { ok: false, reason: 'INVALID_FILE' };
        }
        if (byteLength > perFileCap) {
            return { ok: false, reason: 'FILE_TOO_LARGE' };
        }
        const used = Number.isFinite(currentBytes) && currentBytes > 0 ? currentBytes : 0;
        if (used + byteLength > totalCap) {
            return { ok: false, reason: 'TOTAL_CAP_EXCEEDED' };
        }
        if (typeof storageManager?.estimate === 'function') {
            try {
                const estimate = await storageManager.estimate();
                const quota = estimate?.quota;
                const usage = estimate?.usage;
                if (
                    Number.isFinite(quota) &&
                    quota > 0 &&
                    Number.isFinite(usage) &&
                    usage >= 0
                ) {
                    const available = Math.max(0, quota - usage);
                    if (available < safetyMargin || byteLength > available * 0.5) {
                        return { ok: false, reason: 'ORIGIN_QUOTA_LOW' };
                    }
                }
            } catch {
                // Missing or failing storage.estimate() (e.g. iOS 16): fall back to hard caps.
            }
        }
        return { ok: true };
    }

    async function saveTrack({
        id,
        title,
        name,
        mimeType = DEFAULT_MIME,
        buffer,
        duration = null,
        playlistId = null,
    } = {}) {
        if (typeof id !== 'string' || !id.trim()) {
            return { ok: false, reason: 'INVALID_ID' };
        }
        if (!(buffer instanceof ArrayBuffer)) {
            return { ok: false, reason: 'INVALID_BUFFER' };
        }
        if (!hasIdb()) {
            degraded = true;
            return { ok: false, reason: 'IDB_ERROR' };
        }
        const trackId = id.trim();
        try {
            const existingRows = await readAllRecords();
            let otherBytes = 0;
            for (const row of existingRows) {
                if (row && row.id !== trackId) {
                    otherBytes += recordSize(row);
                }
            }
            const quotaResult = await checkQuota(buffer.byteLength, otherBytes);
            if (!quotaResult.ok) {
                return quotaResult;
            }
            const cleanTitle = (
                String(title ?? '').trim() ||
                String(name ?? '').trim() ||
                DEFAULT_TITLE
            ).slice(0, MAX_TITLE_LENGTH);
            const record = {
                id: trackId,
                title: cleanTitle,
                name: String(name || ''),
                mimeType: String(mimeType || DEFAULT_MIME),
                size: buffer.byteLength,
                buffer,
                duration: Number.isFinite(duration) && duration > 0 ? duration : null,
                playlistId: playlistId || null,
                createdAt: now(),
            };
            await runTransaction('readwrite', (store, ctrl) => {
                const req = store.put(record);
                req.onsuccess = () => ctrl.setResult(true);
                req.onerror = () => ctrl.fail(req.error);
            });
            return { ok: true, meta: toMeta(record) };
        } catch (err) {
            markIfDegraded(err);
            return {
                ok: false,
                reason: err?.name === 'QuotaExceededError' ? 'QUOTA_EXCEEDED' : 'IDB_ERROR',
            };
        }
    }

    async function listTracks() {
        if (!hasIdb()) {
            degraded = true;
            return [];
        }
        try {
            const rows = await readAllRecords();
            return rows
                .filter((row) => row && typeof row.id === 'string')
                .map(toMeta)
                .sort((a, b) => a.createdAt - b.createdAt);
        } catch (err) {
            markIfDegraded(err);
            return [];
        }
    }

    async function getTrackBuffer(id) {
        if (typeof id !== 'string' || !id.trim()) return null;
        if (!hasIdb()) {
            degraded = true;
            return null;
        }
        const trackId = id.trim();
        try {
            const record = await runTransaction('readonly', (store, ctrl) => {
                const req = store.get(trackId);
                req.onsuccess = () => ctrl.setResult(req.result ?? null);
                req.onerror = () => ctrl.fail(req.error);
            });
            if (!record || !(record.buffer instanceof ArrayBuffer)) return null;
            return {
                buffer: record.buffer,
                mimeType: String(record.mimeType || DEFAULT_MIME),
                size: recordSize(record),
                title: String(record.title || record.name || DEFAULT_TITLE),
                name: String(record.name || ''),
                duration: Number.isFinite(record.duration) && record.duration > 0 ? record.duration : null,
            };
        } catch (err) {
            markIfDegraded(err);
            return null;
        }
    }

    async function renameTrack(id, title) {
        if (typeof id !== 'string' || !id.trim()) return false;
        if (typeof title !== 'string') return false;
        const cleanTitle = title.trim().slice(0, MAX_TITLE_LENGTH);
        if (!cleanTitle) return false;
        if (!hasIdb()) {
            degraded = true;
            return false;
        }
        const trackId = id.trim();
        try {
            return await runTransaction('readwrite', (store, ctrl) => {
                const req = store.get(trackId);
                req.onsuccess = () => {
                    const existing = req.result;
                    if (!existing) {
                        ctrl.setResult(false);
                        return;
                    }
                    const putReq = store.put({ ...existing, title: cleanTitle });
                    putReq.onsuccess = () => ctrl.setResult(true);
                    putReq.onerror = () => ctrl.fail(putReq.error);
                };
                req.onerror = () => ctrl.fail(req.error);
            });
        } catch (err) {
            markIfDegraded(err);
            return false;
        }
    }

    async function assignTrackPlaylist(id, playlistId) {
        if (typeof id !== 'string' || !id.trim()) return false;
        if (!hasIdb()) {
            degraded = true;
            return false;
        }
        const trackId = id.trim();
        const nextPlaylistId = typeof playlistId === 'string' && playlistId.trim()
            ? playlistId.trim()
            : null;
        try {
            return await runTransaction('readwrite', (store, ctrl) => {
                const req = store.get(trackId);
                req.onsuccess = () => {
                    const existing = req.result;
                    if (!existing) {
                        ctrl.setResult(false);
                        return;
                    }
                    const putReq = store.put({ ...existing, playlistId: nextPlaylistId });
                    putReq.onsuccess = () => ctrl.setResult(true);
                    putReq.onerror = () => ctrl.fail(putReq.error);
                };
                req.onerror = () => ctrl.fail(req.error);
            });
        } catch (err) {
            markIfDegraded(err);
            return false;
        }
    }

    async function deleteTrack(id) {
        if (typeof id !== 'string' || !id.trim()) return false;
        if (!hasIdb()) {
            degraded = true;
            return false;
        }
        const trackId = id.trim();
        try {
            return await runTransaction('readwrite', (store, ctrl) => {
                const req = store.get(trackId);
                req.onsuccess = () => {
                    if (!req.result) {
                        ctrl.setResult(false);
                        return;
                    }
                    const delReq = store.delete(trackId);
                    delReq.onsuccess = () => ctrl.setResult(true);
                    delReq.onerror = () => ctrl.fail(delReq.error);
                };
                req.onerror = () => ctrl.fail(req.error);
            });
        } catch (err) {
            markIfDegraded(err);
            return false;
        }
    }

    async function getTotalBytes() {
        if (!hasIdb()) {
            degraded = true;
            return 0;
        }
        try {
            const rows = await readAllRecords();
            let total = 0;
            for (const row of rows) {
                total += recordSize(row);
            }
            return total;
        } catch (err) {
            markIfDegraded(err);
            return 0;
        }
    }

    async function clearDatabase({ timeoutMs = 3000 } = {}) {
        close();
        if (!idb || typeof idb.deleteDatabase !== 'function') {
            degraded = true;
            return false;
        }
        const deletion = new Promise((resolve) => {
            let req;
            try {
                req = idb.deleteDatabase(dbName);
            } catch (err) {
                markIfDegraded(err);
                resolve(false);
                return;
            }
            req.onsuccess = () => resolve(true);
            req.onerror = () => {
                markIfDegraded(req.error);
                resolve(false);
            };
            req.onblocked = () => resolve(false);
        });
        let timer;
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve(false), timeoutMs);
        });
        try {
            return await Promise.race([deletion, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    function isDegraded() {
        return degraded;
    }

    return {
        checkQuota,
        saveTrack,
        listTracks,
        getTrackBuffer,
        renameTrack,
        assignTrackPlaylist,
        deleteTrack,
        getTotalBytes,
        clearDatabase,
        isDegraded,
        close,
    };
}
