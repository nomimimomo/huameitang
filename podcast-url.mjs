const AWS_SIGNED_KEYS = ['x-amz-signature', 'x-amz-expires', 'x-amz-date', 'awsaccesskeyid', 'key-pair-id'];
const GCS_SIGNED_KEYS = ['x-goog-signature', 'x-goog-expires'];
const OSS_SIGNED_KEYS = ['ossaccesskeyid', 'x-oss-signature', 'x-oss-expires'];
const COS_SIGNED_KEYS = ['q-signature', 'q-key-time'];
const GENERIC_SIGNED_KEYS = ['expires', 'exp', 'token', 'jwt', 'sign', 'signature'];
const HLS_MEDIA_TYPE = 'application/vnd.apple.mpegurl';
const DIRECT_AUDIO_EXT_RE = /\.(?:mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|webm)$/i;
const RSS_PATH_RE = /\.(?:rss|xml|atom)$/i;
const RSS_SEG_RE = /(?:^|\/)(?:rss|feed|atom)\/?$/i;
const WEBPAGE_EXT_RE = /\.(?:html?|xhtml|php|aspx?|jsp|shtml)$/i;

export function detectPlatformInfo(hostname) {
    if (typeof hostname !== 'string') return { platform: null, isShortLink: false };
    const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
    if (!host) return { platform: null, isShortLink: false };

    if (host === 'podcasts.apple.com') return { platform: 'apple', isShortLink: false };
    if (host === 'apple.co') return { platform: 'apple', isShortLink: true };
    if (host === 'xiaoyuzhoufm.com' || host.endsWith('.xiaoyuzhoufm.com')) {
        return { platform: 'xiaoyuzhou', isShortLink: false };
    }
    if (host === 'xyzfm.link') return { platform: 'xiaoyuzhou', isShortLink: true };
    if (host === 'ximalaya.com' || host.endsWith('.ximalaya.com')) {
        return { platform: 'ximalaya', isShortLink: false };
    }
    if (host === 'xima.tv') return { platform: 'ximalaya', isShortLink: true };
    if (host === 'open.spotify.com') return { platform: 'spotify', isShortLink: false };
    return { platform: null, isShortLink: false };
}

function isPlatformHost(hostname) {
    return detectPlatformInfo(hostname).platform !== null;
}

function classifySourceKind(url, hostname) {
    const pathname = url.pathname || '';
    if (DIRECT_AUDIO_EXT_RE.test(pathname)) return 'direct';
    if (/\.m3u8$/i.test(pathname)) return 'hls';
    if (isPlatformHost(hostname)) return 'platform';
    if (RSS_PATH_RE.test(pathname) || RSS_SEG_RE.test(pathname)) return 'rss';
    if (WEBPAGE_EXT_RE.test(pathname)) return 'webpage';
    return 'direct';
}

function parseUrlSafely(input) {
    if (input instanceof URL) return input;
    if (typeof input !== 'string') return null;
    const trimmed = input.trim();
    if (!trimmed) return null;
    try {
        return new URL(trimmed);
    } catch {
        return null;
    }
}

function parseIpv4(host) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return null;
    const octets = match.slice(1).map(Number);
    if (octets.some(o => o > 255)) return null;
    return octets;
}

function isPrivateIpv4(octets) {
    const [a, b] = octets;
    return (
        a === 0 ||
        a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254)
    );
}

function isBlockedIpv6(host) {
    const addr = host.startsWith('[') && host.endsWith(']')
        ? host.slice(1, -1)
        : host;
    if (!addr.includes(':')) return false;
    const clean = addr.toLowerCase();
    if (clean === '::' || clean === '::1') return true;
    if (/^(0+:){7}0+$/.test(clean) || /^(0+:){7}0*1$/.test(clean)) return true;
    if (clean.startsWith('::ffff:') || /^(0+:){5}ffff:/.test(clean)) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(clean)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(clean)) return true;
    return false;
}

function isPrivateOrBlockedHost(hostname) {
    if (hostname === 'localhost' || hostname.endsWith('.local')) return true;
    const ipv4 = parseIpv4(hostname);
    if (ipv4) return isPrivateIpv4(ipv4);
    if (isBlockedIpv6(hostname)) return true;
    return false;
}

export function detectSignedExpiringUrl(input) {
    const url = parseUrlSafely(input);
    if (!url) return { isSignedExpiring: false, signedReason: null };

    const keys = new Set();
    for (const key of url.searchParams.keys()) {
        keys.add(key.toLowerCase());
    }

    if (AWS_SIGNED_KEYS.some(k => keys.has(k))) {
        return { isSignedExpiring: true, signedReason: 'aws' };
    }
    if (GCS_SIGNED_KEYS.some(k => keys.has(k))) {
        return { isSignedExpiring: true, signedReason: 'gcs' };
    }
    if (keys.has('sig') && keys.has('se')) {
        return { isSignedExpiring: true, signedReason: 'azure' };
    }
    if (OSS_SIGNED_KEYS.some(k => keys.has(k))) {
        return { isSignedExpiring: true, signedReason: 'oss' };
    }
    if (COS_SIGNED_KEYS.some(k => keys.has(k))) {
        return { isSignedExpiring: true, signedReason: 'cos' };
    }
    if (GENERIC_SIGNED_KEYS.some(k => keys.has(k))) {
        return { isSignedExpiring: true, signedReason: 'generic' };
    }

    return { isSignedExpiring: false, signedReason: null };
}

export function validateAudioSourceUrl(raw) {
    if (typeof raw !== 'string') return { ok: false, reason: 'INVALID_URL' };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: false, reason: 'INVALID_URL' };

    let url;
    try {
        url = new URL(trimmed);
    } catch {
        return { ok: false, reason: 'INVALID_URL' };
    }

    if (url.protocol !== 'https:') return { ok: false, reason: 'HTTPS_ONLY' };
    if (url.username !== '' || url.password !== '') {
        return { ok: false, reason: 'CREDENTIALS_FORBIDDEN' };
    }

    const hostname = url.hostname.toLowerCase().replace(/\.+$/, '');
    if (!hostname) return { ok: false, reason: 'INVALID_URL' };
    if (isPrivateOrBlockedHost(hostname)) {
        return { ok: false, reason: 'PRIVATE_HOST_BLOCKED' };
    }

    const { platform, isShortLink } = detectPlatformInfo(hostname);
    const isHls = /\.m3u8$/i.test(url.pathname);
    const sourceKind = classifySourceKind(url, hostname);
    const { isSignedExpiring, signedReason } = detectSignedExpiringUrl(url);

    return {
        ok: true,
        href: url.href,
        hostname,
        isSignedExpiring,
        signedReason,
        isHls,
        sourceKind,
        platform,
        isShortLink,
    };
}

export function probePlaybackSupport(urlInfo, audio) {
    if (!urlInfo?.ok) {
        return { playable: false, fallback: null, reason: urlInfo?.reason ?? 'INVALID_URL' };
    }
    if (urlInfo.sourceKind === 'rss') {
        return { playable: false, fallback: 'external', reason: 'RSS_FEED' };
    }
    if (urlInfo.sourceKind === 'webpage') {
        return { playable: false, fallback: 'external', reason: 'WEBPAGE_LINK' };
    }
    if (urlInfo.sourceKind === 'platform') {
        return { playable: false, fallback: 'external', reason: 'PLATFORM_PAGE' };
    }
    if (urlInfo.isHls) {
        const support = typeof audio?.canPlayType === 'function'
            ? audio.canPlayType(HLS_MEDIA_TYPE)
            : '';
        if (!support) {
            return { playable: false, fallback: 'external', reason: 'HLS_UNSUPPORTED' };
        }
    }
    return { playable: true, fallback: null, reason: null };
}

export function buildSafeExternalLinkProps(raw) {
    const info = validateAudioSourceUrl(raw);
    if (!info.ok) return null;
    return {
        href: info.href,
        hostname: info.hostname,
        target: '_blank',
        rel: 'noopener noreferrer',
        referrerpolicy: 'no-referrer',
    };
}
