// Only the host's HTML audio player emits these events. System speech synthesis
// has no corresponding media element.
export function createAudioDucking({
    musicAudio, doc = document, getBaseVolume, isEnabled,
    duckRatio = 0.22, pauseFallback = false,
    preferPause = () => false, canResume = () => true,
    onDuckPause, onDuckRestore,
}) {
    const win = doc.defaultView ?? globalThis;
    const stops = ['ended', 'pause', 'emptied', 'abort', 'error'];
    const find = () => doc.getElementById('tts_audio');
    const isSpeech = () => tts.currentSrc && !tts.currentSrc.endsWith('/sounds/silence.mp3');
    let tts, observer, disposed = false;
    let active = false, readOnly = false, pausedHere = false;
    let frame, rampToken = 0, release, deadline, watchdog;

    function cancelRamp() {
        ++rampToken;
        if (frame != null) win.cancelAnimationFrame(frame);
        frame = undefined;
    }

    function pauseMusic() {
        if ((pauseFallback || preferPause()) && !musicAudio.paused && !musicAudio.ended) {
            musicAudio.pause();
            pausedHere = true;
            onDuckPause?.();
        }
    }

    // Detect ignored writes on the first actual fade, without a startup probe.
    function setVolume(value) {
        try {
            musicAudio.volume = value;
            if (Math.abs(musicAudio.volume - value) < 1e-6) return true;
        } catch { /* Some players throw on assignment. */ }
        readOnly = true;
        return false;
    }

    function ramp(up) {
        cancelRamp();
        const token = rampToken;
        const start = win.performance.now();
        const from = musicAudio.volume;
        function step(now) {
            if (token !== rampToken) return;
            frame = undefined;
            const t = Math.min(1, Math.max(0, (now - start) / (up ? 450 : 200)));
            if (up && t === 1) return restoreNow();
            // A worker tick is not a bound on the gap. Keep the first ~100 ms
            // of recovery quiet, then accelerate smoothly towards full volume.
            const mix = up ? t ** 4 * (5 - 4 * t) : t * (2 - t);
            const target = getBaseVolume() * (up ? 1 : duckRatio);
            if (!setVolume(from + (target - from) * mix)) {
                if (!up) pauseMusic();
                return;
            }
            if (t < 1) frame = win.requestAnimationFrame(step);
        }
        frame = win.requestAnimationFrame(step);
    }

    function cancelRelease() {
        win.clearTimeout(release);
        win.clearTimeout(deadline);
        release = deadline = undefined;
    }

    function restoreNow() {
        if (!active) return;
        active = false;
        cancelRamp();
        cancelRelease();
        win.clearInterval(watchdog);
        if (!readOnly) setVolume(getBaseVolume());
        const shouldResume = pausedHere && canResume() && musicAudio.paused && !musicAudio.ended;
        pausedHere = false;
        if (shouldResume) {
            onDuckRestore?.();
            try { musicAudio.play()?.catch(() => {}); } catch { /* Autoplay denied. */ }
        }
    }

    function cancelResume() {
        pausedHere = false;
    }

    function onStop() {
        if (!active || release != null) return;
        release = win.setTimeout(() => {
            if (!readOnly) ramp(true);
        }, 900);
        // Also finish when animation frames are suspended in the background.
        deadline = win.setTimeout(restoreNow, 1350);
    }

    function onPlaying() {
        if (!isSpeech()) return;
        if (!isEnabled()) return restoreNow();
        cancelRelease();
        if (!active) {
            active = true;
            watchdog = win.setInterval(() => {
                if (!isEnabled() || tts.isConnected === false ||
                    (release == null && (!isSpeech() || tts.paused || tts.ended || tts.error))) {
                    restoreNow();
                }
            }, 1500);
        }
        if (readOnly || preferPause()) pauseMusic();
        else ramp(false);
    }

    function attach() {
        if (disposed || tts) return;
        tts = find();
        if (!tts) return;
        observer?.disconnect();
        observer = undefined;
        tts.addEventListener('playing', onPlaying);
        for (const event of stops) tts.addEventListener(event, onStop);
    }

    attach();
    if (!tts) {
        observer = new win.MutationObserver(attach);
        observer.observe(doc.body, { childList: true });
    }

    return {
        get active() { return active; },
        restoreNow,
        cancelResume,
        dispose() {
            if (disposed) return;
            disposed = true;
            observer?.disconnect();
            tts?.removeEventListener('playing', onPlaying);
            for (const event of stops) tts?.removeEventListener(event, onStop);
            restoreNow();
        },
    };
}
