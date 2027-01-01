export const OPML_MAX_BYTES = 2 * 1024 * 1024;
export const RSS_MAX_BYTES = 5 * 1024 * 1024;

const controls = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

export function decodeXmlBuffer(input) {
    if (typeof input === 'string') return input.replace(/^\uFEFF/, '');
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
    if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected XML string or bytes');
    const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
    const head = String.fromCharCode(...bytes.subarray(0, 256));
    const legacy = !bom && /^\s*<\?xml(?=\s)[^?>]*\sencoding\s*=\s*(['"])(gbk|gb2312|gb18030)\1/i.test(head);
    return new TextDecoder(legacy ? 'gb18030' : 'utf-8').decode(bytes);
}

function parseXml(input, max, Parser = globalThis.DOMParser) {
    const size = typeof input === 'string'
        ? (input.length > max ? input.length : new TextEncoder().encode(input).length)
        : input.byteLength;
    if (size > max) throw new RangeError('XML exceeds ' + max + ' bytes');
    const xml = decodeXmlBuffer(input).replace(controls, '');
    if (/<!ENTITY|<!DOCTYPE[^>]+(?:SYSTEM|PUBLIC)/i.test(xml)) {
        throw new Error('Unsafe XML entity or external DOCTYPE');
    }
    const doc = new Parser().parseFromString(xml, 'text/xml');
    if (doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length
        || doc.querySelector('parsererror') || !doc.documentElement) throw new Error('Invalid XML');
    return doc.documentElement;
}

function webUrl(value) {
    try {
        const url = new URL(value);
        if (['https:', 'http:'].includes(url.protocol)) return url.href;
    } catch { /* Ignore missing or malformed URLs. */ }
    return '';
}

function feedKey(url) {
    return webUrl(url).split('#')[0];
}

export function parseOpml(input, { DOMParserCtor } = {}) {
    const root = parseXml(input, OPML_MAX_BYTES, DOMParserCtor);
    const seen = new Set();
    const feeds = [];
    function visit(node, categories) {
        if (node.localName === 'outline') {
            const attrs = Object.create(null);
            for (const attr of node.attributes) attrs[attr.name.toLowerCase()] = attr.value.trim();
            const xmlUrl = feedKey(attrs.xmlurl || attrs.url);
            const label = attrs.title || attrs.text;
            if (xmlUrl && !seen.has(xmlUrl)) {
                seen.add(xmlUrl);
                feeds.push({ title: label || xmlUrl, xmlUrl, htmlUrl: webUrl(attrs.htmlurl), categories });
            }
            if (label && node.children.length) categories = [...categories, label];
        }
        for (const child of node.children) visit(child, categories);
    }
    visit(root, []);
    return feeds;
}

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
function escapeXml(value) {
    return String(value).replace(controls, '').replace(/[&<>"']/g, char => escapes[char]);
}

export function exportOpml(feeds, { title = 'Huameitang Podcasts' } = {}) {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">',
        '  <head><title>' + escapeXml(title) + '</title></head>', '  <body>'];
    for (const feed of feeds) {
        const url = feedKey(feed.xmlUrl);
        if (!url) continue;
        const labels = Array.isArray(feed.categories) ? feed.categories : [];
        for (const label of labels) lines.push('    <outline text="' + escapeXml(label) + '">');
        const name = escapeXml(feed.title || url);
        const html = webUrl(feed.htmlUrl);
        lines.push('    <outline type="rss" text="' + name + '" title="' + name
            + '" xmlUrl="' + escapeXml(url) + '"' + (html ? ' htmlUrl="' + escapeXml(html) + '"' : '') + '/>');
        for (const _ of labels) lines.push('    </outline>');
    }
    return [...lines, '  </body>', '</opml>'].join('\n');
}

export function parseDurationSeconds(raw) {
    const value = String(raw ?? '').trim();
    if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(value)) return null;
    const seconds = value.split(':').reverse().reduce((sum, part, i) => sum + Number(part) * 60 ** i, 0);
    return seconds > 0 && Number.isFinite(seconds) ? seconds : null;
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

function unescapeEntity(match, key) {
    if (key[0] !== '#') return Object.hasOwn(entities, key) ? entities[key] : match;
    const code = Number(key.slice(1).replace(/^x/i, '0x'));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code) : '�';
}

// Text only. Never create an HTML document or load a resource from a summary.
export function extractPlainSummary(html, { maxLength = 320 } = {}) {
    let text = String(html ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
    for (const tag of ['script', 'style', 'noscript']) {
        text = text.replace(new RegExp('<' + tag + '\\b[\\s\\S]*?(?:<\\/' + tag + '\\s*>|$)', 'gi'), ' ');
    }
    text = text.replace(/<(?:img|iframe|link|meta)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, ' ')
        .replace(/<\/?[a-z!](?:[^<>"']|"[^"]*"|'[^']*')*>/gi, ' ')
        .replace(/&(?:amp;)*(#[xX][a-fA-F0-9]+|#\d+|[a-zA-Z]+);/g, unescapeEntity)
        .replace(controls, '').replace(/\s+/g, ' ').trim();
    const end = Math.max(0, Math.floor(maxLength));
    return text.slice(0, end).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
}

function audioRank(url, type = '', medium = '') {
    if (!url) return 0;
    const mime = type.toLowerCase().split(';')[0].trim();
    const path = new URL(url).pathname;
    if (/^(?:image|video|text)\/|^application\/(?:pdf|ttml\+xml)/.test(mime)
        || /^(?:video|image|document|text)$/i.test(medium)
        || /\.(?:mp4|m4v|webm|mkv|avi|mov|ogv|jpe?g|png|gif|avif|webp|svg|pdf|srt|vtt|ass|ttml)$/i.test(path)) return 0;
    if (/^audio\/.+/.test(mime)) return 3;
    if (medium.toLowerCase() === 'audio') return 2;
    return /\.(?:mp3|m4a|m4b|aac|wav|flac|ogg|oga|opus|weba|aiff|amr)$/i.test(path) ? 1 : 0;
}

function selectAudio(nodes) {
    const best = [];
    for (const node of nodes) {
        const attr = key => node.getAttribute(key) || '';
        let group;
        if (node.localName === 'enclosure') group = 0;
        else if (node.localName === 'link' && attr('rel') === 'enclosure') group = 1;
        else if (node.localName === 'content' && (node.prefix === 'media'
            || node.namespaceURI === 'http://search.yahoo.com/mrss/')) group = 2;
        else continue;
        const url = webUrl(attr(group === 1 ? 'href' : 'url'));
        const rank = audioRank(url, attr('type'), attr('medium'));
        if (!rank) continue;
        let score = rank;
        if (group === 2) {
            if (attr('expression').toLowerCase() !== 'sample') score += 8;
            if (attr('isDefault').toLowerCase() === 'true') score += 4;
        }
        if (!best[group] || score > best[group].score) best[group] = { url, score };
    }
    return best.find(Boolean)?.url;
}

function episodeNodes(root) {
    if (root.localName === 'feed') return [...root.children].filter(n => n.localName === 'entry');
    const channel = root.localName === 'rss' && [...root.children].find(n => n.localName === 'channel');
    if (!channel) throw new Error('Expected RSS channel or Atom feed');
    return [...channel.children].filter(n => n.localName === 'item');
}

export function parseRssEpisodes(input, { DOMParserCtor, limit = 50 } = {}) {
    const root = parseXml(input, RSS_MAX_BYTES, DOMParserCtor);
    const episodes = [];
    for (const item of episodeNodes(root)) {
        if (!(episodes.length < Math.floor(limit))) break;
        const children = [...item.children];
        const media = children.filter(n => n.localName === 'group').flatMap(n => [...n.children]);
        const audioUrl = selectAudio([...children, ...media]);
        if (!audioUrl) continue;
        const text = (...names) => {
            for (const name of names) {
                const found = children.find(n => n.localName === name && n.prefix !== 'media')?.textContent.trim();
                if (found) return found;
            }
            return '';
        };
        const alternate = children.find(n => n.localName === 'link'
            && (!n.getAttribute('rel') || n.getAttribute('rel') === 'alternate'));
        episodes.push({
            id: text('guid', 'id') || audioUrl,
            title: text('title') || audioUrl,
            audioUrl,
            duration: parseDurationSeconds(text('duration')),
            pubDate: text('pubDate', 'published', 'updated'),
            summary: extractPlainSummary(text('description', 'summary', 'encoded', 'content')),
            link: webUrl(alternate?.getAttribute('href') || alternate?.textContent),
        });
    }
    return episodes;
}

function matchedEpisodes(result, key) {
    const rows = Array.isArray(result) ? result : result?.results || [result];
    const episodes = [];
    for (const row of rows) {
        if (feedKey(row?.feedUrl) !== key) continue;
        for (const item of row.episodes || [row]) {
            if (item.feedUrl && feedKey(item.feedUrl) !== key) continue;
            const audioUrl = webUrl(item.episodeUrl || item.audioUrl);
            if (!audioUrl) continue;
            episodes.push({
                id: String(item.trackId || item.id || audioUrl),
                title: item.trackName || item.title || audioUrl,
                audioUrl,
                duration: parseDurationSeconds(item.duration ?? item.trackTimeMillis / 1000),
                pubDate: item.releaseDate || item.pubDate || '',
                summary: extractPlainSummary(item.description || item.summary),
                link: webUrl(item.trackViewUrl || item.link),
            });
            if (episodes.length === 50) return episodes;
        }
    }
    return episodes;
}

export async function resolveOpmlFeeds(feeds, {
    fetchImpl = globalThis.fetch, searchItunes, concurrency = 2, signal,
} = {}) {
    if (!Array.isArray(feeds)) return [];
    const results = feeds.map(feed => ({ ...feed, htmlUrl: webUrl(feed?.htmlUrl),
        xmlUrl: feedKey(feed?.xmlUrl), status: 'external_only', episodes: [] }));
    let next = 0;
    async function worker() {
        while (next < feeds.length && !signal?.aborted) {
            const index = next++;
            const card = results[index];
            if (!card.xmlUrl) continue;
            try {
                const response = await fetchImpl(card.xmlUrl, { signal, credentials: 'omit' });
                if (response.ok === false || (response.status != null && !(response.status >= 200 && response.status < 300))
                    || Number(response.headers?.get?.('content-length')) > RSS_MAX_BYTES) throw new Error('Unavailable feed');
                const data = response.arrayBuffer ? await response.arrayBuffer() : await response.text();
                if (signal?.aborted) return;
                const episodes = parseRssEpisodes(data);
                if (episodes.length) {
                    Object.assign(card, { status: 'direct', episodes });
                    continue;
                }
            } catch { /* Network, CORS, HTTP or invalid feed. */ }
            if (signal?.aborted) return;
            try {
                const episodes = matchedEpisodes(await searchItunes?.(feeds[index]), card.xmlUrl);
                if (!signal?.aborted && episodes.length) Object.assign(card, { status: 'itunes', episodes });
            } catch { /* Keep the external bookmark. */ }
        }
    }
    const count = Math.min(feeds.length, Math.max(1, Math.floor(concurrency) || 1));
    await Promise.all(Array.from({ length: count }, worker));
    return results;
}
