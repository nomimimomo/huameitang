import test from 'node:test';
import assert from 'node:assert/strict';
import { createBgmIdbStore } from '../bgm-idb-store.mjs';
import { createServerBackup } from '../server-backup.mjs';
import { bindLifecycleChannel, LIFECYCLE_CHANNEL, runCleanHook } from '../cleanup-hook.mjs';

const hang = () => new Promise(() => {});
const main = 'user/files/huameitang_v1_snapshot.json';
const slots = [0, 1, 2].map(n => 'user/files/huameitang_v1_bak_' + n + '.json');
const headers = { 'Content-Type': 'application/json' };
function backup(fetch) {
    return createServerBackup({ ctx: () => ({ getRequestHeaders: () => headers }), fetch });
}

test('versionchange closes once through both handlers and next read reopens', async () => {
    const connections = [];
    let closed = 0;
    const store = createBgmIdbStore({ idb: { open() {
        const db = {
            listeners: {},
            addEventListener(type, fn) { this.listeners[type] = fn; },
            close() { closed++; },
            transaction() {
                const read = { result: [] };
                const tx = { objectStore: () => ({ getAll: () => read }) };
                queueMicrotask(() => { read.onsuccess(); tx.oncomplete(); });
                return tx;
            },
        };
        connections.push(db);
        const req = { result: db };
        queueMicrotask(() => req.onsuccess());
        return req;
    } } });
    await store.listTracks();
    const [db] = connections;
    assert.equal(db.listeners.versionchange, db.onversionchange);
    db.listeners.versionchange();
    db.onversionchange();
    assert.equal(closed, 1);
    await store.listTracks();
    assert.equal(connections.length, 2);
    store.close();
});

test('BGM clear resolves false on blocked and silent deletes', async () => {
    const req = {};
    const store = createBgmIdbStore({ idb: { open() {}, deleteDatabase: () => req } });
    const blocked = store.clearDatabase();
    req.onblocked();
    assert.equal(await blocked, false);
    assert.equal(await store.clearDatabase({ timeoutMs: 10 }), false);
});

test('legacy list 404 falls back to four authenticated deletes, including missing files', async () => {
    const calls = [];
    const client = backup(async (url, options) => {
        calls.push([url, options.method, options.headers, JSON.parse(options.body)]);
        return { status: 404 };
    });
    assert.equal(await client.listServerSnapshots(), null);
    const result = await client.deleteServerSnapshots();
    const list = ['/api/files/list', 'POST', headers, { prefix: 'huameitang_v1_' }];
    assert.deepEqual(calls, [list, list, ...[main, ...slots].map(path =>
        ['/api/files/delete', 'POST', headers, { path }])]);
    assert.deepEqual(result, { ok: true, deleted: [main, ...slots], failed: [], timedOut: false });
});

test('list normalizes names, explicit paths require full whitelist, deletes run concurrently', async () => {
    const invalid = ['user/files/hmt_x.json', main + '.txt', main + '/../a.json',
        '/' + main, main + '?x', main + '%2f.json', null, [main]];
    const bare = main.slice('user/files/'.length);
    const requests = [];
    const client = backup(async (url, options) => {
        if (url === '/api/files/list') return Response.json({ files: [bare, main, slots[0], ...invalid] });
        return new Promise(resolve => requests.push({ path: JSON.parse(options.body).path, resolve }));
    });
    assert.deepEqual(await client.listServerSnapshots(), [main, slots[0]]);
    const job = client.deleteServerSnapshots({ paths: [main, main, slots[0], bare, ...invalid] });
    assert.deepEqual(requests.map(r => r.path), [main, slots[0]]);
    requests[0].resolve({ status: 200 });
    requests[1].resolve({ status: 500 });
    assert.deepEqual(await job, { ok: false, deleted: [main], failed: [slots[0]], timedOut: false });
});

test('list failures never trigger fallback or late deletes', async () => {
    for (const fetch of [async () => ({ status: 403 }), async () => { throw Error(); }]) {
        assert.equal((await backup(fetch).deleteServerSnapshots()).ok, false);
    }
    const calls = [];
    const late = Promise.withResolvers();
    const client = backup((url, options) => { calls.push([url, options.signal]); return late.promise; });
    const result = await client.deleteServerSnapshots({ timeoutMs: 10 });
    assert.equal(result.timedOut, true);
    assert.equal(calls[0][1].aborted, true);
    late.resolve(Response.json([main]));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 1);
});

test('timeout preserves confirmed deletes and reports pending paths', async () => {
    const client = backup(async (_, options) =>
        JSON.parse(options.body).path === main ? { status: 200 } : hang());
    assert.deepEqual(await client.deleteServerSnapshots({ paths: [main, slots[1]], timeoutMs: 10 }),
        { ok: false, deleted: [main], failed: [slots[1]], timedOut: true });
});

test('hook broadcasts before concurrent deletion, then removes snapshots and clears settings', async () => {
    const events = [], channels = [], requests = [];
    class Channel {
        constructor(name) { this.name = name; channels.push(this); }
        postMessage(data) { events.push(data); channels[0].onmessage({ data }); }
        close() { events.push('closed'); }
    }
    const dispose = bindLifecycleChannel({ BroadcastChannelCtor: Channel, onCloseIdb: () => events.push('peer') });
    channels[0].onmessage({ data: { type: 'ignored' } });
    const job = runCleanHook({
        BroadcastChannelCtor: Channel, closeLocalDbs: () => events.push('local'),
        dbNames: ['one', 'two'], idb: { deleteDatabase(name) {
            events.push(name);
            const req = {};
            requests.push(req);
            return req;
        } },
        deleteServerSnapshots(options) { events.push(options); return { ok: true }; },
        clearSettings() { events.push('settings'); },
    });
    assert.equal(LIFECYCLE_CHANNEL, 'hmt_lifecycle_v1');
    assert.deepEqual(channels.map(c => c.name), [LIFECYCLE_CHANNEL, LIFECYCLE_CHANNEL]);
    assert.deepEqual(events, ['local', { type: 'CLOSE_IDB' }, 'peer', 'closed', 'one', 'two']);
    requests[1].onblocked();
    requests[0].onsuccess();
    assert.deepEqual(await job, {
        idbResults: [{ name: 'one', ok: true, timedOut: false }, { name: 'two', ok: false, timedOut: false }],
        serverResult: { ok: true }, settingsCleared: true, timedOut: false,
    });
    dispose();
    dispose();
    assert.deepEqual(events.slice(6), [{ timeoutMs: 1500 }, 'settings', 'closed']);
    bindLifecycleChannel({ BroadcastChannelCtor: null })();
});

test('exceptions in local close, channel, DB, server and settings stay isolated', async () => {
    const fail = () => { throw Error('synthetic'); };
    const result = await runCleanHook({
        closeLocalDbs: fail, BroadcastChannelCtor: class { constructor() { fail(); } },
        dbNames: ['throws', 'error'], idb: { deleteDatabase(name) {
            if (name === 'throws') fail();
            const req = {};
            queueMicrotask(() => req.onerror());
            return req;
        } },
        deleteServerSnapshots: async () => fail(), clearSettings: async () => fail(),
    });
    assert.deepEqual(result.idbResults.map(r => r.ok), [false, false]);
    assert.equal(result.serverResult.ok, false);
    assert.equal(result.settingsCleared, false);
});

test('default 3000 + 1500 ms budgets fit ST even when both phases hang', { timeout: 5000 }, async () => {
    const start = performance.now();
    let serverStart, budget;
    const result = await runCleanHook({
        BroadcastChannelCtor: null, dbNames: ['a', 'b'], idb: { deleteDatabase: () => ({}) },
        deleteServerSnapshots({ timeoutMs }) {
            serverStart = performance.now();
            budget = timeoutMs;
            return hang();
        },
        clearSettings() {},
    });
    assert.ok(serverStart - start >= 2990);
    assert.equal(budget, 1500);
    assert.ok(performance.now() - serverStart >= 1490);
    assert.ok(performance.now() - start < 5000);
    assert.deepEqual(result.idbResults.map(r => r.timedOut), [true, true]);
    assert.ok(result.serverResult.timedOut && result.timedOut && result.settingsCleared);
});
