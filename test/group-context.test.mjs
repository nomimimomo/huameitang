import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessages } from '../message-parser.mjs';
import {
    resolveScopeKey, getActiveGroupAvatars, resolveFloorAvatar, reconcileRenamedAvatar,
    pruneRemovedMembers, classifyGroupMessage, pickProactiveMember, createGroupListeningState,
} from '../group-context.mjs';

const a = 'a.png', b = 'b.png', c = 'c.png';
const floor = (original_avatar, flags) => ({ original_avatar, ...flags });
function host() {
    return {
        groupId: '7', chatId: 'one', name1: '小禾',
        groups: [{ id: 7, members: [a, b, c], disabled_members: [c] }],
        characters: [{ avatar: b, name: '乙' }, { avatar: a, name: '甲' }, { avatar: c, name: '丙' }],
        chat: [floor(a), floor(b), floor(c), floor(a, { is_system: true }), floor(a, { is_user: true })],
        get characterId() { assert.fail('read stale characterId'); },
        get name2() { assert.fail('read idle name2'); },
    };
}

test('scope isolates chats, idle hosts and zero IDs', () => {
    const ctx = host();
    assert.equal(resolveScopeKey(ctx), 'group:7:one');
    ctx.chatId = 0;
    assert.equal(resolveScopeKey(ctx), 'group:7:0');
    ctx.groupId = '0';
    assert.equal(resolveScopeKey(ctx), 'group:0:0');
    ctx.groupId = 0;
    assert.equal(resolveScopeKey(ctx), null);
    assert.deepEqual(getActiveGroupAvatars(ctx), []);
    const idle = { groupId: '7', chatId: 'two', characterId: 0, name2: '', characters: ctx.characters };
    assert.equal(resolveScopeKey(idle), 'group:7:two');
    assert.equal(resolveScopeKey({ ...idle, chatId: null }), null);
    assert.equal(resolveScopeKey({ ...idle, groupId: null }), 'char:b.png');
});

test('original avatar wins, missing avatar requires a unique member name including disabled cards', () => {
    const ctx = host();
    assert.equal(resolveFloorAvatar({ name: '甲' }, ctx), a);
    ctx.characters[2].name = '甲';
    assert.deepEqual(resolveFloorAvatar({ name: '甲' }, ctx), { ambiguous: true });
    assert.equal(resolveFloorAvatar(floor(b, { name: '甲' }), ctx), b);
    assert.equal(resolveFloorAvatar(floor('gone', { name: '甲' }), ctx), null);
    ctx.groups[0].members.pop();
    assert.equal(resolveFloorAvatar({ name: '甲' }, ctx), a);
    assert.equal(resolveFloorAvatar(floor(a, { is_user: true }), ctx), null);
});

test('parser entry routes mentions and exact avatar DMs without mutating floors', () => {
    const ctx = host();
    function route(mes) {
        const f = Object.freeze({ original_avatar: a, mes });
        const [item] = parseMessages(f, ctx);
        return item && classifyGroupMessage(item, f, ctx);
    }
    assert.deepEqual(route('[群聊|测试|甲] @小禾 来吗'), { kind: 'mention', avatar: a });
    assert.equal(route('[群聊|测试|甲] @小禾苗 来吗').kind, 'group');
    assert.deepEqual(route('<msg from="a.png" to="小禾">好</msg>'), { kind: 'private', avatar: a });
    assert.equal(route('<msg from="b.png" to="小禾">好</msg>'), null);
    assert.equal(route('[私聊|甲→小禾] 好'), null);
    assert.equal(route('[私聊|a.png→乙] 好'), undefined);
});

test('peer traffic, mixed targets, spoofing and implicit recipients never enter DMs', () => {
    const ctx = host();
    const msg = { from: a, to: '小禾' };
    assert.deepEqual(classifyGroupMessage({ from: a, to: b }, floor(a), ctx), { kind: 'peer', avatar: a });
    for (const bad of [{ from: a }, { ...msg, sender: b }, { ...msg, targets: [b] },
        { ...msg, members: [a, b] }, { ...msg, direction: 'outgoing' }]) {
        assert.equal(classifyGroupMessage(bad, floor(a), ctx), null);
    }
    for (const f of [floor(b), { name: '甲' }, floor(a, { is_system: true }), floor(a, { is_user: true })]) {
        assert.equal(classifyGroupMessage(msg, f, ctx), null);
    }
    assert.equal(classifyGroupMessage({ ...msg, from: c }, floor(c), ctx), null);
});

test('a user alias shared by a member is not a safe recipient', () => {
    const ctx = host();
    ctx.characters[0].name = ctx.name1;
    assert.equal(classifyGroupMessage({ from: a, to: ctx.name1 }, floor(a), ctx), null);
    assert.equal(classifyGroupMessage({ sender: a, group: true, text: '@小禾' }, floor(a), ctx).kind, 'group');
});

test('rename and prune preserve unrelated slots without mutating or merging', () => {
    const state = Object.freeze({ listeningAvatar: a, locked: true, lastPickedAvatar: b,
        byAvatar: Object.freeze({ [a]: 1, [b]: 2 }) });
    const next = reconcileRenamedAvatar(state, a, c);
    assert.equal(next.listeningAvatar, c);
    assert.deepEqual(next.byAvatar, { [c]: 1, [b]: 2 });
    assert.deepEqual(pruneRemovedMembers(next, [b]), {
        listeningAvatar: null, locked: false, lastPickedAvatar: b, byAvatar: { [b]: 2 },
    });
    assert.deepEqual(reconcileRenamedAvatar(state, a, b).byAvatar, { [b]: 2 });
});

test('weighted selection uses independent cards, recent speakers and last pick', () => {
    const ctx = host();
    assert.deepEqual(getActiveGroupAvatars(ctx), [a, b]);
    const pick = last => pickProactiveMember(ctx.chat, ctx, last, () => 0.5);
    assert.equal(pick(), ctx.characters[1]);
    assert.equal(pick(a), ctx.characters[0]);
    ctx.chat.push(floor(a));
    assert.equal(pick(), ctx.characters[0]);
    ctx.characters.shift();
    assert.equal(pick(), ctx.characters[0]);
    ctx.groups[0].disabled_members.push(a);
    assert.equal(pick(), null);
    ctx.groups[0].members = [];
    assert.equal(pick(), null);
});

test('following uses AI originals only, draft and updates preserve lock until disabled or removed', () => {
    const ctx = host(), state = createGroupListeningState();
    ctx.chat.push({ name: '甲' });
    assert.equal(state.sync(ctx), b);
    assert.equal(state.lock(a, ctx), true);
    assert.equal(state.onMemberDrafted(b), a);
    assert.equal(state.lock(c, ctx), false);
    assert.equal(state.onGroupUpdated(ctx), a);
    ctx.groups[0].disabled_members.push(a);
    assert.equal(state.onGroupUpdated(ctx), b);
    assert.equal(state.locked, false);
    state.lock(b, ctx);
    ctx.groups[0].members = [a];
    assert.equal(state.onGroupUpdated(ctx), null);
    assert.equal(state.locked, false);
});

test('lock follows explicit rename and clears on chat change or unlock', () => {
    const ctx = host(), state = createGroupListeningState();
    state.lock(a, ctx);
    ctx.groups[0].members[0] = 'new.png';
    assert.equal(state.onRenamed(a, 'new.png', ctx), 'new.png');
    assert.equal(state.locked, true);
    assert.equal(state.unlock(ctx), b);
    state.lock('new.png', ctx);
    ctx.chatId = 'two';
    ctx.chat = [];
    assert.equal(state.sync(ctx), null);
    assert.equal(state.locked, false);
});
