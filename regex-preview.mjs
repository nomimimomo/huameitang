export function listRegex(ctx, engine = {}) {
    const types = engine.SCRIPT_TYPES ?? engine.regex_script_types;
    const preset = engine.getPresetRegexScripts?.() ??
        (types?.PRESET != null ? engine.getScriptsByType?.(types.PRESET) : []);
    const groups = {
        global: (ctx.extensionSettings ?? ctx.extension_settings)?.regex,
        preset,
        character: ctx.groupId==null && ctx.characters?.[ctx.characterId]?.data?.extensions?.regex_scripts,
    };
    return Object.entries(groups).flatMap(([scope, scripts]) =>
        Array.isArray(scripts) ? scripts.map(script => ({ scope, script: { ...script } })) : []);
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
