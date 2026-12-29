import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createAudioDucking } from '../audio-ducking.mjs';

function fixture({ late = false, mode, pauseFallback, paused = false, duckRatio } = {}) {
    let now = 0, id = 0, volume = 0.8;
    const jobs = new Map();
    const schedule = (fn, delay, period) => {
        jobs.set(++id, { fn, at: now + delay, period });
        return id;
    };
    const cancel = key => jobs.delete(key);
    function tick(ms) {
        const end = now + ms;
        while (jobs.size) {
            const [key, job] = [...jobs].sort((a, b) => a[1].at - b[1].at)[0];
            if (job.at > end) break;
            now = job.at;
            if (job.period) job.at += job.period;
            else cancel(key);
            job.fn(now);
        }
        now = end;
    }
    const speech = Object.assign(new EventTarget(), { paused: true });
    const state = { base: volume, enabled: true, writes: 0, plays: 0, pauses: 0, jobs, tick, speech };
    const musicAudio = {
        paused,
        get volume() { return volume; },
        set volume(v) {
            state.writes++;
            if (mode === 'throw') throw new TypeError();
            if (mode !== 'ignore') volume = v;
        },
        pause() { this.paused = true; state.pauses++; },
        play() { this.paused = false; state.plays++; return Promise.resolve(); },
    };
    const win = {
        performance: { now: () => now },
        requestAnimationFrame: fn => schedule(fn, 10),
        setTimeout: schedule, setInterval: (fn, ms) => schedule(fn, ms, ms),
        clearTimeout: cancel, clearInterval: cancel, cancelAnimationFrame: cancel,
        MutationObserver: class {
            constructor(fn) { state.notify = fn; }
            observe(target, options) {
                assert.equal(target, doc.body);
                assert.deepEqual(options, { childList: true });
                state.observing = true;
            }
            disconnect() { state.observing = false; }
        },
    };
    const doc = {
        body: {}, defaultView: win,
        getElementById(key) {
            assert.equal(key, 'tts_audio');
            return state.present ? speech : null;
        },
    };
    state.present = !late;
    const api = createAudioDucking({
        doc, musicAudio, pauseFallback, duckRatio,
        getBaseVolume: () => state.base, isEnabled: () => state.enabled,
    });
    return Object.assign(state, api, {
        musicAudio, win,
        play(src = 'blob:fiction') {
            Object.assign(speech, { currentSrc: src, paused: false, ended: false });
            speech.dispatchEvent(new Event('playing'));
        },
        stop(type = 'ended') {
            speech.paused = true;
            speech.dispatchEvent(new Event(type));
        },
    });
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('one-shot body observer, empty source, unlock sound and disabled playback', () => {
    const f = fixture({ late: true });
    f.notify();
    assert.equal(f.observing, true);
    f.present = true;
    f.notify();
    assert.equal(f.observing, false);
    f.play('');
    f.play('https://fiction.invalid/sounds/silence.mp3');
    f.enabled = false;
    f.play();
    f.tick(2000);
    assert.equal(f.writes, 0);
    f.enabled = true;
    f.play();
    f.tick(100);
    assert.ok(f.musicAudio.volume < .8 && f.musicAudio.volume > .176);
    f.tick(100);
    near(f.musicAudio.volume, .176);
    assert.equal(f.base, .8);
    f.dispose();
});

for (const type of ['ended', 'pause', 'emptied', 'abort', 'error']) {
    test(type + ' holds 900 ms then restores the latest base over 450 ms', () => {
        const f = fixture({ duckRatio: .25 });
        f.play();
        f.tick(600);
        f.stop(type);
        f.tick(900);
        near(f.musicAudio.volume, .2);
        f.tick(250);
        assert.ok(f.musicAudio.volume > .2 && f.musicAudio.volume < .8);
        f.base = .6;
        f.tick(200);
        near(f.musicAudio.volume, .6);
        assert.equal(f.jobs.size, 0);
    });
}

for (const gap of [850, 1000, 1200, 1900]) {
    test(`next segment after ${gap} ms cancels any remaining release`, () => {
        const f = fixture();
        f.play();
        f.tick(300);
        f.stop();
        f.tick(gap);
        const before = f.musicAudio.volume;
        if (gap <= 1000) assert.ok(before >= .17599 && before < .185);
        else if (gap < 1350) assert.ok(before > .185 && before < .8);
        else near(before, .8);
        const stale = [...f.jobs.values()].find(job => job.at === 310 + gap);
        f.play();
        stale?.fn(310 + gap);
        near(f.musicAudio.volume, before);
        f.tick(200);
        near(f.musicAudio.volume, .176);
        f.tick(3100);
        near(f.musicAudio.volume, .176);
        f.dispose();
    });
}

test('watchdog recovers missed stops and disabled ducking without interrupting long speech', () => {
    const f = fixture();
    f.play();
    f.tick(4500);
    near(f.musicAudio.volume, .176);
    f.speech.paused = true;
    f.tick(1500);
    near(f.musicAudio.volume, .8);
    f.play();
    f.tick(300);
    f.enabled = false;
    f.tick(1200);
    near(f.musicAudio.volume, .8);
    assert.equal(f.jobs.size, 0);
});

test('suspended animation frames cannot strand a release', () => {
    const f = fixture();
    f.play();
    f.tick(200);
    f.win.requestAnimationFrame = () => 12345;
    f.stop();
    f.tick(1350);
    near(f.musicAudio.volume, .8);
    assert.equal(f.jobs.size, 0);
});

for (const mode of ['ignore', 'throw']) {
    test(mode + ' volume writes disable ramps and only resume music paused by this controller', () => {
        for (const [pauseFallback, paused, expected] of [[false,false,0], [true,true,0], [true,false,1]]) {
            const f = fixture({ mode, pauseFallback, paused });
            f.play();
            f.tick(200);
            f.stop();
            f.tick(1000);
            assert.equal(f.plays, 0);
            f.play();
            f.tick(200);
            f.stop('abort');
            f.tick(1350);
            assert.equal(f.writes, 1);
            assert.equal(f.pauses, expected);
            assert.equal(f.plays, expected);
            assert.equal(f.jobs.size, 0);
        }
    });
}

test('restoreNow allows reuse, dispose clears frames, timers, listeners and pending observation', () => {
    const late = fixture({ late: true });
    late.dispose();
    assert.equal(late.observing, false);
    const f = fixture();
    f.play();
    f.tick(50);
    f.restoreNow();
    near(f.musicAudio.volume, .8);
    assert.equal(f.jobs.size, 0);
    f.play();
    f.tick(100);
    assert.ok(f.musicAudio.volume < .8);
    f.stop();
    f.dispose();
    f.dispose();
    near(f.musicAudio.volume, .8);
    for (const type of ['playing', 'ended', 'pause', 'emptied', 'abort', 'error']) {
        assert.equal(getEventListeners(f.speech, type).length, 0);
    }
    f.play();
    assert.equal(f.jobs.size, 0);
});
