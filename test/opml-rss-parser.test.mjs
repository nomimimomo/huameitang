import test from 'node:test';
import assert from 'node:assert/strict';
import {
    OPML_MAX_BYTES, RSS_MAX_BYTES, decodeXmlBuffer, parseOpml, exportOpml,
    parseDurationSeconds, extractPlainSummary, parseRssEpisodes, resolveOpmlFeeds,
} from '../opml-rss-parser.mjs';

const encode = value => new TextEncoder().encode(value);
const unescape = value => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');

// Minimal DOM for the synthetic fixtures only. No HTML parser or network access.
class FixtureParser {
    parseFromString(xml, mime) {
        assert.equal(mime, 'text/xml');
        const doc = {
            children: [],
            getElementsByTagNameNS(ns, tag) {
                assert.equal(ns, 'http://www.mozilla.org/newlayout/xml/parsererror.xml');
                assert.equal(tag, 'parsererror');
                return xml === '<ns-error/>' ? [{}] : [];
            },
            querySelector(tag) {
                assert.equal(tag, 'parsererror');
                return xml === '<error/>' ? {} : null;
            },
        };
        const stack = [doc];
        for (const [token] of xml.trim().matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g)) {
            const parent = stack.at(-1);
            if (token.startsWith('<?')) continue;
            if (token.startsWith('</')) {
                assert.equal(stack.pop().name, token.slice(2, -1));
            } else if (token.startsWith('<![CDATA[')) {
                parent.textContent += token.slice(9, -3);
            } else if (token.startsWith('<')) {
                const name = token.match(/^<([^\s/>]+)/)[1];
                const attributes = Array.from(token.matchAll(/([\w:]+)="([^"]*)"/g),
                    ([, name, value]) => ({ name, value: unescape(value) }));
                const node = { name, attributes, children: [], textContent: '',
                    localName: name.split(':').at(-1), prefix: name.includes(':') ? name.split(':')[0] : null,
                    getAttribute: key => attributes.find(a => a.name === key)?.value ?? null };
                parent.children.push(node);
                if (!token.endsWith('/>')) stack.push(node);
            } else parent.textContent += unescape(token);
        }
        doc.documentElement = doc.children[0];
        return doc;
    }
}
const opts = { DOMParserCtor: FixtureParser };
const rss = items => '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" '
    + 'xmlns:media="http://search.yahoo.com/mrss/" xmlns:podcast="https://podcastindex.org/namespace/1.0">'
    + '<channel>' + items + '</channel></rss>';
const playable = '<item><enclosure url="https://a.test/demo.mp3"/></item>';

test('UTF-8, BOM, GB family, declaration only within 256 bytes', () => {
    for (const label of ['GBK', 'gb2312', 'Gb18030']) {
        const head = "<?xml version='1.0' encoding='" + label + "'?>";
        const bytes = Uint8Array.of(0, ...encode(head), 0xd6, 0xd0).subarray(1);
        assert.equal(decodeXmlBuffer(bytes), head + '中');
        assert.equal(decodeXmlBuffer(encode('\uFEFF' + head + '中').buffer), head + '中');
    }
    for (const value of ['中文', '<x encoding="gbk">中</x>', '<?xml encoding="latin1"?>中',
        '<?xml fakeencoding="GBK"?>中', '<?xml' + ' '.repeat(255) + 'encoding="gbk"?>中']) {
        assert.equal(decodeXmlBuffer(encode(value)), value);
    }
    assert.equal(decodeXmlBuffer('\uFEFF中文'), '中文');
});

test('exact byte limits accepted, one extra byte refused before DOM', () => {
    assert.equal(OPML_MAX_BYTES, 2097152);
    assert.equal(RSS_MAX_BYTES, 5242880);
    for (const [parse, xml, max] of [[parseOpml, '<opml/>', OPML_MAX_BYTES],
        [parseRssEpisodes, rss(''), RSS_MAX_BYTES]]) {
        const exact = xml.padEnd(max);
        assert.deepEqual(parse(encode(exact).buffer, opts), []);
        assert.throws(() => parse(new Uint8Array(max + 1)), RangeError);
        assert.throws(() => parse(exact.slice(0, -2) + '中'), RangeError);
    }
});

test('control stripping, DTD gate, both parser error signals', () => {
    for (const parse of [parseOpml, parseRssEpisodes]) {
        for (const xml of ['<!EN\x01TITY x "a">', '<!DOCTYPE rss\nSYSTEM "x">', '<!DOCTYPE rss PUBLIC "a" "b">']) {
            assert.throws(() => parse(xml), /Unsafe XML/);
        }
        for (const xml of ['<ns-error/>', '<error/>']) assert.throws(() => parse(xml, opts), /Invalid XML/);
    }
    assert.equal(parseOpml('<outline text="A\x0bB" url="https://a.test"/>', opts)[0].title, 'AB');
});

test('OPML nested categories, attribute case, protocol and duplicates', () => {
    const feeds = parseOpml('<opml><body><outline text="A"><outline TITLE="B" text="unused">'
        + '<outline XmlURL="HTTPS://A.TEST:443/x" HtmlUrl="http://a.test" text="One"/>'
        + '<outline url="https://a.test/x#dup"/><outline url="file:///bad"/></outline>'
        + '<outline URL="https://b.test" type="other"/></outline></body></opml>', opts);
    assert.deepEqual(feeds, [
        { title: 'One', xmlUrl: 'https://a.test/x', htmlUrl: 'http://a.test/', categories: ['A', 'B'] },
        { title: 'https://b.test/', xmlUrl: 'https://b.test/', htmlUrl: '', categories: ['A'] },
    ]);
});

test('OPML 2.0 export, escaping and round trip', () => {
    const title = '&<>"\'';
    const feeds = [{ title, categories: [title], htmlUrl: '', xmlUrl: 'https://a.test/?a=1&b=2' }];
    const xml = exportOpml(feeds, { title });
    assert.match(xml, /encoding="UTF-8"/);
    assert.match(xml, /<opml version="2.0">/);
    assert.ok(xml.includes('&amp;&lt;&gt;&quot;&apos;'));
    assert.match(exportOpml([]), /Huameitang Podcasts/);
    assert.deepEqual(parseOpml(xml, opts), feeds);
});

test('duration segments and invalid values', () => {
    for (const [raw, expected] of [['60', 60], ['1:90.5', 150.5], ['1:60:60', 7260], [0.25, 0.25]]) {
        assert.equal(parseDurationSeconds(raw), expected);
    }
    for (const raw of ['', 0, '00:00:00', null, '-1', '1::3', '1:2:3:4', '1e2', '1.2:4', 'NaN']) {
        assert.equal(parseDurationSeconds(raw), null);
    }
});

test('summary removes active content without invoking a DOM', () => {
    const html = '<script>bad()</script><STYLE>hidden</STYLE><noscript>skip</noscript>'
        + '<img src="https://a.test/" alt=">"><meta name="referrer"><iframe src="x"></iframe><link href="y">'
        + '<b>A&nbsp; B</b> &amp;amp; &#x4e2d; &#39; &amp;lt;';
    assert.equal(extractPlainSummary(html), "A B & 中 ' <");
    assert.equal(extractPlainSummary('abc<script>bad'), 'abc');
    assert.equal(extractPlainSummary('x'.repeat(400)).length, 320);
    assert.equal(extractPlainSummary('a😀b', { maxLength: 2 }), 'a');
});

test('RSS fields, live exclusion, audio criteria, source priority and limit', () => {
    const xml = rss('<podcast:liveItem>' + playable + '</podcast:liveItem><item><guid>g</guid>'
        + '<title>Demo</title><pubDate>today</pubDate><itunes:duration>1:02.5</itunes:duration>'
        + '<description><![CDATA[<p>Hi</p><script>bad</script>]]></description><link>https://a.test/p</link>'
        + '<media:content url="https://a.test/m.mp3"/><link rel="enclosure" href="https://a.test/l.mp3"/>'
        + '<enclosure url="https://a.test/low.mp3"/><enclosure medium="audio" url="https://a.test/mid"/>'
        + '<enclosure type="audio/mpeg" url="https://a.test/high"/></item>' + playable);
    assert.deepEqual(parseRssEpisodes(xml, { ...opts, limit: 1 }), [{
        id: 'g', title: 'Demo', pubDate: 'today', duration: 62.5,
        summary: 'Hi', audioUrl: 'https://a.test/high', link: 'https://a.test/p',
    }]);
    assert.equal(parseRssEpisodes(rss(playable.repeat(60)), opts).length, 50);
});

test('Atom and Media RSS groups prefer full default, reject unrelated files', () => {
    const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>e</id><updated>now</updated>'
        + '<link rel="alternate" href="https://a.test/p"/><link rel="enclosure" href="https://a.test/A.M4A?q=1"/>'
        + '<summary>&lt;b&gt;Atom&lt;/b&gt;</summary></entry></feed>';
    const [entry] = parseRssEpisodes(atom, opts);
    assert.equal(entry.audioUrl, 'https://a.test/A.M4A?q=1');
    assert.equal(entry.summary, 'Atom');
    assert.equal(entry.link, 'https://a.test/p');
    const bad = ['x.pdf', 'x.mp4', 'x.jpg', 'x.vtt', 'x?u=.mp3'].map(path =>
        '<item><enclosure url="https://a.test/' + path + '"/></item>').join('');
    const xml = rss(bad + '<item><enclosure url="file:///x.mp3"/><enclosure type="video/mp4" url="https://a.test/x.mp3"/>'
        + '<media:group><media:content isDefault="true" expression="sample" url="https://a.test/s.mp3"/>'
        + '<media:content url="https://a.test/b.mp3"/><media:content isDefault="true" medium="audio" url="https://a.test/d"/>'
        + '</media:group></item>');
    assert.deepEqual(parseRssEpisodes(xml, opts).map(e => e.audioUrl), ['https://a.test/d']);
});

test('ordered bounded direct, iTunes and bookmark fallback', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
    Object.defineProperty(globalThis, 'DOMParser', { value: FixtureParser, configurable: true });
    try {
        const feeds = ['ok', 'cors', 'http', 'xml', 'empty'].map(title => ({
            title, xmlUrl: 'https://a.test/' + title, htmlUrl: 'https://a.test/home',
        }));
        let active = 0, peak = 0;
        const searched = [];
        const cards = await resolveOpmlFeeds(feeds, {
            async fetchImpl(url) {
                peak = Math.max(peak, ++active);
                await new Promise(resolve => setTimeout(resolve, 5));
                active--;
                if (url.endsWith('cors')) throw new TypeError('CORS');
                if (url.endsWith('http')) return { status: 503, text: async () => rss(playable) };
                if (url.endsWith('xml')) return { ok: true, text: async () => '<html/>' };
                return { ok: true, arrayBuffer: async () => encode(rss(url.endsWith('ok') ? playable : '')).buffer };
            },
            async searchItunes(feed) {
                searched.push(feed.title);
                if (feed.title === 'http') throw new Error('offline');
                return { results: [{ feedUrl: 'https://A.TEST:443/cors', episodeUrl: 'https://a.test/i.mp3' }] };
            },
        });
        assert.equal(peak, 2);
        assert.deepEqual(searched.sort(), ['cors', 'empty', 'http', 'xml']);
        assert.deepEqual(cards.map(c => c.status), ['direct', 'itunes', 'external_only', 'external_only', 'external_only']);
        assert.equal(cards[1].episodes[0].audioUrl, 'https://a.test/i.mp3');
        assert.deepEqual(cards[2], { ...feeds[2], episodes: [], status: 'external_only' });
    } finally {
        if (previous) Object.defineProperty(globalThis, 'DOMParser', previous);
        else delete globalThis.DOMParser;
    }
});

test('abort leaves ordered bookmarks and prevents further calls', async () => {
    const controller = new AbortController();
    let calls = 0;
    const cards = await resolveOpmlFeeds([{ xmlUrl: 'https://a.test' }, { xmlUrl: 'https://b.test' }], {
        signal: controller.signal, concurrency: 1,
        fetchImpl: async () => { calls++; controller.abort(); throw new Error('abort'); },
        searchItunes: async () => { calls++; },
    });
    assert.equal(calls, 1);
    assert.deepEqual(cards.map(c => c.status), ['external_only', 'external_only']);
});
