// Detect iOS/Android standalone PWA mode and restore empty IDB from server snapshots.
export function isStandalonePwa({ win = globalThis, nav = globalThis.navigator } = {}) {
    try {
        if (win?.matchMedia?.('(display-mode: standalone)')?.matches === true) {
            return true;
        }
    } catch {}
    try {
        return nav?.standalone === true;
    } catch {
        return false;
    }
}

export async function probeStandaloneRestore({
    win = globalThis,
    nav = globalThis.navigator,
    localCount = 0,
    probeRecovery,
} = {}) {
    const standalone = isStandalonePwa({ win, nav });
    if (!standalone) {
        return {
            isStandalone: false,
            shouldRestore: false,
            count: 0,
            snapshot: null,
            showLocalBgmHint: false,
        };
    }

    const existing = Number.isFinite(localCount) && localCount > 0 ? localCount : 0;
    if (existing > 0) {
        return {
            isStandalone: true,
            shouldRestore: false,
            count: 0,
            snapshot: null,
            showLocalBgmHint: true,
        };
    }

    if (typeof probeRecovery !== 'function') {
        return {
            isStandalone: true,
            shouldRestore: false,
            count: 0,
            snapshot: null,
            showLocalBgmHint: true,
        };
    }

    try {
        const result = await probeRecovery();
        const count = Number.isFinite(result?.count) && result.count > 0 ? result.count : 0;
        const snapshot = count > 0 && result?.snapshot ? result.snapshot : null;
        return {
            isStandalone: true,
            shouldRestore: Boolean(snapshot),
            count: snapshot ? count : 0,
            snapshot,
            showLocalBgmHint: true,
        };
    } catch {
        return {
            isStandalone: true,
            shouldRestore: false,
            count: 0,
            snapshot: null,
            showLocalBgmHint: true,
        };
    }
}

export async function runStandaloneRestore({
    win = globalThis,
    nav = globalThis.navigator,
    getLocalCount,
    probeRecovery,
    applySnapshot,
} = {}) {
    const standalone = isStandalonePwa({ win, nav });
    if (!standalone) {
        return { restored: false, count: 0, showLocalBgmHint: false };
    }

    let localCount = 0;
    if (typeof getLocalCount === 'function') {
        try {
            localCount = await getLocalCount();
        } catch {
            localCount = 0;
        }
    }

    const probe = await probeStandaloneRestore({
        win,
        nav,
        localCount,
        probeRecovery,
    });

    if (!probe.shouldRestore || !probe.snapshot || typeof applySnapshot !== 'function') {
        return {
            restored: false,
            count: 0,
            showLocalBgmHint: probe.showLocalBgmHint,
        };
    }

    await applySnapshot(probe.snapshot);
    return {
        restored: true,
        count: probe.count,
        showLocalBgmHint: probe.showLocalBgmHint,
    };
}
