const AWS_SIGNED_KEYS = ['x-amz-signature', 'x-amz-expires', 'x-amz-date', 'awsaccesskeyid', 'key-pair-id'];
const GCS_SIGNED_KEYS = ['x-goog-signature', 'x-goog-expires'];
const OSS_SIGNED_KEYS = ['ossaccesskeyid', 'x-oss-signature', 'x-oss-expires'];
const COS_SIGNED_KEYS = ['q-signature', 'q-key-time'];
const GENERIC_SIGNED_KEYS = ['expires', 'exp', 'token', 'jwt', 'sign', 'signature'];
const HLS_MEDIA_TYPE = 'application/vnd.apple.mpegurl';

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

    const isHls = /\.m3u8$/i.test(url.pathname);
    const { isSignedExpiring, signedReason } = detectSignedExpiringUrl(url);

    return {
        ok: true,
        href: url.href,
        hostname,
        isSignedExpiring,
        signedReason,
        isHls,
    };
}

export function probePlaybackSupport(urlInfo, audio) {
    if (!urlInfo?.ok) {
        return { playable: false, fallback: null, reason: urlInfo?.reason ?? 'INVALID_URL' };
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
