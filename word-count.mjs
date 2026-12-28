const KEY = 'hmt-dynamic-words';
const MACRO = 'hmt_target_words';
const skipTypes = new Set(['retry', 'quiet', 'impersonate', 'dryRun', 'automatic_trigger', 'continue']);

export function countInputWords(text) {
    let count = 0;
    const rest = String(text ?? '')
        .replace(/<[^>]+>|[\u200B-\u200D\uFEFF]/gu, '')
        .normalize('NFC')
        .replace(/[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F]/gu, '')
        .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ーｰ]/gu, () => {
            count++;
            return ' ';
        })
        .replace(/[^\p{L}\p{N}\s]/gu, '')
        .trim();
    return count + (rest ? rest.split(/\s+/u).length : 0);
}

function target(count, config, multiplier = config.multiplier ?? 1) {
    if (count == null || config.enabled === false) return '';
    const min = Number(config.minWords ?? 0);
    const floor = Number.isSafeInteger(min) && min > 0 ? min : 0;
    if (!count) return config.zeroInput === 'minWords' && floor ? String(floor) : '';
    const factor = Number(multiplier);
    if (!(factor > 0)) return '';
    const words = Math.round(count * factor);
    return Number.isSafeInteger(words) && words > 0 ? String(words) : '';
}

const isUser = message => message?.is_user && !message.is_system;

/**
 * Create once per extension instance. Registers immediately, dispose before replacing.
 * getConfig() => { enabled = true, multiplier = 1, minWords = 0, zeroInput = 'skip' | 'minWords' }.
 * {{hmt_target_words::N}} overrides the multiplier for this expansion only.
 */
export function createWordCountController(getContext, getConfig = () => ({})) {
    const ctx = getContext();
    let active;
    let baseline;
    let skip = false;
    let disposed = false;
    let unregister;

    function expand(multiplier) {
        return active ? target(active.count, active.config, multiplier) : '';
    }

    const modern = Boolean(ctx?.macros?.register && ctx?.powerUserSettings?.experimental_macro_engine !== false);
    const description = '本轮回复目标字数';
    if (modern) {
        const definition = ctx.macros.register(MACRO, {
            description,
            unnamedArgs: [{ name: 'multiplier', optional: true, type: 'integer', description: '可选正整数倍率' }],
            handler: ({ unnamedArgs = [] } = {}) => expand(unnamedArgs[0] ?? undefined),
        });
        if (definition !== null) unregister = () => ctx.macros.registry.unregisterMacro(MACRO);
    } else if (ctx?.registerMacro) {
        ctx.registerMacro(MACRO, () => expand(), description);
        unregister = () => ctx.unregisterMacro(MACRO);
    }

    function write(host, words = '') {
        // IN_CHAT, depth 0, no scanning. Never rely on the 1.13.4 filter.
        host.setExtensionPrompt?.(KEY, words ? '本轮回复的目标长度为 ' + words + ' 字。' : '', 1, 0, false);
    }

    // ST omits options from the interceptor and bypasses it entirely on dry runs.
    function onStart(type, options, dryRun) {
        skip = Boolean(dryRun || options?.automatic_trigger || skipTypes.has(type));
        active = undefined;
        if (skip) write(getContext());
    }
    const { eventSource, eventTypes } = ctx;
    const started = eventTypes?.GENERATION_STARTED;
    if (started) eventSource.on(started, onStart);
    const changed=eventTypes?.CHAT_CHANGED;
    function reset() {
        active=baseline=undefined;
        skip=false;
        write(getContext());
    }
    if(changed) eventSource.on(changed,reset);

    function onGenerateIntercept(chat, contextSize, abort, type) {
        if (disposed) return;
        const host = getContext();
        active = undefined;
        if (skip || skipTypes.has(type)) return write(host);
        const config = getConfig() ?? {};
        if (config.enabled === false || !Array.isArray(chat)) return write(host);

        let count;
        if (host.groupId != null && type !== 'regenerate' && type !== 'swipe') {
            // coreChat is cloned each generation. Edits and regenerated replies can
            // expose the same user turn again, so object identity is unreliable.
            const { groupId, chatId } = host;
            const tail = chat.at(-1);
            if (baseline?.groupId !== groupId || baseline.chatId !== chatId) baseline = undefined;
            if (isUser(tail) && (baseline?.length !== chat.length || baseline.date !== tail.send_date)) {
                baseline = { groupId, chatId, length: chat.length, date: tail.send_date, count: countInputWords(tail.mes) };
            }
            count = baseline?.count;
        } else {
            const user = chat.findLast(isUser);
            if (user) count = countInputWords(user.mes);
        }
        active = { count, config: { ...config } };
        write(host, expand());
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        active = baseline = undefined;
        if (started) eventSource.removeListener(started, onStart);
        if(changed) eventSource.removeListener(changed,reset);
        unregister?.();
        write(getContext());
    }

    return { onGenerateIntercept, dispose };
}
