export const LIFECYCLE_CHANNEL = 'hmt_lifecycle_v1';

function notify(callback) {
    try {
        Promise.resolve(callback?.()).catch(() => {});
    } catch {}
}

export function bindLifecycleChannel({
    onCloseIdb, BroadcastChannelCtor = globalThis.BroadcastChannel,
} = {}) {
    let channel;
    function dispose() {
        const current = channel;
        channel = null;
        try { current?.close(); } catch {}
    }
    try {
        if (BroadcastChannelCtor) {
            channel = new BroadcastChannelCtor(LIFECYCLE_CHANNEL);
            channel.onmessage = event => {
                if (channel && event.data?.type === 'CLOSE_IDB') notify(onCloseIdb);
            };
        }
    } catch {
        dispose();
    }
    return dispose;
}

function deleteDb(idb, name, timeoutMs) {
    return new Promise(resolve => {
        const finish = (ok, timedOut = false) => {
            clearTimeout(timer);
            resolve({ name, ok, timedOut });
        };
        const timer = setTimeout(() => finish(false, true), timeoutMs);
        try {
            const request = idb.deleteDatabase(name);
            request.onsuccess = () => finish(true);
            request.onerror = request.onblocked = () => finish(false);
        } catch {
            finish(false);
        }
    });
}

const expired = Symbol('expired');

async function bounded(task, timeoutMs) {
    let timer;
    try {
        const result = task();
        const timeout = new Promise(resolve => {
            timer = setTimeout(() => resolve(expired), timeoutMs);
        });
        return await Promise.race([result, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

export async function runCleanHook({
    closeLocalDbs, dbNames = [], deleteServerSnapshots, clearSettings,
    idb = globalThis.indexedDB, idbTimeoutMs = 3000, serverTimeoutMs = 1500,
    BroadcastChannelCtor = globalThis.BroadcastChannel,
} = {}) {
    // Reserve 200 ms for returning control to ST before its 5 s hook timeout.
    const deadline = performance.now() + 4800;
    const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()));
    notify(closeLocalDbs);
    let channel;
    try {
        if (BroadcastChannelCtor) {
            channel = new BroadcastChannelCtor(LIFECYCLE_CHANNEL);
            channel.postMessage({ type: 'CLOSE_IDB' });
        }
    } catch {
    } finally {
        try { channel?.close(); } catch {}
    }

    let idbResults = [];
    try {
        const budget = Math.min(idbTimeoutMs, remaining());
        idbResults = await Promise.all(dbNames.map(name => deleteDb(idb, name, budget)));
    } catch {}
    let timedOut = idbResults.some(result => result.timedOut);
    let serverResult = null;
    if (deleteServerSnapshots) {
        try {
            const timeoutMs = Math.min(serverTimeoutMs, remaining());
            const result = timeoutMs > 0
                ? await bounded(() => deleteServerSnapshots({ timeoutMs }), timeoutMs)
                : expired;
            serverResult = result === expired ? { ok: false, timedOut: true } : result;
            timedOut ||= Boolean(serverResult?.timedOut);
        } catch {
            serverResult = { ok: false, timedOut: false };
        }
    }

    let settingsCleared = false;
    if (clearSettings) {
        try {
            const result = await bounded(clearSettings, remaining());
            settingsCleared = result !== expired && result !== false;
            timedOut ||= result === expired;
        } catch {}
    }
    return { idbResults, serverResult, settingsCleared, timedOut };
}
