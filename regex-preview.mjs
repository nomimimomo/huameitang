import { evaluateReadOnlyMacros, parseFindRegex, runRegexInWorker, sanitizeDepth } from './regex-sandbox.mjs';

function presetAllowed(ctx, allowed) {
    if (allowed === undefined) return true; // Legacy hosts without preset permissions.
    const manager = ctx.getPresetManager?.();
    const api = manager?.apiId ?? ctx.apiId ?? ctx.mainApi;
    const name = manager?.getSelectedPresetName?.() ?? ctx.presetName;
    const names = Array.isArray(allowed) ? allowed : allowed?.[api];
    return typeof name === 'string' && Array.isArray(names) && names.includes(name);
}

export function listRegex(ctx, engine = {}) {
    const settings = ctx.extensionSettings ?? ctx.extension_settings ?? {};
    const character = ctx.groupId == null && ctx.characters?.[ctx.characterId];
    const allowed = settings.character_allowed_regex;
    const scoped = character && (allowed === undefined ||
        (Array.isArray(allowed) && typeof character.avatar === 'string' && allowed.includes(character.avatar)));
    const types = engine.SCRIPT_TYPES ?? engine.regex_script_types;
    const preset = engine.getPresetRegexScripts?.() ??
        (types?.PRESET != null ? engine.getScriptsByType?.(types.PRESET) : []);
    const groups = {
        global: settings.regex,
        character: scoped && character.data?.extensions?.regex_scripts,
        preset: preset?.length && presetAllowed(ctx, settings.preset_allowed_regex) && preset,
    };
    return Object.entries(groups).flatMap(([scope, scripts]) =>
        Array.isArray(scripts) ? scripts.map(script => ({ scope, script: {
            ...script, minDepth: sanitizeDepth(script.minDepth), maxDepth: sanitizeDepth(script.maxDepth),
        } })) : []);
}

export async function previewRegexSafe(ctx, script, mesId, options = {}) {
    const input = ctx.chat?.[mesId]?.mes;
    const result = { matched: false, html: '', reason: '', intercepted: [], timedOut: false, cspBlocked: false };
    if (typeof input !== 'string') return { ...result, reason: '没有可预览的消息' };
    const globals = (ctx.extensionSettings ?? ctx.extension_settings)?.variables;
    const vars = {
        localVars: (ctx.chatMetadata ?? ctx.chat_metadata)?.variables ?? {},
        globalVars: globals?.global ?? globals ?? {},
        user: ctx.name1 ?? ctx.user, char: ctx.name2 ?? ctx.char,
    };
    function expand(value, escapeValues = false) {
        const { text, intercepted } = evaluateReadOnlyMacros(value, { ...vars, escapeValues });
        for (const name of intercepted) if (!result.intercepted.includes(name)) result.intercepted.push(name);
        return text;
    }
    const mode = Number(script.substituteRegex);
    const find = mode === 1 || mode === 2 ? expand(script.findRegex, mode === 2) : script.findRegex;
    const replaceString = expand(script.replaceString);
    const trimStrings = (script.trimStrings ?? []).map(value => expand(value));
    const parsed = parseFindRegex(find);
    if (!parsed) return { ...result, reason: '正则表达式无效' };
    const response = await runRegexInWorker({ ...options, ...parsed, input, replaceString, trimStrings });
    if (!response.ok) return { ...result, reason: response.reason,
        timedOut: response.reason === 'TIMEOUT', cspBlocked: response.reason === 'CSP_BLOCKED' };
    if (!response.matched || response.html === input) return { ...result, reason: '未匹配或替换后无变化' };
    return { ...result, matched: true, html: response.html };
}

export function previewRegex(ctx, engine, script, mesId) {
    const raw = ctx.chat[mesId]?.mes;
    if (typeof raw !== 'string') return { matched: false, reason: '没有可预览的消息' };
    const html = engine.runRegexScript({ ...script, disabled: false }, raw);
    return typeof html === 'string' && html !== raw
        ? { matched: true, html }
        : { matched: false, reason: '未匹配或替换后无变化' };
}

// Assign attributes on a fresh iframe before mounting it.
export function sandboxAttributes(html, runScripts = false) {
    const allow = runScripts === true;
    const csp = "default-src 'none'; connect-src 'none'; img-src data: blob:; form-action 'none'; frame-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; script-src " +
        (allow ? "'unsafe-inline'" : "'none'");
    const resize = allow ? '<script>addEventListener("load",()=>parent.postMessage(document.documentElement.scrollHeight,"*"))</script>' : '';
    return {
        sandbox: allow ? 'allow-scripts' : '',
        referrerpolicy: 'no-referrer',
        srcdoc: '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' + resize + html,
    };
}

export function receiveHeight(frame, event) {
    if (!frame.contentWindow || event.source !== frame.contentWindow ||
        !Number.isFinite(event.data) || event.data <= 0) return;
    frame.style.height = Math.min(600, Math.ceil(event.data)) + 'px';
}
