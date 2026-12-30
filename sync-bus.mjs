// IDs are routing/ownership tags, never credentials. randomUUID needs HTTPS.
function uniqueId(win) {
    if (win.crypto?.getRandomValues)
        return win.crypto.getRandomValues(new Uint32Array(4)).join('-');
    return Date.now() + '-' + Math.random() + '-' + Math.random();
}

function parse(raw) {
    try { return JSON.parse(raw); } catch { return null; }
}

function signal() {
    const listeners = new Set();
    return {
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        emit(...args) { for (const fn of [...listeners]) fn(...args); },
        clear() { listeners.clear(); },
    };
}

// localStorage has no compare-and-swap. Let competing writes settle and
// recheck ownership before entry. Keep work idempotent if a tab is frozen.
async function storageLease(store, key, owner, fn, ttlMs, ifAvailable) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw RangeError('Invalid lease TTL');
    const read = () => parse(store.getItem(key));
    const write = () => store.setItem(key, JSON.stringify({owner, expires:Date.now() + ttlMs}));
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (;;) {
        const left = read()?.expires - Date.now();
        if (left > 0) {
            if (ifAvailable) return undefined;
            await wait(Math.min(left, 100));
            continue;
        }
        write();
        await wait(Math.min(25, Math.floor(ttlMs / 4)));
        const current = read();
        if (current?.owner === owner && current.expires > Date.now()) break;
        if (ifAvailable) return undefined;
    }
    const renew = setInterval(() => {
        try {
            const current = read();
            if (current?.owner === owner && current.expires > Date.now()) write();
            else clearInterval(renew);
        } catch { clearInterval(renew); }
    }, Math.max(1, Math.floor(ttlMs / 3)));
    try { return await fn(); }
    finally {
        clearInterval(renew);
        try { if (read()?.owner === owner) store.removeItem(key); } catch {}
    }
}

export function createSyncBus({
    channelName = 'hmt_sync_v1', win = globalThis, doc = globalThis.document, storage,
} = {}) {
    const tabId = uniqueId(win);
    const audio = signal(), dirty = signal(), dbClose = signal();
    const dirtyEntries = new Map();
    const local = () => storage ?? win.localStorage;
    let channel, timer, disposed = false, lastLocalPlayTs = -Infinity;
    const visible = () => !doc || doc.visibilityState === 'visible';

    function schedule() {
        clearTimeout(timer);
        if (!visible() || !dirtyEntries.size) return;
        timer = setTimeout(() => {
            if (!visible()) return;
            const entries = [...dirtyEntries.values()];
            const scopes = [...new Set(entries.map(e => e.scope))];
            dirtyEntries.clear();
            dirty.emit(scopes, entries);
        }, 200);
    }

    function receive(msg) {
        if (disposed || typeof msg?.tabId !== 'string' || !msg.tabId || msg.tabId === tabId) return;
        switch (msg.type) {
            case 'AUDIO_CLAIM':
                if (Number.isFinite(msg.ts) && msg.ts >= lastLocalPlayTs) audio.emit(msg);
                break;
            case 'STATE_DIRTY':
                if (typeof msg.scope !== 'string' || !msg.scope) return;
                dirtyEntries.set(msg.scope + '\0' + msg.key, { scope: msg.scope, key: msg.key, rev: msg.rev });
                schedule();
                break;
            case 'DB_CLOSE_REQUEST':
                dbClose.emit(msg.targetVersion);
                break;
        }
    }
    function onStorage(event) {
        if (event.key === channelName && event.newValue) receive(parse(event.newValue));
    }
    try {
        if (win.BroadcastChannel) channel = new win.BroadcastChannel(channelName);
    } catch { /* Embedded contexts may deny the constructor. */ }
    if (channel) channel.onmessage = event => receive(event.data);
    else win.addEventListener('storage', onStorage);
    doc?.addEventListener('visibilitychange', schedule);

    function send(msg) {
        if (disposed) return;
        const data = {...msg, tabId};
        if (channel) return channel.postMessage(data);
        const store = local();
        try {
            store.setItem(channelName, JSON.stringify(data));
            store.removeItem(channelName); // identical consecutive claims must fire too
        } catch {}
    }

    return {
        tabId,
        mode: channel ? 'broadcastChannel' : 'storage',
        claimAudio(ts = Date.now()) {
            if (!Number.isFinite(ts)) throw TypeError('Invalid play timestamp');
            lastLocalPlayTs = ts;
            send({type:'AUDIO_CLAIM', ts});
        },
        onAudioClaim: audio.subscribe,
        markDirty(scope, key, rev) {
            // Only identifiers and revision numbers, never objects or message records.
            if (typeof scope !== 'string' || !scope ||
                ![key, rev].every(v => typeof v === 'string' || Number.isFinite(v)))
                throw TypeError('Expected scope, key and revision identifiers');
            send({type:'STATE_DIRTY', scope, key, rev});
        },
        onDirty: dirty.subscribe,
        requestDbClose(targetVersion) { send({type:'DB_CLOSE_REQUEST', targetVersion}); },
        onDbCloseRequest: dbClose.subscribe,
        async withSafeLease(name, fn, {ttlMs = 15000, ifAvailable = true} = {}) {
            const locks = win.isSecureContext && win.navigator?.locks;
            if (typeof locks?.request === 'function')
                return locks.request(name, {ifAvailable}, lock => lock ? fn() : undefined);
            return storageLease(local(), channelName + ':lease:' + name, uniqueId(win), fn, ttlMs, ifAvailable);
        },
        dispose() {
            disposed = true;
            clearTimeout(timer);
            dirtyEntries.clear();
            audio.clear();
            dirty.clear();
            dbClose.clear();
            channel?.close();
            if (!channel) win.removeEventListener('storage', onStorage);
            doc?.removeEventListener('visibilitychange', schedule);
        },
    };
}

// getDb must only return the current connection, never start an open request.
export function bindDbLifecycle({
    getDb, clearDb, bus, onBlockedTimeout, blockedDelayMs = 3000, win = globalThis,
}) {
    let timer;
    function close(db) {
        if (!db) return;
        try { db.close(); }
        finally { if (db === getDb()) clearDb(); }
    }
    const closeCurrent = () => close(getDb());
    const unsubscribe = bus.onDbCloseRequest(closeCurrent);
    win.addEventListener('pagehide', closeCurrent);
    function cancelBlocked() { clearTimeout(timer); }
    return {
        attachDb(db) {
            cancelBlocked();
            db.onversionchange = () => close(db);
            return db;
        },
        handleBlocked(targetVersion) {
            cancelBlocked();
            timer = setTimeout(() => onBlockedTimeout?.(targetVersion), blockedDelayMs);
            bus.requestDbClose(targetVersion);
        },
        cancelBlocked,
        dispose() {
            cancelBlocked();
            unsubscribe();
            win.removeEventListener('pagehide', closeCurrent);
        },
    };
}
