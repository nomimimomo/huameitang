export const WRITE_VARIABLE_MACROS = Object.freeze([
    'setvar', 'addvar', 'incvar', 'decvar', 'deletevar', 'flushvar', 'setvarkey', 'setvarindex',
    'setglobalvar', 'addglobalvar', 'incglobalvar', 'decglobalvar', 'deleteglobalvar',
    'flushglobalvar', 'setglobalvarkey', 'setglobalvarindex',
]);
export const SIDE_EFFECT_MACROS = Object.freeze([...WRITE_VARIABLE_MACROS, 'banned', 'pick']);

export function sanitizeDepth(value) {
    if (typeof value === 'string' && value.trim()) value = Number(value);
    return Number.isInteger(value) ? value : null;
}

export function evaluateReadOnlyMacros(text, {
    localVars = {}, globalVars = {}, user = '', char = '', escapeValues = false,
} = {}) {
    const local = structuredClone(localVars);
    const global = structuredClone(globalVars);
    const intercepted = [];
    const source = String(text ?? '');
    const tokens = [];
    const open = new Map();
    // Pair blocks before rendering. Standalone commands must not swallow the rest of the template.
    const stack = [];
    for (const m of source.matchAll(/{{\s*(\/?)(\w+)?|}}/g)) {
        if (m[0] === '}}') {
            const token = stack.pop();
            if (token) token.end = m.index + 2;
            continue;
        }
        const name = (m[2] ?? '').toLowerCase();
        const token = { name, start: m.index, end: 0 };
        stack.push(token);
        tokens.push(token);
        if (!SIDE_EFFECT_MACROS.includes(name)) continue;
        if (m[1]) {
            const start = open.get(name)?.pop();
            if (start) start.close = token;
        } else {
            intercepted.push(name);
            if (!open.has(name)) open.set(name, []);
            open.get(name).push(token);
        }
    }
    let out = '', cursor = 0;
    for (const { name, start, end, close } of tokens) {
        if (start < cursor || !end) continue;
        out += source.slice(cursor, start);
        cursor = close?.end || end;
        if (SIDE_EFFECT_MACROS.includes(name)) continue;
        const raw = source.slice(start, end);
        const read = raw.match(/^{{\s*(getvar|getglobalvar)::([^{}]*)}}$/i);
        let value;
        if (read) {
            const table = name === 'getvar' ? local : global;
            const key = read[2].trim();
            value = table && Object.hasOwn(table, key) ? table[key] : '';
        } else if (/^{{\s*(user|char)\s*}}$/i.test(raw)) {
            value = name === 'user' ? user : char;
        } else {
            // Preserve unknown wrappers while still filtering nested commands.
            out += '{{';
            cursor = start + 2;
            continue;
        }
        value = String(value ?? '');
        out += escapeValues ? value.replace(/[.*+?^$()|[\]{}\\/]/g, '\\$&') : value;
    }
    return { text: out + source.slice(cursor), intercepted, hasSideEffects: intercepted.length > 0 };
}

export function parseFindRegex(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const slash = raw.startsWith('/') ? raw.lastIndexOf('/') : -1;
    if (slash === 0) return null;
    const pattern = slash < 0 ? raw : raw.slice(1, slash);
    const flags = slash < 0 ? 'g' : raw.slice(slash + 1);
    if (!pattern) return null;
    try {
        new RegExp(pattern, flags); // Syntax only. Never match against the message here.
        return { pattern, flags };
    } catch { return null; }
}

// Self-contained so only static code enters the Blob. Message data travels by postMessage.
function execute({ pattern, flags, input, replaceString, trimStrings }) {
    try {
        const regex = new RegExp(pattern, flags);
        let matched = false;
        const html = input.replace(regex, (...args) => {
            matched = true;
            const named = typeof args.at(-1) === 'object' ? args.pop() : null;
            args.pop();
            const offset = args.pop();
            const trim = value => {
                for (const part of trimStrings) if (part) value = value.replaceAll(part, '');
                return value;
            };
            return replaceString.replace(/{{match}}|\$(\$|&|0|\d{1,2}|<[^>]+>|'|\x60)/gi, (raw, key) => {
                if (!key || key === '&' || key === '0') return trim(args[0]);
                if (key === '$') return '$';
                if (key === "'") return input.slice(offset + args[0].length);
                if (key.charCodeAt(0) === 96) return input.slice(0, offset);
                if (key.startsWith('<')) return named ? trim(named[key.slice(1,-1)] ?? '') : raw;
                if (+key < args.length) return trim(args[+key] ?? '');
                if (key.length === 2 && +key[0] < args.length) return trim(args[+key[0]] ?? '') + key[1];
                return raw;
            });
        });
        return { ok: true, matched, html };
    } catch { return { ok: false, reason: 'INVALID_REGEX' }; }
}

export async function runRegexInWorker({
    pattern, flags = 'g', input, replaceString = '', trimStrings = [], timeoutMs = 200,
    WorkerCtor = globalThis.Worker, urlApi = globalThis.URL, BlobCtor = globalThis.Blob,
    allowSyncFallback = false,
} = {}) {
    const data = { pattern, flags, input, replaceString, trimStrings };
    if (!WorkerCtor) {
        if (allowSyncFallback === true && globalThis.process?.versions?.node && !globalThis.window) return execute(data);
        return { ok: false, reason: 'NO_WORKER' };
    }
    let worker, url, timer;
    try {
        const code = 'self.onmessage = e => self.postMessage((' + execute.toString() + ')(e.data));';
        url = urlApi.createObjectURL(new BlobCtor([code], { type: 'text/javascript' }));
        worker = new WorkerCtor(url);
        return await new Promise((resolve, reject) => {
            worker.onmessage = event => resolve(event.data);
            worker.onerror = event => reject(event.error ?? event);
            worker.onmessageerror = reject;
            timer = setTimeout(() => resolve({ ok: false, reason: 'TIMEOUT' }), timeoutMs);
            worker.postMessage(data);
        });
    } catch (error) {
        return { ok: false, reason: error?.name === 'SecurityError' ? 'CSP_BLOCKED' : 'WORKER_ERROR' };
    } finally {
        clearTimeout(timer);
        try { worker?.terminate(); }
        finally { if (url !== undefined) urlApi.revokeObjectURL(url); }
    }
}
