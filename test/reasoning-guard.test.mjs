import test from 'node:test';
import assert from 'node:assert/strict';
import { stripStreamingThink, extractStreamReasoning, estimateLocalTokens, countTokensSafe } from '../reasoning-guard.mjs';
import { formatRequestError, isAbort, runStreamRequest } from '../stream-request.mjs';
import { ask } from '../common.js';

test('complete mixed-case blocks preserve surrounding text and reasoning order', () => {
    assert.deepEqual(stripStreamingThink('甲<THINK a="1">一\n二</think>乙<think>三</ThInK>丙'), {
        text: '甲乙丙', reasoning: '一\n二\n三', thinking: false,
    });
});

test('only streaming snapshots truncate open blocks and partial tags', () => {
    const streaming = { streaming: true };
    const raw = 'a<think>one</think>b<Think id="2">unfinished';
    assert.deepEqual(stripStreamingThink(raw, streaming), { text: 'ab', reasoning: 'one', thinking: true });
    assert.equal(stripStreamingThink(raw).text, 'ab<Think id="2">unfinished');
    for (const suffix of ['<', '<t', '<th', '<thi', '<THIN', '<think']) {
        assert.deepEqual(stripStreamingThink('ok' + suffix, streaming), { text: 'ok', reasoning: '', thinking: false });
        assert.equal(stripStreamingThink('ok' + suffix).text, 'ok' + suffix);
    }
    assert.equal(stripStreamingThink('<thinker>', streaming).text, '<thinker>');
});

test('only string reasoning from chunk.state is used', () => {
    assert.equal(extractStreamReasoning({ reasoning: 'ignore', state: { reasoning: 'yes' } }), 'yes');
    for (const chunk of [null, {}, { reasoning: 'ignore' }, { state: { reasoning: 42 } }]) {
        assert.equal(extractStreamReasoning(chunk), '');
    }
});

test('stream snapshots hide inline blocks and retain cumulative state reasoning', async () => {
    const updates = [];
    const result = await runStreamRequest({
        sendRequest: () => async function* () {
            yield { text: 'a<thi', reasoning: 'ignore' };
            yield { text: 'a<think>hidden' };
            yield { text: 'a<think>hidden</think>b' };
            yield { state: { reasoning: 'x' } };
            yield { state: { reasoning: 'xy' } };
            yield { text: 'abc' };
        },
        onUpdate: (text, images, extra) => updates.push([text, extra?.reasoning]),
    });
    assert.deepEqual(updates, [['a', undefined], ['a', undefined], ['ab', 'hidden'], ['ab', 'x'], ['ab', 'xy'], ['abc', 'xy']]);
    assert.deepEqual(result, { aborted: false, text: 'abc', images: [], reasoning: 'xy' });
});

test('non-streaming responses expose reasoning and keep images', async () => {
    const result = await runStreamRequest({ sendRequest: () => ({ content: 'ok', reasoning: 'why', image: 'pic' }) });
    assert.deepEqual(result, { aborted: false, text: 'ok', images: ['pic'], reasoning: 'why' });
    assert.equal((await runStreamRequest({ sendRequest: () => 'ok' })).reasoning, '');
});

test('ST 1.13.4 JSON causes and 1.20.2 errors prefer the first usable message', () => {
    assert.equal(formatRequestError(new Error('outer', { cause: { error: { message: ' rate limited ' }, message: 'secondary' } })), 'rate limited');
    assert.equal(formatRequestError(new Error('outer', { cause: new Error('offline') })), 'offline');
    assert.equal(formatRequestError(new Error('direct')), 'direct');
    assert.equal(formatRequestError({ cause: { message: ' ' }, error: { message: 'inner' } }), 'inner');
});

const abort = new DOMException('stop', 'AbortError');
const wrapped = new Error('API request failed', { cause: abort });
test('connection wrappers, direct stream aborts and cancelled signals', () => {
    assert.equal(isAbort(wrapped), true);
    assert.equal(isAbort(abort), true);
    assert.equal(isAbort(new Error('other'), AbortSignal.abort()), true);
    assert.equal(isAbort(new Error('other')), false);
});

test('UTF-8 estimates and short inputs stay local', async () => {
    assert.equal(estimateLocalTokens(null), 0);
    assert.equal(estimateLocalTokens('甲🍎'), Math.ceil(7 / 3.35));
    let calls = 0;
    assert.equal(await countTokensSafe('abc', { getTokenCountAsync() { calls++; return 9; } }), 1);
    assert.equal(calls, 0);
});

const longText = '甲'.repeat(1024);
const local = Math.ceil(3072 / 3.35);
test('long inputs accept only finite positive counts and recover from tokenizer errors', async () => {
    assert.equal(await countTokensSafe(longText), local);
    assert.equal(await countTokensSafe(longText, { getTokenCountAsync: async () => 37 }), 37);
    for (const value of [Infinity, NaN, 0, -1, '42']) {
        assert.equal(await countTokensSafe(longText, { getTokenCountAsync: async () => value }), local);
    }
    assert.equal(await countTokensSafe(longText, { getTokenCountAsync: async () => { throw Error('offline'); } }), local);
});

test('hanging tokenizer falls back after the default 800 ms', { timeout: 3000 }, async () => {
    let calls = 0;
    const start = performance.now();
    const count = await countTokensSafe(longText, { getTokenCountAsync() { calls++; return new Promise(() => {}); } });
    assert.equal(calls, 1);
    assert.equal(count, local);
    assert.ok(performance.now() - start >= 780);
});

test('ask preserves cancellation identity and rejects empty cleaned responses', async t => {
    const previous = globalThis.SillyTavern;
    t.after(() => {
        if (previous === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = previous;
    });
    const service = { isProfileSupported: () => true, sendRequest() { throw wrapped; } };
    globalThis.SillyTavern = { getContext: () => ({
        extensionSettings: { connectionManager: { profiles: [{ id: 'mock', api: 'fake' }] } },
        ConnectionManagerRequestService: service,
    }) };
    const controller = new AbortController();
    const request = () => ask('mock', [], 20, controller.signal);
    await assert.rejects(request(), err => err === wrapped);
    service.sendRequest = () => ({ content: ' <think>hidden</think> 答复 ' });
    assert.equal(await request(), '答复');
    service.sendRequest = () => ({ content: ' <think>hidden</think> ' });
    await assert.rejects(request(), /连接未返回文本/);
    const failure = new Error('cancelled');
    service.sendRequest = () => { controller.abort(); throw failure; };
    await assert.rejects(request(), err => err === failure);
});
