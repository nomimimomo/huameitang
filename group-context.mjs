const valid = value => typeof value === 'string' && value.trim() !== '';
const id = value => valid(value) || Number.isSafeInteger(value);
const ai = floor => floor && !floor.is_user && !floor.is_system;

export function resolveScopeKey(ctx) {
    const groupId = ctx?.groupId;
    if (groupId) {
        const chatId = ctx.chatId;
        if (!id(groupId) || String(groupId).includes(':') || !id(chatId)) return null;
        return `group:${groupId}:${chatId}`;
    }
    // ST uses null outside a group. Never turn malformed IDs (including 0) into DMs.
    if (groupId != null || ctx?.characterId == null) return null;
    const avatar = ctx.characters?.[ctx.characterId]?.avatar;
    return valid(avatar) ? 'char:' + avatar : null;
}

function currentGroup(ctx) {
    if (!ctx?.groupId || !id(ctx.groupId) || !Array.isArray(ctx.groups)) return null;
    const matches = ctx.groups.filter(g => id(g?.id) && String(g.id) === String(ctx.groupId));
    return matches.length === 1 ? matches[0] : null;
}

export function getActiveGroupAvatars(ctx) {
    const group = currentGroup(ctx);
    const members = group?.members ?? [];
    const disabled = group?.disabled_members ?? [];
    if (!Array.isArray(members) || !Array.isArray(disabled)) return [];
    return members.filter(a => valid(a) && !disabled.includes(a));
}

export function resolveFloorAvatar(floor, ctx) {
    if (!ai(floor)) return null;
    const members = currentGroup(ctx)?.members;
    if (!Array.isArray(members)) return null;
    const avatar = floor.original_avatar;
    if (avatar != null && avatar !== '') {
        return valid(avatar) && members.includes(avatar) ? avatar : null;
    }
    if (!valid(floor.name)) return null;
    // A disabled namesake still counts when attributing a historical floor.
    const matches = (ctx.characters ?? []).filter(c =>
        valid(c?.avatar) && members.includes(c.avatar) && c.name === floor.name);
    if (matches.length > 1) return { ambiguous: true };
    return matches[0]?.avatar ?? null;
}

// One immutable snapshot per scope. byAvatar holds opaque, avatar-keyed slots.
function remap(state, map) {
    const next = { ...state };
    for (const field of ['listeningAvatar', 'lastPickedAvatar', 'lockedAvatar']) {
        if (state[field] != null) next[field] = map(state[field]);
    }
    if (state.locked && !next.listeningAvatar) next.locked = false;
    if (state.byAvatar) {
        next.byAvatar = Object.fromEntries(Object.entries(state.byAvatar)
            .map(([a, data]) => [map(a), data]).filter(([a]) => a != null));
    }
    return next;
}

export function reconcileRenamedAvatar(state, oldAvatar, newAvatar) {
    if (!valid(oldAvatar) || !valid(newAvatar) || oldAvatar === newAvatar) return state;
    // Never merge two existing slots or transfer a lock across a collision.
    const collision = Object.hasOwn(state.byAvatar ?? {}, newAvatar);
    return remap(state, a => a === oldAvatar ? (collision ? null : newAvatar) : a);
}

export function pruneRemovedMembers(state, activeAvatars) {
    const active = new Set(activeAvatars);
    return remap(state, a => active.has(a) ? a : null);
}

const normalize = s => valid(s) ? s.trim().normalize('NFKC').toLowerCase() : '';

// Only "private" may enter the user's DM slot. parseMessages exposes from as sender.
export function classifyGroupMessage(msg, floor, ctx) {
    if (!msg || !ai(floor) || msg.direction === 'outgoing' || !ctx?.groupId || !resolveScopeKey(ctx)) return null;
    const avatar = resolveFloorAvatar(floor, ctx);
    if (!valid(avatar) || !getActiveGroupAvatars(ctx).includes(avatar)) return null;
    const from = msg.from ?? msg.sender;
    if (!valid(from) || (msg.sender != null && msg.sender !== from)) return null;
    const mine = new Set([ctx.name1, ctx.userPersonaName, '你', '我', 'user', '{{user}}']
        .map(normalize).filter(Boolean));
    if (mine.has(normalize(from))) return null;
    const targets = msg.targets ?? [];
    if (!Array.isArray(targets)) return null;
    const recipients = [...targets];
    for (const field of ['to', 'receiver']) {
        if (Object.hasOwn(msg, field)) recipients.push(msg[field]);
    }
    if (!recipients.every(valid)) return null;
    // A user alias shared with a member cannot identify the intended recipient.
    const members = currentGroup(ctx).members;
    const toMe = name => mine.has(normalize(name)) &&
        !members.some(a => normalize(a) === normalize(name)) &&
        !(ctx.characters ?? []).some(c => members.includes(c?.avatar) && normalize(c?.name) === normalize(name));
    if (recipients.some(name => mine.has(normalize(name)) && !toMe(name))) return null;
    const memberships = msg.memberships ?? [];
    if (!Array.isArray(memberships)) return null;
    const lists = msg.members == null ? memberships : [...memberships, msg.members];
    if (lists.some(list => !Array.isArray(list) || !list.some(toMe))) return null;
    if (msg.group || msg.direction === 'group' || msg.isGroup) {
        if (from !== avatar && resolveFloorAvatar({ name: from }, ctx) !== avatar) return null;
        const mentions = normalize(msg.text).matchAll(/(?:^|\s)@([\p{L}\p{M}\p{N}_{}.-]+)/gu);
        const mentioned = recipients.some(toMe) || Array.from(mentions).some(m => toMe(m[1].replace(/\.+$/, '')));
        return { kind: mentioned ? 'mention' : 'group', avatar };
    }
    if (from !== floor.original_avatar || !recipients.length ||
        lists.some(list => list.some(name => name !== from && !toMe(name)))) return null;
    if (recipients.every(toMe)) return { kind: 'private', avatar };
    if (recipients.some(toMe)) return null;
    return { kind: 'peer', avatar };
}

// Inject the random draw for deterministic tests. Older speakers get more weight.
export function pickProactiveMember(chat, ctx, lastPickedAvatar, random = Math.random) {
    const pool = new Set(getActiveGroupAvatars(ctx));
    if (!pool.size) return null;
    const recent = new Map();
    for (let i = chat.length - 1; i >= 0 && recent.size < pool.size; i--) {
        const a = chat[i]?.original_avatar;
        if (ai(chat[i]) && pool.has(a) && !recent.has(a)) recent.set(a, recent.size + 1);
    }
    const cards = [];
    let total = 0;
    for (const avatar of pool) {
        const card = ctx.characters?.find(c => c?.avatar === avatar);
        if (!card) continue;
        total += (recent.get(avatar) ?? recent.size + 1) * (avatar === lastPickedAvatar ? 0.25 : 1);
        cards.push({ card, end: total });
    }
    if (!cards.length) return null;
    const draw = random() * total;
    return cards.find(c => draw < c.end)?.card ?? null;
}

export function createGroupListeningState() {
    let scope = null;
    let listeningAvatar = null;
    let locked = false;

    function sync(ctx, chat = ctx?.chat ?? []) {
        const key = ctx?.groupId ? resolveScopeKey(ctx) : null;
        const active = new Set(key ? getActiveGroupAvatars(ctx) : []);
        if (key !== scope || !active.has(listeningAvatar)) locked = false;
        scope = key;
        if (!locked) {
            listeningAvatar = chat.findLast(f => ai(f) && active.has(f.original_avatar))?.original_avatar ?? null;
        }
        return listeningAvatar;
    }

    return {
        get listeningAvatar() { return listeningAvatar; },
        get locked() { return locked; },
        sync,
        onGroupUpdated: sync,
        onRenamed(oldAvatar, newAvatar, ctx) {
            if (locked && ctx?.groupId && scope === resolveScopeKey(ctx) && listeningAvatar === oldAvatar &&
                valid(newAvatar) && getActiveGroupAvatars(ctx).includes(newAvatar)) {
                listeningAvatar = newAvatar;
            }
            return sync(ctx);
        },
        lock(avatar, ctx) {
            sync(ctx);
            if (!scope || !getActiveGroupAvatars(ctx).includes(avatar)) return false;
            listeningAvatar = avatar;
            locked = true;
            return true;
        },
        unlock(ctx) {
            locked = false;
            return sync(ctx);
        },
        onMemberDrafted() { return listeningAvatar; },
    };
}
