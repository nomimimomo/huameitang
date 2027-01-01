import {sensitive} from './server-backup.mjs';
import {stripStreamingThink} from './reasoning-guard.mjs';
// Pass a live context getter. Persist only the extension-owned per-chat state.
export function createMail(getContext, states = new Map()) {
    let chatEpoch = 0, pending;
    const current = () => {
        const ctx = getContext();
        return ctx.getCurrentChatId?.() ?? ctx.chatId;
    };
    function chatChanged() {
        ++chatEpoch;
        const old = pending;
        pending = undefined;
        old?.abort();
    }
    function state(id = current()) {
        if (!id) throw Error('请先打开聊天');
        if (!states.has(id)) states.set(id, {
            lastCountedMesId: -1, organicCountSinceLast: 0, draft: '',
        });
        return states.get(id);
    }
    async function request(id, options, draft) {
        const ctx = getContext();
        const service = ctx.ConnectionManagerRequestService;
        const { profileId, summary, phone = [], onReply } = options;
        if (pending) return 'busy';
        if (typeof onReply !== 'function') return 'unavailable';
        if (!profileId || !service?.sendRequest ||
            ctx.extensionSettings?.disabledExtensions?.includes('connection-manager')) {
            return 'unavailable';
        }
        const epoch = chatEpoch;
        const ac = pending = new AbortController();
        const stale = () => ac.signal.aborted || epoch !== chatEpoch || current() !== id;
        try {
            const clip = (s, n) => {
                const value=String(s ?? '');
                if(sensitive(value)) return '[已省略敏感内容]';
                return Array.from(value).slice(-n).join('');
            };
            if(draft && sensitive(draft)) return 'failed';
            const recent = ctx.chat.filter(m => !m.is_system && !m.isPhone && (ctx.groupId==null || (m.is_user || m.original_avatar===options.avatar) && !/<msg\b|shrimp_social|"sender"|\[微信/i.test(m.mes))).slice(-4)
                .map(m => (m.is_user ? '我' : '角色') + '：' + clip(m.mes, 90));
            const messages = [
                { role: 'system', content: '以角色身份只回复一条简短手机消息，禁止替用户发言。' + clip(summary, 160) },
                { role: 'user', content: [
                    ...recent, '手机记录', ...phone.slice(-4).map(s => clip(s, 45)),
                    draft === undefined ? '主动给我发消息' : '我发来：' + clip(draft, 300),
                ].join('\n') },
            ];
            if (stale()) return 'stale';
            const result = await service.sendRequest(profileId, messages, 180, {
                signal: ac.signal, includePreset: false,
            });
            if (stale()) return 'stale';
            const rawText = result?.content ?? result?.choices?.[0]?.message?.content ?? result?.choices?.[0]?.text;
            const text = typeof rawText === 'string' ? stripStreamingThink(rawText, { streaming: false }).text.trim() : '';
            if (!text) return 'failed';
            if (stale()) return 'stale';
            // Synchronous commit to the phone store, never to chat.
            onReply({ chatId: id, text, draft });
            if (stale()) return 'stale';
            if (draft !== undefined && state(id).draft === draft) state(id).draft = '';
            return 'sent';
        } catch {
            return stale() ? 'stale' : 'failed';
        } finally {
            if (pending === ac) pending = undefined;
        }
    }
    function send(options, draft = state().draft) {
        if (typeof draft !== 'string' || !draft.trim()) return 'empty';
        const id = current();
        state(id).draft = draft;
        if (Array.from(draft).length > 300) return 'too-long';
        return request(id, options, draft);
    }
    function rendered(mesId, type, options) {
        const id = current();
        const m = getContext().chat[mesId];
        if (!id || type !== 'normal' || !Number.isSafeInteger(mesId) ||
            !m || m.is_system || m.is_user || m.isPhone || options.isPhone) return 'ignored';
        const s = state(id);
        if (mesId <= s.lastCountedMesId) return 'ignored';
        s.lastCountedMesId = mesId;
        const { enabled, interval } = options;
        if (!enabled || !Number.isSafeInteger(interval) || interval < 1) return 'off';
        if (++s.organicCountSinceLast < interval) return 'counted';
        s.organicCountSinceLast = 0;
        return options.hasLetter ? 'skipped' : request(id, options);
    }
    return { state, chatChanged, send, rendered, get chatEpoch() { return chatEpoch; } };
}
