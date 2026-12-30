// JSON data only. Copy own data properties before reading any configuration.
const forbidden = new Set(['regex', 'pattern', 'script', '__proto__', 'constructor', 'prototype']);
function check(ok) {
    if (!ok) throw new TypeError('Invalid format pack');
}

function record(value, required, optional = []) {
    check(value !== null && typeof value === 'object' &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value)) && !Array.isArray(value));
    const copy = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
        check(required.includes(key) || optional.includes(key));
        const prop = Object.getOwnPropertyDescriptor(value, key);
        check(prop.enumerable && Object.hasOwn(prop, 'value'));
        copy[key] = prop.value;
    }
    for (const key of required) check(Object.hasOwn(copy, key));
    return copy;
}

function token(value, max = 64) {
    check(typeof value === 'string' && value.length > 0 && value.length <= max &&
        !value.includes('\0') && !forbidden.has(value.trim().toLowerCase()));
    return value;
}

function name(value) {
    token(value);
    check(value.trim() === value);
    for (const c of value) check(c.trim() && !'<>=/"\''.includes(c));
    return value;
}

function field(value, mode) {
    if (value === 'innerText') value = { source: value };
    const { source } = record(value, ['source'], ['name', 'index', 'key', 'value']);
    if (source === 'literal') {
        const f = record(value, ['source', 'value']);
        return { source, value: token(f.value, 256) };
    }
    if (mode === 'xml_tag' && source === 'innerText') {
        record(value, ['source']);
        return { source };
    }
    if (mode === 'xml_tag' && source === 'attr') {
        return { source, name: name(record(value, ['source', 'name']).name) };
    }
    if (mode === 'line_prefix' && source === 'column') {
        const { index } = record(value, ['source', 'index']);
        check(Number.isInteger(index) && index >= 0 && index < 131072);
        return { source, index };
    }
    check(mode === 'delimited_block' && source === 'kvKey');
    return { source, key: token(record(value, ['source', 'key']).key) };
}

const modes = new Map([
    ['xml_tag', ['tagName']],
    ['line_prefix', ['linePrefix', 'fieldSeparator']],
    ['delimited_block', ['openDelimiter', 'closeDelimiter', 'kvSeparator']],
]);

function rule(value) {
    const { mode } = record(value, ['mode', 'fields'], [...modes.values()].flat());
    const keys = modes.get(mode);
    check(keys);
    const r = record(value, ['mode', 'fields', ...keys]);
    const result = { mode, fields: Object.create(null) };
    for (const key of keys) {
        result[key] = key === 'tagName' ? name(r[key]) : token(r[key]);
        if (mode === 'line_prefix' || key === 'kvSeparator') {
            check(!r[key].includes('\n') && !r[key].includes('\r'));
        }
    }
    const fields = record(r.fields, ['body'], ['sender', 'recipient', 'timestamp']);
    for (const [key, spec] of Object.entries(fields)) result.fields[key] = field(spec, mode);
    return result;
}

function limit(pack, key, fallback, max) {
    if (!Object.hasOwn(pack, key)) return fallback;
    const n = pack[key];
    check(Number.isInteger(n) && n > 0 && n <= max);
    return n;
}

/** Returns a validated copy with defaults. Throws TypeError on invalid JSON data. */
export function validateFormatPack(input) {
    const p = record(input, ['schemaVersion', 'rules'], ['maxInputChars', 'maxMatchesPerMessage']);
    const a = p.rules;
    check(p.schemaVersion === 1 && Array.isArray(a) && Object.getPrototypeOf(a) === Array.prototype &&
        a.length >= 1 && a.length <= 20 && Reflect.ownKeys(a).length === a.length + 1);
    const rules = [];
    for (let i = 0; i < a.length; i++) {
        const prop = Object.getOwnPropertyDescriptor(a, i);
        check(prop?.enumerable && Object.hasOwn(prop, 'value'));
        rules.push(rule(prop.value));
    }
    return { schemaVersion: 1, rules,
        maxInputChars: limit(p, 'maxInputChars', 65536, 131072),
        maxMatchesPerMessage: limit(p, 'maxMatchesPerMessage', 100, 200) };
}

const space = c => c === ' ' || c === '\t' || c === '\r' || c === '\n';

// On malformed input return the first unconsumed character, never rescan a prefix.
function opening(s, i) {
    const attrs = new Map();
    while (i < s.length) {
        if (s[i] === '>') return { next: i + 1, attrs };
        if (!space(s[i])) break;
        while (space(s[i])) i++;
        if (s[i] === '>') continue;
        const start = i;
        while (i < s.length && !space(s[i]) && !'<>=/"\''.includes(s[i])) i++;
        const key = s.slice(start, i);
        if (!key || attrs.has(key)) break;
        while (space(s[i])) i++;
        if (s[i] !== '=') break;
        i++;
        while (space(s[i])) i++;
        const quote = s[i];
        if (quote !== '"' && quote !== "'") break;
        const from = ++i;
        // Bound lookahead even when thousands of broken attributes precede a quote.
        // Native literal search avoids a JS iteration per character on long values.
        while (i < s.length) {
            const chunk = s.slice(i, i + 512);
            const stop = chunk.indexOf(quote);
            const nested = chunk.indexOf('<');
            if (nested >= 0 && (stop < 0 || nested < stop)) return { next: i + nested };
            if (stop >= 0) {
                i += stop;
                break;
            }
            i += chunk.length;
        }
        if (s[i] !== quote) break;
        attrs.set(key, s.slice(from, i));
        i++;
    }
    return { next: i };
}

function pairs(body, sep) {
    const data = new Map();
    for (const line of body.split('\n')) {
        const at = line.indexOf(sep);
        if (at < 0) continue;
        const key = line.slice(0, at).trim();
        if (data.has(key)) return;
        data.set(key, line.slice(at + sep.length));
    }
    return data;
}

// Scan non-overlapping envelopes. A missing close ends this rule's scan.
function envelopes(s, r, emit) {
    const xml = r.mode === 'xml_tag';
    const open = xml ? '<' + r.tagName : r.openDelimiter;
    const close = xml ? '</' + r.tagName + '>' : r.closeDelimiter;
    let cursor = 0;
    while (cursor < s.length) {
        const start = s.indexOf(open, cursor);
        if (start < 0) break;
        cursor = start + open.length;
        let data;
        if (xml) {
            const header = opening(s, cursor);
            cursor = header.next;
            if (!header.attrs) continue;
            data = header.attrs;
        }
        const end = s.indexOf(close, cursor);
        if (end < 0) break;
        const body = s.slice(cursor, end);
        cursor = end + close.length;
        if (!xml) data = pairs(body, r.kvSeparator);
        if (data && emit(start, cursor, body, data)) return;
    }
}

function lines(s, r, emit) {
    let start = 0;
    for (const raw of s.split('\n')) {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (line.startsWith(r.linePrefix)) {
            const cols = line.slice(r.linePrefix.length).split(r.fieldSeparator);
            if (emit(start, start + line.length, '', cols)) return;
        }
        start += raw.length + 1;
    }
}

function read(spec, body, data) {
    if (!spec) return '';
    switch (spec.source) {
        case 'literal': return spec.value.trim();
        case 'innerText': return body.trim();
        case 'column': return data[spec.index]?.trim() ?? '';
        case 'attr': return data.get(spec.name)?.trim() ?? '';
        case 'kvKey': return data.get(spec.key)?.trim() ?? '';
    }
}

/**
 * Accept a pack (preserves limits) or a rule list (defaults).
 * Output strings are untrusted text for textContent. Offsets are UTF-16 [start,end).
 * Rules consume one shared budget in declaration order, then results follow mes order.
 */
export function parseWithCustomFormats(mes, rules) {
    const pack = validateFormatPack(Array.isArray(rules) ? { schemaVersion: 1, rules } : rules);
    const raw = typeof mes === 'string' ? mes : '';
    const s = raw.slice(0, pack.maxInputChars);
    const messages = [];
    let overflow = false;
    for (const r of pack.rules) {
        const f = r.fields;
        const scan = r.mode === 'line_prefix' ? lines : envelopes;
        scan(s, r, (rawStart, rawEnd, body, data) => {
            const text = read(f.body, body, data);
            if (!text) return false;
            if (messages.length >= pack.maxMatchesPerMessage) {
                overflow = true;
                return true;
            }
            const sender = read(f.sender, body, data);
            const recipient = read(f.recipient, body, data);
            const time = read(f.timestamp, body, data);
            messages.push({ sender, text, time, targets: recipient ? [recipient] : [],
                source: 'custom', rawStart, rawEnd });
            return false;
        });
        if (overflow) break;
    }
    messages.sort((a, b) => a.rawStart - b.rawStart);
    messages.forEach((m, i) => { m.occIndex = i; });
    return { messages, truncated: raw.length > s.length || overflow };
}
