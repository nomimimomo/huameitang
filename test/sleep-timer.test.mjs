import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import {
    createSleepTimer, probeWritableVolume, SLEEP_TIMER_PRESETS, SLEEP_TIMER_MODES,
} from '../sleep-timer.mjs';

const key = 'hmt:sleep-timer:v1';
const start = 1700000000000;
const emit = (target, name) => target.dispatchEvent(new Event(name));

function setup(options = {}) {
    const audio = new EventTarget(), doc = new EventTarget();
    const jobs = new Map(), data = new Map();
    const writes = [], pauses = [], expired = [], states = [];
    let volume = 0.8, time = start, id = 0;
    Object.defineProperty(audio, 'volume', {
        get: () => volume,
        set(value) { writes.push(value); volume = value; },
    });
    audio.pause = () => { pauses.push(volume); emit(audio, 'pause'); };
    const create = () => createSleepTimer({
        audio, doc, now: () => time,
        storage: {
            getItem: k => data.get(k),
            setItem: (k, v) => data.set(k, v),
            removeItem: k => data.delete(k),
        },
        setTimeoutFn(fn, ms) { jobs.set(++id, { fn, ms }); return id; },
        clearTimeoutFn: token => jobs.delete(token),
        onExpire: value => expired.push(value),
        onStateChange: state => states.push(state),
        ...options,
    });
    return {
        audio, doc, jobs, data, writes, pauses, expired, states, create, timer: create(),
        at(ms) { time = start + ms; },
        tick(ms) { time = start + ms; emit(audio, 'timeupdate'); },
        wake(expectedDelay) {
            assert.equal(jobs.size, 1);
            const [[token, { fn, ms }]] = jobs;
            assert.equal(ms, expectedDelay);
            jobs.delete(token);
            fn();
        },
    };
}

test('presets and modes are immutable', () => {
    assert.deepEqual(SLEEP_TIMER_PRESETS, [15, 30, 45, 60]);
    assert.deepEqual(Object.values(SLEEP_TIMER_MODES), ['off', 'time', 'end_of_episode']);
    assert.ok(Object.isFrozen(SLEEP_TIMER_PRESETS) && Object.isFrozen(SLEEP_TIMER_MODES));
});

test('timeupdate expires once despite a throttled timeout', () => {
    const f = setup();
    f.timer.setMinutes(1);
    f.tick(60001);
    f.tick(70000);
    assert.deepEqual(f.pauses, [0.8]);
    assert.deepEqual(f.expired, [{ mode: 'time', preventAutoNext: false }]);
    assert.deepEqual(f.states.map(s => s.mode), ['time', 'off']);
    assert.equal(f.jobs.size, 0);
    assert.equal(f.data.size, 0);
});

test('only visible rechecks an overdue timer', () => {
    const f = setup();
    f.timer.setMinutes(1);
    f.at(60000);
    f.doc.visibilityState = 'hidden';
    emit(f.doc, 'visibilitychange');
    assert.equal(f.expired.length, 0);
    f.doc.visibilityState = 'visible';
    emit(f.doc, 'visibilitychange');
    assert.equal(f.pauses.length, 1);
    assert.equal(f.timer.getState().active, false);
});

test('one fallback alarm follows the absolute deadline even after an early wake', () => {
    const f = setup();
    f.timer.setMinutes(1);
    f.at(20000);
    f.wake(60000);
    assert.equal(f.pauses.length, 0);
    f.at(60000);
    f.wake(40000);
    assert.equal(f.pauses.length, 1);
    assert.equal(f.jobs.size, 0);
});

test('episode guard survives manual pause and restart, then suppresses auto-next once', () => {
    const f = setup();
    f.timer.setMinutes(1);
    f.timer.setEndOfEpisode();
    assert.equal(f.jobs.size, 0);
    assert.deepEqual(JSON.parse(f.data.get(key)), { mode: 'end_of_episode', deadlineMs: null });
    f.audio.pause();
    assert.deepEqual(f.expired, []);
    f.timer.dispose();
    const timer = f.create();
    let next = 0;
    const playNext = event => { if (!timer.shouldPreventAutoNext(event)) next++; };
    f.audio.addEventListener('ended', playNext, { capture: true });
    assert.equal(timer.shouldPreventAutoNext(), true);
    emit(f.audio, 'ended');
    assert.equal(next, 0);
    assert.deepEqual(f.expired, [{ mode: 'end_of_episode', preventAutoNext: true }]);
    assert.equal(timer.shouldPreventAutoNext(), false);
    assert.equal(f.data.size, 0);
    emit(f.audio, 'ended');
    assert.equal(next, 1);
    assert.equal(f.expired.length, 1);
});

test('eight-second fade uses the initial volume and restores immediately after pause', () => {
    const f = setup({ isVolumeWritable: true });
    f.timer.setMinutes(1);
    f.tick(51999);
    assert.deepEqual(f.writes, []);
    for (const [ms, volume] of [[52000, 0.8], [56000, 0.4], [58000, 0.2]]) {
        f.tick(ms);
        assert.equal(f.audio.volume, volume);
    }
    f.tick(60000);
    assert.deepEqual(f.pauses, [0.2]);
    assert.equal(f.audio.volume, 0.8);
});

test('cancel and mode replacement undo a fade', () => {
    const f = setup({ isVolumeWritable: () => true });
    for (const action of ['cancel', 'setEndOfEpisode']) {
        f.at(0);
        f.timer.setMinutes(1);
        f.tick(56000);
        assert.equal(f.audio.volume, 0.4);
        f.timer[action]();
        assert.equal(f.audio.volume, 0.8);
        assert.equal(f.jobs.size, 0);
    }
    assert.equal(f.pauses.length, 0);
});

test('CSS volume lock bypasses even the probe write', async () => {
    const f = setup({ isVolumeWritable: false });
    let query;
    assert.equal(await probeWritableVolume(f.audio, {
        cssSupports: q => { query = q; return true; },
    }), false);
    assert.equal(query, 'selector(:volume-locked)');
    f.timer.setMinutes(1);
    f.tick(56000);
    f.tick(60000);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.pauses, [0.8]);
});

test('a transient synchronous echo fails async readback, timer then writes nothing', async () => {
    const f = setup({ isVolumeWritable: false });
    let observed;
    const writable = await probeWritableVolume(f.audio, {
        cssSupports: () => false,
        async delay(ms) {
            observed = [ms, f.audio.volume];
            await new Promise(resolve => setTimeout(resolve, ms));
            f.audio.volume = 0.8;
        },
    });
    assert.equal(observed[0], 0);
    assert.notEqual(observed[1], 0.8);
    assert.equal(writable, false);
    assert.equal(f.audio.volume, 0.8);
    const before = f.writes.length;
    f.timer.setMinutes(1);
    f.tick(59000);
    f.tick(60000);
    assert.equal(f.writes.length, before);
    assert.deepEqual(f.pauses, [0.8]);
});

test('probe restores both volume boundaries and handles a rejected delay', async () => {
    for (const volume of [0, 1]) {
        const audio = { volume };
        assert.equal(await probeWritableVolume(audio), true);
        assert.equal(audio.volume, volume);
        assert.equal(await probeWritableVolume(audio, { delay: async () => { throw Error(); } }), false);
        assert.equal(audio.volume, volume);
    }
});

test('restart preserves the exact deadline and silently clears an expired record', () => {
    const f = setup();
    f.timer.setMinutes(15);
    const deadlineMs = start + 900000;
    assert.deepEqual(JSON.parse(f.data.get(key)), { mode: 'time', deadlineMs });
    f.timer.dispose();
    f.at(300000);
    const restored = f.create();
    assert.deepEqual(restored.getState(), { mode: 'time', active: true, deadlineMs, remainingMs: 600000 });
    restored.dispose();
    f.at(900000);
    assert.deepEqual(f.create().getState(), { mode: 'off', active: false, deadlineMs: null, remainingMs: null });
    assert.equal(f.data.size, 0);
    assert.equal(f.jobs.size, 0);
    assert.deepEqual(f.pauses, []);
    assert.deepEqual(f.expired, []);
});

test('dispose restores volume, detaches all three listeners and disables future scheduling', () => {
    const f = setup({ isVolumeWritable: true });
    f.timer.setMinutes(1);
    f.tick(56000);
    assert.equal(f.audio.volume, 0.4);
    f.timer.dispose();
    f.timer.dispose();
    f.timer.setMinutes(2);
    assert.equal(f.audio.volume, 0.8);
    assert.equal(f.jobs.size, 0);
    for (const [target, event] of [[f.audio, 'ended'], [f.audio, 'timeupdate'], [f.doc, 'visibilitychange']]) {
        assert.equal(getEventListeners(target, event).length, 0);
    }
});

test('DOM dispatch keeps the no-argument veto for listeners before and after the timer', () => {
    for (const first of [true, false]) {
        const handlers = new Set();
        const audio = {
            addEventListener(name, fn) { if (name === 'ended') handlers.add(fn); },
            removeEventListener(name, fn) { if (name === 'ended') handlers.delete(fn); },
        };
        function end() {
            const event = { eventPhase: 2 };
            for (const fn of handlers) fn(event);
            event.eventPhase = 0;
        }
        let next = 0;
        const advance = () => { if (!timer.shouldPreventAutoNext()) next++; };
        if (first) handlers.add(advance);
        const timer = createSleepTimer({ audio, storage: null });
        if (!first) handlers.add(advance);
        timer.setEndOfEpisode();
        end();
        assert.equal(next, 0);
        assert.equal(timer.shouldPreventAutoNext(), false);
        end();
        assert.equal(next, 1);
        timer.dispose();
    }
});
