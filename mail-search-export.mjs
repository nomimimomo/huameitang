const normalize = value => value.normalize('NFKC').toLowerCase();
const words = query => [...new Set(normalize(query).split(/\s+/).filter(Boolean))];

// Project a completed read, never yield inside an IndexedDB transaction.
export function buildSearchIndex(records) {
    return records.map(row => {
        const sender = String(row.sender ?? '');
        const text = String(row.text ?? '');
        return {
            id: row.id ?? row.msgKey, chatKey: row.chatKey ?? row.chatId,
            mesId: row.mesId, ts: row.ts ?? row.updatedAt,
            sender, text, norm: normalize(sender + '\n' + text),
        };
    });
}

function waitForSlice(signal) {
    return new Promise((resolve, reject) => {
        const idle = typeof globalThis.requestIdleCallback === 'function';
        function ready() {
            signal?.removeEventListener('abort', abort);
            resolve();
        }
        function abort() {
            if (idle) globalThis.cancelIdleCallback?.(handle);
            else clearTimeout(handle);
            reject(signal.reason);
        }
        signal?.addEventListener('abort', abort, { once: true });
        const handle = idle ? globalThis.requestIdleCallback(ready, { timeout: 100 }) : setTimeout(ready, 0);
    });
}

export async function searchIndexChunked(index, query, { limit = 100, chunkSize = 250, signal } = {}) {
    signal?.throwIfAborted();
    const terms = words(query);
    const size = Math.min(250, Math.max(1, Math.floor(chunkSize) || 1));
    const hits = [];
    if (!terms.length || !(limit >= 1)) return hits;
    let i = 0;
    while (i < index.length) {
        await waitForSlice(signal);
        signal?.throwIfAborted();
        const end = Math.min(index.length, i + size);
        const deadline = performance.now() + 8;
        do {
            const row = index[i++];
            if (terms.every(term => row.norm.includes(term))) {
                hits.push(row);
                if (hits.length >= Math.floor(limit)) return hits;
            }
        } while (i < end && performance.now() < deadline);
    }
    return hits;
}

export function buildHighlightFragment(text, terms, doc = document) {
    const fragment = doc.createDocumentFragment();
    const needles = words(Array.isArray(terms) ? terms.join(' ') : terms);
    // Map normalized offsets back to whole original graphemes (e.g. ﬁ → fi).
    const offsets = [];
    const parts = Intl.Segmenter ? new Intl.Segmenter().segment(text) : text;
    let pos = 0;
    for (const part of parts) {
        const raw = part.segment ?? part;
        const span = [pos, pos + raw.length];
        for (let n = normalize(raw).length; n > 0; n--) offsets.push(span);
        pos += raw.length;
    }
    const normalized = normalize(text);
    const ranges = [];
    for (const needle of needles) {
        let at = normalized.indexOf(needle);
        while (at !== -1) {
            const start = offsets[at], end = offsets[at + needle.length - 1];
            if (start && end) ranges.push([start[0], end[1]]);
            at = normalized.indexOf(needle, at + 1);
        }
    }
    const merged = [];
    for (const range of ranges.sort((a,b) => a[0] - b[0])) {
        const last = merged.at(-1);
        if (last && range[0] < last[1]) last[1] = Math.max(last[1], range[1]);
        else merged.push(range);
    }
    let cursor = 0;
    for (const [start, end] of merged) {
        if (cursor < start) fragment.appendChild(doc.createTextNode(text.slice(cursor, start)));
        const mark = doc.createElement('mark');
        mark.className = 'hmt-hl';
        mark.appendChild(doc.createTextNode(text.slice(start, end)));
        fragment.appendChild(mark);
        cursor = end;
    }
    if (cursor < text.length) fragment.appendChild(doc.createTextNode(text.slice(cursor)));
    return fragment;
}

function floorNumber(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function jumpToHostFloor(mesId, { doc = globalThis.document, showMoreMessages } = {}) {
    const id = floorNumber(mesId);
    if (id === null) return { ok: false, reason: 'invalid-id' };
    try {
        const find = () => doc.querySelector('#chat .mes[mesid="' + id + '"]');
        let target = find();
        if (!target) {
            const first = floorNumber(doc.querySelector('#chat .mes[mesid]')?.getAttribute('mesid'));
            if (first !== null && id < first && typeof showMoreMessages === 'function') {
                await showMoreMessages(first - id);
                target = find();
            }
        }
        if (!target) return { ok: false, reason: 'not-found' };
        target.scrollIntoView({ block: 'center' });
        return { ok: true };
    } catch {
        return { ok: false, reason: 'host-error' };
    }
}

export function sortConversations(list, metaMap) {
    const meta = row => metaMap instanceof Map ? metaMap.get(row.chatKey) : metaMap?.[row.chatKey];
    return [...list].sort((a, b) => {
        const left = meta(a), right = meta(b);
        if (!!left?.pinned !== !!right?.pinned) return left?.pinned ? -1 : 1;
        if (left?.pinned) return (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0);
        return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
    });
}

const extension = ext => /^\.?txt$/i.test(ext) ? 'txt' : 'md';
const encoder = new TextEncoder();
function truncate(value, budget) {
    let result = '';
    for (const char of value) {
        budget -= encoder.encode(char).length;
        if (budget < 0) break;
        result += char;
    }
    return result.replace(/[.\s]+$/u, '');
}

export function sanitizeFilename(raw, ext, dateStr = '') {
    const suffix = '.' + extension(ext);
    const date = String(dateStr).replace(/[^0-9_-]/g, '').slice(0, 24);
    const tail = (date ? '-' + date : '') + suffix;
    let name = String(raw ?? '').normalize('NFKC')
        .replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_')
        .replace(/\.{2,}/g, '_').replace(/^[.\s]+|[.\s]+$/gu, '');
    if (name.toLowerCase().endsWith(suffix)) name = name.slice(0, -suffix.length);
    name = truncate(name, 100 - tail.length) || 'mail';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\.|$)/i.test(name))
        name = truncate('_' + name, 100 - tail.length);
    return name + tail;
}

export function formatCleanExport(messages, { title = '', format = 'md' } = {}) {
    const markdown = format === 'md';
    const sections = title ? [(markdown ? '# ' : '') + title] : [];
    for (const { sender, formattedTime, text } of messages) {
        const header = [sender, formattedTime].filter(Boolean).join(' ');
        sections.push((header ? (markdown ? '## ' : '') + header + (markdown ? '\n\n' : '\n') : '') + (text ?? ''));
    }
    return sections.join('\n\n');
}

export function triggerSafeDownload(content, filename, ext, { doc = document, revokeDelayMs = 40000 } = {}) {
    const link = doc.createElement('a');
    link.download = sanitizeFilename(filename, ext);
    const type = extension(ext) === 'txt' ? 'text/plain' : 'text/markdown';
    const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
    try {
        link.href = url;
        doc.body.appendChild(link);
        link.click();
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
        link.remove();
    }
}
