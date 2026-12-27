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
    const controller = {
        audio,
        toggle: () => audio.paused || audio.ended ? audio.play() : audio.pause(),
        subscribe(listener) {
            const events = ['play', 'pause', 'timeupdate', 'ended'];
            const update = event => listener(audio, event.type);
            for (const type of events) audio.addEventListener(type, update);
            return () => {
                for (const type of events) audio.removeEventListener(type, update);
            };
        },
    };
    controllers.set(doc, controller);
    return controller;
}
