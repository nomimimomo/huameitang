import test from 'node:test';
import assert from 'node:assert/strict';
import {
    LOCAL_AUDIO_EXTENSIONS,
    LOCAL_AUDIO_ACCEPT,
    LEGACY_IOS_RISKY_EXTENSIONS,
    isSupportedLocalAudioFile,
    createLocalAudioRegistry,
    probeAudioFileDuration,
    probeAudioDurations,
} from '../local-audio-registry.mjs';

function createMockUrlApi() {
    let seq = 0;
    const created = [];
    const revoked = [];
    return {
        created,
        revoked,
        createObjectURL(file) {
            seq += 1;
            const url = `blob:https://example.test/${seq}-${file.name}`;
            created.push(url);
            return url;
        },
        revokeObjectURL(url) {
            revoked.push(url);
        },
    };
}

function createMockWindow() {
    const listeners = new Map();
    return {
        listeners,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        emit(type, event) {
            for (const fn of listeners.get(type) ?? []) {
                fn(event);
            }
        },
    };
}

test('constants match expected extensions and omit audio/* from accept', () => {
    assert.deepEqual(LOCAL_AUDIO_EXTENSIONS, [
        '.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.oga', '.opus', '.webm',
    ]);
    assert.equal(LOCAL_AUDIO_ACCEPT, '.mp3,.m4a,.wav,.aac,.flac,.ogg,.oga,.opus,.webm');
    assert.equal(LOCAL_AUDIO_ACCEPT.includes('audio/*'), false);
    assert.deepEqual(LEGACY_IOS_RISKY_EXTENSIONS, ['.ogg', '.oga', '.opus', '.flac']);
});

test('isSupportedLocalAudioFile accepts audio extensions with empty MIME and rejects non-audio files', () => {
    assert.equal(isSupportedLocalAudioFile({ name: 'episode.mp3', type: '' }), true);
    assert.equal(isSupportedLocalAudioFile({ name: 'memo.M4A', type: '' }), true);
    assert.equal(isSupportedLocalAudioFile({ name: 'voice.opus', type: '' }), true);
    assert.equal(isSupportedLocalAudioFile({ name: 'clip', type: 'audio/mpeg' }), true);

    assert.equal(isSupportedLocalAudioFile({ name: 'index.html', type: 'text/html' }), false);
    assert.equal(isSupportedLocalAudioFile({ name: 'cover.png', type: '' }), false);
    assert.equal(isSupportedLocalAudioFile({ name: 'notes.txt', type: 'text/plain' }), false);
    assert.equal(isSupportedLocalAudioFile({ name: 'app.js', type: 'application/javascript' }), false);
    assert.equal(isSupportedLocalAudioFile({ name: '   ', type: 'audio/mpeg' }), false);
    assert.equal(isSupportedLocalAudioFile(null), false);
    assert.equal(isSupportedLocalAudioFile(undefined), false);
    assert.equal(isSupportedLocalAudioFile({ name: 123, type: 'audio/mpeg' }), false);
    assert.equal(isSupportedLocalAudioFile({ name: '.mp3', type: '' }), false);
});

test('registerFile validates IDs, files, createObjectURL errors, and flags legacy iOS risky formats', () => {
    const urlApi = createMockUrlApi();
    const win = createMockWindow();
    const registry = createLocalAudioRegistry({ urlApi, win });

    assert.deepEqual(registry.registerFile('', { name: 'a.mp3', type: '' }), {
        ok: false,
        reason: 'INVALID_ID',
        name: 'a.mp3',
    });
    assert.deepEqual(registry.registerFile(null, { name: 'a.mp3', type: '' }), {
        ok: false,
        reason: 'INVALID_ID',
        name: 'a.mp3',
    });
    assert.deepEqual(registry.registerFile('bad', { name: 'page.html', type: 'text/html' }), {
        ok: false,
        reason: 'UNSUPPORTED_FILE',
        name: 'page.html',
    });

    const mp3 = registry.registerFile('id-mp3', { name: 'track.mp3', type: '' });
    assert.equal(mp3.ok, true);
    assert.equal(mp3.kind, 'local');
    assert.equal(mp3.id, 'id-mp3');
    assert.equal(mp3.name, 'track.mp3');
    assert.equal(mp3.ext, '.mp3');
    assert.equal(mp3.maybeUnsupportedOnOldIos, false);

    const m4a = registry.registerFile('id-m4a', { name: 'show.M4A', type: '' });
    assert.equal(m4a.ok, true);
    assert.equal(m4a.ext, '.m4a');
    assert.equal(m4a.maybeUnsupportedOnOldIos, false);

    for (const [id, name, ext] of [
        ['id-ogg', 'a.ogg', '.ogg'],
        ['id-oga', 'b.oga', '.oga'],
        ['id-opus', 'c.opus', '.opus'],
        ['id-flac', 'd.flac', '.flac'],
    ]) {
        const res = registry.registerFile(id, { name, type: '' });
        assert.equal(res.ok, true, name);
        assert.equal(res.ext, ext, name);
        assert.equal(res.maybeUnsupportedOnOldIos, true, name);
    }

    const oldUrl = registry.getBlobUrl('id-mp3');
    const replaced = registry.registerFile('id-mp3', { name: 'track-v2.mp3', type: 'audio/mpeg' });
    assert.equal(replaced.ok, true);
    assert.equal(registry.isMintedBlobUrl(oldUrl), false);
    assert.equal(registry.isMintedBlobUrl(replaced.blobUrl), true);
    assert.equal(urlApi.revoked.includes(oldUrl), true);

    const failingRegistry = createLocalAudioRegistry({
        urlApi: {
            createObjectURL() {
                throw new Error('quota');
            },
            revokeObjectURL() {},
        },
        win: createMockWindow(),
    });
    assert.deepEqual(failingRegistry.registerFile('x', { name: 'a.mp3', type: '' }), {
        ok: false,
        reason: 'CREATE_FAILED',
        name: 'a.mp3',
    });

    registry.dispose();
    failingRegistry.dispose();
});

test('registerFiles handles mixed accepted and rejected files and isolates minted blob URLs', () => {
    const urlApi = createMockUrlApi();
    const win = createMockWindow();
    const registry = createLocalAudioRegistry({ urlApi, win });

    const files = [
        { name: 'ep1.mp3', type: '' },
        { name: 'readme.txt', type: 'text/plain' },
        { name: 'ep2.opus', type: '' },
        { name: 'cover.png', type: 'image/png' },
        { name: 'ep3.m4a', type: 'audio/mp4' },
    ];
    const { accepted, rejected } = registry.registerFiles(files, (_file, i) => `track-${i}`);

    assert.equal(accepted.length, 3);
    assert.equal(rejected.length, 2);
    assert.deepEqual(accepted.map(r => r.id), ['track-0', 'track-2', 'track-4']);
    assert.deepEqual(rejected.map(r => r.name), ['readme.txt', 'cover.png']);
    assert.deepEqual(rejected.map(r => r.reason), ['UNSUPPORTED_FILE', 'UNSUPPORTED_FILE']);

    for (const item of accepted) {
        assert.equal(registry.isMintedBlobUrl(item.blobUrl), true);
        assert.equal(registry.getBlobUrl(item.id), item.blobUrl);
    }

    assert.equal(registry.isMintedBlobUrl('blob:https://example.test/pasted-arbitrary'), false);
    assert.equal(registry.isMintedBlobUrl('blob:null/12345'), false);
    assert.equal(registry.isMintedBlobUrl(null), false);
    assert.equal(registry.getBlobUrl('missing'), null);

    registry.dispose();
});

test('revoke, revokeAll, pagehide (BFCache-safe), and idempotent dispose manage blob lifecycle', () => {
    const urlApi = createMockUrlApi();
    const win = createMockWindow();
    const registry = createLocalAudioRegistry({ urlApi, win });

    const a = registry.registerFile('a', { name: 'a.mp3', type: '' });
    const b = registry.registerFile('b', { name: 'b.m4a', type: '' });
    const c = registry.registerFile('c', { name: 'c.wav', type: '' });

    assert.equal(registry.revoke('missing'), false);
    assert.equal(registry.revoke('a'), true);
    assert.equal(registry.revoke('a'), false);
    assert.equal(registry.getBlobUrl('a'), null);
    assert.equal(registry.isMintedBlobUrl(a.blobUrl), false);
    assert.deepEqual(urlApi.revoked, [a.blobUrl]);

    win.emit('pagehide', { persisted: true });
    assert.equal(registry.isMintedBlobUrl(b.blobUrl), true);
    assert.equal(registry.isMintedBlobUrl(c.blobUrl), true);
    assert.equal(urlApi.revoked.length, 1);

    win.emit('pagehide', { persisted: false });
    assert.equal(registry.isMintedBlobUrl(b.blobUrl), false);
    assert.equal(registry.isMintedBlobUrl(c.blobUrl), false);
    assert.equal(registry.getBlobUrl('b'), null);
    assert.equal(registry.getBlobUrl('c'), null);
    assert.deepEqual(urlApi.revoked, [a.blobUrl, b.blobUrl, c.blobUrl]);

    const d = registry.registerFile('d', { name: 'd.mp3', type: '' });
    assert.equal(win.listeners.get('pagehide')?.size, 1);
    registry.dispose();
    registry.dispose();
    assert.equal(win.listeners.get('pagehide')?.size, 0);
    assert.equal(registry.isMintedBlobUrl(d.blobUrl), false);
    assert.deepEqual(urlApi.revoked, [a.blobUrl, b.blobUrl, c.blobUrl, d.blobUrl]);
});

test('probeAudioFileDuration reads metadata duration, handles errors/timeouts, and always revokes temp URL', async () => {
    const urlApi = createMockUrlApi();
    class FakeAudio extends EventTarget {
        constructor() { super(); this.duration = 95.4; this.preload = ''; }
        pause() {}
        set src(v) {
            this._src = v;
            if (v) queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata')));
        }
        get src() { return this._src; }
    }
    const dur = await probeAudioFileDuration({ name: 'a.mp3' }, { AudioCtor: FakeAudio, urlApi });
    assert.equal(dur, 95.4);
    assert.equal(urlApi.revoked.length, 1);

    class ErrorAudio extends EventTarget {
        set src(v) { if (v) queueMicrotask(() => this.dispatchEvent(new Event('error'))); }
        pause() {}
    }
    assert.equal(await probeAudioFileDuration({ name: 'bad.ogg' }, { AudioCtor: ErrorAudio, urlApi }), null);
    assert.equal(urlApi.revoked.length, 2);

    class HangAudio extends EventTarget {
        set src(_) {}
        pause() {}
    }
    assert.equal(await probeAudioFileDuration({ name: 'slow.m4a' }, { AudioCtor: HangAudio, urlApi, timeoutMs: 10 }), null);
    assert.equal(urlApi.revoked.length, 3);

    const list = await probeAudioDurations([{ name: '1.mp3' }, { name: '2.mp3' }, { name: '3.mp3' }], { AudioCtor: FakeAudio, urlApi });
    assert.deepEqual(list, [95.4, 95.4, 95.4]);
    assert.equal(urlApi.revoked.length, 6);
});
