const main = 'huameitang_v1_snapshot.json';
const slot = n => 'huameitang_v1_bak_' + n + '.json';
const encoder = new TextEncoder();
const limit = 5 * 1024 * 1024;

function check(ok, message = '快照格式无效') {
    if (!ok) throw Error(message);
}

function encode(value) {
    const bytes = encoder.encode(JSON.stringify(value));
    check(bytes.length <= limit, '快照超过 5 MiB');
    return bytes;
}

function base64(bytes) {
    // All non-final blocks must contain a multiple of three bytes.
    let result = '';
    for (let i = 0; i < bytes.length; i += 24576) {
        result += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
    }
    return result;
}

function id(value) {
    check(typeof value === 'string' && value.trim().length > 0);
    return value;
}

function integer(value) {
    check(Number.isSafeInteger(value) && value >= 0);
    return value;
}

// Only projected scalar fields cross the wire. Never spread a mailbox row.
function letter(row) {
    const result = { id: id(row.id), updatedAt: integer(row.updatedAt) };
    for (const key of ['title', 'subject', 'body', 'text', 'content', 'from', 'to', 'scope']) {
        if (Object.hasOwn(row, key)) {
            check(typeof row[key] === 'string');
            result[key] = row[key];
        }
    }
    check([result.body, result.text, result.content].some(v => v?.length), '缺少信件正文');
    if (Object.hasOwn(row, 'createdAt')) result.createdAt = integer(row.createdAt);
    if (Object.hasOwn(row, 'read')) {
        check(typeof row.read === 'boolean');
        result.read = row.read;
    }
    return result;
}

// Tombstones are permanent in v1. Absence alone never implies deletion.
function merge(...sources) {
    const rows = new Map(), deleted = new Set();
    for (const { letters, deletedIds } of sources) {
        check(Array.isArray(letters) && Array.isArray(deletedIds));
        for (const key of deletedIds) deleted.add(id(key));
        for (const item of letters) {
            const row = letter(item);
            const prior = rows.get(row.id);
            if (!prior || prior.updatedAt < row.updatedAt) rows.set(row.id, row);
            else if (prior.updatedAt === row.updatedAt && JSON.stringify(prior) !== JSON.stringify(row)
                && !deleted.has(row.id)) throw Error('同时间信件冲突，已停止写入');
        }
    }
    for (const key of deleted) rows.delete(key);
    return { letters: [...rows.values()], deletedIds: [...deleted] };
}

export function sensitive(value) {
    const normalized=value.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
    return /(?:^|[^\d])(?:\+?86[ -]?)?1[3-9](?:[ -]?\d){9}(?!\d)|(?:密码|密钥|令牌|password|access[_-]?key)\s*[:=：]?\s*\S+|(?:api[-_ ]?key|token|secret)["']?\s*[:=：]|\bbearer\s+\S+|\bsk-[\w-]{16,}/i.test(normalized);
}

async function seal({ revision, parentRevision, updatedAt, deviceId, payload }) {
    check(integer(revision) === integer(parentRevision) + 1);
    const fields = { schemaVersion: 1, revision, parentRevision, updatedAt: integer(updatedAt),
        deviceId: id(deviceId), payload: merge(payload) };
    for (const value of [fields.deviceId, ...fields.payload.deletedIds,
        ...fields.payload.letters.flatMap(row => Object.values(row))]) {
        if (typeof value === 'string') {
            check(!sensitive(value),'疑似敏感内容，已停止备份');
        }
    }
    const digest = await crypto.subtle.digest('SHA-256', encode(fields));
    const checksum = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return { ...fields, checksum };
}

/** Supply a stable, non-secret deviceId and normalized letters with millisecond timestamps.
 * Persist the returned snapshot's revision together with its merged payload after success.
 */
export function createServerBackup({ ctx, deviceId, fetch: request = globalThis.fetch }) {
    async function read(name) {
        const response = await request('/user/files/' + name + '?_t=' + Date.now(),
            { method: 'GET', cache: 'no-store', redirect: 'error' });
        if (response.status === 404) return null;
        check(response.ok && response.status === 200, '快照读取失败');
        const raw = await response.text();
        check(encoder.encode(raw).length <= limit, '快照超过 5 MiB');
        const value = JSON.parse(raw);
        check(value?.schemaVersion === 1);
        const snapshot = await seal(value);
        check(snapshot.checksum === value.checksum, '快照校验失败');
        return snapshot;
    }

    async function write(name, snapshot) {
        const data = base64(encode(snapshot));
        const response = await request('/api/files/upload', {
            method: 'POST', headers: (typeof ctx==='function'?ctx():ctx).getRequestHeaders(), redirect: 'error',
            body: JSON.stringify({ name, data }),
        });
        check(response.ok, '快照上传失败');
        check((await read(name))?.checksum === snapshot.checksum, '快照读回不一致');
    }

    async function probeRecovery() {
        const snapshot = await read(main);
        return { count: snapshot?.payload.letters.length ?? 0, snapshot };
    }

    async function upload({ letters, deletedIds = [], lastSyncedRevision = 0 }) {
        integer(lastSyncedRevision);
        const local = merge({ letters, deletedIds });
        if (!local.letters.length) return { written: false, ...await probeRecovery() };
        const remote = await read(main);
        const parentRevision = remote?.revision ?? 0;
        check(parentRevision >= lastSyncedRevision, '远端版本回退或丢失');
        const payload = remote ? merge(remote.payload, local) : local;
        if (!payload.letters.length) return { written: false, count: remote.payload.letters.length, snapshot: remote };
        const snapshot = await seal({ revision: parentRevision + 1, parentRevision,
            updatedAt: Date.now(), deviceId, payload });
        encode(snapshot); // Check size before rotating any files.
        if (remote) {
            const previous = await read(slot(0));
            if (previous) {
                const older = await read(slot(1));
                if (older) await write(slot(2), older);
                await write(slot(1), previous);
            }
            await write(slot(0), remote);
        }
        // Best effort only: another device can still write between this GET and POST.
        check((await read(main))?.checksum === remote?.checksum, '远端已变化，请重新同步');
        await write(main, snapshot);
        return { written: true, snapshot };
    }

    const snapshotPath = /^user\/files\/huameitang_v1_[a-zA-Z0-9._-]+\.json$/;
    const allowed = path => typeof path === 'string' && snapshotPath.test(path);

    function postFiles(action, body, signal) {
        return request('/api/files/' + action, {
            method: 'POST', redirect: 'error', signal,
            headers: (typeof ctx === 'function' ? ctx() : ctx).getRequestHeaders(),
            body: JSON.stringify(body),
        });
    }

    async function listServerSnapshots(signal) {
        const response = await postFiles('list', { prefix: 'huameitang_v1_' }, signal);
        if (response.status === 404) return null;
        check(response.ok, '快照列表读取失败');
        const data = await response.json();
        const files = Array.isArray(data) ? data : data?.files;
        check(Array.isArray(files), '快照列表格式无效');
        const paths = files.map(file => typeof file === 'string' ? file : file?.path ?? file?.name)
            .filter(name => typeof name === 'string')
            .map(name => name.startsWith('user/files/') ? name : 'user/files/' + name);
        return [...new Set(paths.filter(allowed))];
    }

    async function deleteServerSnapshots({ timeoutMs = 1500, paths } = {}) {
        const controller = new AbortController();
        let targets = [];
        const done = new Set();
        let timer;
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => {
                controller.abort();
                resolve(false);
            }, timeoutMs);
        });

        async function remove() {
            if (paths === undefined) {
                paths = await listServerSnapshots(controller.signal)
                    ?? [main, ...[0, 1, 2].map(slot)].map(name => 'user/files/' + name);
            }
            // A late list response must never start new deletes after the deadline.
            if (controller.signal.aborted || !Array.isArray(paths)) return false;
            targets = [...new Set(paths.filter(allowed))];
            await Promise.all(targets.map(async path => {
                try {
                    const { status } = await postFiles('delete', { path }, controller.signal);
                    if (status === 200 || status === 404) done.add(path);
                } catch {
                    // Unconfirmed paths are reported as failed, including aborted requests.
                }
            }));
            return done.size === targets.length;
        }

        let ok = false;
        try {
            ok = await Promise.race([remove(), timeout]);
        } catch {
            // Only an explicit list 404 permits the legacy fallback.
        } finally {
            clearTimeout(timer);
        }
        const deleted = targets.filter(path => done.has(path));
        const failed = targets.filter(path => !done.has(path));
        return { ok, deleted, failed, timedOut: controller.signal.aborted };
    }

    let queue = Promise.resolve();
    return { probeRecovery, listServerSnapshots, deleteServerSnapshots, upload(input) {
        const job = queue.then(() => upload(input));
        queue = job.catch(() => {});
        return job;
    } };
}
