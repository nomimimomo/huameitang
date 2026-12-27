const controllers = new WeakMap();

export function getAudioHost(doc = document) {
    if (controllers.has(doc)) return controllers.get(doc);
    const host = doc.getElementById('hmt-audio-host') ?? doc.createElement('div');
    host.id = 'hmt-audio-host';
    host.hidden = true;
    if (host.parentNode !== doc.body) doc.body.append(host);
    const audio = host.querySelector('audio') ?? doc.createElement('audio');
    if (!audio.parentNode) {
        audio.preload = 'none';
        host.append(audio);
    }
    let priming = false;
    const controller = {
        unlock() {
            if (audio.hasAttribute('src') || priming) return;
            // One silent 8-bit PCM sample. Keep play() on the original click stack.
            priming = true;
            audio.src = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==';
            const release = () => {
                priming = false;
                if (!audio.getAttribute('src')?.startsWith('data:audio/wav;')) return;
                audio.pause();
                audio.removeAttribute('src');
                audio.load();
            };
            try { audio.play().then(release, release); } catch { release(); }
        },
        audio,
        async toggle() {
            try { return await (audio.paused || audio.ended ? audio.play() : audio.pause()); }
            catch (e) {
                if (e?.name === 'NotAllowedError') audio.dispatchEvent(new Event('hmt-denied'));
                throw e;
            }
        },
        subscribe(listener) {
            const events = ['play', 'pause', 'timeupdate', 'ended'];
            const update = event => { if (!priming || !audio.src.startsWith('data:')) listener(audio, event.type); };
            for (const type of events) audio.addEventListener(type, update);
            return () => {
                for (const type of events) audio.removeEventListener(type, update);
            };
        },
    };
    controllers.set(doc, controller);
    return controller;
}

export function mediaControls(track, actions = {}, nav = globalThis.navigator) {
    let session;
    try { session = nav?.mediaSession; } catch { return () => {}; }
    if (!session) return () => {};
    try { session.metadata = new MediaMetadata({ title: track.title, artist: track.artist }); } catch {}
    const installed = [];
    for (const [name, handler] of Object.entries(actions)) {
        try { session.setActionHandler(name, handler); installed.push(name); } catch {}
    }
    return () => {
        for (const name of installed) {
            try { session.setActionHandler(name, null); } catch {}
        }
        try { session.metadata = null; } catch {}
    };
}
