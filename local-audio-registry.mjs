export const LOCAL_AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.oga', '.opus', '.webm'];
export const LOCAL_AUDIO_ACCEPT = '.mp3,.m4a,.wav,.aac,.flac,.ogg,.oga,.opus,.webm';
export const LEGACY_IOS_RISKY_EXTENSIONS = ['.ogg', '.oga', '.opus', '.flac'];

function extractExtension(name) {
    const trimmed = name.trim();
    const lastDot = trimmed.lastIndexOf('.');
    if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
    return trimmed.slice(lastDot).toLowerCase();
}

export function isSupportedLocalAudioFile(file) {
    if (!file || typeof file !== 'object' || typeof file.name !== 'string' || !file.name.trim()) {
        return false;
    }
    const ext = extractExtension(file.name);
    const hasAudioMime = typeof file.type === 'string' && file.type.trim().toLowerCase().startsWith('audio/');
    return hasAudioMime || LOCAL_AUDIO_EXTENSIONS.includes(ext);
}

export function createLocalAudioRegistry({ urlApi = globalThis.URL, win = globalThis } = {}) {
    const mintedBlobUrls = new Set();
    const entries = new Map();

    function safeRevokeObjectUrl(blobUrl) {
        if (typeof urlApi?.revokeObjectURL !== 'function') return;
        try {
            urlApi.revokeObjectURL(blobUrl);
        } catch {
            // Best-effort revocation; ignore host/mock errors.
        }
    }

    function revoke(id) {
        const entry = entries.get(id);
        if (!entry) return false;
        entries.delete(id);
        mintedBlobUrls.delete(entry.blobUrl);
        safeRevokeObjectUrl(entry.blobUrl);
        return true;
    }

    function revokeAll() {
        const urls = Array.from(mintedBlobUrls);
        entries.clear();
        mintedBlobUrls.clear();
        for (const blobUrl of urls) {
            safeRevokeObjectUrl(blobUrl);
        }
    }

    function registerFile(id, file) {
        const name = String(file?.name ?? '');
        if (typeof id !== 'string' || !id.trim()) {
            return { ok: false, reason: 'INVALID_ID', name };
        }
        if (!isSupportedLocalAudioFile(file)) {
            return { ok: false, reason: 'UNSUPPORTED_FILE', name };
        }
        if (entries.has(id)) {
            revoke(id);
        }

        let blobUrl;
        try {
            blobUrl = urlApi.createObjectURL(file);
        } catch {
            return { ok: false, reason: 'CREATE_FAILED', name };
        }
        if (typeof blobUrl !== 'string' || !blobUrl) {
            return { ok: false, reason: 'CREATE_FAILED', name };
        }

        const ext = extractExtension(file.name);
        mintedBlobUrls.add(blobUrl);
        entries.set(id, { blobUrl, name: file.name, ext });

        return {
            ok: true,
            kind: 'local',
            id,
            blobUrl,
            name: file.name,
            ext,
            maybeUnsupportedOnOldIos: LEGACY_IOS_RISKY_EXTENSIONS.includes(ext),
        };
    }

    function registerFiles(files, makeId) {
        const accepted = [];
        const rejected = [];
        if (!files) return { accepted, rejected };

        const list = Array.from(files);
        for (let i = 0; i < list.length; i += 1) {
            const file = list[i];
            const id = typeof makeId === 'function' ? makeId(file, i) : '';
            const res = registerFile(id, file);
            if (res.ok) {
                accepted.push(res);
            } else {
                rejected.push(res);
            }
        }
        return { accepted, rejected };
    }

    function isMintedBlobUrl(url) {
        return typeof url === 'string' && mintedBlobUrls.has(url);
    }

    function getBlobUrl(id) {
        return entries.get(id)?.blobUrl ?? null;
    }

    const onPageHide = (event) => {
        if (!event?.persisted) {
            revokeAll();
        }
    };

    const hasListenerApi = typeof win?.addEventListener === 'function';
    let listenerRemoved = false;
    if (hasListenerApi) {
        win.addEventListener('pagehide', onPageHide);
    }

    function dispose() {
        if (!listenerRemoved && hasListenerApi && typeof win?.removeEventListener === 'function') {
            win.removeEventListener('pagehide', onPageHide);
            listenerRemoved = true;
        }
        revokeAll();
    }

    return {
        registerFile,
        registerFiles,
        isMintedBlobUrl,
        getBlobUrl,
        revoke,
        revokeAll,
        dispose,
    };
}
