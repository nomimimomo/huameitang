import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PODLOVE_CHAPTERS_NS, parseNptSeconds, parsePodloveChapters, parseJsonChapters,
    normalizeChapters, loadEpisodeChapters, findActiveChapterIndex,
    createChapterSeekController, buildChapterImageProps,
} from '../podcast-chapters.mjs';

const ns = 'http://podlove.org/simple-chapters';
const img = 'https://cdn.example.org/cover.jpg';
const jsonUrl = 'https://example.org/chapters.json';
const rssXml = '<item xmlns:foo="' + ns + '"><foo:chapters>'
    + '<foo:chapter start="01:03.5" title="RSS" href="javascript:void(0)" image="' + img + '"/>'
    + '<foo:chapter start="now"/><chapter start="0"/></foo:chapters></item>';

// Node has no DOMParser. Model just the namespace and attribute APIs for this fixture.
class FixtureParser {
    parseFromString(xml, mime) {
        assert.equal(mime, 'application/xml');
        const [, prefix, uri] = xml.match(/xmlns:(\w+)="([^"]+)"/);
        return {
            getElementsByTagNameNS(namespace, local) {
                if (namespace !== uri) return [];
                return [...xml.matchAll(/<([\w:]+)\s+([^>]+)\/>/g)]
                    .filter(([, name]) => name === prefix + ':' + local)
                    .map(([, , attrs]) => {
                        const fields = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)]
                            .map(([, key, value]) => [key, value]));
                        return { getAttribute: key => fields[key] ?? null };
                    });
            },
        };
    }
}

test('NPT elapsed seconds, fractional fields and long episodes', () => {
    for (const [raw, expected] of [
        ['0', 0], ['124.5', 124.5], ['25:00:00', 90000], ['01:02:03.5', 3723.5],
        ['02:03', 123], ['59:59.75', 3599.75], ['1:2:3', 3723],
    ]) assert.equal(parseNptSeconds(raw), expected, raw);
});

test('NPT rejects invalid fields, suffixes and non-decimal input', () => {
    for (const raw of ['now', '-3', '00:60:00', '60:01', '01:60', '01:00:60',
        '01:02:03Z', '10+08:00', '1e4', '3.', '', null, false, '9'.repeat(400)]) {
        assert.equal(parseNptSeconds(raw), null, String(raw));
    }
});

test('Podlove accepts arbitrary prefixes and parsed roots, ignoring foreign chapters', () => {
    assert.equal(PODLOVE_CHAPTERS_NS, ns);
    const parsed = new FixtureParser().parseFromString(rssXml, 'application/xml');
    for (const input of [rssXml, parsed, rssXml.replaceAll('foo', 'alt')]) {
        assert.deepEqual(parsePodloveChapters(input, { DOMParserCtor: FixtureParser }), [
            { startTime: 63.5, title: 'RSS', url: null, img, toc: true },
        ]);
    }
    assert.deepEqual(parsePodloveChapters({ getElementsByTagName: () => [{}],
        getElementsByTagNameNS: () => [{ getAttribute: () => '1' }] }), []);
});

const json = { version: '1.2.0', chapters: [
    { startTime: 15, title: ' Extra ', toc: false, endTime: 20, url: 'javascript:alert(1)', img },
    { startTime: 0, title: 'Intro', endTime: 0, img: 'data:text/html,x', url: 'http://example.org/a' },
    { startTime: -1 }, { startTime: '1' }, { startTime: null },
] };

test('JSON keeps hidden metadata, valid intervals and web links only', () => {
    assert.deepEqual(parseJsonChapters(JSON.stringify(json)), [
        { startTime: 0, title: 'Intro', toc: true, url: 'http://example.org/a', img: null },
        { startTime: 15, title: 'Extra', toc: false, endTime: 20, url: null, img },
    ]);
    for (const input of ['{', {}, { chapters: {} }, { chapters: [{ startTime: Infinity }] }]) {
        assert.deepEqual(parseJsonChapters(input), []);
    }
});

test('normalization preserves tied survivors and filters duration before building the directory', () => {
    const { all, toc } = normalizeChapters([
        { startTime: 3601.5 }, { startTime: 10, title: 'old' }, { startTime: 10, toc: false },
        { startTime: 10, title: 'new' }, { startTime: 10, title: ' ' }, { startTime: 1 },
        { startTime: 4000 }, { startTime: 5000 },
    ], { duration: 4000 });
    assert.deepEqual(all.map(row => row.title), ['00:01', '00:10', 'new', '01:00:01']);
    assert.deepEqual(toc, [all[0], all[2], all[3]]);
});

const options = { jsonUrl, rssXml, DOMParserCtor: FixtureParser };
test('JSON wins without mixing RSS or requesting cover art', async () => {
    const calls = [];
    const result = await loadEpisodeChapters({ ...options, fetchImpl: async (url, opts) => {
        calls.push([url, opts.credentials, opts.signal instanceof AbortSignal]);
        return { ok: true, json: async () => json };
    } });
    assert.deepEqual(calls, [[jsonUrl, 'omit', true]]);
    assert.equal(result.source, 'json');
    assert.deepEqual(result.all, parseJsonChapters(json));
    assert.deepEqual(result.toc, [result.all[0]]);
});

test('missing, blocked, non-success, malformed and empty JSON fall back to RSS alone', async () => {
    for (const overrides of [
        { jsonUrl: null }, { jsonUrl: 'javascript:void(0)' },
        { fetchImpl: async () => { throw new TypeError('CORS'); } },
        { fetchImpl: async () => ({ ok: false, status: 500, json: () => json }) },
        { fetchImpl: async () => ({ ok: true, json: () => JSON.parse('{') }) },
        { fetchImpl: async () => ({ ok: true, json: () => ({ chapters: [] }) }) },
    ]) {
        const result = await loadEpisodeChapters({ ...options, ...overrides });
        assert.equal(result.source, 'podlove');
        assert.deepEqual(result.all.map(row => row.title), ['RSS']);
    }
    assert.deepEqual(await loadEpisodeChapters(), { source: 'none', all: [], toc: [] });
});

test('timeout aborts stalled body and caller cancellation stops loading', async () => {
    let request;
    const fetchImpl = async (_, { signal }) => {
        request = signal;
        return { ok: true, json: () => new Promise(() => {}) };
    };
    const result = await loadEpisodeChapters({ ...options, fetchImpl, timeoutMs: 10 });
    assert.equal(request.aborted, true);
    assert.equal(result.source, 'podlove');
    const controller = new AbortController();
    const pending = loadEpisodeChapters({ ...options, fetchImpl, signal: controller.signal });
    controller.abort();
    assert.equal((await pending).source, 'none');
    assert.equal(request.aborted, true);
});

test('upper bound selects last tie, excluding the end and subsequent gap', () => {
    const chapters = [{ startTime: 1 }, { startTime: 2 }, { startTime: 2, endTime: 5 }, { startTime: 9 }];
    assert.deepEqual([0, 1, 2, 4.9, 5, 8, 9, 90].map(t => findActiveChapterIndex(chapters, t)),
        [-1, 0, 2, 2, -1, -1, 3, 3]);
    assert.equal(findActiveChapterIndex([], 10), -1);
});

const chapters = [0, 10, 20].map(startTime => ({ startTime }));
test('pending and seeking suppress stale updates, drift keeps selection until playback catches up', () => {
    const audio = Object.assign(new EventTarget(), { currentTime: 0 });
    const changes = [];
    const hints = [];
    const ctrl = createChapterSeekController({ audio, chapters,
        onActiveChange: i => changes.push(i), onDriftHint: hint => hints.push(hint) });
    ctrl.jumpTo(1);
    assert.equal(audio.currentTime, 10);
    audio.currentTime = 0;
    audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(ctrl.getActiveIndex(), 1);
    audio.seeking = true;
    audio.dispatchEvent(new Event('timeupdate'));
    audio.seeking = false;
    audio.currentTime = 7;
    audio.dispatchEvent(new Event('seeked'));
    audio.dispatchEvent(new Event('timeupdate'));
    assert.deepEqual(hints, [{ expected: 10, actual: 7 }]);
    assert.deepEqual(changes, [0, 1]);
    assert.equal(audio.currentTime, 7);
    audio.currentTime = 20;
    audio.seeking = true;
    audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(ctrl.getActiveIndex(), 1);
    audio.seeking = false;
    audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(ctrl.getActiveIndex(), 2);
    ctrl.setChapters([]);
    assert.equal(ctrl.getActiveIndex(), -1);
    ctrl.setChapters(chapters);
    ctrl.dispose();
    audio.currentTime = 0;
    audio.dispatchEvent(new Event('seeked'));
    audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(ctrl.getActiveIndex(), 2);
});

test('seek targets clamp to nearest playable boundary and exactly two seconds is tolerated', () => {
    const audio = Object.assign(new EventTarget(), { currentTime: 0,
        seekable: { length: 2, start: i => [2, 11][i], end: i => [6, 17][i] } });
    const hints = [];
    const ctrl = createChapterSeekController({ audio, chapters, onDriftHint: hint => hints.push(hint) });
    for (const [i, target] of [2, 11, 17].entries()) {
        ctrl.jumpTo(i);
        assert.equal(audio.currentTime, target);
        audio.currentTime -= 2;
        audio.dispatchEvent(new Event('seeked'));
    }
    assert.deepEqual(hints, []);
    ctrl.dispose();
});

test('image props require explicit reveal and suppress referrers', () => {
    assert.equal(buildChapterImageProps(img), null);
    assert.equal(buildChapterImageProps(img, { revealed: 1 }), null);
    assert.equal(buildChapterImageProps('javascript:alert(1)', { revealed: true }), null);
    assert.deepEqual(buildChapterImageProps(img, { revealed: true }),
        { src: img, referrerpolicy: 'no-referrer', loading: 'lazy' });
});
