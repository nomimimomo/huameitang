import test from 'node:test';
import assert from 'node:assert/strict';
import {
    detectPlatformInfo,
    detectSignedExpiringUrl,
    validateAudioSourceUrl,
    probePlaybackSupport,
    buildSafeExternalLinkProps,
} from '../podcast-url.mjs';

test('accepts valid HTTPS audio URLs and preserves query params', () => {
    const cases = [
        'https://cdn.example.com/podcasts/ep01.mp3?utm_source=rss&v=2',
        '  https://Media.Example.COM./shows/ep02.m4a?chapter=3  ',
        'https://audio.example.org/voice.opus?lang=zh',
    ];
    for (const raw of cases) {
        const res = validateAudioSourceUrl(raw);
        assert.equal(res.ok, true, raw);
        assert.equal(res.isHls, false, raw);
        assert.equal(res.isSignedExpiring, false, raw);
        assert.equal(res.signedReason, null, raw);
    }

    const mp3 = validateAudioSourceUrl(cases[0]);
    assert.equal(mp3.href, 'https://cdn.example.com/podcasts/ep01.mp3?utm_source=rss&v=2');
    assert.equal(mp3.hostname, 'cdn.example.com');

    const m4a = validateAudioSourceUrl(cases[1]);
    assert.equal(m4a.hostname, 'media.example.com');
    assert.equal(m4a.href, 'https://media.example.com./shows/ep02.m4a?chapter=3');
});

test('rejects non-HTTPS schemes, invalid inputs, and empty values', () => {
    for (const bad of [null, undefined, 42, {}, '', '   ', 'not a url', '/relative/a.mp3']) {
        assert.deepEqual(validateAudioSourceUrl(bad), { ok: false, reason: 'INVALID_URL' });
    }

    for (const bad of [
        'http://example.com/a.mp3',
        'javascript:alert(1)',
        'data:audio/mpeg;base64,AAAA',
        'file:///tmp/a.mp3',
        'blob:https://example.com/550e8400-e29b-41d4-a716-446655440000',
        'ftp://example.com/a.mp3',
    ]) {
        assert.deepEqual(validateAudioSourceUrl(bad), { ok: false, reason: 'HTTPS_ONLY' }, bad);
    }
});

test('rejects embedded user:pass credentials', () => {
    for (const raw of [
        'https://user:pass@example.com/a.mp3',
        'https://user@example.com/a.mp3',
        'https://:pass@example.com/a.mp3',
    ]) {
        assert.deepEqual(validateAudioSourceUrl(raw), { ok: false, reason: 'CREDENTIALS_FORBIDDEN' }, raw);
    }
});

test('blocks private, loopback, link-local, unspecified, and IPv4-mapped IPv6 hosts', () => {
    const blockedHosts = [
        'localhost',
        'localhost.',
        'LOCALHOST..',
        'printer.local',
        'printer.local.',
        '127.0.0.1',
        '0.0.0.0',
        '10.1.2.3',
        '172.16.0.1',
        '172.31.255.255',
        '192.168.1.1',
        '169.254.169.254',
        '[::1]',
        '[::]',
        '[fe80::1]',
        '[fc00::1]',
        '[fd12::1]',
        '[::ffff:127.0.0.1]',
        '[::ffff:7f00:1]',
        '[::ffff:192.168.1.1]',
    ];
    for (const host of blockedHosts) {
        const raw = `https://${host}/audio.mp3`;
        assert.deepEqual(validateAudioSourceUrl(raw), { ok: false, reason: 'PRIVATE_HOST_BLOCKED' }, host);
    }
});

test('allows public IPv4 addresses, public IPv6 addresses, and regular hostnames', () => {
    const allowedHosts = [
        '172.15.0.1',
        '172.32.0.1',
        '93.184.216.34',
        'cdn.podcast.example',
        'fe8::1',
        'fc0::1',
        '[2606:2800:220:1:248:1893:25c8:1946]',
    ];
    for (const host of allowedHosts) {
        if (host.includes(':') && !host.startsWith('[')) {
            const res = validateAudioSourceUrl(`https://[${host}]/ep.mp3`);
            assert.equal(res.ok, true, host);
        } else {
            const res = validateAudioSourceUrl(`https://${host}/ep.mp3`);
            assert.equal(res.ok, true, host);
        }
    }
});

test('detects signed/expiring URLs across cloud providers and preserves query params', () => {
    const cases = [
        ['https://s3.example.com/a.mp3?X-Amz-Signature=abc&X-Amz-Expires=300', true, 'aws'],
        ['https://s3.example.com/a.mp3?X-Amz-Date=20260101T000000Z', true, 'aws'],
        ['https://s3.example.com/a.mp3?AWSAccessKeyId=AKIA&Signature=abc', true, 'aws'],
        ['https://cf.example.com/a.mp3?Key-Pair-Id=K123', true, 'aws'],
        ['https://storage.example.com/a.mp3?X-Goog-Signature=abc', true, 'gcs'],
        ['https://storage.example.com/a.mp3?x-goog-expires=600', true, 'gcs'],
        ['https://blob.example.com/a.mp3?sig=abc&se=2026-12-31T00%3A00%3A00Z', true, 'azure'],
        ['https://blob.example.com/a.mp3?sig=abc', false, null],
        ['https://oss.example.com/a.mp3?OSSAccessKeyId=LTAI', true, 'oss'],
        ['https://oss.example.com/a.mp3?x-oss-signature=abc&x-oss-expires=60', true, 'oss'],
        ['https://cos.example.com/a.mp3?q-signature=abc', true, 'cos'],
        ['https://cos.example.com/a.mp3?q-key-time=1%3B2', true, 'cos'],
        ['https://cdn.example.com/a.mp3?exp=1893456000', true, 'generic'],
        ['https://cdn.example.com/a.mp3?token=xyz', true, 'generic'],
        ['https://cdn.example.com/a.mp3?expires=1893456000', true, 'generic'],
        ['https://cdn.example.com/a.mp3?jwt=aaa.bbb.ccc', true, 'generic'],
        ['https://cdn.example.com/a.mp3?sign=abc', true, 'generic'],
        ['https://cdn.example.com/a.mp3?signature=abc', true, 'generic'],
        ['https://cdn.example.com/a.mp3?episode=42', false, null],
    ];

    for (const [raw, expectedFlag, expectedReason] of cases) {
        const url = new URL(raw);
        const before = url.href;
        assert.deepEqual(detectSignedExpiringUrl(url), {
            isSignedExpiring: expectedFlag,
            signedReason: expectedReason,
        }, raw);
        assert.equal(url.href, before);

        const validated = validateAudioSourceUrl(raw);
        assert.equal(validated.ok, true, raw);
        assert.equal(validated.isSignedExpiring, expectedFlag, raw);
        assert.equal(validated.signedReason, expectedReason, raw);
        assert.equal(validated.href, before, raw);
    }

    assert.deepEqual(detectSignedExpiringUrl('invalid url'), {
        isSignedExpiring: false,
        signedReason: null,
    });
    assert.deepEqual(detectSignedExpiringUrl(null), {
        isSignedExpiring: false,
        signedReason: null,
    });
});

test('probes HLS and non-HLS playback support without touching crossOrigin', () => {
    const hlsInfo = validateAudioSourceUrl('https://stream.example.com/live/channel.M3U8?token=abc');
    assert.equal(hlsInfo.ok, true);
    assert.equal(hlsInfo.isHls, true);
    assert.equal(hlsInfo.isSignedExpiring, true);
    assert.equal(hlsInfo.signedReason, 'generic');

    const unsupportedAudio = {
        canPlayType(type) {
            assert.equal(type, 'application/vnd.apple.mpegurl');
            return '';
        },
    };
    assert.deepEqual(probePlaybackSupport(hlsInfo, unsupportedAudio), {
        playable: false,
        fallback: 'external',
        reason: 'HLS_UNSUPPORTED',
    });
    assert.equal('crossOrigin' in unsupportedAudio, false);

    assert.deepEqual(probePlaybackSupport(hlsInfo, { canPlayType: () => 'maybe' }), {
        playable: true,
        fallback: null,
        reason: null,
    });
    assert.deepEqual(probePlaybackSupport(hlsInfo, { canPlayType: () => 'probably' }), {
        playable: true,
        fallback: null,
        reason: null,
    });
    assert.deepEqual(probePlaybackSupport(hlsInfo, null), {
        playable: false,
        fallback: 'external',
        reason: 'HLS_UNSUPPORTED',
    });

    const mp3Info = validateAudioSourceUrl('https://cdn.example.com/ep.mp3?src=a.m3u8');
    assert.equal(mp3Info.isHls, false);
    assert.deepEqual(probePlaybackSupport(mp3Info, null), {
        playable: true,
        fallback: null,
        reason: null,
    });

    assert.deepEqual(probePlaybackSupport(null, null), {
        playable: false,
        fallback: null,
        reason: 'INVALID_URL',
    });
    assert.deepEqual(probePlaybackSupport({ ok: false, reason: 'HTTPS_ONLY' }, null), {
        playable: false,
        fallback: null,
        reason: 'HTTPS_ONLY',
    });
});

test('buildSafeExternalLinkProps returns safe attrs or null', () => {
    assert.deepEqual(buildSafeExternalLinkProps('https://Podcast.Example.com./ep1.mp3?a=1'), {
        href: 'https://podcast.example.com./ep1.mp3?a=1',
        hostname: 'podcast.example.com',
        target: '_blank',
        rel: 'noopener noreferrer',
        referrerpolicy: 'no-referrer',
    });

    assert.equal(buildSafeExternalLinkProps('http://example.com/ep1.mp3'), null);
    assert.equal(buildSafeExternalLinkProps('https://127.0.0.1/ep1.mp3'), null);
    assert.equal(buildSafeExternalLinkProps('https://user:pass@example.com/ep1.mp3'), null);
    assert.equal(buildSafeExternalLinkProps('not-a-url'), null);
});

test('R1 rejects RSS feeds, webpages, and platform pages while allowing extensionless direct streams', () => {
    const externalCases = [
        ['https://podcast.example.com/feed.rss', 'RSS_FEED'],
        ['https://podcast.example.com/feed.xml', 'RSS_FEED'],
        ['https://podcast.example.com/atom.xml', 'RSS_FEED'],
        ['https://podcast.example.com/rss', 'RSS_FEED'],
        ['https://podcast.example.com/feed/', 'RSS_FEED'],
        ['https://podcast.example.com/show.html', 'WEBPAGE_LINK'],
        ['https://podcast.example.com/page.htm', 'WEBPAGE_LINK'],
        ['https://podcasts.apple.com/us/podcast/demo/id12345', 'PLATFORM_PAGE'],
        ['https://www.xiaoyuzhoufm.com/episode/abc123', 'PLATFORM_PAGE'],
        ['https://www.ximalaya.com/sound/987654', 'PLATFORM_PAGE'],
    ];

    for (const [raw, reason] of externalCases) {
        const info = validateAudioSourceUrl(raw);
        assert.equal(info.ok, true, raw);
        assert.deepEqual(probePlaybackSupport(info, { canPlayType: () => 'probably' }), {
            playable: false,
            fallback: 'external',
            reason,
        }, raw);
    }

    const extensionless = validateAudioSourceUrl('https://cdn.example.com/audio/12345');
    assert.equal(extensionless.ok, true);
    assert.equal(extensionless.sourceKind, 'direct');
    assert.deepEqual(probePlaybackSupport(extensionless, null), {
        playable: true,
        fallback: null,
        reason: null,
    });
});

test('detects podcast platform and short-link metadata and classifies short links as platform pages', () => {
    const cases = [
        ['https://podcasts.apple.com/us/podcast/demo/id12345', 'apple', false, 'platform'],
        ['https://apple.co/3xyzAbC', 'apple', true, 'platform'],
        ['https://xiaoyuzhoufm.com/episode/abc123', 'xiaoyuzhou', false, 'platform'],
        ['https://www.xiaoyuzhoufm.com/episode/abc123', 'xiaoyuzhou', false, 'platform'],
        ['https://xyzfm.link/short123', 'xiaoyuzhou', true, 'platform'],
        ['https://ximalaya.com/sound/12345', 'ximalaya', false, 'platform'],
        ['https://m.ximalaya.com/sound/12345', 'ximalaya', false, 'platform'],
        ['https://xima.tv/short456', 'ximalaya', true, 'platform'],
        ['https://open.spotify.com/episode/7xyz', 'spotify', false, 'platform'],
        ['https://cdn.example.com/podcasts/ep01.mp3', null, false, 'direct'],
    ];

    for (const [raw, platform, isShortLink, sourceKind] of cases) {
        const info = validateAudioSourceUrl(raw);
        assert.equal(info.ok, true, raw);
        assert.equal(info.platform, platform, raw);
        assert.equal(info.isShortLink, isShortLink, raw);
        assert.equal(info.sourceKind, sourceKind, raw);
        assert.deepEqual(detectPlatformInfo(info.hostname), { platform, isShortLink }, raw);

        if (sourceKind === 'platform') {
            assert.deepEqual(probePlaybackSupport(info, { canPlayType: () => 'probably' }), {
                playable: false,
                fallback: 'external',
                reason: 'PLATFORM_PAGE',
            }, raw);
        }
    }

    assert.deepEqual(detectPlatformInfo('PODCASTS.APPLE.COM.'), { platform: 'apple', isShortLink: false });
    assert.deepEqual(detectPlatformInfo('notxiaoyuzhoufm.com'), { platform: null, isShortLink: false });
    assert.deepEqual(detectPlatformInfo('sub.apple.co'), { platform: null, isShortLink: false });
    assert.deepEqual(detectPlatformInfo(null), { platform: null, isShortLink: false });
});
