const PAUSE_REASONS = new Set([
    'NONE',
    'USER_PAUSE',
    'OS_INTERRUPT',
    'SYSTEM_INTERRUPTED',
    'TAB_PREEMPTED',
    'TTS_DUCK_PAUSE',
]);

const TIMEUPDATE_THROTTLE_MS = 2500;

export const PODCAST_RATES = Object.freeze([0.75, 1, 1.25, 1.5, 2]);

function getMediaSession(nav) {
    try {
        return nav?.mediaSession ?? null;
    } catch {
        return null;
    }
}

function updatePositionState(ms, audio, streamKind) {
    if (!ms || typeof ms.setPositionState !== 'function') return;
    if (
        streamKind === 'SEEKABLE_VOD' &&
        audio &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        Number.isFinite(audio.playbackRate) &&
        audio.playbackRate > 0
    ) {
        const rawPos = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        const position = Math.min(Math.max(0, rawPos), audio.duration);
        try {
            ms.setPositionState({
                duration: audio.duration,
                playbackRate: audio.playbackRate,
                position,
            });
        } catch {}
    } else {
        try {
            ms.setPositionState(null);
        } catch {}
    }
}

export function probeStreamCapabilities(audio) {
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) {
        return { kind: 'LIVE_STREAM', canBookmark: false, duration: Infinity };
    }
    const duration = audio.duration;
    let span = 0;
    try {
        const seekable = audio.seekable;
        if (seekable && seekable.length > 0) {
            const start = seekable.start(0);
            const end = seekable.end(seekable.length - 1);
            if (Number.isFinite(start) && Number.isFinite(end)) {
                span = end - start;
            }
        }
    } catch {
        span = 0;
    }
    if (span > 0 && span >= Math.min(duration * 0.9, duration - 2)) {
        return { kind: 'SEEKABLE_VOD', canBookmark: true, duration };
    }
    return { kind: 'NON_SEEKABLE', canBookmark: false, duration };
}

export function syncMediaSession({
    audio,
    mode = 'none',
    streamKind = 'NON_SEEKABLE',
    playbackState,
    metadata,
    actions = {},
    nav = globalThis.navigator,
} = {}) {
    const ms = getMediaSession(nav);
    if (!ms) return;

    if (metadata) {
        try {
            ms.metadata = new MediaMetadata({ ...metadata });
        } catch {}
    } else if (mode === 'none') {
        try {
            ms.metadata = null;
        } catch {}
    }

    const nextPlaybackState = playbackState !== undefined
        ? playbackState
        : (mode === 'none' ? 'none' : (audio?.paused === false ? 'playing' : 'paused'));
    try {
        ms.playbackState = nextPlaybackState;
    } catch {}

    const handlers = actions && typeof actions === 'object' ? actions : {};
    const setHandler = (name, fn) => {
        if (typeof ms.setActionHandler !== 'function') return;
        try {
            ms.setActionHandler(name, typeof fn === 'function' ? fn : null);
        } catch {}
    };

    // Avoid iOS lock-screen slot conflict: registering seek* hides prev/next.
    if (mode === 'podcast') {
        setHandler('previoustrack', null);
        setHandler('nexttrack', null);
        if (streamKind === 'SEEKABLE_VOD') {
            setHandler('seekbackward', handlers.seekbackward);
            setHandler('seekforward', handlers.seekforward);
            setHandler('seekto', handlers.seekto);
        } else {
            setHandler('seekbackward', null);
            setHandler('seekforward', null);
            setHandler('seekto', null);
        }
    } else {
        setHandler('seekbackward', null);
        setHandler('seekforward', null);
        setHandler('seekto', null);
        if (mode === 'none') {
            setHandler('previoustrack', null);
            setHandler('nexttrack', null);
        } else {
            setHandler('previoustrack', handlers.previoustrack);
            setHandler('nexttrack', handlers.nexttrack);
        }
    }

    if ('play' in handlers) {
        setHandler('play', mode === 'none' ? null : handlers.play);
    }
    if ('pause' in handlers) {
        setHandler('pause', mode === 'none' ? null : handlers.pause);
    }

    updatePositionState(ms, audio, streamKind);
}

export function createAudioSession({
    audio,
    win = globalThis,
    doc = globalThis.document,
    nav = globalThis.navigator,
    now = () => Date.now(),
    initialPodcastRate = 1,
    onStateChange,
    onBookmarkTick,
} = {}) {
    if (audio) {
        try {
            if ('preservesPitch' in audio) audio.preservesPitch = true;
            else if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
        } catch {}
    }

    let podcastRate = PODCAST_RATES.includes(initialPodcastRate) ? initialPodcastRate : 1;

    const audioSessionApi = (() => {
        try {
            return nav && typeof nav === 'object' && 'audioSession' in nav ? nav.audioSession : null;
        } catch {
            return null;
        }
    })();

    const state = {
        owner: 'none',
        itemId: null,
        title: '',
        requestId: 0,
        pauseReason: 'NONE',
        hasTabClaim: true,
        streamKind: 'NON_SEEKABLE',
        canBookmark: false,
        duration: 0,
        playbackRate: 1,
        audioSessionState: audioSessionApi?.state ? String(audioSessionApi.state) : 'unknown',
    };

    let currentYield = null;
    let currentMetadata;
    let currentActions = {};
    let disposed = false;
    let lastTimeUpdateAt = -Infinity;

    function getState() {
        return { ...state };
    }

    function applyAudioSessionType() {
        try {
            if (audioSessionApi) audioSessionApi.type = 'playback';
        } catch {}
    }

    function onAudioSessionStateChange() {
        if (disposed || !audioSessionApi) return;
        const nextState = String(audioSessionApi.state || 'unknown');
        state.audioSessionState = nextState;
        if (nextState === 'interrupted' && state.owner !== 'none' && state.pauseReason === 'NONE') {
            state.pauseReason = 'SYSTEM_INTERRUPTED';
        }
        emitState();
    }

    function canPlayNow() {
        return state.audioSessionState !== 'interrupted';
    }

    function emitState() {
        onStateChange?.(getState());
    }

    function applyCapabilities(caps) {
        state.streamKind = caps.kind;
        state.canBookmark = caps.canBookmark;
        state.duration = caps.duration;
    }

    function syncCurrentMediaSession() {
        syncMediaSession({
            audio,
            mode: state.owner,
            streamKind: state.streamKind,
            metadata: currentMetadata,
            actions: currentActions,
            nav,
        });
    }

    function syncPositionState() {
        updatePositionState(getMediaSession(nav), audio, state.streamKind);
    }

    function desiredRate() {
        return state.owner === 'podcast' ? podcastRate : 1;
    }

    function applyRate(target) {
        if (audio) {
            try { audio.defaultPlaybackRate = target; } catch {}
            try { if (audio.playbackRate !== target) audio.playbackRate = target; } catch {}
            state.playbackRate = Number.isFinite(audio.playbackRate) && audio.playbackRate > 0 ? audio.playbackRate : target;
        } else {
            state.playbackRate = target;
        }
        syncPositionState();
    }

    function getPodcastRate() {
        return podcastRate;
    }

    function setPodcastRate(rate) {
        if (!PODCAST_RATES.includes(rate)) return false;
        podcastRate = rate;
        if (state.owner === 'podcast') {
            applyRate(rate);
        }
        emitState();
        return true;
    }

    function emitBookmark(ended = false) {
        onBookmarkTick?.({
            owner: state.owner,
            itemId: state.itemId,
            position: Number.isFinite(audio?.currentTime) ? audio.currentTime : 0,
            duration: state.duration,
            canBookmark: state.canBookmark,
            streamKind: state.streamKind,
            ended: !!ended,
        });
    }

    function refreshCapabilities() {
        const caps = probeStreamCapabilities(audio);
        applyCapabilities(caps);
        syncCurrentMediaSession();
        emitState();
        return { ...caps };
    }

    function claimOwner(owner, { itemId = null, title = '', onYield, metadata, actions } = {}) {
        if (disposed) {
            return { requestId: state.requestId, isCurrent: () => false };
        }
        // Flush outgoing podcast progress before clearing or replacing ownership.
        if (
            state.owner === 'podcast' &&
            state.itemId &&
            state.canBookmark &&
            !(owner === 'podcast' && itemId === state.itemId)
        ) {
            emitBookmark(false);
        }
        const prevYield = currentYield;
        currentYield = null;
        if (typeof prevYield === 'function') {
            try {
                prevYield(owner);
            } catch {}
        }

        const requestId = ++state.requestId;
        state.owner = owner;
        state.itemId = itemId;
        state.title = title;
        state.pauseReason = 'NONE';
        state.hasTabClaim = true;
        currentYield = typeof onYield === 'function' ? onYield : null;
        currentMetadata = metadata;
        currentActions = actions && typeof actions === 'object' ? actions : {};
        lastTimeUpdateAt = -Infinity;

        if (audio && audio.readyState >= 1) {
            applyCapabilities(probeStreamCapabilities(audio));
        } else {
            state.streamKind = 'NON_SEEKABLE';
            state.canBookmark = false;
            state.duration = 0;
        }

        applyAudioSessionType();
        applyRate(desiredRate());
        syncCurrentMediaSession();
        emitState();
        return {
            requestId,
            isCurrent: () => !disposed && state.requestId === requestId && state.owner === owner,
        };
    }

    function releaseOwner(owner) {
        if (state.owner !== owner) return false;
        state.owner = 'none';
        state.itemId = null;
        state.title = '';
        state.pauseReason = 'NONE';
        currentYield = null;
        currentMetadata = undefined;
        currentActions = {};
        applyRate(1);
        syncMediaSession({ mode: 'none', playbackState: 'none', nav });
        emitState();
        return true;
    }

    function setMediaActions({ metadata, actions } = {}) {
        if (metadata !== undefined) currentMetadata = metadata;
        if (actions !== undefined) {
            currentActions = actions && typeof actions === 'object' ? actions : {};
        }
        syncCurrentMediaSession();
    }

    function setPauseReason(reason) {
        if (!PAUSE_REASONS.has(reason)) return false;
        state.pauseReason = reason;
        if (reason === 'TAB_PREEMPTED') {
            state.hasTabClaim = false;
        } else if (reason === 'NONE') {
            state.hasTabClaim = true;
        }
        emitState();
        return true;
    }

    function canDuckResume() {
        return state.pauseReason === 'TTS_DUCK_PAUSE' && state.hasTabClaim;
    }

    function shouldPreferDuckPause() {
        return state.owner === 'podcast';
    }

    function seekTo(targetSeconds) {
        if (
            state.streamKind !== 'SEEKABLE_VOD' ||
            !audio ||
            !Number.isFinite(audio.duration) ||
            audio.duration <= 0
        ) {
            return false;
        }
        const raw = Number(targetSeconds);
        if (!Number.isFinite(raw)) return false;
        const clamped = Math.min(Math.max(0, raw), audio.duration);
        audio.currentTime = clamped;
        syncPositionState();
        return true;
    }

    function seekBy(deltaSeconds) {
        const base = Number.isFinite(audio?.currentTime) ? audio.currentTime : 0;
        return seekTo(base + Number(deltaSeconds || 0));
    }

    function onLoadedMetadata() {
        if (disposed) return;
        const target = desiredRate();
        if (audio && audio.playbackRate !== target) applyRate(target);
        refreshCapabilities();
    }

    function onCapabilitySignal() {
        if (disposed || state.owner === 'none') return;
        const caps = probeStreamCapabilities(audio);
        if (
            caps.kind !== state.streamKind ||
            caps.canBookmark !== state.canBookmark ||
            caps.duration !== state.duration
        ) {
            applyCapabilities(caps);
            syncCurrentMediaSession();
            emitState();
        }
    }

    function onProgress() {
        if (!disposed && state.owner !== 'none' && state.streamKind !== 'SEEKABLE_VOD') {
            onCapabilitySignal();
        }
    }

    function onPlay() {
        if (disposed) return;
        applyAudioSessionType();
        const target = desiredRate();
        if (audio && audio.playbackRate !== target) applyRate(target);
        if (state.pauseReason !== 'NONE' && state.pauseReason !== 'TTS_DUCK_PAUSE') {
            state.pauseReason = 'NONE';
            state.hasTabClaim = true;
            emitState();
        }
        syncCurrentMediaSession();
    }

    function onRateChange() {
        if (disposed || !audio) return;
        const actual = audio.playbackRate;
        if (!Number.isFinite(actual) || actual <= 0 || actual === state.playbackRate) return;
        state.playbackRate = actual;
        syncCurrentMediaSession();
        emitState();
    }

    function onTimeUpdate() {
        if (disposed) return;
        const timestamp = now();
        if (timestamp - lastTimeUpdateAt < TIMEUPDATE_THROTTLE_MS) return;
        lastTimeUpdateAt = timestamp;
        emitBookmark(false);
    }

    function onPause() {
        if (disposed) return;
        if (state.owner !== 'none' && state.pauseReason === 'NONE') {
            state.pauseReason = 'SYSTEM_INTERRUPTED';
            emitState();
        }
        syncCurrentMediaSession();
        emitBookmark(false);
    }

    function onSeeked() {
        if (disposed) return;
        syncCurrentMediaSession();
        emitBookmark(false);
    }

    function onEnded() {
        if (disposed) return;
        syncCurrentMediaSession();
        emitBookmark(true);
    }

    function onForeground() {
        if (disposed) return;
        if (audio?.paused && state.owner !== 'none' && state.pauseReason === 'NONE') {
            state.pauseReason = 'OS_INTERRUPT';
            emitState();
        }
        if (state.owner === 'podcast' && state.canBookmark) {
            emitBookmark(false);
        }
        syncCurrentMediaSession();
    }

    function onPageHide() {
        if (disposed) return;
        if (state.owner === 'podcast' && state.canBookmark) {
            emitBookmark(false);
        }
    }

    function onVisibilityChange() {
        if (doc?.visibilityState === 'hidden') {
            onPageHide();
            return;
        }
        if (doc?.visibilityState === 'visible') onForeground();
    }

    const audioListeners = [
        ['loadedmetadata', onLoadedMetadata],
        ['durationchange', onCapabilitySignal],
        ['canplay', onCapabilitySignal],
        ['progress', onProgress],
        ['play', onPlay],
        ['playing', onPlay],
        ['timeupdate', onTimeUpdate],
        ['pause', onPause],
        ['seeked', onSeeked],
        ['ended', onEnded],
        ['ratechange', onRateChange],
    ];

    if (audio && typeof audio.addEventListener === 'function') {
        for (const [type, fn] of audioListeners) {
            audio.addEventListener(type, fn);
        }
    }
    if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (audioSessionApi && typeof audioSessionApi.addEventListener === 'function') {
        audioSessionApi.addEventListener('statechange', onAudioSessionStateChange);
    }
    if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('pageshow', onForeground);
        win.addEventListener('pagehide', onPageHide);
        win.addEventListener('focus', onForeground);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        currentYield = null;
        if (audio && typeof audio.removeEventListener === 'function') {
            for (const [type, fn] of audioListeners) {
                audio.removeEventListener(type, fn);
            }
        }
        if (doc && typeof doc.removeEventListener === 'function') {
            doc.removeEventListener('visibilitychange', onVisibilityChange);
        }
        if (audioSessionApi && typeof audioSessionApi.removeEventListener === 'function') {
            audioSessionApi.removeEventListener('statechange', onAudioSessionStateChange);
        }
        if (win && typeof win.removeEventListener === 'function') {
            win.removeEventListener('pageshow', onForeground);
            win.removeEventListener('pagehide', onPageHide);
            win.removeEventListener('focus', onForeground);
        }
        syncMediaSession({ mode: 'none', playbackState: 'none', nav });
    }

    return {
        getState,
        claimOwner,
        releaseOwner,
        setMediaActions,
        setPauseReason,
        canDuckResume,
        canPlayNow,
        shouldPreferDuckPause,
        seekBy,
        seekTo,
        getPodcastRate,
        setPodcastRate,
        refreshCapabilities,
        emitBookmark,
        dispose,
    };
}
