import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerBackup } from '../server-backup.mjs';

const main = 'huameitang_v1_snapshot.json';
const slots = [0, 1, 2].map(n => 'huameitang_v1_bak_' + n + '.json');
const row = (id, updatedAt = 1, body = '话梅糖🍬') => ({ id, updatedAt, body });
const input = { letters: [row('甲')] };

function server() {
    const files = new Map(), posts = [], gets = [];
    let headers, headerCalls = 0;
    const ctx = { getRequestHeaders() {
        headerCalls++;
        return headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'synthetic-only' };
    } };
    const state = { files, posts, gets, client(deviceId = 'A') {
        return createServerBackup({ ctx, deviceId, async fetch(url, options) {
            if (options.method === 'GET') {
                assert.equal(options.cache, 'no-store');
                const [, name] = url.match(/^\/user\/files\/([\w.-]+)\?_t=\d+$/);
                assert.ok([main, ...slots].includes(name));
                gets.push(name);
                const override = state.onGet?.(name);
                return override ?? (files.has(name) ? new Response(files.get(name)) : new Response(null, { status: 404 }));
            }
            assert.equal(url, '/api/files/upload');
            assert.equal(options.method, 'POST');
            assert.equal(headerCalls, posts.length + 1);
            assert.equal(options.headers, headers);
            const { name, data } = JSON.parse(options.body);
            assert.ok([main, ...slots].includes(name));
            const bytes = Buffer.from(data, 'base64');
            assert.equal(bytes.toString('base64'), data);
            const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            posts.push(name);
            const override = state.onPost?.(name);
            if (override) return override;
            files.set(name, raw);
            return Response.json({ path: '/user/files/' + name });
        } });
    } };
    return state;
}

test('1.13.4 固定路径，404 首写，跨块中文和 emoji 原样恢复', async () => {
    const s = server(), api = s.client();
    const letters = [row('中文', 2, '梅🍬'.repeat(50000))];
    const { snapshot, written } = await api.upload({ letters });
    assert.equal(written, true);
    assert.deepEqual(s.posts, [main]);
    assert.equal(s.gets[0], main);
    assert.equal(snapshot.schemaVersion, 1);
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.parentRevision, 0);
    assert.match(snapshot.checksum, /^[a-f0-9]{64}$/);
    assert.deepEqual(snapshot.payload, { letters, deletedIds: [] });
    assert.deepEqual(await api.probeRecovery(), { count: 1, snapshot });
});

test('同版本递增，三槽从旧到新写，先备份再覆盖', async () => {
    const s = server(), api = s.client();
    for (let i = 0; i < 5; i++) {
        const { snapshot } = await api.upload({ ...input, lastSyncedRevision: i });
        assert.equal(snapshot.parentRevision, i);
        assert.equal(snapshot.revision, i + 1);
    }
    assert.deepEqual(slots.map(name => JSON.parse(s.files.get(name)).revision), [4, 3, 2]);
    assert.deepEqual(s.posts.slice(-4), [slots[2], slots[1], slots[0], main]);
});

test('双设备旧版本合并，双方墓碑优先，保留较新正文与缺失行', async () => {
    const s = server(), a = s.client(), b = s.client('B');
    await a.upload(input);
    await a.upload({ letters: [row('甲', 5), row('乙'), row('丙'), row('丁')], deletedIds: ['戊'] });
    const old = s.files.get(main);
    const { snapshot } = await b.upload({ lastSyncedRevision: 1,
        letters: [row('甲'), row('乙', 3), row('戊', 9), row('己')], deletedIds: ['丁'] });
    assert.equal(snapshot.revision, 3);
    assert.equal(snapshot.deviceId, 'B');
    assert.deepEqual(snapshot.payload, { letters: [row('甲', 5), row('乙', 3), row('丙'), row('己')],
        deletedIds: ['戊', '丁'] });
    assert.equal(s.files.get(slots[0]), old);
});

test('空库、仅旧缓存、仅墓碑均只探测主文件', async () => {
    const s = server(), api = s.client();
    assert.deepEqual(await api.upload({ letters: [] }), { written: false, count: 0, snapshot: null });
    const { snapshot } = await api.upload(input);
    s.gets.length = 0;
    for (const extra of [{}, { cache: input.letters }, { deletedIds: ['甲'] }]) {
        assert.deepEqual(await api.upload({ letters: [], ...extra }), { written: false, count: 1, snapshot });
    }
    assert.deepEqual(s.posts, [main]);
    assert.deepEqual(s.gets, [main, main, main]);
});

test('多层白名单，头部和配置不落盘，嵌套对象与明显凭据正文拒写', async () => {
    const s = server(), api = s.client();
    await api.upload({ apiKey: 'private', letters: [{ ...row('甲'), token: 'private',
        secret: 'private', settings: { apiKey: 'private' }, toJSON: () => 'private' }] });
    assert.doesNotMatch(s.files.get(main), /private|apiKey|token|secret|synthetic-only/i);
    assert.deepEqual(JSON.parse(s.files.get(main)).payload.letters, input.letters);
    for (const body of [{ token: 'private' }, 'apiKey=private', 'Bearer private', 'secret: private']) {
        await assert.rejects(api.upload({ letters: [row('乙', 2, body)] }), /格式无效|敏感/);
    }
    assert.deepEqual(s.posts, [main]);
});

test('读失败、损坏、版本回退或已同步文件消失均禁止写入', async () => {
    const s = server(), api = s.client();
    await api.upload(input);
    await assert.rejects(api.upload({ ...input, lastSyncedRevision: 2 }), /回退/);
    for (const response of [new Response(null, { status: 500 }), new Response('bad'),
        new Response(s.files.get(main).replace('甲', '乙')), new Response(null, { status: 404 })]) {
        s.onGet = () => response;
        await assert.rejects(api.upload({ ...input, lastSyncedRevision: 1 }), /读取失败|JSON|校验失败|丢失/);
    }
    assert.deepEqual(s.posts, [main]);
});

test('备份槽上传失败或假成功均阻止覆盖', async () => {
    const s = server(), api = s.client();
    await api.upload(input);
    for (const status of [500, 200]) {
        s.onPost = () => new Response(null, { status });
        await assert.rejects(api.upload(input), /上传失败|读回不一致/);
    }
    assert.deepEqual(s.posts, [main, slots[0], slots[0]]);
});

test('备份期间远端同版本被另一设备改写，停止主写入', async () => {
    const s = server(), other = server(), api = s.client();
    await api.upload(input);
    await other.client('B').upload(input);
    s.onPost = () => { s.files.set(main, other.files.get(main)); };
    await assert.rejects(api.upload(input), /远端已变化/);
    assert.deepEqual(s.posts, [main, slots[0]]);
    assert.equal(s.files.get(main), other.files.get(main));
});

test('同实例并发排队，等时异文拒绝猜测，失败后可继续', async () => {
    const s = server(), api = s.client();
    await Promise.all([api.upload(input), api.upload({ letters: [row('乙')] })]);
    await assert.rejects(api.upload({ letters: [row('甲', 1, '另一封')] }), /冲突/);
    assert.equal((await api.probeRecovery()).count, 2);
    assert.equal((await api.upload(input)).snapshot.revision, 3);
});

test('按 UTF-8 字节限制 5 MiB，超限不写', async () => {
    const s = server();
    await assert.rejects(s.client().upload({ letters: [row('甲', 1, '梅'.repeat(1800000))] }), /5 MiB/);
    assert.equal(s.posts.length, 0);
});
