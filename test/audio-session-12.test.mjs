import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioSession } from '../audio-session.mjs';
import {
    isStandalonePwa,
    probeStandaloneRestore,
    runStandaloneRestore,
} from '../standalone-restore.mjs';

function makeTarget() {
    const map = new Map();
    return {
        addEventListener(type, fn) {
            if (!map.has(type)) map.set(type, new Set());
            map.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            map.get(type)?.delete(fn);
        },
        emit(type) {
            for (const fn of [...(map.get(type) ?? [])]) fn({ type });
        },
        listenerCount(type) {
            return map.get(type)?.size ?? 0;
        },
    };
}

function makeAudio({ duration = 120, seekableEnd = 120 } = {}) {
    let playCalls = 0;
    const base = makeTarget();
    return {
        ...base,
        paused: true,
        readyState: 1,
        duration,
        currentTime: 0,
        defaultPlaybackRate: 1,
        playbackRate: 1,
        preservesPitch: true,
        seekable: {
            length: 1,
            start: () => 0,
            end: () => seekableEnd,
        },
        play() {
            playCalls += 1;
            this.paused = false;
        },
        pause() {
            this.paused = true;
        },
        getPlayCalls() {
            return playCalls;
        },
    };
}

function makeMediaSession({ throwOnSet = false } = {}) {
    const handlers = new Map();
    let playbackState = 'none';
    const positions = [];
    return {
        metadata: null,
        get playbackState() {
            return playbackState;
        },
        set playbackState(value) {
            if (throwOnSet) throw new Error('blocked');
            playbackState = value;
        },
        setActionHandler(name, fn) {
            if (throwOnSet) throw new Error('unsupported');
            handlers.set(name, fn);
        },
        setPositionState(state) {
            if (throwOnSet) throw new Error('invalid');
            positions.push(state);
        },
        handlers,
        positions,
    };
}

test('unintended external pause marks SYSTEM_INTERRUPTED and never auto-plays', () => {
    const audio = makeAudio();
    const doc = { ...makeTarget(), visibilityState: 'visible' };
    const win = makeTarget();
    const nav = { mediaSession: makeMediaSession() };
    const session = createAudioSession({ audio, win, doc, nav });

    session.claimOwner('podcast', { itemId: 'ep-1', title: 'EP1' });
    audio.paused = false;
    audio.emit('play');
    assert.equal(session.getState().pauseReason, 'NONE');

    audio.paused = true;
    audio.emit('pause');

    assert.equal(session.getState().pauseReason, 'SYSTEM_INTERRUPTED');
    assert.equal(session.canDuckResume(), false);
    assert.equal(audio.getPlayCalls(), 0);
    session.dispose();
});

test('USER_PAUSE and TTS_DUCK_PAUSE preserve explicit pause intent', () => {
    const audio = makeAudio();
    const doc = { ...makeTarget(), visibilityState: 'visible' };
    const win = makeTarget();
    const nav = { mediaSession: makeMediaSession() };
    const session = createAudioSession({ audio, win, doc, nav });

    session.claimOwner('podcast', { itemId: 'ep-2' });
    session.setPauseReason('USER_PAUSE');
    audio.paused = true;
    audio.emit('pause');
    assert.equal(session.getState().pauseReason, 'USER_PAUSE');
    assert.equal(session.canDuckResume(), false);

    session.setPauseReason('TTS_DUCK_PAUSE');
    audio.emit('pause');
    assert.equal(session.getState().pauseReason, 'TTS_DUCK_PAUSE');
    assert.equal(session.canDuckResume(), true);

    session.setPauseReason('TAB_PREEMPTED');
    assert.equal(session.canDuckResume(), false);
    session.dispose();
});

test('navigator.audioSession sets playback type and tracks interrupted without auto-play', () => {
    const audio = makeAudio();
    const doc = { ...makeTarget(), visibilityState: 'visible' };
    const win = makeTarget();
    const audioSessionApi = {
        ...makeTarget(),
        type: 'auto',
        state: 'active',
    };
    const nav = { mediaSession: makeMediaSession(), audioSession: audioSessionApi };
    const session = createAudioSession({ audio, win, doc, nav });

    session.claimOwner('bgm', { itemId: 'bgm-1' });
    assert.equal(audioSessionApi.type, 'playback');
    assert.equal(session.canPlayNow(), true);

    audioSessionApi.state = 'interrupted';
    audioSessionApi.emit('statechange');
    assert.equal(session.getState().audioSessionState, 'interrupted');
    assert.equal(session.getState().pauseReason, 'SYSTEM_INTERRUPTED');
    assert.equal(session.canPlayNow(), false);

    audioSessionApi.state = 'active';
    audioSessionApi.emit('statechange');
    assert.equal(session.canPlayNow(), true);
    assert.equal(audio.getPlayCalls(), 0);

    session.dispose();
    assert.equal(audioSessionApi.listenerCount('statechange'), 0);
});

test('mediaSession.playbackState syncs across lifecycle and tolerates throwing APIs', () => {
    const audio = makeAudio();
    const doc = { ...makeTarget(), visibilityState: 'visible' };
    const win = makeTarget();
    const ms = makeMediaSession();
    const session = createAudioSession({ audio, win, doc, nav: { mediaSession: ms } });

    session.claimOwner('podcast', { itemId: 'ep-3' });
    assert.equal(ms.playbackState, 'paused');

    audio.paused = false;
    audio.emit('play');
    assert.equal(ms.playbackState, 'playing');

    audio.paused = true;
    audio.emit('pause');
    assert.equal(ms.playbackState, 'paused');

    audio.emit('ended');
    assert.equal(ms.playbackState, 'paused');

    session.releaseOwner('podcast');
    assert.equal(ms.playbackState, 'none');
    session.dispose();

    const faultySession = createAudioSession({
        audio: makeAudio(),
        win: makeTarget(),
        doc: { ...makeTarget(), visibilityState: 'visible' },
        nav: { mediaSession: makeMediaSession({ throwOnSet: true }) },
    });
    assert.doesNotThrow(() => {
        faultySession.claimOwner('podcast', { itemId: 'ep-err' });
        faultySession.releaseOwner('podcast');
        faultySession.dispose();
    });
});

test('pause, visibilitychange(hidden), and pagehide flush podcast bookmarks immediately', () => {
    const audio = makeAudio();
    const doc = { ...makeTarget(), visibilityState: 'visible' };
    const win = makeTarget();
    const ticks = [];
    const session = createAudioSession({
        audio,
        win,
        doc,
        nav: { mediaSession: makeMediaSession() },
        onBookmarkTick: (tick) => ticks.push(tick),
    });

    session.claimOwner('podcast', { itemId: 'ep-4' });
    audio.currentTime = 12;
    audio.paused = true;
    audio.emit('pause');

    audio.currentTime = 24;
    doc.visibilityState = 'hidden';
    doc.emit('visibilitychange');

    audio.currentTime = 36;
    win.emit('pagehide');

    assert.deepEqual(
        ticks.map((t) => t.position),
        [12, 24, 36],
    );
    session.dispose();
    assert.equal(win.listenerCount('pagehide'), 0);
});

test('standalone-restore detects display-mode and iOS navigator.standalone across all branches', async () => {
    const normalWin = { matchMedia: () => ({ matches: false }) };
    const standaloneWin = { matchMedia: () => ({ matches: true }) };

    assert.equal(isStandalonePwa({ win: normalWin, nav: {} }), false);
    assert.equal(isStandalonePwa({ win: standaloneWin, nav: {} }), true);
    assert.equal(isStandalonePwa({ win: normalWin, nav: { standalone: true } }), true);

    const nonStandalone = await probeStandaloneRestore({
        win: normalWin,
        nav: {},
        localCount: 0,
        probeRecovery: async () => { throw new Error('should not call'); },
    });
    assert.deepEqual(nonStandalone, {
        isStandalone: false,
        shouldRestore: false,
        count: 0,
        snapshot: null,
        showLocalBgmHint: false,
    });

    const hasLocal = await probeStandaloneRestore({
        win: standaloneWin,
        nav: {},
        localCount: 5,
        probeRecovery: async () => { throw new Error('should not call'); },
    });
    assert.equal(hasLocal.isStandalone, true);
    assert.equal(hasLocal.shouldRestore, false);
    assert.equal(hasLocal.showLocalBgmHint, true);

    const fakeSnapshot = { revision: 2, payload: { letters: [{ id: 'a' }] } };
    let applied = null;
    const restored = await runStandaloneRestore({
        win: normalWin,
        nav: { standalone: true },
        getLocalCount: async () => 0,
        probeRecovery: async () => ({ count: 1, snapshot: fakeSnapshot }),
        applySnapshot: async (snap) => { applied = snap; },
    });
    assert.deepEqual(restored, { restored: true, count: 1, showLocalBgmHint: true });
    assert.equal(applied, fakeSnapshot);

    const failedProbe = await probeStandaloneRestore({
        win: standaloneWin,
        nav: {},
        localCount: 0,
        probeRecovery: async () => { throw new Error('network error'); },
    });
    assert.equal(failedProbe.isStandalone, true);
    assert.equal(failedProbe.shouldRestore, false);
    assert.equal(failedProbe.showLocalBgmHint, true);

    const emptyRemote = await probeStandaloneRestore({
        win: standaloneWin,
        nav: {},
        localCount: 0,
        probeRecovery: async () => ({ count: 0, snapshot: null }),
    });
    assert.equal(emptyRemote.shouldRestore, false);
});
