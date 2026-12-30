const SCHEMA_VERSION = 1;
const DEFAULT_NAMESPACE = 'hmt:media:v1';
const EPISODE_MODES = ['direct', 'external'];
const BGM_MODES = ['list', 'single', 'shuffle'];
const BGM_KINDS = ['remote', 'local', 'idb'];
export const PODCAST_RATES = Object.freeze([0.75, 1, 1.25, 1.5, 2]);
export const MAX_PLAYLIST_NAME_LENGTH = 40;
const DEFAULT_EPISODE_TITLE = '未命名单集';
const DEFAULT_BGM_TITLE = '未命名曲目';
const MAX_TITLE_LENGTH = 120;
const BOOKMARK_MIN_POS_SEC = 5;
const BOOKMARK_TAIL_CLEAR_SEC = 15;
const RESUME_REWIND_SEC = 3;

function normalizeTitle(title, fallback) {
    if (typeof title !== 'string') return fallback;
    const trimmed = title.trim();
    return trimmed ? trimmed.slice(0, MAX_TITLE_LENGTH) : fallback;
}

function normalizeUrl(url) {
    if (typeof url !== 'string') {
        throw new TypeError('url must be a non-empty string');
    }
    const trimmed = url.trim();
    if (!trimmed) {
        throw new TypeError('url must be a non-empty string');
    }
    return trimmed;
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function normalizePlaylistName(name) {
    if (typeof name !== 'string') return '';
    return name.trim().slice(0, MAX_PLAYLIST_NAME_LENGTH);
}

function cloneEpisode(ep) {
    return {
        id: ep.id,
        title: ep.title,
        url: ep.url,
        mode: ep.mode,
        isSignedExpiring: ep.isSignedExpiring,
        ephemeral: ep.ephemeral,
        createdAt: ep.createdAt,
    };
}

function cloneBgm(item) {
    return {
        id: item.id,
        title: item.title,
        url: item.url,
        kind: item.kind,
        playlistId: item.playlistId,
        isSignedExpiring: item.isSignedExpiring,
        ephemeral: item.ephemeral,
        createdAt: item.createdAt,
    };
}

function clonePlaylist(pl) {
    return {
        id: pl.id,
        name: pl.name,
    };
}

function cloneBookmark(bm) {
    return {
        position: bm.position,
        duration: bm.duration,
        updatedAt: bm.updatedAt,
    };
}

function isValidBookmarkRecord(bm) {
    return isPlainObject(bm)
        && Number.isFinite(bm.position)
        && bm.position >= 0
        && Number.isFinite(bm.duration)
        && bm.duration > 0;
}

export function createPodcastBgmStore(options = {}) {
    const { namespace = DEFAULT_NAMESPACE, now = () => Date.now() } = options;
    let storage = null;
    let degraded = false;
    let idCounter = 0;

    if (options.storage !== undefined) {
        storage = options.storage;
    } else {
        try {
            storage = globalThis.localStorage ?? null;
        } catch {
            degraded = true;
        }
    }

    if (
        !storage
        || typeof storage.getItem !== 'function'
        || typeof storage.setItem !== 'function'
        || typeof storage.removeItem !== 'function'
    ) {
        degraded = true;
    }

    let episodes = [];
    let bookmarks = Object.create(null);
    let bgm = [];
    let bgmMode = 'list';
    let podcastRate = 1;
    let playlists = [];

    function generateId(prefix) {
        idCounter += 1;
        let rand = '';
        try {
            if (typeof globalThis.crypto?.getRandomValues === 'function') {
                const bytes = new Uint8Array(4);
                globalThis.crypto.getRandomValues(bytes);
                rand = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
            }
        } catch {
            // Fall through to Math.random fallback.
        }
        if (!rand) {
            rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
        }
        const stamp = Math.floor(Math.abs(Number(now()) || 0)).toString(36);
        return `${prefix}_${stamp}_${idCounter.toString(36)}_${rand}`;
    }

    function hydrate() {
        if (degraded) return;
        let raw = null;
        try {
            raw = storage.getItem(namespace);
        } catch {
            degraded = true;
            return;
        }
        if (raw == null || raw === '') return;

        let data;
        try {
            data = JSON.parse(raw);
        } catch {
            return;
        }
        if (!isPlainObject(data) || data.version !== SCHEMA_VERSION) return;

        const skippedEphemeralEpisodeIds = new Set();
        if (Array.isArray(data.episodes)) {
            const seenEpisodeIds = new Set();
            for (const entry of data.episodes) {
                if (!isPlainObject(entry) || !isNonEmptyString(entry.id) || !isNonEmptyString(entry.url)) {
                    continue;
                }
                const id = entry.id.trim();
                if (entry.isSignedExpiring || entry.ephemeral) {
                    skippedEphemeralEpisodeIds.add(id);
                    continue;
                }
                if (seenEpisodeIds.has(id)) continue;
                seenEpisodeIds.add(id);
                episodes.push({
                    id,
                    title: normalizeTitle(entry.title, DEFAULT_EPISODE_TITLE),
                    url: entry.url.trim(),
                    mode: EPISODE_MODES.includes(entry.mode) ? entry.mode : 'direct',
                    isSignedExpiring: false,
                    ephemeral: false,
                    createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : now(),
                });
            }
        }

        if (isPlainObject(data.bookmarks)) {
            for (const [epId, bm] of Object.entries(data.bookmarks)) {
                if (!isNonEmptyString(epId) || skippedEphemeralEpisodeIds.has(epId)) continue;
                if (!isValidBookmarkRecord(bm)) continue;
                bookmarks[epId] = {
                    position: Math.floor(bm.position),
                    duration: Math.floor(bm.duration),
                    updatedAt: Number.isFinite(bm.updatedAt) ? bm.updatedAt : 0,
                };
            }
        }

        const seenPlaylistIds = new Set();
        if (Array.isArray(data.playlists)) {
            for (const entry of data.playlists) {
                if (!isPlainObject(entry) || !isNonEmptyString(entry.id) || !isNonEmptyString(entry.name)) {
                    continue;
                }
                const id = entry.id.trim();
                if (seenPlaylistIds.has(id)) continue;
                seenPlaylistIds.add(id);
                playlists.push({
                    id,
                    name: normalizePlaylistName(entry.name),
                });
            }
        }

        if (Array.isArray(data.bgm)) {
            const seenBgmIds = new Set();
            for (const entry of data.bgm) {
                if (!isPlainObject(entry) || !isNonEmptyString(entry.id) || !isNonEmptyString(entry.url)) {
                    continue;
                }
                const id = entry.id.trim();
                if (entry.isSignedExpiring || entry.ephemeral || entry.kind === 'local' || entry.kind === 'idb') continue;
                if (seenBgmIds.has(id)) continue;
                seenBgmIds.add(id);
                const rawPlaylistId = isNonEmptyString(entry.playlistId) ? entry.playlistId.trim() : null;
                bgm.push({
                    id,
                    title: normalizeTitle(entry.title, DEFAULT_BGM_TITLE),
                    url: entry.url.trim(),
                    kind: 'remote',
                    playlistId: rawPlaylistId && seenPlaylistIds.has(rawPlaylistId) ? rawPlaylistId : null,
                    isSignedExpiring: false,
                    ephemeral: false,
                    createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : now(),
                });
            }
        }

        if (BGM_MODES.includes(data.bgmMode)) {
            bgmMode = data.bgmMode;
        }

        if (PODCAST_RATES.includes(data.podcastRate)) {
            podcastRate = data.podcastRate;
        }
    }

    function buildPayload() {
        const persistedEpisodes = [];
        const ephemeralEpisodeIds = new Set();
        for (const ep of episodes) {
            if (ep.ephemeral || ep.isSignedExpiring) {
                ephemeralEpisodeIds.add(ep.id);
            } else {
                persistedEpisodes.push(cloneEpisode(ep));
            }
        }

        const persistedBookmarks = {};
        for (const [epId, bm] of Object.entries(bookmarks)) {
            if (!ephemeralEpisodeIds.has(epId) && isValidBookmarkRecord(bm)) {
                persistedBookmarks[epId] = cloneBookmark(bm);
            }
        }

        const persistedBgm = bgm
            .filter(item => !item.ephemeral && !item.isSignedExpiring && item.kind !== 'local' && item.kind !== 'idb')
            .map(cloneBgm);

        return {
            version: SCHEMA_VERSION,
            episodes: persistedEpisodes,
            bookmarks: persistedBookmarks,
            bgm: persistedBgm,
            bgmMode,
            podcastRate,
            playlists: playlists.map(clonePlaylist),
        };
    }

    function persist() {
        if (degraded) return;
        try {
            storage.setItem(namespace, JSON.stringify(buildPayload()));
        } catch {
            degraded = true;
        }
    }

    function listEpisodes() {
        return episodes.map(cloneEpisode);
    }

    function addEpisode({ id, title, url, isSignedExpiring = false, ephemeral = false, mode = 'direct' } = {}) {
        const cleanUrl = normalizeUrl(url);
        if (!EPISODE_MODES.includes(mode)) {
            throw new TypeError(`Invalid episode mode: ${mode}`);
        }
        const signed = Boolean(isSignedExpiring);
        const isEphemeral = signed || Boolean(ephemeral);
        const cleanId = isNonEmptyString(id) ? id.trim() : generateId('ep');
        const cleanTitle = normalizeTitle(title, DEFAULT_EPISODE_TITLE);
        const existingIndex = episodes.findIndex(ep => ep.id === cleanId);
        const wasPersisted = existingIndex !== -1 && !episodes[existingIndex].ephemeral;

        const record = {
            id: cleanId,
            title: cleanTitle,
            url: cleanUrl,
            mode,
            isSignedExpiring: signed,
            ephemeral: isEphemeral,
            createdAt: existingIndex !== -1 ? episodes[existingIndex].createdAt : now(),
        };

        if (existingIndex !== -1) {
            episodes[existingIndex] = record;
        } else {
            episodes.push(record);
        }

        let removedBookmark = false;
        if (isEphemeral && Object.prototype.hasOwnProperty.call(bookmarks, cleanId)) {
            delete bookmarks[cleanId];
            removedBookmark = true;
        }

        if (!isEphemeral || wasPersisted || removedBookmark) {
            persist();
        }
        return cloneEpisode(record);
    }

    function removeEpisode(id) {
        const index = episodes.findIndex(ep => ep.id === id);
        const hadBookmark = Object.prototype.hasOwnProperty.call(bookmarks, id);
        let wasPersisted = false;
        if (index !== -1) {
            wasPersisted = !episodes[index].ephemeral;
            episodes.splice(index, 1);
        }
        if (hadBookmark) {
            delete bookmarks[id];
        }
        if (wasPersisted || hadBookmark) {
            persist();
        }
        return index !== -1;
    }

    function clearEpisodes() {
        const hadPersistedEpisode = episodes.some(ep => !ep.ephemeral);
        const hadBookmarks = Object.keys(bookmarks).length > 0;
        episodes = [];
        bookmarks = Object.create(null);
        if (hadPersistedEpisode || hadBookmarks) {
            persist();
        }
    }

    function saveBookmark(episodeId, positionSec, durationSec, { canBookmark = true, ephemeral = false, ended = false } = {}) {
        const ep = episodes.find(item => item.id === episodeId);
        const isEphemeral = Boolean(ephemeral) || Boolean(ep?.ephemeral) || Boolean(ep?.isSignedExpiring);
        if (
            !episodeId
            || typeof episodeId !== 'string'
            || !canBookmark
            || isEphemeral
            || !Number.isFinite(durationSec)
            || durationSec <= 0
            || !Number.isFinite(positionSec)
        ) {
            return null;
        }

        if (ended || (durationSec - positionSec) < BOOKMARK_TAIL_CLEAR_SEC) {
            if (Object.prototype.hasOwnProperty.call(bookmarks, episodeId)) {
                delete bookmarks[episodeId];
                persist();
            }
            return null;
        }

        if (positionSec <= BOOKMARK_MIN_POS_SEC) {
            return null;
        }

        const record = {
            position: Math.floor(positionSec),
            duration: Math.floor(durationSec),
            updatedAt: now(),
        };
        bookmarks[episodeId] = record;
        persist();
        return cloneBookmark(record);
    }

    function getBookmark(episodeId) {
        if (!episodeId || !Object.prototype.hasOwnProperty.call(bookmarks, episodeId)) {
            return null;
        }
        return cloneBookmark(bookmarks[episodeId]);
    }

    function getResumePosition(episodeId, durationSec) {
        const bookmark = getBookmark(episodeId);
        if (!bookmark) return 0;
        const limit = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : bookmark.duration;
        return Math.max(0, Math.min(limit, bookmark.position - RESUME_REWIND_SEC));
    }

    function clearBookmark(episodeId) {
        if (!episodeId || !Object.prototype.hasOwnProperty.call(bookmarks, episodeId)) {
            return false;
        }
        delete bookmarks[episodeId];
        persist();
        return true;
    }

    function clearAllBookmarks() {
        const hadBookmarks = Object.keys(bookmarks).length > 0;
        bookmarks = Object.create(null);
        if (hadBookmarks) {
            persist();
        }
    }

    function getPodcastRate() {
        return podcastRate;
    }

    function setPodcastRate(rate) {
        if (!PODCAST_RATES.includes(rate)) {
            throw new TypeError(`Invalid podcast rate: ${rate}`);
        }
        podcastRate = rate;
        persist();
        return podcastRate;
    }

    function normalizePlaylistId(playlistId) {
        if (!isNonEmptyString(playlistId)) return null;
        const trimmed = playlistId.trim();
        return playlists.some(pl => pl.id === trimmed) ? trimmed : null;
    }

    function listPlaylists() {
        return playlists.map(clonePlaylist);
    }

    function createPlaylist(name) {
        const cleanName = normalizePlaylistName(name);
        if (!cleanName) return null;
        const lower = cleanName.toLowerCase();
        const existing = playlists.find(pl => pl.name.toLowerCase() === lower);
        if (existing) {
            return clonePlaylist(existing);
        }
        const record = {
            id: generateId('pl'),
            name: cleanName,
        };
        playlists.push(record);
        persist();
        return clonePlaylist(record);
    }

    function renamePlaylist(id, name) {
        if (!isNonEmptyString(id)) return false;
        const target = playlists.find(pl => pl.id === id);
        if (!target) return false;
        const cleanName = normalizePlaylistName(name);
        if (!cleanName) return false;
        const lower = cleanName.toLowerCase();
        const conflict = playlists.some(pl => pl.id !== id && pl.name.toLowerCase() === lower);
        if (conflict) return false;
        target.name = cleanName;
        persist();
        return true;
    }

    function deletePlaylist(id) {
        const index = playlists.findIndex(pl => pl.id === id);
        if (index === -1) return false;
        playlists.splice(index, 1);
        for (const item of bgm) {
            if (item.playlistId === id) {
                item.playlistId = null;
            }
        }
        persist();
        return true;
    }

    function assignBgmPlaylist(bgmId, playlistId) {
        const track = bgm.find(item => item.id === bgmId);
        if (!track) return false;
        let nextPlaylistId = null;
        if (playlistId !== null) {
            if (!isNonEmptyString(playlistId)) return false;
            const trimmed = playlistId.trim();
            if (!playlists.some(pl => pl.id === trimmed)) return false;
            nextPlaylistId = trimmed;
        }
        track.playlistId = nextPlaylistId;
        if (!track.ephemeral && track.kind !== 'local') {
            persist();
        }
        return true;
    }

    function listBgm(playlistId = null) {
        if (playlistId == null || playlistId === 'all') {
            return bgm.map(cloneBgm);
        }
        return bgm.filter(item => item.playlistId === playlistId).map(cloneBgm);
    }

    function addBgm({ id, title, url, isSignedExpiring = false, ephemeral = false, kind = 'remote', playlistId = null } = {}) {
        const cleanUrl = normalizeUrl(url);
        if (!BGM_KINDS.includes(kind)) {
            throw new TypeError(`Invalid BGM kind: ${kind}`);
        }
        const signed = Boolean(isSignedExpiring);
        const isEphemeral = kind === 'local' || kind === 'idb' || signed || Boolean(ephemeral);
        const cleanId = isNonEmptyString(id) ? id.trim() : generateId('bgm');
        const cleanTitle = normalizeTitle(title, DEFAULT_BGM_TITLE);
        const cleanPlaylistId = normalizePlaylistId(playlistId);
        const existingIndex = bgm.findIndex(item => item.id === cleanId);
        const wasPersisted = existingIndex !== -1 && !bgm[existingIndex].ephemeral && bgm[existingIndex].kind === 'remote';

        const record = {
            id: cleanId,
            title: cleanTitle,
            url: cleanUrl,
            kind,
            playlistId: cleanPlaylistId,
            isSignedExpiring: signed,
            ephemeral: isEphemeral,
            createdAt: existingIndex !== -1 ? bgm[existingIndex].createdAt : now(),
        };

        if (existingIndex !== -1) {
            bgm[existingIndex] = record;
        } else {
            bgm.push(record);
        }

        if (!isEphemeral || wasPersisted) {
            persist();
        }
        return cloneBgm(record);
    }

    function renameBgm(id, title) {
        const track = bgm.find(item => item.id === id);
        if (!track || !isNonEmptyString(title)) return false;
        track.title = normalizeTitle(title, DEFAULT_BGM_TITLE);
        if (!track.ephemeral && track.kind === 'remote') persist();
        return true;
    }

    function removeBgm(id) {
        const index = bgm.findIndex(item => item.id === id);
        if (index === -1) return false;
        const [removed] = bgm.splice(index, 1);
        if (!removed.ephemeral && removed.kind === 'remote') {
            persist();
        }
        return true;
    }

    function moveBgm(id, delta) {
        if (!Number.isInteger(delta)) return false;
        const index = bgm.findIndex(item => item.id === id);
        if (index === -1) return false;
        const target = Math.max(0, Math.min(bgm.length - 1, index + delta));
        if (target === index) return false;

        const prevPersistedIds = bgm.filter(item => !item.ephemeral && item.kind !== 'local').map(item => item.id);
        const [moved] = bgm.splice(index, 1);
        bgm.splice(target, 0, moved);
        const nextPersistedIds = bgm.filter(item => !item.ephemeral && item.kind !== 'local').map(item => item.id);
        const persistedOrderChanged = prevPersistedIds.length !== nextPersistedIds.length
            || prevPersistedIds.some((pid, i) => pid !== nextPersistedIds[i]);
        if (persistedOrderChanged) {
            persist();
        }
        return true;
    }

    function clearBgm() {
        const hadPersistedBgm = bgm.some(item => !item.ephemeral && item.kind !== 'local');
        bgm = [];
        if (hadPersistedBgm) {
            persist();
        }
    }

    function getBgmMode() {
        return bgmMode;
    }

    function setBgmMode(mode) {
        if (!BGM_MODES.includes(mode)) {
            throw new TypeError(`Invalid BGM mode: ${mode}`);
        }
        bgmMode = mode;
        persist();
        return bgmMode;
    }

    function pickNextBgm(currentId, direction = 1, rng = Math.random, playlistId = null) {
        const pool = listBgm(playlistId);
        if (pool.length === 0) return null;
        if (pool.length === 1) return pool[0];

        const currentIndex = pool.findIndex(item => item.id === currentId);
        if (bgmMode === 'single') {
            return currentIndex >= 0 ? pool[currentIndex] : pool[0];
        }

        if (bgmMode === 'shuffle') {
            const candidates = pool.filter(item => item.id !== currentId);
            const raw = Number(rng());
            const r = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1 - Number.EPSILON) : 0;
            const pickIndex = Math.min(candidates.length - 1, Math.floor(r * candidates.length));
            return candidates[pickIndex];
        }

        const step = direction >= 0 ? 1 : -1;
        if (currentIndex === -1) {
            return step > 0 ? pool[0] : pool[pool.length - 1];
        }
        const nextIndex = (currentIndex + step + pool.length) % pool.length;
        return pool[nextIndex];
    }

    function clearAll() {
        episodes = [];
        bookmarks = Object.create(null);
        bgm = [];
        bgmMode = 'list';
        podcastRate = 1;
        playlists = [];
        if (storage && typeof storage.removeItem === 'function') {
            try {
                storage.removeItem(namespace);
            } catch {
                degraded = true;
            }
        }
    }

    hydrate();

    return {
        isDegraded: () => degraded,
        listEpisodes,
        addEpisode,
        removeEpisode,
        clearEpisodes,
        saveBookmark,
        getBookmark,
        getResumePosition,
        clearBookmark,
        clearAllBookmarks,
        getPodcastRate,
        setPodcastRate,
        listPlaylists,
        createPlaylist,
        renamePlaylist,
        deletePlaylist,
        assignBgmPlaylist,
        listBgm,
        addBgm,
        renameBgm,
        removeBgm,
        moveBgm,
        clearBgm,
        getBgmMode,
        setBgmMode,
        pickNextBgm,
        clearAll,
    };
}
