export function stripUnreadPrefix(title) {
    return String(title ?? '').replace(/^\(\d+\)\s*/, '');
}

export function createBackgroundNotifier({
    win = globalThis,
    doc = globalThis.document,
    nav = globalThis.navigator,
    isDesktopEnabled = () => false,
    isTitleEnabled = () => false,
    formatBody = n => '有 ' + n + ' 条新消息',
    titleText = '话梅糖',
} = {}) {
    let disposed = false;
    let titleApplied = false;
    let mutatingTitle = false;
    let titleObserver = null;
    let currentUnread = 0;

    function canUseDesktopNotification() {
        return Boolean(win?.isSecureContext && typeof win?.Notification === 'function');
    }

    async function requestDesktopPermission() {
        if (!canUseDesktopNotification() || typeof win.Notification.requestPermission !== 'function') {
            return 'unsupported';
        }
        try {
            const result = await win.Notification.requestPermission();
            return result === 'granted' || result === 'denied' || result === 'default'
                ? result
                : 'unsupported';
        } catch {
            return 'unsupported';
        }
    }

    function updateBadge(count) {
        try {
            const res = count > 0
                ? nav?.setAppBadge?.(count)
                : nav?.clearAppBadge?.();
            if (res && typeof res.catch === 'function') {
                res.catch(() => {});
            }
        } catch {}
    }

    function disconnectTitleObserver() {
        if (!titleObserver) return;
        try {
            titleObserver.disconnect();
        } catch {}
        titleObserver = null;
    }

    function writeTitle(next) {
        if (doc.title === next) return;
        mutatingTitle = true;
        try {
            doc.title = next;
        } finally {
            mutatingTitle = false;
        }
    }

    function ensureTitleObserver() {
        if (titleObserver || typeof win?.MutationObserver !== 'function') return;
        const titleEl = doc.querySelector?.('title') ?? doc.head?.querySelector?.('title');
        if (!titleEl) return;
        try {
            const observer = new win.MutationObserver(() => {
                if (!mutatingTitle) applyTitle();
            });
            observer.observe(titleEl, {
                childList: true,
                characterData: true,
                subtree: true,
            });
            titleObserver = observer;
        } catch {}
    }

    function applyTitle() {
        if (!doc || typeof doc.title !== 'string') return;
        const shouldShow =
            !disposed &&
            Boolean(isTitleEnabled()) &&
            doc.visibilityState === 'hidden' &&
            currentUnread > 0;
        if (shouldShow) {
            const clean = stripUnreadPrefix(doc.title);
            const next = '(' + currentUnread + ') ' + clean;
            writeTitle(next);
            titleApplied = true;
            ensureTitleObserver();
        } else {
            disconnectTitleObserver();
            if (titleApplied) {
                const clean = stripUnreadPrefix(doc.title);
                writeTitle(clean);
                titleApplied = false;
            }
        }
    }

    function setUnreadCount(count) {
        if (disposed) return;
        const numeric = Number(count);
        currentUnread = Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
        updateBadge(currentUnread);
        applyTitle();
    }

    function notifyIncoming({ unreadCount } = {}) {
        if (disposed) return false;
        setUnreadCount(unreadCount);
        if (
            !isDesktopEnabled() ||
            !canUseDesktopNotification() ||
            win.Notification.permission !== 'granted' ||
            doc?.visibilityState !== 'hidden' ||
            currentUnread <= 0
        ) {
            return false;
        }
        let body;
        try {
            body = String(formatBody(currentUnread));
        } catch {
            body = String('有 ' + currentUnread + ' 条新消息');
        }
        let notification;
        try {
            notification = new win.Notification(titleText, {
                body,
                tag: 'hmt-unread',
                silent: false,
            });
        } catch {
            return false;
        }
        if (notification) {
            try {
                notification.onclick = () => {
                    try { win.focus?.(); } catch {}
                    try { notification.close?.(); } catch {}
                };
            } catch {}
        }
        return true;
    }

    function onVisibilityChange() {
        applyTitle();
    }

    if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisibilityChange);
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        if (doc && typeof doc.removeEventListener === 'function') {
            doc.removeEventListener('visibilitychange', onVisibilityChange);
        }
        disconnectTitleObserver();
        if (titleApplied && doc && typeof doc.title === 'string') {
            const clean = stripUnreadPrefix(doc.title);
            writeTitle(clean);
            titleApplied = false;
        }
        updateBadge(0);
    }

    return {
        canUseDesktopNotification,
        requestDesktopPermission,
        setUnreadCount,
        notifyIncoming,
        dispose,
    };
}
