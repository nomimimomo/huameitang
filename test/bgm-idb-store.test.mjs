import test from 'node:test';
import assert from 'node:assert/strict';
import {
    BGM_DB_NAME,
    PER_FILE_CAP,
    TOTAL_BGM_CAP,
    ORIGIN_SAFETY_MARGIN,
    createBgmIdbStore,
} from '../bgm-idb-store.mjs';

function makeErr(name, message = name) {
    const err = new Error(message);
    err.name = name;
    return err;
}

function makeBuffer(bytes) {
    const arr = new Uint8Array(bytes);
    return arr.buffer;
}

function makeSizedBuffer(byteLength, fill = 1) {
    const arr = new Uint8Array(byteLength);
    if (byteLength > 0) arr[0] = fill;
    return arr.buffer;
}

function cloneRecord(record) {
    if (record === undefined) return undefined;
    return {
        ...record,
        buffer: record.buffer instanceof ArrayBuffer ? record.buffer.slice(0) : record.buffer,
    };
}

function createMockIndexedDB() {
    const databases = new Map();
    const mock = {
        databases,
        openCount: 0,
        closeCount: 0,
        lastDb: null,
        deleteCalls: [],
        deleteDbCalls: [],
        openCalls: [],
        openError: null,
        putError: null,
        deleteError: null,
        getAllError: null,
        transactionError: null,
        deleteDbError: null,
        open(name, version = 1) {
            mock.openCount += 1;
            mock.openCalls.push({ name, version });
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                if (mock.openError) {
                    req.error = typeof mock.openError === 'function' ? mock.openError() : mock.openError;
                    req.onerror?.({ target: req });
                    return;
                }
                let dbState = databases.get(name);
                const needsUpgrade = !dbState || version > dbState.version;
                if (!dbState) {
                    dbState = { name, version, stores: new Map() };
                    databases.set(name, dbState);
                } else if (needsUpgrade) {
                    dbState.version = version;
                }
                let closed = false;
                const listeners = new Map();
                const db = {
                    name,
                    version: dbState.version,
                    objectStoreNames: {
                        contains(storeName) {
                            return dbState.stores.has(storeName);
                        },
                    },
                    onclose: null,
                    onversionchange: null,
                    addEventListener(type, fn) {
                        if (!listeners.has(type)) listeners.set(type, new Set());
                        listeners.get(type).add(fn);
                    },
                    removeEventListener(type, fn) {
                        listeners.get(type)?.delete(fn);
                    },
                    dispatchEvent(type) {
                        const set = listeners.get(type);
                        if (set) {
                            for (const fn of [...set]) fn({ type });
                        }
                    },
                    createObjectStore(storeName, options = {}) {
                        if (!dbState.stores.has(storeName)) {
                            dbState.stores.set(storeName, {
                                keyPath: options.keyPath ?? null,
                                records: new Map(),
                            });
                        }
                        return {};
                    },
                    transaction(storeNames, mode = 'readonly') {
                        if (closed) throw makeErr('InvalidStateError', 'Database is closed');
                        if (mock.transactionError) {
                            const err = typeof mock.transactionError === 'function'
                                ? mock.transactionError()
                                : mock.transactionError;
                            if (err) throw err;
                        }
                        const storeName = Array.isArray(storeNames) ? storeNames[0] : storeNames;
                        const storeState = dbState.stores.get(storeName);
                        if (!storeState) throw makeErr('NotFoundError', `Missing store: ${storeName}`);

                        let pending = 0;
                        let aborted = false;
                        let completed = false;
                        let finishScheduled = false;
                        const backup = mode === 'readwrite' ? new Map(storeState.records) : null;

                        const tx = {
                            error: null,
                            oncomplete: null,
                            onabort: null,
                            onerror: null,
                            abort() {
                                if (aborted || completed) return;
                                aborted = true;
                                if (backup) {
                                    storeState.records = new Map(backup);
                                }
                                tx.onabort?.({ target: tx });
                            },
                            objectStore(nameArg) {
                                if (nameArg !== storeName) {
                                    throw makeErr('NotFoundError', `Store ${nameArg} not in transaction`);
                                }
                                return {
                                    get(key) {
                                        return execRequest(() => {
                                            const found = storeState.records.get(key);
                                            return found ? cloneRecord(found) : undefined;
                                        });
                                    },
                                    getAll() {
                                        return execRequest(() => {
                                            if (mock.getAllError) {
                                                const err = typeof mock.getAllError === 'function'
                                                    ? mock.getAllError()
                                                    : mock.getAllError;
                                                if (err) throw err;
                                            }
                                            return [...storeState.records.values()].map(cloneRecord);
                                        });
                                    },
                                    put(value) {
                                        if (mode !== 'readwrite') {
                                            throw makeErr('ReadOnlyError', 'Transaction is readonly');
                                        }
                                        return execRequest(() => {
                                            if (mock.putError) {
                                                const err = typeof mock.putError === 'function'
                                                    ? mock.putError()
                                                    : mock.putError;
                                                if (err) throw err;
                                            }
                                            const key = storeState.keyPath ? value[storeState.keyPath] : undefined;
                                            if (key === undefined) {
                                                throw makeErr('DataError', 'Missing keyPath value');
                                            }
                                            storeState.records.set(key, cloneRecord(value));
                                            return key;
                                        });
                                    },
                                    delete(key) {
                                        if (mode !== 'readwrite') {
                                            throw makeErr('ReadOnlyError', 'Transaction is readonly');
                                        }
                                        mock.deleteCalls.push(key);
                                        return execRequest(() => {
                                            if (mock.deleteError) {
                                                const err = typeof mock.deleteError === 'function'
                                                    ? mock.deleteError()
                                                    : mock.deleteError;
                                                if (err) throw err;
                                            }
                                            storeState.records.delete(key);
                                            return undefined;
                                        });
                                    },
                                };
                            },
                        };

                        function maybeComplete() {
                            if (aborted || completed || pending > 0 || finishScheduled) return;
                            finishScheduled = true;
                            queueMicrotask(() => {
                                finishScheduled = false;
                                if (aborted || completed || pending > 0) return;
                                completed = true;
                                tx.oncomplete?.({ target: tx });
                            });
                        }

                        function execRequest(action) {
                            const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                            pending += 1;
                            queueMicrotask(() => {
                                if (aborted) {
                                    pending -= 1;
                                    return;
                                }
                                try {
                                    r.result = action();
                                    pending -= 1;
                                    r.onsuccess?.({ target: r });
                                    maybeComplete();
                                } catch (err) {
                                    r.error = err;
                                    pending -= 1;
                                    tx.error = err;
                                    r.onerror?.({ target: r });
                                    if (!aborted) tx.abort();
                                }
                            });
                            return r;
                        }

                        return tx;
                    },
                    close() {
                        closed = true;
                        mock.closeCount += 1;
                    },
                    isClosed() {
                        return closed;
                    },
                    simulateUnexpectedClose() {
                        closed = true;
                        db.onclose?.({ type: 'close' });
                        db.dispatchEvent('close');
                    },
                };
                mock.lastDb = db;
                req.result = db;
                if (needsUpgrade) {
                    req.onupgradeneeded?.({ target: req });
                }
                req.onsuccess?.({ target: req });
            });
            return req;
        },
        deleteDatabase(name) {
            mock.deleteDbCalls.push(name);
            const req = { result: undefined, error: null, onsuccess: null, onerror: null, onblocked: null };
            queueMicrotask(() => {
                if (mock.deleteDbError) {
                    req.error = mock.deleteDbError;
                    req.onerror?.({ target: req });
                    return;
                }
                databases.delete(name);
                req.onsuccess?.({ target: req });
            });
            return req;
        },
    };
    return mock;
}

function makeClock(start = 1000) {
    let t = start;
    return {
        now: () => t,
        advance(ms) {
            t += ms;
            return t;
        },
    };
}

test('exports expected database name and quota constants', () => {
    assert.equal(BGM_DB_NAME, 'hmt_bgm_audio_v1');
    assert.equal(PER_FILE_CAP, 20 * 1024 * 1024);
    assert.equal(TOTAL_BGM_CAP, 80 * 1024 * 1024);
    assert.equal(ORIGIN_SAFETY_MARGIN, 50 * 1024 * 1024);
});

test('ArrayBuffer round-trip persists metadata without buffer and sorts by createdAt asc', async () => {
    const idb = createMockIndexedDB();
    const clock = makeClock(5000);
    const store = createBgmIdbStore({ idb, storageManager: null, now: clock.now });

    assert.equal(store.isDegraded(), false);
    const buf1 = makeBuffer([10, 20, 30, 40]);
    clock.advance(200);
    const res1 = await store.saveTrack({
        id: 't2',
        title: '  Rain Theme  ',
        name: 'rain.mp3',
        mimeType: 'audio/mp4',
        buffer: buf1,
        duration: 123.5,
        playlistId: 'pl_1',
    });
    assert.equal(res1.ok, true);
    assert.equal('buffer' in res1.meta, false);
    assert.deepEqual(res1.meta, {
        id: 't2',
        title: 'Rain Theme',
        name: 'rain.mp3',
        mimeType: 'audio/mp4',
        size: 4,
        duration: 123.5,
        playlistId: 'pl_1',
        createdAt: 5200,
    });
    assert.deepEqual(idb.openCalls[0], { name: BGM_DB_NAME, version: 1 });

    // Mutating caller's ArrayBuffer after save does not corrupt stored bytes.
    new Uint8Array(buf1)[0] = 255;

    // Save an earlier track with blank title (falls back to name) and long title truncation.
    const earlierClock = makeClock(4000);
    const storeEarlier = createBgmIdbStore({ idb, storageManager: null, now: earlierClock.now });
    const res2 = await storeEarlier.saveTrack({
        id: 't1',
        title: '   ',
        name: 'dawn.ogg',
        mimeType: 'audio/ogg',
        buffer: makeBuffer([1, 2, 3]),
        duration: -5,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.meta.title, 'dawn.ogg');
    assert.equal(res2.meta.duration, null);
    assert.equal(res2.meta.playlistId, null);

    // Long title and missing title/name default.
    clock.advance(100);
    const res3 = await store.saveTrack({
        id: 't3',
        title: '曲'.repeat(150),
        name: '',
        buffer: makeBuffer([7]),
    });
    assert.equal(res3.ok, true);
    assert.equal(res3.meta.title.length, 120);
    assert.equal(res3.meta.mimeType, 'audio/mpeg');

    clock.advance(100);
    const res4 = await store.saveTrack({
        id: 't4',
        buffer: makeBuffer([9]),
    });
    assert.equal(res4.ok, true);
    assert.equal(res4.meta.title, '未命名曲目');

    const list = await store.listTracks();
    assert.deepEqual(list.map((item) => item.id), ['t1', 't2', 't3', 't4']);
    for (const item of list) {
        assert.equal('buffer' in item, false);
    }

    const got = await store.getTrackBuffer('t2');
    assert.ok(got);
    assert.ok(got.buffer instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(got.buffer)], [10, 20, 30, 40]);
    assert.equal(got.mimeType, 'audio/mp4');
    assert.equal(got.size, 4);
    assert.equal(got.title, 'Rain Theme');
    assert.equal(got.name, 'rain.mp3');
    assert.equal(got.duration, 123.5);

    assert.equal(await store.getTrackBuffer('missing'), null);
    assert.equal(await store.getTrackBuffer(''), null);
});

test('saveTrack rejects non-ArrayBuffer values and invalid IDs', async () => {
    const idb = createMockIndexedDB();
    const store = createBgmIdbStore({ idb, storageManager: null });

    assert.deepEqual(await store.saveTrack({ id: '', buffer: makeBuffer([1]) }), { ok: false, reason: 'INVALID_ID' });
    assert.deepEqual(await store.saveTrack({ id: '   ', buffer: makeBuffer([1]) }), { ok: false, reason: 'INVALID_ID' });
    assert.deepEqual(await store.saveTrack({ id: null, buffer: makeBuffer([1]) }), { ok: false, reason: 'INVALID_ID' });

    const invalidBuffers = [
        new Uint8Array([1, 2, 3]),
        'data:audio/mpeg;base64,AAAA',
        { size: 3, type: 'audio/mpeg' },
        null,
        undefined,
        [1, 2, 3],
    ];
    for (const bad of invalidBuffers) {
        assert.deepEqual(await store.saveTrack({ id: 'bad', buffer: bad }), { ok: false, reason: 'INVALID_BUFFER' });
    }
    assert.equal(idb.openCount, 0);
    assert.deepEqual(await store.listTracks(), []);
});

test('checkQuota enforces invalid file, 20 MB per-file cap, and 80 MB total cap', async () => {
    const store = createBgmIdbStore({ idb: createMockIndexedDB(), storageManager: null });

    for (const bad of [0, -1, -100, NaN, Infinity, -Infinity, '1024', null, undefined]) {
        assert.deepEqual(await store.checkQuota(bad), { ok: false, reason: 'INVALID_FILE' });
    }

    assert.deepEqual(await store.checkQuota(PER_FILE_CAP, 0), { ok: true });
    assert.deepEqual(await store.checkQuota(PER_FILE_CAP + 1, 0), { ok: false, reason: 'FILE_TOO_LARGE' });

    assert.deepEqual(await store.checkQuota(PER_FILE_CAP, TOTAL_BGM_CAP - PER_FILE_CAP), { ok: true });
    assert.deepEqual(
        await store.checkQuota(PER_FILE_CAP, TOTAL_BGM_CAP - PER_FILE_CAP + 1),
        { ok: false, reason: 'TOTAL_CAP_EXCEEDED' },
    );

    // Overwriting an existing track excludes its own previous size from total cap.
    const smallIdb = createMockIndexedDB();
    const smallStore = createBgmIdbStore({
        idb: smallIdb,
        storageManager: null,
        perFileCap: 100,
        totalCap: 150,
    });
    assert.equal((await smallStore.saveTrack({ id: 'a', buffer: makeSizedBuffer(100) })).ok, true);
    assert.deepEqual(
        await smallStore.saveTrack({ id: 'b', buffer: makeSizedBuffer(60) }),
        { ok: false, reason: 'TOTAL_CAP_EXCEEDED' },
    );
    assert.equal((await smallStore.saveTrack({ id: 'a', buffer: makeSizedBuffer(100, 2) })).ok, true);
    assert.equal(await smallStore.getTotalBytes(), 100);
});

test('checkQuota enforces storage.estimate() 50 MB cushion and half-available limit, tolerating missing/throwing estimate()', async () => {
    const idb = createMockIndexedDB();
    const MB = 1024 * 1024;

    // Below 50 MB safety cushion.
    const lowStore = createBgmIdbStore({
        idb,
        storageManager: { estimate: async () => ({ quota: 100 * MB, usage: 51 * MB }) },
    });
    assert.deepEqual(await lowStore.checkQuota(1 * MB), { ok: false, reason: 'ORIGIN_QUOTA_LOW' });

    // Exactly 50 MB available: 1 MB ok, >25 MB fails half-available limit.
    const boundaryStore = createBgmIdbStore({
        idb,
        storageManager: { estimate: async () => ({ quota: 100 * MB, usage: 50 * MB }) },
    });
    assert.deepEqual(await boundaryStore.checkQuota(20 * MB), { ok: true });

    const halfStore = createBgmIdbStore({
        idb,
        storageManager: { estimate: async () => ({ quota: 80 * MB, usage: 20 * MB }) },
        perFileCap: 40 * MB,
        totalCap: 80 * MB,
        safetyMargin: 50 * MB,
    });
    // available = 60 MB, half = 30 MB
    assert.deepEqual(await halfStore.checkQuota(30 * MB), { ok: true });
    assert.deepEqual(await halfStore.checkQuota(30 * MB + 1), { ok: false, reason: 'ORIGIN_QUOTA_LOW' });

    // Missing estimate() (iOS 16) relies on hard caps.
    const noEstimateStore = createBgmIdbStore({ idb, storageManager: {} });
    assert.deepEqual(await noEstimateStore.checkQuota(PER_FILE_CAP), { ok: true });

    // Throwing/rejecting estimate() relies on hard caps.
    const throwingStore = createBgmIdbStore({
        idb,
        storageManager: {
            async estimate() {
                throw new Error('NotAllowedError');
            },
        },
    });
    assert.deepEqual(await throwingStore.checkQuota(PER_FILE_CAP), { ok: true });

    // Malformed estimate() payload relies on hard caps.
    const badEstimateStore = createBgmIdbStore({
        idb,
        storageManager: { estimate: async () => ({ quota: 0, usage: 0 }) },
    });
    assert.deepEqual(await badEstimateStore.checkQuota(PER_FILE_CAP), { ok: true });
});

test('handles WebKit Bug 273827 db.onclose disconnect and versionchange with automatic reconnect', async () => {
    const idb = createMockIndexedDB();
    const store = createBgmIdbStore({ idb, storageManager: null });

    assert.equal((await store.saveTrack({ id: 't1', title: 'First', buffer: makeBuffer([1, 2]) })).ok, true);
    assert.equal(idb.openCount, 1);

    // Simulate background tab disconnect via onclose + close event.
    idb.lastDb.simulateUnexpectedClose();
    assert.equal(store.isDegraded(), false);

    // Next read reopens automatically and sees persisted data.
    const got = await store.getTrackBuffer('t1');
    assert.ok(got);
    assert.equal(idb.openCount, 2);
    assert.deepEqual([...new Uint8Array(got.buffer)], [1, 2]);

    // Simulate versionchange closing connection; next write reopens cleanly.
    const beforeClose = idb.closeCount;
    idb.lastDb.onversionchange?.();
    assert.equal(idb.closeCount, beforeClose + 1);
    assert.equal(store.isDegraded(), false);

    assert.equal((await store.saveTrack({ id: 't2', title: 'Second', buffer: makeBuffer([3, 4]) })).ok, true);
    assert.equal(idb.openCount, 3);
    assert.deepEqual((await store.listTracks()).map((t) => t.id), ['t1', 't2']);
});

test('renameTrack, assignTrackPlaylist, deleteTrack, getTotalBytes, close, and clearDatabase', async () => {
    const idb = createMockIndexedDB();
    const store = createBgmIdbStore({ idb, storageManager: null });

    await store.saveTrack({ id: 't1', title: 'Old', buffer: makeSizedBuffer(10) });
    await store.saveTrack({ id: 't2', title: 'Other', buffer: makeSizedBuffer(25), playlistId: 'pl_a' });
    assert.equal(await store.getTotalBytes(), 35);

    // renameTrack validation and update.
    assert.equal(await store.renameTrack('', 'New'), false);
    assert.equal(await store.renameTrack('missing', 'New'), false);
    assert.equal(await store.renameTrack('t1', '   '), false);
    assert.equal(await store.renameTrack('t1', null), false);
    assert.equal(await store.renameTrack('t1', '  ' + '新'.repeat(130) + '  '), true);
    const t1AfterRename = (await store.listTracks()).find((t) => t.id === 't1');
    assert.equal(t1AfterRename.title.length, 120);
    assert.equal((await store.getTrackBuffer('t1')).size, 10);

    // assignTrackPlaylist set and clear.
    assert.equal(await store.assignTrackPlaylist('missing', 'pl_a'), false);
    assert.equal(await store.assignTrackPlaylist('', 'pl_a'), false);
    assert.equal(await store.assignTrackPlaylist('t1', 'pl_b'), true);
    assert.equal((await store.listTracks()).find((t) => t.id === 't1').playlistId, 'pl_b');
    assert.equal(await store.assignTrackPlaylist('t2', ''), true);
    assert.equal((await store.listTracks()).find((t) => t.id === 't2').playlistId, null);
    assert.equal(await store.assignTrackPlaylist('t1', null), true);
    assert.equal((await store.listTracks()).find((t) => t.id === 't1').playlistId, null);

    // deleteTrack checks existence before deleting.
    assert.equal(await store.deleteTrack('missing'), false);
    assert.equal(idb.deleteCalls.length, 0);
    assert.equal(await store.deleteTrack('t1'), true);
    assert.deepEqual(idb.deleteCalls, ['t1']);
    assert.equal(await store.getTotalBytes(), 25);

    // close() synchronously closes active handle.
    const activeDb = idb.lastDb;
    store.close();
    assert.equal(activeDb.isClosed(), true);

    // clearDatabase() closes open handle, deletes DB, and allows clean reopen.
    assert.equal(await store.getTotalBytes(), 25);
    const dbBeforeClear = idb.lastDb;
    assert.equal(await store.clearDatabase(), true);
    assert.equal(dbBeforeClear.isClosed(), true);
    assert.deepEqual(idb.deleteDbCalls, [BGM_DB_NAME]);
    assert.equal(await store.getTotalBytes(), 0);
    assert.deepEqual(await store.listTracks(), []);
});

test('handles QuotaExceededError, UnknownError, AbortError, InvalidStateError, SecurityError, and missing idb without throwing', async () => {
    const idb = createMockIndexedDB();
    const store = createBgmIdbStore({ idb, storageManager: null });

    idb.putError = makeErr('QuotaExceededError', 'Quota full');
    assert.deepEqual(await store.saveTrack({ id: 'q', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'QUOTA_EXCEEDED',
    });
    assert.equal(store.isDegraded(), false);
    assert.equal(await store.getTotalBytes(), 0);

    idb.putError = makeErr('UnknownError', 'WebKit disk error');
    assert.deepEqual(await store.saveTrack({ id: 'u', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'IDB_ERROR',
    });
    assert.equal(store.isDegraded(), false);

    idb.putError = makeErr('AbortError', 'Tx aborted');
    assert.deepEqual(await store.saveTrack({ id: 'a', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'IDB_ERROR',
    });
    assert.equal(store.isDegraded(), false);

    idb.putError = null;
    idb.transactionError = makeErr('InvalidStateError', 'Connection closing');
    assert.deepEqual(await store.saveTrack({ id: 'i', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'IDB_ERROR',
    });
    assert.equal(store.isDegraded(), true);

    // SecurityError / VersionError on open mark degraded.
    const secIdb = createMockIndexedDB();
    secIdb.openError = makeErr('SecurityError', 'Private browsing');
    const secStore = createBgmIdbStore({ idb: secIdb, storageManager: null });
    assert.deepEqual(await secStore.saveTrack({ id: 's', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'IDB_ERROR',
    });
    assert.equal(secStore.isDegraded(), true);

    const verIdb = createMockIndexedDB();
    verIdb.openError = makeErr('VersionError', 'Version mismatch');
    const verStore = createBgmIdbStore({ idb: verIdb, storageManager: null });
    assert.deepEqual(await verStore.listTracks(), []);
    assert.equal(verStore.isDegraded(), true);

    // Missing indexedDB degrades gracefully on all methods.
    const noIdbStore = createBgmIdbStore({ idb: null, storageManager: null });
    assert.equal(noIdbStore.isDegraded(), true);
    assert.deepEqual(await noIdbStore.saveTrack({ id: 'x', buffer: makeBuffer([1]) }), {
        ok: false,
        reason: 'IDB_ERROR',
    });
    assert.deepEqual(await noIdbStore.listTracks(), []);
    assert.equal(await noIdbStore.getTrackBuffer('x'), null);
    assert.equal(await noIdbStore.renameTrack('x', 'New'), false);
    assert.equal(await noIdbStore.assignTrackPlaylist('x', 'pl'), false);
    assert.equal(await noIdbStore.deleteTrack('x'), false);
    assert.equal(await noIdbStore.getTotalBytes(), 0);
    assert.equal(await noIdbStore.clearDatabase(), false);
    noIdbStore.close();
});
