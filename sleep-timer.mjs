export const SLEEP_TIMER_PRESETS = Object.freeze([15, 30, 45, 60]);
export const SLEEP_TIMER_MODES = Object.freeze({
    OFF: 'off', TIME: 'time', END_OF_EPISODE: 'end_of_episode',
});
const { OFF, TIME, END_OF_EPISODE } = SLEEP_TIMER_MODES;

export async function probeWritableVolume(audio, {
    cssSupports = globalThis.CSS?.supports?.bind(globalThis.CSS),
    delay = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
    try {
        if (cssSupports?.('selector(:volume-locked)')) return false;
        const original = audio.volume;
        if (!(original >= 0 && original <= 1 && Number.isFinite(original))) return false;
        const target = original + (original > 0.5 ? -0.001 : 0.001);
        try {
            audio.volume = target;
            // A synchronous read can echo a write the platform later discards.
            await delay(0);
            return Math.abs(audio.volume - target) < 1e-6;
        } finally {
            audio.volume = original;
        }
    } catch {
        return false;
    }
}

// Pass the awaited probe result or a synchronous getter. Unknown means pause only.
export function createSleepTimer({
    audio, doc = globalThis.document, storage, storageKey = 'hmt:sleep-timer:v1',
    now = () => Date.now(), setTimeoutFn = globalThis.setTimeout,
    clearTimeoutFn = globalThis.clearTimeout, fadeSeconds = 8,
    isVolumeWritable, onExpire, onStateChange,
} = {}) {
    if (storage === undefined) {
        try { storage = globalThis.localStorage; } catch { /* Restricted origin. */ }
    }
    const fadeMs = fadeSeconds * 1000;
    let mode = OFF, deadlineMs = null, timeout = null, originalVolume = null;
    let disposed = false;
    let endingEvent = null;

    function getState() {
        return {
            mode, deadlineMs, active: mode !== OFF,
            remainingMs: mode === TIME ? Math.max(0, deadlineMs - now()) : null,
        };
    }

    function persist() {
        try {
            if (mode === OFF) storage?.removeItem(storageKey);
            else storage?.setItem(storageKey, JSON.stringify({ mode, deadlineMs }));
        } catch { /* Keep the in-memory timer running. */ }
    }

    function restoreVolume() {
        if (originalVolume === null) return;
        try { audio.volume = originalVolume; } catch { /* Device locked. */ }
        originalVolume = null;
    }

    function clearAlarm() {
        if (timeout !== null) clearTimeoutFn(timeout);
        timeout = null;
    }

    function expire() {
        const expiredMode = mode;
        clearAlarm();
        mode = OFF;
        deadlineMs = null;
        persist();
        try {
            if (expiredMode === TIME) audio.pause();
        } finally {
            restoreVolume();
            onExpire?.({ mode: expiredMode, preventAutoNext: expiredMode === END_OF_EPISODE });
            onStateChange?.(getState());
        }
    }

    function checkTime() {
        if (disposed || mode !== TIME) return;
        const remaining = deadlineMs - now();
        if (remaining <= 0) return expire();
        if (remaining > fadeMs || !(fadeMs > 0 && Number.isFinite(fadeMs))) {
            restoreVolume();
            return;
        }
        try {
            const writable = typeof isVolumeWritable === 'function'
                ? isVolumeWritable(audio) : isVolumeWritable;
            if (writable !== true) return;
            originalVolume ??= audio.volume;
            audio.volume = originalVolume * (remaining / fadeMs);
        } catch { /* A failed fade must never disable the deadline. */ }
    }

    function arm() {
        if (disposed || mode !== TIME) return;
        // Clamp long delays and recheck the wall clock after early wakeups.
        const delay = Math.min(0x7fffffff, Math.max(0, deadlineMs - now()));
        timeout = setTimeoutFn(() => {
            timeout = null;
            checkTime();
            if (timeout === null) arm();
        }, delay);
    }

    function change(nextMode, deadline = null) {
        if (disposed) return;
        clearAlarm();
        restoreVolume();
        mode = nextMode;
        deadlineMs = deadline;
        persist();
        arm();
        onStateChange?.(getState());
    }

    function onVisibility() {
        if (doc.visibilityState === 'visible') checkTime();
    }
    function onEnded(event) {
        endingEvent = null;
        if (mode !== END_OF_EPISODE) return;
        // Later listeners in this dispatch must see the veto even after reset.
        endingEvent = event;
        expire();
    }

    let saved;
    try { saved = storage?.getItem(storageKey); } catch { /* Unavailable storage. */ }
    if (saved != null) {
        let state;
        try { state = JSON.parse(saved); } catch { /* Clear invalid data below. */ }
        if (state?.mode === TIME && Number.isFinite(state.deadlineMs) && state.deadlineMs > now()) {
            mode = TIME;
            deadlineMs = state.deadlineMs;
        } else if (state?.mode === END_OF_EPISODE && state.deadlineMs === null) {
            mode = END_OF_EPISODE;
        } else {
            persist();
        }
    }

    audio.addEventListener('timeupdate', checkTime);
    audio.addEventListener('ended', onEnded);
    doc?.addEventListener('visibilitychange', onVisibility);
    arm();
    checkTime();

    return {
        setMinutes(minutes) {
            const deadline = now() + minutes * 60000;
            if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(deadline)) {
                throw new RangeError('Expected a positive finite duration in minutes');
            }
            change(TIME, deadline);
        },
        setEndOfEpisode: () => change(END_OF_EPISODE),
        cancel: () => change(OFF),
        getState,
        // Non-DOM event targets may reset eventPhase between listeners.
        shouldPreventAutoNext: event => mode === END_OF_EPISODE ||
            (endingEvent !== null && (event === endingEvent || endingEvent.eventPhase > 0)),
        dispose() {
            if (disposed) return;
            disposed = true;
            endingEvent = null;
            clearAlarm();
            audio.removeEventListener('timeupdate', checkTime);
            audio.removeEventListener('ended', onEnded);
            doc?.removeEventListener('visibilitychange', onVisibility);
            restoreVolume();
            // Preserve the saved timer for the next instance.
            mode = OFF;
            deadlineMs = null;
        },
    };
}
