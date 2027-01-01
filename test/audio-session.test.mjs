import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import {
    PODCAST_RATES,
    probeStreamCapabilities,
    syncMediaSession,
    createAudioSession,
} from '../audio-session.mjs';

function makeSeekable(ranges = []) {
    return {
        length: ranges.length,
        start(i) {
            if (i < 0 || i >= ranges.length) throw new RangeError('Index out of range');
            return ranges[i][0];
        },
        end(i) {
            if (i < 0 || i >= ranges.length) throw new RangeError('Index out of range');
            return ranges[i][1];
        },
    };
}

function makeAudio({
    duration = 120,
    currentTime = 0,
    playbackRate = 1,
    defaultPlaybackRate = 1,
    paused = false,
    readyState = 1,
    seekable = makeSeekable([[0, duration]]),
} = {}) {
    return Object.assign(new EventTarget(), {
        duration,
        currentTime,
        playbackRate,
        defaultPlaybackRate,
        paused,
        readyState,
        seekable,
    });
}

function makeNav() {
    const handlers = new Map();
    const handlerCalls = [];
    const positionCalls = [];
    const ms = {
        metadata: null,
        setActionHandler(name, fn) {
            handlers.set(name, fn);
            handlerCalls.push([name, fn]);
        },
        setPositionState(state) {
            positionCalls.push(state);
        },
    };
    return {
        nav: { mediaSession: ms },
        ms,
        handlers,
        handlerCalls,
        positionCalls,
    };
}

function withMediaMetadata(fn) {
    const prev = globalThis.MediaMetadata;
    globalThis.MediaMetadata = class MockMediaMetadata {
        constructor(init) {
            Object.assign(this, init);
        }
    };
    try {
        return fn();
    } finally {
        if (prev === undefined) delete globalThis.MediaMetadata;
        else globalThis.MediaMetadata = prev;
    }
}

function makeSessionFixture({
    audioOpts,
    startTime = 0,
    visibilityState = 'visible',
    initialPodcastRate,
} = {}) {
    let clock = startTime;
    const audio = makeAudio(audioOpts);
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState });
    const media = makeNav();
    const states = [];
    const bookmarks = [];
    const session = createAudioSession({
        audio,
        win,
        doc,
        nav: media.nav,
        now: () => clock,
        initialPodcastRate,
        onStateChange: s => states.push(s),
        onBookmarkTick: b => bookmarks.push(b),
    });
    return {
        audio,
        win,
        doc,
        media,
        states,
        bookmarks,
        session,
        setTime(t) { clock = t; },
        advance(ms) { clock += ms; },
    };
}

test('probeStreamCapabilities classifies VOD, NON_SEEKABLE, and LIVE_STREAM', () => {
    assert.deepEqual(
        probeStreamCapabilities({ duration: 100, seekable: makeSeekable([[0, 100]]) }),
        { kind: 'SEEKABLE_VOD', canBookmark: true, duration: 100 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 10, seekable: makeSeekable([[0, 8]]) }),
        { kind: 'SEEKABLE_VOD', canBookmark: true, duration: 10 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 100, seekable: makeSeekable([[0, 90]]) }),
        { kind: 'SEEKABLE_VOD', canBookmark: true, duration: 100 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 100, seekable: makeSeekable([]) }),
        { kind: 'NON_SEEKABLE', canBookmark: false, duration: 100 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 100, seekable: makeSeekable([[0, 30]]) }),
        { kind: 'NON_SEEKABLE', canBookmark: false, duration: 100 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 10, seekable: makeSeekable([[0, 7.9]]) }),
        { kind: 'NON_SEEKABLE', canBookmark: false, duration: 10 },
    );

    assert.deepEqual(
        probeStreamCapabilities({ duration: 1.5, seekable: makeSeekable([]) }),
        { kind: 'NON_SEEKABLE', canBookmark: false, duration: 1.5 },
    );

    assert.deepEqual(
        probeStreamCapabilities({
            duration: 100,
            seekable: {
                length: 1,
                start() { throw new Error('boom'); },
                end() { return 100; },
            },
        }),
        { kind: 'NON_SEEKABLE', canBookmark: false, duration: 100 },
    );

    for (const bad of [null, undefined, { duration: Infinity }, { duration: NaN }, { duration: 0 }, { duration: -5 }]) {
        assert.deepEqual(
            probeStreamCapabilities(bad),
            { kind: 'LIVE_STREAM', canBookmark: false, duration: Infinity },
        );
    }
});

test('syncMediaSession separates podcast seek* and music/bgm prev/next slots', () => {
    withMediaMetadata(() => {
        const fnPrev = () => {};
        const fnNext = () => {};
        const fnBack = () => {};
        const fnFwd = () => {};
        const fnSeekTo = () => {};
        const actions = {
            previoustrack: fnPrev,
            nexttrack: fnNext,
            seekbackward: fnBack,
            seekforward: fnFwd,
            seekto: fnSeekTo,
        };

        const pVod = makeNav();
        syncMediaSession({
            audio: makeAudio({ duration: 120, currentTime: 250, playbackRate: 1.5 }),
            mode: 'podcast',
            streamKind: 'SEEKABLE_VOD',
            metadata: { title: 'Ep 1', artist: 'Host', album: 'Show' },
            actions,
            nav: pVod.nav,
        });
        assert.equal(pVod.ms.metadata.title, 'Ep 1');
        assert.equal(pVod.ms.metadata.artist, 'Host');
        assert.equal(pVod.ms.metadata.album, 'Show');
        assert.equal(pVod.handlers.get('previoustrack'), null);
        assert.equal(pVod.handlers.get('nexttrack'), null);
        assert.equal(pVod.handlers.get('seekbackward'), fnBack);
        assert.equal(pVod.handlers.get('seekforward'), fnFwd);
        assert.equal(pVod.handlers.get('seekto'), fnSeekTo);
        assert.deepEqual(pVod.positionCalls.at(-1), {
            duration: 120,
            playbackRate: 1.5,
            position: 120,
        });

        const pNeg = makeNav();
        syncMediaSession({
            audio: makeAudio({ duration: 120, currentTime: -10, playbackRate: 1 }),
            mode: 'podcast',
            streamKind: 'SEEKABLE_VOD',
            actions,
            nav: pNeg.nav,
        });
        assert.deepEqual(pNeg.positionCalls.at(-1), {
            duration: 120,
            playbackRate: 1,
            position: 0,
        });

        for (const kind of ['NON_SEEKABLE', 'LIVE_STREAM']) {
            const pOther = makeNav();
            syncMediaSession({
                audio: makeAudio({ duration: kind === 'LIVE_STREAM' ? Infinity : 120 }),
                mode: 'podcast',
                streamKind: kind,
                actions,
                nav: pOther.nav,
            });
            assert.equal(pOther.handlers.get('previoustrack'), null);
            assert.equal(pOther.handlers.get('nexttrack'), null);
            assert.equal(pOther.handlers.get('seekbackward'), null);
            assert.equal(pOther.handlers.get('seekforward'), null);
            assert.equal(pOther.handlers.get('seekto'), null);
            assert.equal(pOther.positionCalls.at(-1), null);
        }

        const pZeroRate = makeNav();
        syncMediaSession({
            audio: makeAudio({ duration: 120, currentTime: 30, playbackRate: 0 }),
            mode: 'podcast',
            streamKind: 'SEEKABLE_VOD',
            actions,
            nav: pZeroRate.nav,
        });
        assert.equal(pZeroRate.positionCalls.at(-1), null);

        for (const mode of ['music', 'bgm']) {
            const m = makeNav();
            syncMediaSession({
                audio: makeAudio({ duration: 180, currentTime: 20 }),
                mode,
                streamKind: 'SEEKABLE_VOD',
                actions,
                nav: m.nav,
            });
            assert.equal(m.handlers.get('seekbackward'), null);
            assert.equal(m.handlers.get('seekforward'), null);
            assert.equal(m.handlers.get('seekto'), null);
            assert.equal(m.handlers.get('previoustrack'), fnPrev);
            assert.equal(m.handlers.get('nexttrack'), fnNext);
        }

        const cleared = makeNav();
        syncMediaSession({ mode: 'none', actions, nav: cleared.nav });
        for (const slot of ['previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto']) {
            assert.equal(cleared.handlers.get(slot), null);
        }
        assert.equal(cleared.positionCalls.at(-1), null);
        assert.equal(cleared.ms.metadata, null);
    });

    assert.doesNotThrow(() => {
        syncMediaSession({
            mode: 'music',
            nav: {
                get mediaSession() { throw new Error('blocked'); },
            },
        });
    });
});

test('claimOwner yields previous owner safely, invalidates old tokens, and releaseOwner resets state', () => {
    const f = makeSessionFixture({ audioOpts: { readyState: 0, duration: 200 } });
    const yielded = [];
    let reentrantDone = false;

    const musicClaim = f.session.claimOwner('music', {
        itemId: 'track-1',
        title: 'Song A',
        onYield(nextOwner) {
            yielded.push(nextOwner);
            if (!reentrantDone) {
                reentrantDone = true;
                assert.equal(f.session.releaseOwner('music'), true);
            }
        },
    });
    assert.equal(musicClaim.isCurrent(), true);
    assert.equal(f.session.getState().streamKind, 'NON_SEEKABLE');
    assert.equal(f.session.getState().canBookmark, false);
    assert.equal(f.session.getState().duration, 0);

    const podcastClaim = f.session.claimOwner('podcast', {
        itemId: 'ep-42',
        title: 'Episode 42',
        onYield(nextOwner) {
            yielded.push(`podcast->${nextOwner}`);
            throw new Error('yield error ignored');
        },
    });
    assert.deepEqual(yielded, ['podcast']);
    assert.equal(musicClaim.isCurrent(), false);
    assert.equal(podcastClaim.isCurrent(), true);
    assert.equal(f.session.getState().owner, 'podcast');
    assert.equal(f.session.getState().itemId, 'ep-42');
    assert.equal(f.session.getState().title, 'Episode 42');
    assert.equal(f.session.getState().requestId, 2);

    assert.equal(f.session.releaseOwner('music'), false);
    assert.equal(f.session.releaseOwner('podcast'), true);
    assert.equal(podcastClaim.isCurrent(), false);
    assert.equal(f.session.getState().owner, 'none');
    assert.equal(f.session.getState().itemId, null);
    assert.equal(f.session.getState().title, '');
    assert.equal(f.session.getState().pauseReason, 'NONE');
    for (const slot of ['previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto']) {
        assert.equal(f.media.handlers.get(slot), null);
    }

    const bgmClaim = f.session.claimOwner('bgm', {
        itemId: 'rain',
        onYield(nextOwner) {
            yielded.push(`bgm->${nextOwner}`);
            throw new Error('yield error ignored');
        },
    });
    assert.equal(bgmClaim.isCurrent(), true);
    assert.deepEqual(yielded, ['podcast']);

    const musicClaim2 = f.session.claimOwner('music', { itemId: 'track-2' });
    assert.equal(musicClaim2.isCurrent(), true);
    assert.equal(bgmClaim.isCurrent(), false);
    assert.deepEqual(yielded, ['podcast', 'bgm->music']);
});

test('pauseReason arbitration controls shouldPreferDuckPause and canDuckResume', () => {
    const f = makeSessionFixture();

    f.session.claimOwner('music', { itemId: 'm1' });
    assert.equal(f.session.shouldPreferDuckPause(), false);

    f.session.claimOwner('bgm', { itemId: 'b1' });
    assert.equal(f.session.shouldPreferDuckPause(), false);

    f.session.claimOwner('podcast', { itemId: 'p1' });
    assert.equal(f.session.shouldPreferDuckPause(), true);
    assert.equal(f.session.canDuckResume(), false);

    assert.equal(f.session.setPauseReason('INVALID_REASON'), false);
    assert.equal(f.session.getState().pauseReason, 'NONE');

    assert.equal(f.session.setPauseReason('TTS_DUCK_PAUSE'), true);
    assert.equal(f.session.canDuckResume(), true);

    assert.equal(f.session.setPauseReason('USER_PAUSE'), true);
    assert.equal(f.session.canDuckResume(), false);

    assert.equal(f.session.setPauseReason('TTS_DUCK_PAUSE'), true);
    assert.equal(f.session.canDuckResume(), true);

    assert.equal(f.session.setPauseReason('TAB_PREEMPTED'), true);
    assert.equal(f.session.getState().hasTabClaim, false);
    assert.equal(f.session.canDuckResume(), false);

    assert.equal(f.session.setPauseReason('TTS_DUCK_PAUSE'), true);
    assert.equal(f.session.getState().hasTabClaim, false);
    assert.equal(f.session.canDuckResume(), false);

    assert.equal(f.session.setPauseReason('NONE'), true);
    assert.equal(f.session.getState().hasTabClaim, true);

    // play/playing resets non-duck pauseReason, keeps TTS_DUCK_PAUSE
    f.session.setPauseReason('OS_INTERRUPT');
    f.audio.dispatchEvent(new Event('play'));
    assert.equal(f.session.getState().pauseReason, 'NONE');
    assert.equal(f.session.getState().hasTabClaim, true);

    f.session.setPauseReason('TTS_DUCK_PAUSE');
    f.audio.dispatchEvent(new Event('playing'));
    assert.equal(f.session.getState().pauseReason, 'TTS_DUCK_PAUSE');
});

test('seekBy and seekTo clamp for VOD and no-op for NON_SEEKABLE / LIVE_STREAM', () => {
    const f = makeSessionFixture({
        audioOpts: {
            duration: 120,
            currentTime: 10,
            readyState: 1,
            seekable: makeSeekable([[0, 120]]),
        },
    });
    f.session.claimOwner('podcast', { itemId: 'ep-1' });
    assert.equal(f.session.getState().streamKind, 'SEEKABLE_VOD');

    assert.equal(f.session.seekBy(-25), true);
    assert.equal(f.audio.currentTime, 0);

    assert.equal(f.session.seekTo(90), true);
    assert.equal(f.audio.currentTime, 90);

    assert.equal(f.session.seekBy(60), true);
    assert.equal(f.audio.currentTime, 120);

    assert.equal(f.session.seekTo(NaN), false);
    assert.equal(f.audio.currentTime, 120);

    f.audio.seekable = makeSeekable([]);
    f.audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(f.session.getState().streamKind, 'NON_SEEKABLE');
    f.audio.currentTime = 40;
    assert.equal(f.session.seekBy(15), false);
    assert.equal(f.session.seekTo(80), false);
    assert.equal(f.audio.currentTime, 40);

    f.audio.duration = Infinity;
    f.session.refreshCapabilities();
    assert.equal(f.session.getState().streamKind, 'LIVE_STREAM');
    assert.equal(f.session.seekBy(10), false);
    assert.equal(f.session.seekTo(5), false);
    assert.equal(f.audio.currentTime, 40);
});

test('timeupdate throttles at 2500ms while pause, seeked, and ended tick immediately', () => {
    const f = makeSessionFixture({
        startTime: 1000,
        audioOpts: { duration: 300, currentTime: 5, readyState: 1 },
    });
    f.session.claimOwner('podcast', { itemId: 'ep-7' });

    f.audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(f.bookmarks.length, 1);
    assert.equal(f.bookmarks[0].position, 5);
    assert.equal(f.bookmarks[0].ended, false);

    f.audio.currentTime = 12;
    f.advance(2499);
    f.audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(f.bookmarks.length, 1);

    f.advance(1);
    f.audio.dispatchEvent(new Event('timeupdate'));
    assert.equal(f.bookmarks.length, 2);
    assert.equal(f.bookmarks[1].position, 12);

    f.audio.currentTime = 15;
    f.advance(100);
    f.audio.dispatchEvent(new Event('pause'));
    assert.equal(f.bookmarks.length, 3);
    assert.equal(f.bookmarks[2].position, 15);
    assert.equal(f.bookmarks[2].ended, false);

    f.audio.currentTime = 50;
    f.advance(100);
    f.audio.dispatchEvent(new Event('seeked'));
    assert.equal(f.bookmarks.length, 4);
    assert.equal(f.bookmarks[3].position, 50);
    assert.equal(f.media.positionCalls.at(-1)?.position, 50);

    f.audio.currentTime = 300;
    f.advance(100);
    f.audio.dispatchEvent(new Event('ended'));
    assert.equal(f.bookmarks.length, 5);
    assert.equal(f.bookmarks[4].position, 300);
    assert.equal(f.bookmarks[4].ended, true);
});

test('foreground calibration detects OS_INTERRUPT, bookmarks podcast VOD only, and dispose cleans up', () => {
    const f = makeSessionFixture({
        audioOpts: { duration: 180, currentTime: 42, paused: true, readyState: 1 },
        visibilityState: 'hidden',
    });
    f.session.claimOwner('podcast', { itemId: 'ep-9' });

    // Hidden visibilitychange keeps pauseReason NONE and flushes podcast VOD bookmark.
    f.doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(f.session.getState().pauseReason, 'NONE');
    assert.equal(f.bookmarks.length, 1);
    assert.equal(f.bookmarks[0].owner, 'podcast');
    assert.equal(f.bookmarks[0].position, 42);

    // Visible visibilitychange marks OS_INTERRUPT and emits podcast VOD bookmark.
    f.doc.visibilityState = 'visible';
    f.doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(f.session.getState().pauseReason, 'OS_INTERRUPT');
    assert.equal(f.bookmarks.length, 2);
    assert.equal(f.bookmarks[1].owner, 'podcast');
    assert.equal(f.bookmarks[1].position, 42);

    // Reset and verify pageshow/focus trigger calibration for music without bookmarking.
    f.session.claimOwner('music', { itemId: 'song-2' });
    f.bookmarks.length = 0;
    f.win.dispatchEvent(new Event('focus'));
    assert.equal(f.session.getState().pauseReason, 'OS_INTERRUPT');
    assert.equal(f.bookmarks.length, 0);

    // Dispose removes all listeners and clears MediaSession.
    f.session.dispose();
    f.session.dispose();
    for (const type of ['loadedmetadata', 'play', 'playing', 'timeupdate', 'pause', 'seeked', 'ended', 'ratechange']) {
        assert.equal(getEventListeners(f.audio, type).length, 0);
    }
    assert.equal(getEventListeners(f.doc, 'visibilitychange').length, 0);
    assert.equal(getEventListeners(f.win, 'pageshow').length, 0);
    assert.equal(getEventListeners(f.win, 'focus').length, 0);
    for (const slot of ['previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto']) {
        assert.equal(f.media.handlers.get(slot), null);
    }
});

test('R2 claimOwner flushes outgoing podcast bookmark before switching to bgm, music, or another episode', () => {
    const f = makeSessionFixture({
        audioOpts: { duration: 600, currentTime: 123, readyState: 1, seekable: makeSeekable([[0, 600]]) },
    });
    f.session.claimOwner('podcast', { itemId: 'ep-1' });
    f.audio.currentTime = 123;
    f.session.claimOwner('bgm', { itemId: 'rain' });
    assert.equal(f.bookmarks.length, 1);
    assert.equal(f.bookmarks[0].itemId, 'ep-1');
    assert.equal(f.bookmarks[0].position, 123);

    f.session.claimOwner('podcast', { itemId: 'ep-2' });
    f.audio.currentTime = 45;
    f.session.claimOwner('music', { itemId: 'song-1' });
    assert.equal(f.bookmarks.length, 2);
    assert.equal(f.bookmarks[1].itemId, 'ep-2');
    assert.equal(f.bookmarks[1].position, 45);

    f.session.claimOwner('podcast', { itemId: 'ep-3' });
    f.audio.currentTime = 88;
    f.session.claimOwner('podcast', { itemId: 'ep-4' });
    assert.equal(f.bookmarks.length, 3);
    assert.equal(f.bookmarks[2].itemId, 'ep-3');
    assert.equal(f.bookmarks[2].position, 88);
});

test('R3 delayed seekable range updates streamKind on canplay/progress and enables seekTo', () => {
    const f = makeSessionFixture({
        audioOpts: { duration: 300, currentTime: 0, readyState: 1, seekable: makeSeekable([]) },
    });
    f.session.claimOwner('podcast', { itemId: 'ep-slow' });
    f.audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(f.session.getState().streamKind, 'NON_SEEKABLE');
    assert.equal(f.session.seekTo(120), false);

    // Seekable range arrives later on canplay
    f.audio.seekable = makeSeekable([[0, 300]]);
    f.audio.dispatchEvent(new Event('canplay'));
    assert.equal(f.session.getState().streamKind, 'SEEKABLE_VOD');
    assert.equal(f.session.getState().canBookmark, true);
    assert.equal(f.session.seekTo(120), true);
    assert.equal(f.audio.currentTime, 120);

    // Same transition via progress event
    f.audio.seekable = makeSeekable([]);
    f.session.refreshCapabilities();
    assert.equal(f.session.getState().streamKind, 'NON_SEEKABLE');
    f.audio.seekable = makeSeekable([[0, 300]]);
    f.audio.dispatchEvent(new Event('progress'));
    assert.equal(f.session.getState().streamKind, 'SEEKABLE_VOD');
    assert.equal(f.session.seekTo(200), true);
    assert.equal(f.audio.currentTime, 200);
});

test('PODCAST_RATES exposes exact supported playback speeds', () => {
    assert.deepEqual([...PODCAST_RATES], [0.75, 1, 1.25, 1.5, 2]);
});

test('createAudioSession initializes preservesPitch with webkitPreservesPitch fallback', () => {
    const stdAudio = Object.assign(makeAudio(), {
        preservesPitch: false,
        webkitPreservesPitch: false,
    });
    createAudioSession({ audio: stdAudio, win: new EventTarget(), doc: new EventTarget(), nav: makeNav().nav });
    assert.equal(stdAudio.preservesPitch, true);
    assert.equal(stdAudio.webkitPreservesPitch, false);

    const webkitAudio = Object.assign(makeAudio(), { webkitPreservesPitch: false });
    createAudioSession({ audio: webkitAudio, win: new EventTarget(), doc: new EventTarget(), nav: makeNav().nav });
    assert.equal(webkitAudio.webkitPreservesPitch, true);

    const throwingAudio = makeAudio();
    Object.defineProperty(throwingAudio, 'preservesPitch', {
        configurable: true,
        get() { return false; },
        set() { throw new Error('blocked'); },
    });
    assert.doesNotThrow(() => {
        createAudioSession({ audio: throwingAudio, win: new EventTarget(), doc: new EventTarget(), nav: makeNav().nav });
    });
});

test('setPodcastRate validates enum, persists preference, and applies only for podcast owner', () => {
    const fBadInit = makeSessionFixture({ initialPodcastRate: 3 });
    assert.equal(fBadInit.session.getPodcastRate(), 1);
    assert.equal(fBadInit.session.getState().playbackRate, 1);

    const f = makeSessionFixture({
        initialPodcastRate: 1.25,
        audioOpts: { duration: 300, currentTime: 10, readyState: 1 },
    });
    assert.equal(f.session.getPodcastRate(), 1.25);

    for (const invalid of [0, -1, 0.5, 1.1, 3, NaN, Infinity, '1.5', null, undefined]) {
        assert.equal(f.session.setPodcastRate(invalid), false);
    }
    assert.equal(f.session.getPodcastRate(), 1.25);

    // Non-podcast owners stay at 1x while preference is saved
    f.session.claimOwner('bgm', { itemId: 'rain' });
    assert.equal(f.session.setPodcastRate(1.5), true);
    assert.equal(f.session.getPodcastRate(), 1.5);
    assert.equal(f.audio.defaultPlaybackRate, 1);
    assert.equal(f.audio.playbackRate, 1);
    assert.equal(f.session.getState().playbackRate, 1);

    f.session.claimOwner('music', { itemId: 'song-1' });
    assert.equal(f.session.setPodcastRate(2), true);
    assert.equal(f.session.getPodcastRate(), 2);
    assert.equal(f.audio.defaultPlaybackRate, 1);
    assert.equal(f.audio.playbackRate, 1);
    assert.equal(f.session.getState().playbackRate, 1);

    // Podcast owner applies both defaultPlaybackRate and playbackRate
    f.session.claimOwner('podcast', { itemId: 'ep-1' });
    assert.equal(f.audio.defaultPlaybackRate, 2);
    assert.equal(f.audio.playbackRate, 2);
    assert.equal(f.session.getState().playbackRate, 2);

    assert.equal(f.session.setPodcastRate(0.75), true);
    assert.equal(f.audio.defaultPlaybackRate, 0.75);
    assert.equal(f.audio.playbackRate, 0.75);
    assert.equal(f.session.getState().playbackRate, 0.75);
    assert.equal(f.media.positionCalls.at(-1)?.playbackRate, 0.75);
});

test('switching podcast (1.5x) to bgm/music and releaseOwner reset rate to 1 and restore on return', () => {
    const f = makeSessionFixture({
        audioOpts: { duration: 300, currentTime: 30, readyState: 1 },
    });

    f.session.claimOwner('podcast', { itemId: 'ep-1' });
    assert.equal(f.session.setPodcastRate(1.5), true);
    assert.equal(f.audio.defaultPlaybackRate, 1.5);
    assert.equal(f.audio.playbackRate, 1.5);
    assert.equal(f.session.getState().playbackRate, 1.5);

    f.session.claimOwner('bgm', { itemId: 'forest' });
    assert.equal(f.audio.defaultPlaybackRate, 1);
    assert.equal(f.audio.playbackRate, 1);
    assert.equal(f.session.getState().playbackRate, 1);
    assert.equal(f.session.getPodcastRate(), 1.5);

    f.session.claimOwner('podcast', { itemId: 'ep-2' });
    assert.equal(f.audio.defaultPlaybackRate, 1.5);
    assert.equal(f.audio.playbackRate, 1.5);
    assert.equal(f.session.getState().playbackRate, 1.5);

    assert.equal(f.session.releaseOwner('podcast'), true);
    assert.equal(f.audio.defaultPlaybackRate, 1);
    assert.equal(f.audio.playbackRate, 1);
    assert.equal(f.session.getState().playbackRate, 1);
    assert.equal(f.session.getPodcastRate(), 1.5);
});

test('loadedmetadata and play idempotently reapply podcastRate after browser reset', () => {
    const audio = makeAudio({ duration: 300, currentTime: 0, readyState: 1 });
    let rate = 1;
    let rateWrites = 0;
    Object.defineProperty(audio, 'playbackRate', {
        configurable: true,
        get() { return rate; },
        set(val) {
            rateWrites += 1;
            rate = val;
        },
    });
    const media = makeNav();
    const session = createAudioSession({
        audio,
        win: new EventTarget(),
        doc: new EventTarget(),
        nav: media.nav,
        initialPodcastRate: 1.5,
    });

    session.claimOwner('podcast', { itemId: 'ep-1' });
    assert.equal(rate, 1.5);
    assert.equal(audio.defaultPlaybackRate, 1.5);
    const writesAfterClaim = rateWrites;

    // Idempotent when already at target rate
    audio.dispatchEvent(new Event('loadedmetadata'));
    audio.dispatchEvent(new Event('play'));
    assert.equal(rateWrites, writesAfterClaim);

    // Browser resets playbackRate to 1 on src swap before loadedmetadata
    rate = 1;
    audio.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(rate, 1.5);
    assert.equal(audio.defaultPlaybackRate, 1.5);
    assert.equal(rateWrites, writesAfterClaim + 1);

    // Browser resets playbackRate to 1 before play
    rate = 1;
    audio.dispatchEvent(new Event('play'));
    assert.equal(rate, 1.5);
    assert.equal(audio.defaultPlaybackRate, 1.5);
    assert.equal(rateWrites, writesAfterClaim + 2);
});

test('ratechange echoes browser-clamped real rate into state and MediaSession.setPositionState', () => {
    const f = makeSessionFixture({
        audioOpts: { duration: 240, currentTime: 60, readyState: 1 },
    });
    f.session.claimOwner('podcast', { itemId: 'ep-1' });
    f.session.setPodcastRate(2);
    f.states.length = 0;
    f.media.positionCalls.length = 0;

    // Simulate browser clamping playbackRate to 1.6 and firing ratechange
    f.audio.playbackRate = 1.6;
    f.audio.dispatchEvent(new Event('ratechange'));
    assert.equal(f.session.getState().playbackRate, 1.6);
    assert.equal(f.states.length, 1);
    assert.equal(f.states[0].playbackRate, 1.6);
    assert.deepEqual(f.media.positionCalls.at(-1), {
        duration: 240,
        playbackRate: 1.6,
        position: 60,
    });

    // Unchanged ratechange does not emit
    f.audio.dispatchEvent(new Event('ratechange'));
    assert.equal(f.states.length, 1);

    // Invalid rates (0, NaN) are ignored
    f.audio.playbackRate = 0;
    f.audio.dispatchEvent(new Event('ratechange'));
    assert.equal(f.session.getState().playbackRate, 1.6);
    assert.equal(f.states.length, 1);

    f.audio.playbackRate = NaN;
    f.audio.dispatchEvent(new Event('ratechange'));
    assert.equal(f.session.getState().playbackRate, 1.6);
    assert.equal(f.states.length, 1);
});

test('seekTo and seekBy work for bgm when streamKind is SEEKABLE_VOD', () => {
    const f = makeSessionFixture({
        audioOpts: {
            duration: 180,
            currentTime: 20,
            readyState: 1,
            seekable: makeSeekable([[0, 180]]),
        },
    });
    f.session.claimOwner('bgm', { itemId: 'rain-loop' });
    assert.equal(f.session.getState().streamKind, 'SEEKABLE_VOD');

    assert.equal(f.session.seekTo(90), true);
    assert.equal(f.audio.currentTime, 90);
    assert.equal(f.media.positionCalls.at(-1)?.position, 90);

    assert.equal(f.session.seekBy(30), true);
    assert.equal(f.audio.currentTime, 120);

    assert.equal(f.session.seekBy(100), true);
    assert.equal(f.audio.currentTime, 180);

    assert.equal(f.session.seekBy(-250), true);
    assert.equal(f.audio.currentTime, 0);
});
