import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { buildBackupEnvelope, parseAndValidateBackup, createTwoStepExporter,
    planBackupImport, applyBackupImport, MAX_IMPORT_BYTES } from '../offline-backup.mjs';

const encode = data => JSON.stringify(buildBackupEnvelope({ data, exportedAt: 123 }));
const parse = parseAndValidateBackup;

test('fixed envelope projects metadata and nested fields without binary payloads', () => {
    const buffer = new ArrayBuffer(8);
    const data = {
        settings: { theme: 'dark', token: 'omit', buffer },
        bgmMeta: [{ id: 1, buffer, duration: null, title: new Blob(), name: buffer, size: 8,
            url: 'data:audio/mpeg;base64,AAAA', mimeType: new Uint8Array(buffer) }],
        playlists: [{ id: 'p', trackIds: [1, buffer, new Blob()] }],
        podcasts: [{ id: 'pod', bookmark: { position: 3, buffer } }],
        customFormats: [{ id: 'fmt', rules: [{ mode: 'xml_tag', fields: {
            body: { source: 'innerText', buffer }, script: 'omit' } }] }],
        localAudioBlobs: [buffer], unknown: true,
    };
    const expected = { app: 'huameitang', version: '1.3', schemaVersion: 1, exportedAt: 123,
        excludes: ['localAudioBlobs'], data: {
            settings: { theme: 'dark' }, bgmMeta: [{ id: 1, duration: null, size: 8 }],
            playlists: [{ id: 'p', trackIds: [1] }],
            podcasts: [{ id: 'pod', bookmark: { position: 3 } }],
            customFormats: [{ id: 'fmt', rules: [{ mode: 'xml_tag', fields: { body: { source: 'innerText' } } }] }],
        } };
    assert.deepEqual(buildBackupEnvelope({ data, exportedAt: 123 }), expected);
    const bytes = new TextEncoder().encode(encode(data));
    for (const input of [encode(data), bytes, bytes.buffer]) assert.deepEqual(parse(input), expected);
});

function fixture(options = {}) {
    const events = [], timers = new Map(), blobs = [];
    const nav = {
        canShare: ({ files }) => files[0] instanceof File,
        share: payload => events.push(['share', payload]),
    };
    const controller = createTwoStepExporter({
        collectData: async () => ({ settings: { theme: '橙' } }), nav, FileCtor: File,
        doc: { createElement(tag) {
            assert.equal(tag, 'a');
            return { click() { events.push(['click', this.download, this.href]); } };
        } },
        urlApi: { createObjectURL: blob => 'blob:' + blobs.push(blob),
            revokeObjectURL: url => events.push(['release', url]) },
        setTimeoutFn(fn, delay) {
            assert.equal(delay, 60000);
            timers.set(fn, fn);
            return fn;
        },
        clearTimeoutFn: id => timers.delete(id),
        ...options,
    });
    return { controller, events, timers, blobs, nav };
}

test('both second steps run in the click frame and download release is delayed', async () => {
    const { controller: c, events, timers, blobs } = fixture();
    assert.throws(c.triggerDownload, /prepare/);
    await assert.rejects(c.triggerShare(), /prepare/);
    const info = await c.prepare();
    assert.equal(info.ready, true);
    assert.equal(info.canShareFiles, true);
    assert.equal(info.byteLength, blobs[0].size);
    c.triggerDownload();
    assert.deepEqual(events, [['click', info.fileName, 'blob:1']]);
    const pending = c.triggerShare();
    assert.equal(events[1][0], 'share');
    const [file] = events[1][1].files;
    assert.equal(file.name, info.fileName);
    assert.equal(parse(await file.text()).data.settings.theme, '橙');
    assert.deepEqual(await pending, { ok: true, reason: null });
    assert.equal(timers.size, 1);
    [...timers.keys()][0]();
    assert.deepEqual(events[2], ['release', 'blob:1']);
    assert.throws(c.triggerDownload, /prepare/);
});

test('reprepare retires old URLs, dispose cancels timers and in-flight preparation', async () => {
    const { controller: c, timers, events, nav } = fixture();
    await c.prepare();
    nav.canShare = () => false;
    assert.deepEqual(await c.triggerShare(), { ok: false, reason: 'unsupported' });
    await c.prepare();
    assert.equal(timers.size, 1);
    assert.deepEqual(events, []);
    c.triggerDownload();
    c.triggerDownload();
    assert.equal(timers.size, 2);
    const pending = c.prepare();
    c.dispose();
    c.dispose();
    await assert.rejects(pending, /cancelled/);
    assert.equal(timers.size, 0);
    assert.deepEqual(events.slice(2), [['release', 'blob:1'], ['release', 'blob:2']]);
});

test('enforces 20 MiB in UTF-8, accepts exact limit and rejects malformed bytes', () => {
    assert.equal(MAX_IMPORT_BYTES, 20 * 1024 * 1024);
    const text = encode({}).padEnd(MAX_IMPORT_BYTES);
    assert.deepEqual(parse(text).data, {});
    assert.throws(() => parse(text.slice(0, -1) + '橙'), /20 MiB/);
    assert.throws(() => parse(new ArrayBuffer(MAX_IMPORT_BYTES + 1)), /20 MiB/);
    assert.throws(() => parse(Uint8Array.of(255)), TypeError);
});

test('counts containers including unknown fields, ignoring escaped quotes and brackets', () => {
    const nested = n => JSON.stringify({ ...buildBackupEnvelope(), extra:
        Array.from({ length: n }).reduce(v => [v], '"'.concat('['.repeat(20))) });
    assert.deepEqual(parse(nested(15)).data, {});
    assert.throws(() => parse(nested(16)), /depth/);
    for (const invalid of [{ schemaVersion: 2 }, { schemaVersion: '1' }, { app: 'other' }, { data: [] }])
        assert.throws(() => parse(JSON.stringify({ ...buildBackupEnvelope(), ...invalid })), TypeError);
});

test('drops pollution keys and unknown fields at every level', () => {
    const bad = '"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"prototype":{"polluted":1}';
    const text = '{"app":"huameitang","schemaVersion":1,' + bad +
        ',"data":{' + bad + ',"mailboxes":[{"msgKey":"k","text":"ok","unknown":1,' + bad + '}]}}';
    assert.deepEqual(parse(text).data, { mailboxes: [{ msgKey: 'k', text: 'ok' }] });
    assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
});

test('dry run, newest duplicate and idempotent merge agree, overwrite counts replacements', async () => {
    const existing = { mailboxes: [{ msgKey: 'a', updatedAt: 3 }, { id: 0, updatedAt: 2 }, { id: 1, updatedAt: 1 }] };
    const incoming = { mailboxes: [{ msgKey: 'a', updatedAt: 2 }, { id: 0, updatedAt: 2 },
        { id: 1, updatedAt: 4 }, { id: 1, updatedAt: 3 }, { id: 2, unknown: true }] };
    const summary = { mailboxes: { added: 1, updated: 1, skipped: 3, total: 5 } };
    assert.deepEqual(planBackupImport({ incoming, existing }), summary);
    const writes = [];
    const result = await applyBackupImport({ incoming: parse(encode(incoming)), existing,
        writeBatch: async (...args) => writes.push(args) });
    assert.deepEqual(result, { summary, batchesWritten: 1 });
    assert.deepEqual(writes, [['mailboxes', [{ id: 1, updatedAt: 4 }, { id: 2 }], 'merge']]);
    assert.equal(existing.mailboxes.length, 3);
    existing.mailboxes.splice(2, 1, ...writes[0][1]);
    const repeat = await applyBackupImport({ incoming, existing, writeBatch: assert.fail });
    assert.equal(repeat.batchesWritten, 0);
    assert.equal(repeat.summary.mailboxes.skipped, 5);
    assert.equal(planBackupImport({ incoming, existing, mode: 'overwrite' }).mailboxes.replaced, 4);
});

test('100-row writes yield exactly between batches, including table transitions', async () => {
    const incoming = { podcasts: Array.from({ length: 201 }, (_, id) => ({ id })), playlists: [{ id: 0 }] };
    const events = [];
    const result = await applyBackupImport({ incoming, mode: 'overwrite',
        async writeBatch(table, batch, mode) {
            assert.equal(mode, 'overwrite');
            await Promise.resolve();
            events.push([table, batch[0].id, batch.length]);
        },
        async yieldFn() { await Promise.resolve(); events.push('yield'); },
    });
    assert.equal(result.batchesWritten, 4);
    assert.deepEqual(events, [['podcasts', 0, 100], 'yield', ['podcasts', 100, 100],
        'yield', ['podcasts', 200, 1], 'yield', ['playlists', 0, 1]]);
    await assert.rejects(applyBackupImport({ incoming, batchSize: 0, writeBatch: assert.fail }), /batchSize/);
    await assert.rejects(applyBackupImport({ incoming: { ...incoming, playlists: [{}] },
        writeBatch: assert.fail }), /primary key/);
});
