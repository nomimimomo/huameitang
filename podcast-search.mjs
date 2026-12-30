import { validateAudioSourceUrl, buildSafeExternalLinkProps } from './podcast-url.mjs';

const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP_URL = 'https://itunes.apple.com/lookup';
const RATE_WINDOW_MS = 60000;
const BACKOFF_STEPS_MS = [2000, 4000, 8000, 16000, 30000];
const SEARCH_LIMIT = 15;
const DEFAULT_LOOKUP_LIMIT = 20;
const MIN_LOOKUP_LIMIT = 1;
const MAX_LOOKUP_LIMIT = 50;
const COLLECTION_ID_RE = /^\d{1,20}$/;

function isEpisodeItem(item) {
    return Boolean(item) && typeof item === 'object' && (
        item.wrapperType === 'podcastEpisode' || item.kind === 'podcast-episode'
    );
}

function normalizeEpisode(item) {
    if (!isEpisodeItem(item)) return null;
    const title = typeof item.trackName === 'string' ? item.trackName.trim() : '';
    if (!title) return null;

    const audioInfo = validateAudioSourceUrl(item.episodeUrl || item.previewUrl);
    const audioUrl = audioInfo.ok ? audioInfo.href : null;
    const viewProps = buildSafeExternalLinkProps(item.trackViewUrl || item.collectionViewUrl);
    const viewUrl = viewProps?.href ?? null;
    const viewHost = viewProps?.hostname ?? null;

    if (!audioUrl && !viewUrl) return null;

    const durationMs = typeof item.trackTimeMillis === 'number'
        && Number.isFinite(item.trackTimeMillis)
        && item.trackTimeMillis >= 0
        ? item.trackTimeMillis
        : null;

    return {
        id: item.trackId != null ? String(item.trackId) : '',
        showId: item.collectionId != null ? String(item.collectionId) : null,
        title,
        showTitle: typeof item.collectionName === 'string' ? item.collectionName.trim() : '',
        durationMs,
        audioUrl,
        viewUrl,
        viewHost,
    };
}

function normalizeSearchResults(results) {
    const list = Array.isArray(results) ? results : [];
    const episodes = [];
    const showMap = new Map();

    for (const item of list) {
        if (!item || typeof item !== 'object') continue;

        const episode = normalizeEpisode(item);
        if (episode) episodes.push(episode);

        if (item.collectionId != null) {
            const showId = String(item.collectionId);
            if (!showMap.has(showId)) {
                const showTitle = typeof item.collectionName === 'string' ? item.collectionName.trim() : '';
                if (showTitle) {
                    const showViewProps = buildSafeExternalLinkProps(item.collectionViewUrl);
                    showMap.set(showId, {
                        id: showId,
                        title: showTitle,
                        artist: typeof item.artistName === 'string' ? item.artistName.trim() : '',
                        viewUrl: showViewProps?.href ?? null,
                        viewHost: showViewProps?.hostname ?? null,
                    });
                }
            }
        }
    }

    return {
        shows: Array.from(showMap.values()),
        episodes,
    };
}

function normalizeEpisodesOnly(results) {
    const list = Array.isArray(results) ? results : [];
    const episodes = [];
    for (const item of list) {
        const episode = normalizeEpisode(item);
        if (episode) episodes.push(episode);
    }
    return episodes;
}

function normalizeCollectionId(collectionId) {
    if (typeof collectionId === 'number') {
        if (!Number.isInteger(collectionId) || collectionId < 0) return null;
        const asStr = String(collectionId);
        return COLLECTION_ID_RE.test(asStr) ? asStr : null;
    }
    if (typeof collectionId === 'string') {
        const trimmed = collectionId.trim();
        return COLLECTION_ID_RE.test(trimmed) ? trimmed : null;
    }
    return null;
}

function clampLimit(limit) {
    const n = Number(limit);
    if (!Number.isFinite(n)) return DEFAULT_LOOKUP_LIMIT;
    return Math.min(MAX_LOOKUP_LIMIT, Math.max(MIN_LOOKUP_LIMIT, Math.trunc(n)));
}

function cloneEpisodes(episodes) {
    return episodes.map(ep => ({ ...ep }));
}

function cloneShows(shows) {
    return shows.map(show => ({ ...show }));
}

function isAbortError(err) {
    return err?.name === 'AbortError';
}

export function createPodcastSearch({
    fetchFn = globalThis.fetch,
    now = () => Date.now(),
    country = 'CN',
    maxPerMinute = 15,
    minIntervalMs = 500,
    cacheTtlMs = 86400000,
} = {}) {
    const safeCountry = typeof country === 'string' && country.trim() ? country.trim() : 'CN';
    const searchCache = new Map();
    const lookupCache = new Map();
    const requestTimestamps = [];

    let lastRequestAt = null;
    let backoffUntil = 0;
    let backoffFailures = 0;
    let searchSeq = 0;
    let lookupSeq = 0;
    let activeSearchController = null;
    let activeLookupController = null;
    let disposed = false;

    function pruneWindow(currentTime) {
        const cutoff = currentTime - RATE_WINDOW_MS;
        while (requestTimestamps.length > 0 && requestTimestamps[0] <= cutoff) {
            requestTimestamps.shift();
        }
    }

    function getRetryAfterMs(currentTime) {
        let waitMs = 0;
        if (currentTime < backoffUntil) {
            waitMs = Math.max(waitMs, backoffUntil - currentTime);
        }
        if (lastRequestAt !== null && minIntervalMs > 0) {
            const elapsed = currentTime - lastRequestAt;
            if (elapsed < minIntervalMs) {
                waitMs = Math.max(waitMs, minIntervalMs - elapsed);
            }
        }
        pruneWindow(currentTime);
        if (maxPerMinute <= 0) {
            waitMs = Math.max(waitMs, RATE_WINDOW_MS);
        } else if (requestTimestamps.length >= maxPerMinute) {
            const windowWait = (requestTimestamps[0] + RATE_WINDOW_MS) - currentTime;
            if (windowWait > 0) {
                waitMs = Math.max(waitMs, windowWait);
            }
        }
        return waitMs;
    }

    function recordRequest(currentTime) {
        pruneWindow(currentTime);
        requestTimestamps.push(currentTime);
        lastRequestAt = currentTime;
    }

    function triggerBackoff(currentTime) {
        const idx = Math.min(backoffFailures, BACKOFF_STEPS_MS.length - 1);
        const delayMs = BACKOFF_STEPS_MS[idx];
        backoffFailures += 1;
        backoffUntil = Math.max(backoffUntil, currentTime + delayMs);
        return delayMs;
    }

    function resetBackoff() {
        backoffFailures = 0;
        backoffUntil = 0;
    }

    function readCache(cache, key, currentTime) {
        const entry = cache.get(key);
        if (!entry) return null;
        if (currentTime - entry.storedAt >= cacheTtlMs) {
            cache.delete(key);
            return null;
        }
        return entry.value;
    }

    function writeCache(cache, key, value, currentTime) {
        cache.set(key, { storedAt: currentTime, value });
    }

    function abortActiveSearch() {
        if (activeSearchController) {
            activeSearchController.abort();
            activeSearchController = null;
        }
    }

    function abortActiveLookup() {
        if (activeLookupController) {
            activeLookupController.abort();
            activeLookupController = null;
        }
    }

    function isSearchStale(mySeq, controller) {
        return disposed || mySeq !== searchSeq || controller.signal.aborted;
    }

    function isLookupStale(mySeq, controller) {
        return disposed || mySeq !== lookupSeq || controller.signal.aborted;
    }

    async function search(term) {
        if (disposed) {
            return { ok: false, stale: true, shows: [], episodes: [], errorCode: 'ABORTED' };
        }
        const cleanTerm = typeof term === 'string' ? term.trim() : '';
        if (!cleanTerm) {
            return { ok: false, shows: [], episodes: [], errorCode: 'EMPTY_QUERY' };
        }

        const normalizedTerm = cleanTerm.toLowerCase();
        const cacheKey = `search:${safeCountry}:${normalizedTerm}`;
        const currentTime = now();
        const cached = readCache(searchCache, cacheKey, currentTime);
        if (cached) {
            searchSeq += 1;
            abortActiveSearch();
            return {
                ok: true,
                cached: true,
                shows: cloneShows(cached.shows),
                episodes: cloneEpisodes(cached.episodes),
            };
        }

        const mySeq = ++searchSeq;
        abortActiveSearch();

        const retryAfterMs = getRetryAfterMs(currentTime);
        if (retryAfterMs > 0) {
            return { ok: false, shows: [], episodes: [], errorCode: 'RATE_LIMITED', retryAfterMs };
        }
        if (typeof fetchFn !== 'function') {
            return { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' };
        }

        const controller = new AbortController();
        activeSearchController = controller;
        recordRequest(currentTime);

        const url = `${ITUNES_SEARCH_URL}?media=podcast&entity=podcastEpisode&country=${encodeURIComponent(safeCountry)}&limit=${SEARCH_LIMIT}&term=${encodeURIComponent(cleanTerm)}`;

        try {
            const response = await fetchFn(url, { signal: controller.signal });
            if (isSearchStale(mySeq, controller)) {
                return { ok: false, stale: true, shows: [], episodes: [], errorCode: 'ABORTED' };
            }
            if (!response || !response.ok) {
                const status = response?.status;
                if (status === 403 || status === 429) {
                    const delayMs = triggerBackoff(now());
                    return { ok: false, shows: [], episodes: [], errorCode: 'RATE_LIMITED', retryAfterMs: delayMs };
                }
                return { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' };
            }
            const data = await response.json();
            if (isSearchStale(mySeq, controller)) {
                return { ok: false, stale: true, shows: [], episodes: [], errorCode: 'ABORTED' };
            }
            resetBackoff();
            const normalized = normalizeSearchResults(data?.results);
            writeCache(searchCache, cacheKey, {
                shows: cloneShows(normalized.shows),
                episodes: cloneEpisodes(normalized.episodes),
            }, now());
            return {
                ok: true,
                cached: false,
                shows: normalized.shows,
                episodes: normalized.episodes,
            };
        } catch (err) {
            if (isAbortError(err) || isSearchStale(mySeq, controller)) {
                return { ok: false, stale: true, shows: [], episodes: [], errorCode: 'ABORTED' };
            }
            if (err instanceof TypeError || err?.name === 'TypeError') {
                triggerBackoff(now());
            }
            return { ok: false, shows: [], episodes: [], errorCode: 'NETWORK_ERROR' };
        } finally {
            if (activeSearchController === controller) {
                activeSearchController = null;
            }
        }
    }

    async function lookupEpisodes(collectionId, { limit = DEFAULT_LOOKUP_LIMIT } = {}) {
        if (disposed) {
            return { ok: false, stale: true, episodes: [], errorCode: 'ABORTED' };
        }
        const id = normalizeCollectionId(collectionId);
        if (!id) {
            return { ok: false, episodes: [], errorCode: 'INVALID_ID' };
        }
        const clampedLimit = clampLimit(limit);
        const cacheKey = `lookup:${safeCountry}:${id}:${clampedLimit}`;
        const currentTime = now();
        const cached = readCache(lookupCache, cacheKey, currentTime);
        if (cached) {
            lookupSeq += 1;
            abortActiveLookup();
            return {
                ok: true,
                cached: true,
                episodes: cloneEpisodes(cached.episodes),
            };
        }

        const mySeq = ++lookupSeq;
        abortActiveLookup();

        const retryAfterMs = getRetryAfterMs(currentTime);
        if (retryAfterMs > 0) {
            return { ok: false, episodes: [], errorCode: 'RATE_LIMITED', retryAfterMs };
        }
        if (typeof fetchFn !== 'function') {
            return { ok: false, episodes: [], errorCode: 'NETWORK_ERROR' };
        }

        const controller = new AbortController();
        activeLookupController = controller;
        recordRequest(currentTime);

        const url = `${ITUNES_LOOKUP_URL}?id=${encodeURIComponent(id)}&entity=podcastEpisode&country=${encodeURIComponent(safeCountry)}&limit=${clampedLimit}`;

        try {
            const response = await fetchFn(url, { signal: controller.signal });
            if (isLookupStale(mySeq, controller)) {
                return { ok: false, stale: true, episodes: [], errorCode: 'ABORTED' };
            }
            if (!response || !response.ok) {
                const status = response?.status;
                if (status === 403 || status === 429) {
                    const delayMs = triggerBackoff(now());
                    return { ok: false, episodes: [], errorCode: 'RATE_LIMITED', retryAfterMs: delayMs };
                }
                return { ok: false, episodes: [], errorCode: 'NETWORK_ERROR' };
            }
            const data = await response.json();
            if (isLookupStale(mySeq, controller)) {
                return { ok: false, stale: true, episodes: [], errorCode: 'ABORTED' };
            }
            resetBackoff();
            const episodes = normalizeEpisodesOnly(data?.results);
            writeCache(lookupCache, cacheKey, { episodes: cloneEpisodes(episodes) }, now());
            return {
                ok: true,
                cached: false,
                episodes,
            };
        } catch (err) {
            if (isAbortError(err) || isLookupStale(mySeq, controller)) {
                return { ok: false, stale: true, episodes: [], errorCode: 'ABORTED' };
            }
            if (err instanceof TypeError || err?.name === 'TypeError') {
                triggerBackoff(now());
            }
            return { ok: false, episodes: [], errorCode: 'NETWORK_ERROR' };
        } finally {
            if (activeLookupController === controller) {
                activeLookupController = null;
            }
        }
    }

    function clearCache() {
        searchCache.clear();
        lookupCache.clear();
    }

    function dispose() {
        disposed = true;
        abortActiveSearch();
        abortActiveLookup();
    }

    return { search, lookupEpisodes, clearCache, dispose };
}
