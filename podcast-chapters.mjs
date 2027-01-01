export const PODLOVE_CHAPTERS_NS = 'http://podlove.org/simple-chapters';

export function parseNptSeconds(raw) {
    if (typeof raw !== 'string') return null;
    const value = raw.trim();
    const match = /^(?:(\d+):)?([0-5]?\d):([0-5]?\d(?:\.\d+)?)$/.exec(value);
    if (!match && !/^\d+(?:\.\d+)?$/.test(value)) return null;
    const seconds = match
        ? Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
        : Number(value);
    return Number.isFinite(seconds) ? seconds : null;
}

function sanitizeWebUrl(raw) {
    if (typeof raw !== 'string') return null;
    try {
        const url = new URL(raw);
        return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
}

function timestamp(seconds) {
    const hours = Math.floor(seconds / 3600);
    const parts = [Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
    if (hours) parts.unshift(hours);
    return parts.map(part => String(part).padStart(2, '0')).join(':');
}

export function normalizeChapters(rawList, { duration } = {}) {
    const limit = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    const visible = new Map();
    const hidden = new Map();
    const rows = [];
    for (const item of Array.isArray(rawList) ? rawList : []) {
        const startTime = item?.startTime;
        if (!Number.isFinite(startTime) || startTime < 0 || startTime >= limit) continue;
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        const toc = item.toc !== false;
        const group = toc ? visible : hidden;
        const previous = group.get(startTime);
        if (previous && !title) continue;
        const chapter = {
            startTime, title, toc,
            url: sanitizeWebUrl(item.url),
            img: sanitizeWebUrl(item.img),
        };
        if (Number.isFinite(item.endTime) && item.endTime > startTime) {
            chapter.endTime = item.endTime;
        }
        group.set(startTime, chapter);
        rows.push(chapter);
    }
    // Keep the original order of surviving entries at equal times.
    const all = rows.filter(row => (row.toc ? visible : hidden).get(row.startTime) === row)
        .sort((a, b) => a.startTime - b.startTime);
    for (const chapter of all) chapter.title ||= timestamp(chapter.startTime);
    return { all, toc: all.filter(row => row.toc) };
}

export function parsePodloveChapters(xmlInput, { DOMParserCtor = globalThis.DOMParser } = {}) {
    try {
        const root = typeof xmlInput === 'string'
            ? new DOMParserCtor().parseFromString(xmlInput, 'application/xml')
            : xmlInput;
        if (!root || root.getElementsByTagName?.('parsererror').length) return [];
        const nodes = root.getElementsByTagNameNS(PODLOVE_CHAPTERS_NS, 'chapter');
        return normalizeChapters(Array.from(nodes, node => ({
            startTime: parseNptSeconds(node.getAttribute('start')),
            title: node.getAttribute('title'),
            url: node.getAttribute('href'),
            img: node.getAttribute('image'),
        }))).all;
    } catch {
        return [];
    }
}

export function parseJsonChapters(jsonInput) {
    try {
        const data = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
        return normalizeChapters(data?.chapters).all;
    } catch {
        return [];
    }
}

async function fetchChapters(url, fetchImpl, timeoutMs, signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const cancelled = new Promise(resolve => {
        controller.signal.addEventListener('abort', () => resolve([]), { once: true });
    });
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
        // Bound both the request and body read, even for adapters that ignore abort.
        const read = async () => {
            const response = await fetchImpl(url, { signal: controller.signal, credentials: 'omit' });
            if (!response.ok) return [];
            return parseJsonChapters(await response.json());
        };
        return await Promise.race([read(), cancelled]);
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

export async function loadEpisodeChapters({
    jsonUrl, rssXml, fetchImpl = globalThis.fetch, DOMParserCtor = globalThis.DOMParser,
    timeoutMs = 4000, signal, duration,
} = {}) {
    const url = sanitizeWebUrl(jsonUrl);
    if (url && fetchImpl && !signal?.aborted) {
        const rows = await fetchChapters(url, fetchImpl, timeoutMs, signal);
        const result = normalizeChapters(rows, { duration });
        if (result.all.length) return { source: 'json', ...result };
    }
    if (signal?.aborted) return { source: 'none', all: [], toc: [] };
    const result = normalizeChapters(parsePodloveChapters(rssXml, { DOMParserCtor }), { duration });
    return { source: result.all.length ? 'podlove' : 'none', ...result };
}

export function findActiveChapterIndex(chapters, currentTime) {
    if (!Number.isFinite(currentTime)) return -1;
    let lo = 0;
    let hi = chapters.length;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (chapters[mid].startTime <= currentTime) lo = mid + 1;
        else hi = mid;
    }
    const index = lo - 1;
    const end = chapters[index]?.endTime;
    return Number.isFinite(end) && currentTime >= end ? -1 : index;
}

function clampToSeekable(target, ranges) {
    if (!ranges?.length) return target;
    let previous;
    for (let i = 0; i < ranges.length; i++) {
        const start = ranges.start(i);
        if (target < start) {
            return previous != null && target - previous <= start - target ? previous : start;
        }
        previous = ranges.end(i);
        if (target <= previous) return target;
    }
    return previous;
}

export function createChapterSeekController({
    audio, chapters = [], driftToleranceSec = 2, onActiveChange, onDriftHint,
} = {}) {
    let active = -1;
    let pending = null;
    let driftIndex = null;
    let disposed = false;

    function activate(index) {
        if (active === index) return;
        active = index;
        onActiveChange?.(index);
    }

    function update() {
        if (disposed || pending || audio?.seeking) return;
        const index = findActiveChapterIndex(chapters, audio?.currentTime);
        // Ignore repeated updates in the chapter where the inaccurate seek landed.
        if (index === driftIndex) return;
        driftIndex = null;
        activate(index);
    }

    function seeked() {
        if (audio.seeking) return;
        const request = pending;
        pending = null;
        driftIndex = null;
        const actual = audio.currentTime;
        if (request && Math.abs(actual - request.target) > driftToleranceSec) {
            driftIndex = findActiveChapterIndex(chapters, actual);
            onDriftHint?.({ expected: request.target, actual });
            return;
        }
        update();
    }

    audio?.addEventListener('timeupdate', update);
    audio?.addEventListener('seeked', seeked);
    update();
    return {
        setChapters(next) {
            if (disposed) return;
            chapters = Array.isArray(next) ? next : [];
            pending = driftIndex = null;
            update();
        },
        jumpTo(index) {
            if (disposed || !audio || !Number.isInteger(index) || !chapters[index]) return false;
            const target = clampToSeekable(chapters[index].startTime, audio.seekable);
            pending = { index, target };
            driftIndex = null;
            activate(index);
            try {
                audio.currentTime = target;
                return true;
            } catch {
                pending = null;
                update();
                return false;
            }
        },
        getActiveIndex: () => active,
        dispose() {
            disposed = true;
            pending = driftIndex = null;
            audio?.removeEventListener('timeupdate', update);
            audio?.removeEventListener('seeked', seeked);
        },
    };
}

export function buildChapterImageProps(imgUrl, { revealed = false } = {}) {
    if (revealed !== true) return null;
    const src = sanitizeWebUrl(imgUrl);
    return src ? { src, referrerpolicy: 'no-referrer', loading: 'lazy' } : null;
}
