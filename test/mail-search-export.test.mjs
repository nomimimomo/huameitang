import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildSearchIndex, searchIndexChunked, buildHighlightFragment, jumpToHostFloor,
    sortConversations, sanitizeFilename, formatCleanExport, triggerSafeDownload,
} from '../mail-search-export.mjs';

const row = { id: '1', chatKey: 'room', mesId: 0, ts: 12, sender: 'Ａlice', text: '苹果　Ｂ２' };
const index = buildSearchIndex([{ ...row, hash: 'hidden' }, { ...row, id: '2', text: '苹果' }]);

test('NFKC sender and body, whitespace AND, projection and limit', async () => {
    assert.deepEqual(index[0], { ...row, norm: 'alice\n苹果 b2' });
    assert.deepEqual(await searchIndexChunked(index, ' ａｌICE\t苹果\n b２ '), [index[0]]);
    assert.deepEqual(await searchIndexChunked(index, '苹果', { limit: 1 }), [index[0]]);
    assert.deepEqual(await searchIndexChunked(index, '  '), []);
    assert.deepEqual(await searchIndexChunked(index, '苹果', { limit: 0 }), []);
    assert.equal((await searchIndexChunked(Array(120).fill(index[0]), '苹果')).length, 100);
});

test('idle slices cap work at 250 rows and yield after 8ms', async t => {
    let slices = 0, now = 0;
    t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
        assert.equal(delay, 0);
        slices++;
        queueMicrotask(fn);
    });
    t.mock.method(performance, 'now', () => now);
    await searchIndexChunked(Array(501).fill(index[0]), 'missing', { chunkSize: 999 });
    assert.equal(slices, 3);
    slices = 0;
    await searchIndexChunked(Array(5).fill({ get norm() { now += 4; return ''; } }), 'missing');
    assert.equal(slices, 3);
});

test('abort before work and while waiting for the next idle callback', async () => {
    const controller = new AbortController();
    const { signal } = controller;
    const callbacks = [];
    let cancelled;
    globalThis.requestIdleCallback = cb => callbacks.push(cb);
    globalThis.cancelIdleCallback = id => { cancelled = id; };
    try {
        const task = searchIndexChunked(index, '苹果', { signal, chunkSize: 1 });
        callbacks[0]();
        await Promise.resolve();
        assert.equal(callbacks.length, 2);
        controller.abort();
        await assert.rejects(task, { name: 'AbortError' });
        assert.equal(cancelled, 2);
        await assert.rejects(searchIndexChunked(index, '苹果', { signal }), { name: 'AbortError' });
    } finally {
        delete globalThis.requestIdleCallback;
        delete globalThis.cancelIdleCallback;
    }
});

function container(tag) {
    return {
        tag, children: [],
        appendChild(child) { this.children.push(child); },
        get textContent() { return this.children.map(child => child.textContent).join(''); },
    };
}

test('XSS payload stays literal and normalized matches preserve original graphemes', () => {
    const doc = {
        createDocumentFragment: () => container('fragment'),
        createTextNode: textContent => ({ textContent }),
        createElement(tag) { assert.equal(tag, 'mark'); return container(tag); },
    };
    const text = '<img onerror="alert(1)">😀ＦＩ ﬁ e\u0301 香蕉蕉';
    const fragment = buildHighlightFragment(text, ['<img', 'fi', 'é', '香蕉', '蕉蕉'], doc);
    assert.equal(fragment.textContent, text);
    const marks = fragment.children.filter(node => node.tag);
    assert.ok(marks.every(node => node.className === 'hmt-hl'));
    assert.deepEqual(marks.map(node => node.textContent), ['<img', 'ＦＩ', 'ﬁ', 'e\u0301', '香蕉蕉']);
    assert.equal(buildHighlightFragment(text, [], doc).textContent, text);
});

test('jump awaits earlier floors and queries only host messages, including zero', async () => {
    let visible = false, scrolls = 0, loads = 0;
    const doc = { querySelector(selector) {
        if (selector === '#chat .mes[mesid]') return { getAttribute: () => '47' };
        assert.equal(selector, '#chat .mes[mesid="0"]');
        return visible ? { scrollIntoView() { scrolls++; } } : null;
    } };
    async function showMoreMessages(delta) {
        assert.equal(delta, 47);
        loads++;
        await Promise.resolve();
        visible = true;
    }
    for (const id of [0, '0']) assert.deepEqual(await jumpToHostFloor(id, { doc, showMoreMessages }), { ok: true });
    assert.equal(loads, 1);
    assert.equal(scrolls, 2);
});

test('missing, invalid or deleted floors and host errors are recoverable', async () => {
    const doc = { querySelector: s => s === '#chat .mes[mesid]' ? { getAttribute: () => '20' } : null };
    let loads = 0;
    const showMoreMessages = () => { loads++; };
    for (const id of [-1, null, 1.5, '0"]', 999, 24, 5]) {
        const result = await jumpToHostFloor(id, { doc, showMoreMessages });
        assert.equal(result.ok, false);
        assert.ok(result.reason);
    }
    assert.equal(loads, 1);
    assert.equal((await jumpToHostFloor(2, { doc, showMoreMessages: async () => { throw Error(); } })).ok, false);
});

test('pins lead by pin time, remaining chats by last message, input unchanged', () => {
    const list = [1,2,3,4].map(chatKey => ({ chatKey, lastMessageAt: chatKey }));
    const meta = new Map([[1, { pinned: true, pinnedAt: 10 }], [3, { pinned: true, pinnedAt: 8 }]]);
    assert.deepEqual(sortConversations(list, meta).map(c => c.chatKey), [1,3,4,2]);
    assert.deepEqual(list.map(c => c.chatKey), [1,2,3,4]);
});

test('safe Windows names and UTF-8 budget include date and extension', () => {
    for (const name of ['CON', 'prn', 'Aux.txt', 'NUL .abc', 'com1', 'COM9', 'LPT1', 'lpt9', 'ＣＯＭ１']) {
        assert.doesNotMatch(sanitizeFilename(name, 'txt'), /^(con|prn|aux|nul|com\d|lpt\d) *\./i);
    }
    const safe = sanitizeFilename('../饭\\<:|?*"\x00>' + '中文😀'.repeat(60), '.md', '2026-12-29');
    assert.doesNotMatch(safe, /\.\.|[<>:"/\\|?*\x00-\x1f]|\p{Cs}/u);
    assert.match(safe, /中文.*2026-12-29\.md$/);
    assert.ok(Buffer.byteLength(safe) <= 100);
});

test('both export formats allow only visible fields and title', () => {
    const message = { ...row, formattedTime: '09:28', hash: 'secret', cursor: 'private',
        apiKey: 'key', get internal() { throw Error('unexpected read'); } };
    assert.equal(formatCleanExport([message], { title: '信' }), '# 信\n\n## Ａlice 09:28\n\n苹果　Ｂ２');
    assert.equal(formatCleanExport([message], { title: '信', format: 'txt' }), '信\n\nＡlice 09:28\n苹果　Ｂ２');
});

test('download detaches immediately and revokes after 40s even on click failure', async t => {
    const revoked = [], timers = [];
    let blob;
    t.mock.method(URL, 'createObjectURL', value => { blob = value; return 'blob:fake'; });
    t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
    t.mock.method(globalThis, 'setTimeout', (fn, delay) => timers.push({ fn, delay }));
    const link = { click() { this.clicked = true; }, remove() { this.removed = true; } };
    const doc = { createElement: tag => tag === 'a' && link, body: { appendChild(a) { assert.equal(a, link); } } };
    triggerSafeDownload('饭', '信.txt', 'txt', { doc });
    assert.equal(link.download, '信.txt');
    assert.equal(link.href, 'blob:fake');
    assert.ok(link.clicked && link.removed);
    assert.equal(await blob.text(), '饭');
    link.click = () => { throw Error('blocked'); };
    link.removed = false;
    assert.throws(() => triggerSafeDownload('', '信', 'md', { doc, revokeDelayMs: 8 }), /blocked/);
    assert.ok(link.removed);
    assert.deepEqual(revoked, []);
    assert.deepEqual(timers.map(timer => timer.delay), [40000, 8]);
    timers.forEach(timer => timer.fn());
    assert.deepEqual(revoked, ['blob:fake', 'blob:fake']);
});
