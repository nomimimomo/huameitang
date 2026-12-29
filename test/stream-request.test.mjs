import test from 'node:test';
import assert from 'node:assert/strict';
import { runStreamRequest } from '../stream-request.mjs';

test('bound ST method, protected options, cumulative replacements and both image formats', async () => {
    const { signal } = new AbortController();
    const messages = [{ role: 'user', content: 'test' }];
    const custom = Object.freeze({ stream: false, signal: null, includePreset: false });
    const updates = [];
    const service = {
        async sendRequest(...args) {
            assert.equal(this, service);
            assert.deepEqual(args, ['p', messages, 42, { stream: true, signal, includePreset: false }]);
            return async function* () {
                yield { text: '甲', state: { image: 'a' } };
                yield { text: '甲乙', state: { images: ['b'], image: 'a' } };
                yield { state: { images: [], image: 'a' } };
                yield { text: '' };
                yield { text: '丙' };
            };
        },
    };
    const result = await runStreamRequest({
        sendRequest: service.sendRequest.bind(service), profileId: 'p', messages, maxTokens: 42,
        signal, custom, onUpdate: (...args) => updates.push(args),
    });
    assert.deepEqual(updates, [['甲',['a']], ['甲乙',['b']], ['甲乙',[]], ['',[]], ['丙',[]]]);
    assert.deepEqual(result, { aborted: false, text: '丙', images: [] });
});

for (const phase of ['fetch', 'iteration']) {
    for (const kind of ['direct', 'cause', 'signal', 'failure']) {
        test(phase + ' ' + kind, async () => {
            const controller = new AbortController();
            const abort = new DOMException('stop', 'AbortError');
            const error = kind === 'direct' ? abort : new Error('failed', { cause: kind === 'cause' ? abort : undefined });
            function fail() {
                if (kind === 'signal') controller.abort();
                throw error;
            }
            const result = runStreamRequest({
                signal: controller.signal,
                async sendRequest() {
                    if (phase === 'fetch') fail();
                    return async function* () { yield { text: 'half' }; fail(); };
                },
            });
            if (kind === 'failure') await assert.rejects(result, err => err === error);
            else assert.deepEqual(await result, { aborted: true, text: phase === 'fetch' ? '' : 'half' });
        });
    }
}

test('stop closes iterator and prevents a pre-aborted request', async () => {
    const controller = new AbortController();
    let closed = false;
    const options = {
        signal: controller.signal,
        sendRequest: () => async function* () {
            try { yield { text: 'half' }; } finally { closed = true; }
        },
        onUpdate: () => controller.abort(),
    };
    assert.deepEqual(await runStreamRequest(options), { aborted: true, text: 'half' });
    assert.ok(closed);
    let called = false;
    await runStreamRequest({ ...options, sendRequest() { called = true; } });
    assert.equal(called, false);
});

test('non-streaming string and extracted data update exactly once', async () => {
    for (const res of ['ok', { text: 'ok' }, { content: 'ok' }]) {
        const updates = [];
        const result = await runStreamRequest({ sendRequest: async () => res, onUpdate: text => updates.push(text) });
        assert.deepEqual(updates, ['ok']);
        assert.deepEqual(result, { aborted: false, text: 'ok', images: [] });
    }
});
