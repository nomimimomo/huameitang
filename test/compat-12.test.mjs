import test from 'node:test';
import assert from 'node:assert/strict';
import { bindGlobalShortcuts } from '../keyboard-ime.mjs';
import { createMessageSync } from '../message-sync.mjs';

const floor = (text, sender = 'A', swipe_id = 0) => Object.freeze({
    mes: '<msg from="' + sender + '">' + text + '</msg>', swipe_id, extra: Object.freeze({}),
});

function host(t, chat, load = async () => undefined) {
    const events = new Map(), saves = [], notices = [];
    const ctx = {
        chat, chatId: 'first', name1: 'user',
        eventSource: { on: (k, fn) => events.set(k, fn), off: k => events.delete(k) },
    };
    const sync = createMessageSync(() => ctx, { mailbox: {
        load, flush() {},
        save(id, state, cache) { saves.push({ id, read: state.read, cache: new Map(cache) }); },
    } });
    sync.subscribe(event => notices.push(event));
    t.after(() => sync.teardownAll());
    return { ctx, sync, saves, notices, emit: (type, index) => events.get(type)(index) };
}

test('bubbling synthetic Escape passes through, missing trust flag remains compatible', () => {
    let keydown, steps = 0;
    const win = { addEventListener(type, fn) { if (type === 'keydown') keydown = fn; } };
    bindGlobalShortcuts({
        win, doc: { querySelectorAll: () => [] }, isOpen: () => true,
        onEscapeStep: () => steps++,
    });
    const event = { key: 'Escape', bubbles: true, preventDefault() {}, stopPropagation() {} };
    keydown({ ...event, isTrusted: false, preventDefault: assert.fail, stopPropagation: assert.fail });
    assert.equal(steps, 0);
    keydown(event);
    assert.equal(steps, 1);
});

test('early swipe invalidates only its integer mesId, falling back to the tail without an ID', async t => {
    const { ctx, sync, emit, saves } = host(t, [floor('first'), floor('middle'), floor('last')]);
    await sync.mount();
    const before = saves.at(-1).cache;
    // The first event arrives while both raw text and swipe_id still match the cache.
    await emit('MESSAGE_SWIPED', 1);
    const early = saves.at(-1).cache;
    assert.notEqual(early.get(1), before.get(1));
    for (const i of [0, 2]) assert.equal(early.get(i), before.get(i));
    ctx.chat[1] = floor('replacement', 'A', 1);
    await emit('MESSAGE_SWIPED', 1);
    assert.deepEqual(sync.getMessages('A').map(m => [m.mesId, m.text, m.swipeId]),
        [[0, 'first', 0], [1, 'replacement', 1], [2, 'last', 0]]);
    const updated = saves.at(-1).cache;
    await emit('MESSAGE_SWIPED');
    const fallback = saves.at(-1).cache;
    assert.equal(fallback.get(1), updated.get(1));
    assert.notEqual(fallback.get(2), updated.get(2));
});

test('range deletion and repeated truncation preserve surviving read flags and prune cache', async t => {
    const { ctx, sync, emit, saves } = host(t, [
        floor('keep'), floor('tool1'), floor('tool2'), floor('shift'), floor('unread', 'B'), floor('tail'),
    ]);
    await sync.mount();
    sync.markRead('A');
    ctx.chat.splice(1, 2);
    await emit('MESSAGE_DELETED', ctx.chat.length);
    assert.deepEqual(sync.getMessages('A').map(m => [m.text, m.mesId, m.unread]),
        [['keep', 0, false], ['shift', 1, false], ['tail', 3, false]]);
    assert.equal(sync.getMessages('B')[0].unread, true);
    assert.deepEqual([...saves.at(-1).cache.keys()], [0, 1, 2, 3]);
    ctx.chat.pop();
    await emit('MESSAGE_DELETED', Number.MAX_SAFE_INTEGER);
    assert.deepEqual([...saves.at(-1).cache.keys()], [0, 1, 2]);
    assert.deepEqual(saves.at(-1).read, sync.getMessages('A').map(m => m.msgKey));
    await emit('MESSAGE_DELETED', 2);
    assert.equal(sync.getUnreadCount(), 0);
    assert.deepEqual([...saves.at(-1).cache.keys()], [0, 1]);
    await emit('MESSAGE_DELETED', -1);
    assert.equal(saves.at(-1).cache.size, 0);
    assert.deepEqual(saves.at(-1).read, []);
});

test('rapid CHAT_CHANGED ignores a late mailbox load even when returning to the same ID', async t => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let delayed = true;
    const { ctx, sync, emit, saves, notices } = host(t, [], id => {
        if (id === 'slow' && delayed) return pending;
    });
    await sync.mount();
    ctx.chatId = 'slow';
    ctx.chat = [floor('stale')];
    const stale = emit('CHAT_CHANGED');
    ctx.chatId = 'other';
    await emit('CHAT_CHANGED');
    delayed = false;
    ctx.chatId = 'slow';
    ctx.chat = [floor('current')];
    await emit('CHAT_CHANGED');
    sync.markRead('A');
    const counts = [saves.length, notices.length];
    release({ read: [], cache: [] });
    await stale;
    assert.deepEqual([saves.length, notices.length], counts);
    assert.deepEqual(sync.getMessages('A').map(m => [m.text, m.unread]), [['current', false]]);
});
