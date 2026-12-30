import test from 'node:test';
import assert from 'node:assert/strict';
import { createPodcastSearch } from '../podcast-search.mjs';

function makeResponse({ ok = true, status = 200, body = { results: [] }, jsonError = null } = {}) {
    return {
        ok,
        status,
        async json() {
            if (jsonError) throw jsonError;
            return body;
        },
    };
}

function makeAbortError() {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
}

function createSampleResults() {
    return [
        {
            wrapperType: 'podcastEpisode',
            trackId: 1001,
            collectionId: 500,
            trackName: 'Ep 1: Safe Audio',
            collectionName: 'Tech Talk',
            artistName: 'Alice',
            trackTimeMillis: 1800000,
            episodeUrl: 'https://cdn.example.com/ep1.mp3',
            trackViewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500?i=1001',
            collectionViewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500',
            feedUrl: 'https://feeds.example.com/tech-talk.rss',
        },
        {
            wrapperType: 'podcastEpisode',
            trackId: 1002,
            collectionId: 500,
            trackName: 'Ep 2: Insecure HTTP Audio',
            collectionName: 'Tech Talk',
            artistName: 'Alice',
            trackTimeMillis: 900000,
            episodeUrl: 'http://cdn.example.com/ep2.mp3',
            trackViewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500?i=1002',
            collectionViewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500',
            feedUrl: 'https://feeds.example.com/tech-talk.rss',
        },
        {
            wrapperType: 'podcastEpisode',
            trackId: 1003,
            collectionId: 600,
            trackName: 'Ep 3: Private Host Audio',
            collectionName: 'Night Radio',
            artistName: 'Bob',
            trackTimeMillis: 600000,
            episodeUrl: 'https://192.168.1.10/ep3.mp3',
            trackViewUrl: 'https://podcasts.apple.com/cn/podcast/night-radio/id600?i=1003',
            collectionViewUrl: 'https://podcasts.apple.com/cn/podcast/night-radio/id600',
        },
        {
            kind: 'podcast-episode',
            trackId: 1004,
            collectionId: 600,
            trackName: 'Ep 4: Preview Fallback',
            collectionName: 'Night Radio',
            artistName: 'Bob',
            previewUrl: 'https://audio.example.com/ep4-preview.m4a',
            trackViewUrl: 'https://user:pass@example.com/bad',
            collectionViewUrl: 'https://podcasts.apple.com/cn/podcast/night-radio/id600',
        },
        {
            wrapperType: 'podcastEpisode',
            trackId: 1005,
            collectionId: 700,
            trackName: 'Ep 5: Dropped All Unsafe',
            collectionName: 'Unsafe Show',
            artistName: 'Eve',
            episodeUrl: 'http://127.0.0.1/ep5.mp3',
            trackViewUrl: 'http://example.com/ep5',
            collectionViewUrl: 'http://example.com/show',
        },
        {
            wrapperType: 'podcastEpisode',
            trackId: 1006,
            collectionId: 700,
            trackName: '   ',
            collectionName: 'Unsafe Show',
            artistName: 'Eve',
            episodeUrl: 'https://cdn.example.com/ep6.mp3',
        },
    ];
}

test('search sends exact plain GET URL without callback, custom headers, or feedUrl fetches', async () => {
    const calls = [];
    const client = createPodcastSearch({
        country: 'CN',
        fetchFn: async (url, init) => {
            calls.push({ url, init });
            return makeResponse({ body: { results: createSampleResults() } });
        },
    });

    const res = await client.search('  科技 播客  ');
    assert.equal(res.ok, true);
    assert.equal(res.cached, false);
    assert.equal(calls.length, 1);

    const { url, init } = calls[0];
    assert.equal(
        url,
        `https://itunes.apple.com/search?media=podcast&entity=podcastEpisode&country=CN&limit=15&term=${encodeURIComponent('科技 播客')}`,
    );
    assert.equal(url.includes('callback='), false);
    assert.equal(url.includes('feedUrl'), false);
    assert.equal(url.includes('feeds.example.com'), false);
    assert.deepEqual(Object.keys(init), ['signal']);
    assert.equal(init.headers, undefined);
    assert.ok(init.signal instanceof AbortSignal);
});

test('search normalizes deduplicated shows and episodes and rejects unsafe URLs', async () => {
    const client = createPodcastSearch({
        fetchFn: async () => makeResponse({ body: { results: createSampleResults() } }),
    });

    const res = await client.search('tech');
    assert.equal(res.ok, true);
    assert.equal(res.cached, false);

    assert.deepEqual(res.shows, [
        {
            id: '500',
            title: 'Tech Talk',
            artist: 'Alice',
            viewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500',
            viewHost: 'podcasts.apple.com',
        },
        {
            id: '600',
            title: 'Night Radio',
            artist: 'Bob',
            viewUrl: 'https://podcasts.apple.com/cn/podcast/night-radio/id600',
            viewHost: 'podcasts.apple.com',
        },
        {
            id: '700',
            title: 'Unsafe Show',
            artist: 'Eve',
            viewUrl: null,
            viewHost: null,
        },
    ]);

    assert.equal(res.episodes.length, 4);
    assert.deepEqual(res.episodes[0], {
        id: '1001',
        showId: '500',
        title: 'Ep 1: Safe Audio',
        showTitle: 'Tech Talk',
        durationMs: 1800000,
        audioUrl: 'https://cdn.example.com/ep1.mp3',
        viewUrl: 'https://podcasts.apple.com/cn/podcast/tech-talk/id500?i=1001',
        viewHost: 'podcasts.apple.com',
    });
    assert.equal(res.episodes[1].audioUrl, null);
    assert.equal(res.episodes[1].viewUrl, 'https://podcasts.apple.com/cn/podcast/tech-talk/id500?i=1002');
    assert.equal(res.episodes[1].viewHost, 'podcasts.apple.com');
    assert.equal(res.episodes[2].audioUrl, null);
    assert.equal(res.episodes[2].viewUrl, 'https://podcasts.apple.com/cn/podcast/night-radio/id600?i=1003');
    assert.equal(res.episodes[3].id, '1004');
    assert.equal(res.episodes[3].audioUrl, 'https://audio.example.com/ep4-preview.m4a');
    assert.equal(res.episodes[3].durationMs, null);
    assert.equal(res.episodes[3].viewUrl, null);
    assert.equal(res.episodes[3].viewHost, null);
});

test('consecutive search aborts first request and marks it stale ABORTED', async () => {
    const signals = [];
    const resolvers = [];
    const client = createPodcastSearch({
        minIntervalMs: 0,
        fetchFn: (url, { signal }) => {
            signals.push(signal);
            return new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => reject(makeAbortError()), { once: true });
                resolvers.push({ resolve, url });
            });
        },
    });

    const p1 = client.search('first');
    const p2 = client.search('second');

    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);

    resolvers[1].resolve(makeResponse({
        body: {
            results: [{
                wrapperType: 'podcastEpisode',
                trackId: 2,
                collectionId: 20,
                trackName: 'Second Ep',
                collectionName: 'Second Show',
                episodeUrl: 'https://cdn.example.com/2.mp3',
            }],
        },
    }));

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, {
        ok: false,
        stale: true,
        shows: [],
        episodes: [],
        errorCode: 'ABORTED',
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.episodes[0].title, 'Second Ep');
});

test('superseded search is marked stale even if fetchFn ignores abort signal', async () => {
    const pending = [];
    const client = createPodcastSearch({
        minIntervalMs: 0,
        fetchFn: () => new Promise(resolve => {
            pending.push(resolve);
        }),
    });

    const p1 = client.search('slow');
    const p2 = client.search('fast');

    pending[1](makeResponse({
        body: {
            results: [{
                wrapperType: 'podcastEpisode',
                trackId: 10,
                trackName: 'Fast Ep',
                episodeUrl: 'https://cdn.example.com/fast.mp3',
            }],
        },
    }));
    const r2 = await p2;
    assert.equal(r2.ok, true);

    pending[0](makeResponse({
        body: {
            results: [{
                wrapperType: 'podcastEpisode',
                trackId: 9,
                trackName: 'Slow Ep',
                episodeUrl: 'https://cdn.example.com/slow.mp3',
            }],
        },
    }));
    const r1 = await p1;
    assert.deepEqual(r1, {
        ok: false,
        stale: true,
        shows: [],
        episodes: [],
        errorCode: 'ABORTED',
    });
});

test('cache hit avoids fetchFn, bypasses rate limit, respects TTL, and supports clearCache', async () => {
    let time = 1000;
    let calls = 0;
    const client = createPodcastSearch({
        now: () => time,
        maxPerMinute: 1,
        minIntervalMs: 500,
        cacheTtlMs: 10000,
        fetchFn: async () => {
            calls += 1;
            return makeResponse({
                body: {
                    results: [{
                        wrapperType: 'podcastEpisode',
                        trackId: calls,
                        collectionId: 42,
                        trackName: `Ep ${calls}`,
                        collectionName: 'Cached Show',
                        episodeUrl: 'https://cdn.example.com/cached.mp3',
                    }],
                },
            });
        },
    });

    const first = await client.search('My Show');
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.equal(calls, 1);

    // Mutating returned array must not corrupt cache.
    first.episodes[0].title = 'MUTATED';

    // Immediate repeat with different casing/whitespace hits cache even though cooldown & 1/min limit are exhausted.
    const second = await client.search('  my show  ');
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(second.episodes[0].title, 'Ep 1');
    assert.equal(calls, 1);

    // Different query is rate limited.
    const blocked = await client.search('other show');
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'RATE_LIMITED');
    assert.equal(calls, 1);

    // Cache hit expires at cacheTtlMs and clearCache forces refetch.
    time += 10000;
    const expired = await client.search('my show');
    assert.equal(expired.ok, false);
    assert.equal(expired.errorCode, 'RATE_LIMITED');

    time += 60000;
    const refetched = await client.search('my show');
    assert.equal(refetched.ok, true);
    assert.equal(refetched.cached, false);
    assert.equal(refetched.episodes[0].title, 'Ep 2');
    assert.equal(calls, 2);

    client.clearCache();
    time += 60000;
    const afterClear = await client.search('my show');
    assert.equal(afterClear.ok, true);
    assert.equal(afterClear.cached, false);
    assert.equal(calls, 3);
});

test('sliding window limits requests to 15/min and enforces 500ms cooldown', async () => {
    let time = 0;
    let calls = 0;
    const client = createPodcastSearch({
        now: () => time,
        fetchFn: async () => {
            calls += 1;
            return makeResponse({ body: { results: [] } });
        },
    });

    const first = await client.search('q0');
    assert.equal(first.ok, true);
    assert.equal(calls, 1);

    // 200ms later is within default 500ms minIntervalMs cooldown.
    time = 200;
    const cooled = await client.search('q-cool');
    assert.equal(cooled.ok, false);
    assert.equal(cooled.errorCode, 'RATE_LIMITED');
    assert.equal(cooled.retryAfterMs, 300);
    assert.equal(calls, 1);

    // Complete 15 total requests spaced by 500ms (t = 0, 500, ..., 7000).
    for (let i = 1; i < 15; i += 1) {
        time = i * 500;
        const res = await client.search(`q${i}`);
        assert.equal(res.ok, true, `request ${i}`);
    }
    assert.equal(calls, 15);

    // 16th request at t = 7500 must be blocked until t = 60000.
    time = 7500;
    const limited = await client.search('q15');
    assert.equal(limited.ok, false);
    assert.equal(limited.errorCode, 'RATE_LIMITED');
    assert.equal(limited.retryAfterMs, 52500);
    assert.equal(calls, 15);

    // Once first request falls out of 60s sliding window, request succeeds again.
    time = 60000;
    const allowed = await client.search('q16');
    assert.equal(allowed.ok, true);
    assert.equal(calls, 16);
});

test('429/403 and TypeError apply exponential backoff 2s->4s->8s->16s->30s and reset on 200', async () => {
    let time = 0;
    const responses = [
        () => makeResponse({ ok: false, status: 429 }),
        () => {
            throw new TypeError('Failed to fetch');
        },
        () => makeResponse({ ok: false, status: 403 }),
        () => makeResponse({ ok: false, status: 429 }),
        () => makeResponse({ ok: false, status: 429 }),
        () => makeResponse({ ok: false, status: 429 }),
        () => makeResponse({ ok: true, status: 200, body: { results: [] } }),
        () => makeResponse({ ok: false, status: 429 }),
    ];
    let idx = 0;

    const client = createPodcastSearch({
        now: () => time,
        maxPerMinute: 100,
        fetchFn: async () => responses[idx++](),
    });

    // 1st failure (429): 2000ms backoff.
    const r1 = await client.search('b1');
    assert.equal(r1.ok, false);
    assert.equal(r1.errorCode, 'RATE_LIMITED');
    assert.equal(r1.retryAfterMs, 2000);

    // Blocked during backoff without calling fetchFn.
    time += 1000;
    const rBlocked = await client.search('b-wait');
    assert.equal(rBlocked.ok, false);
    assert.equal(rBlocked.errorCode, 'RATE_LIMITED');
    assert.equal(rBlocked.retryAfterMs, 1000);
    assert.equal(idx, 1);

    // 2nd failure (TypeError): 4000ms backoff.
    time += 1000;
    const r2 = await client.search('b2');
    assert.equal(r2.ok, false);
    assert.equal(r2.errorCode, 'NETWORK_ERROR');

    time += 3999;
    const r2Wait = await client.search('b2-wait');
    assert.equal(r2Wait.errorCode, 'RATE_LIMITED');
    assert.equal(r2Wait.retryAfterMs, 1);

    // 3rd failure (403): 8000ms backoff.
    time += 1;
    const r3 = await client.search('b3');
    assert.equal(r3.errorCode, 'RATE_LIMITED');
    assert.equal(r3.retryAfterMs, 8000);

    // 4th failure (429): 16000ms backoff.
    time += 8000;
    const r4 = await client.search('b4');
    assert.equal(r4.errorCode, 'RATE_LIMITED');
    assert.equal(r4.retryAfterMs, 16000);

    // 5th failure (429): 30000ms backoff (cap).
    time += 16000;
    const r5 = await client.search('b5');
    assert.equal(r5.errorCode, 'RATE_LIMITED');
    assert.equal(r5.retryAfterMs, 30000);

    // 6th failure (429): stays capped at 30000ms.
    time += 30000;
    const r6 = await client.search('b6');
    assert.equal(r6.errorCode, 'RATE_LIMITED');
    assert.equal(r6.retryAfterMs, 30000);

    // Success resets backoff.
    time += 30000;
    const rOk = await client.search('b-ok');
    assert.equal(rOk.ok, true);

    // Next 429 restarts at 2000ms.
    time += 500;
    const rReset = await client.search('b-after-reset');
    assert.equal(rReset.errorCode, 'RATE_LIMITED');
    assert.equal(rReset.retryAfterMs, 2000);
});

test('lookupEpisodes validates ID, clamps limit, normalizes episodes, and caches result', async () => {
    const calls = [];
    const client = createPodcastSearch({
        country: 'US',
        minIntervalMs: 0,
        fetchFn: async (url, init) => {
            calls.push({ url, init });
            return makeResponse({
                body: {
                    results: [
                        {
                            wrapperType: 'collection',
                            collectionId: 123456,
                            collectionName: 'Show Header',
                        },
                        {
                            wrapperType: 'podcastEpisode',
                            trackId: 9001,
                            collectionId: 123456,
                            trackName: 'Episode One',
                            collectionName: 'Show Header',
                            trackTimeMillis: 1234000,
                            episodeUrl: 'https://cdn.example.com/9001.mp3',
                            trackViewUrl: 'https://podcasts.apple.com/us/podcast/show/id123456?i=9001',
                        },
                    ],
                },
            });
        },
    });

    for (const badId of ['', '   ', 'abc', '123abc', -1, 12.5, '1'.repeat(21), null, undefined, {}]) {
        const res = await client.lookupEpisodes(badId);
        assert.deepEqual(res, { ok: false, episodes: [], errorCode: 'INVALID_ID' });
    }
    assert.equal(calls.length, 0);

    const res = await client.lookupEpisodes(123456, { limit: 999 });
    assert.equal(res.ok, true);
    assert.equal(res.cached, false);
    assert.equal(
        calls[0].url,
        'https://itunes.apple.com/lookup?id=123456&entity=podcastEpisode&country=US&limit=50',
    );
    assert.deepEqual(Object.keys(calls[0].init), ['signal']);
    assert.deepEqual(res.episodes, [
        {
            id: '9001',
            showId: '123456',
            title: 'Episode One',
            showTitle: 'Show Header',
            durationMs: 1234000,
            audioUrl: 'https://cdn.example.com/9001.mp3',
            viewUrl: 'https://podcasts.apple.com/us/podcast/show/id123456?i=9001',
            viewHost: 'podcasts.apple.com',
        },
    ]);

    const cached = await client.lookupEpisodes('123456', { limit: 50 });
    assert.equal(cached.ok, true);
    assert.equal(cached.cached, true);
    assert.equal(calls.length, 1);

    const clampedLow = await client.lookupEpisodes('123456', { limit: 0 });
    assert.equal(clampedLow.ok, true);
    assert.equal(
        calls[1].url,
        'https://itunes.apple.com/lookup?id=123456&entity=podcastEpisode&country=US&limit=1',
    );
});

test('offline, HTTP 500, and malformed JSON return NETWORK_ERROR without throwing', async () => {
    let time = 0;
    let mode = 'offline';
    const client = createPodcastSearch({
        now: () => time,
        minIntervalMs: 0,
        fetchFn: async () => {
            if (mode === 'offline') throw new Error('Network offline');
            if (mode === 'http500') return makeResponse({ ok: false, status: 500 });
            return makeResponse({ jsonError: new SyntaxError('Unexpected token') });
        },
    });

    const offline = await client.search('offline test');
    assert.deepEqual(offline, { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' });

    mode = 'http500';
    const http500 = await client.search('server error');
    assert.deepEqual(http500, { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' });

    mode = 'badjson';
    const badJson = await client.search('bad json');
    assert.deepEqual(badJson, { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' });

    const badLookup = await client.lookupEpisodes('42');
    assert.deepEqual(badLookup, { ok: false, episodes: [], errorCode: 'NETWORK_ERROR' });
});

test('empty query returns EMPTY_QUERY without calling fetchFn', async () => {
    let calls = 0;
    const client = createPodcastSearch({
        fetchFn: async () => {
            calls += 1;
            return makeResponse();
        },
    });

    for (const q of ['', '   ', null, undefined, 123]) {
        const res = await client.search(q);
        assert.deepEqual(res, { ok: false, shows: [], episodes: [], errorCode: 'EMPTY_QUERY' });
    }
    assert.equal(calls, 0);
});

test('dispose aborts active search and lookup requests and blocks subsequent calls', async () => {
    const signals = [];
    const client = createPodcastSearch({
        minIntervalMs: 0,
        fetchFn: (_url, { signal }) => {
            signals.push(signal);
            return new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(makeAbortError()), { once: true });
            });
        },
    });

    const pSearch = client.search('active');
    const pLookup = client.lookupEpisodes('999');
    client.dispose();

    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, true);

    assert.deepEqual(await pSearch, {
        ok: false,
        stale: true,
        shows: [],
        episodes: [],
        errorCode: 'ABORTED',
    });
    assert.deepEqual(await pLookup, {
        ok: false,
        stale: true,
        episodes: [],
        errorCode: 'ABORTED',
    });

    assert.deepEqual(await client.search('after'), {
        ok: false,
        stale: true,
        shows: [],
        episodes: [],
        errorCode: 'ABORTED',
    });
    assert.deepEqual(await client.lookupEpisodes('999'), {
        ok: false,
        stale: true,
        episodes: [],
        errorCode: 'ABORTED',
    });
});
