import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { stripUnreadPrefix, createBackgroundNotifier } from '../bg-notify.mjs';

function makeMockMutationObserver() {
    const instances = [];
    class MockMutationObserver {
        constructor(callback) {
            this.callback = callback;
            this.target = null;
            this.options = null;
            this.disconnected = false;
            instances.push(this);
        }
        observe(target, options) {
            this.target = target;
            this.options = options;
        }
        disconnect() {
            this.disconnected = true;
        }
        trigger(records = []) {
            if (!this.disconnected) this.callback(records, this);
        }
    }
    return { MutationObserver: MockMutationObserver, instances };
}

function makeFixture({
    isSecureContext = true,
    permission = 'granted',
    requestPermissionResult = 'granted',
    requestPermissionImpl,
    notificationCtorImpl,
    withNotification = true,
    visibilityState = 'hidden',
    title = 'Alice - SillyTavern',
    withTitleEl = true,
    withMutationObserver = true,
    desktopEnabled = false,
    titleEnabled = false,
    badgeMode = 'ok',
    formatBody,
    titleText,
} = {}) {
    const notifCalls = [];
    const reqPermCalls = [];
    const focusCalls = [];
    const badgeCalls = [];
    const titleWrites = [];
    const observerTracker = makeMockMutationObserver();

    let currentTitle = title;
    const titleEl = { nodeName: 'TITLE' };

    const doc = Object.assign(new EventTarget(), {
        visibilityState,
        querySelector(sel) {
            return withTitleEl && sel === 'title' ? titleEl : null;
        },
        head: {
            querySelector(sel) {
                return withTitleEl && sel === 'title' ? titleEl : null;
            },
        },
    });

    Object.defineProperty(doc, 'title', {
        configurable: true,
        enumerable: true,
        get() {
            return currentTitle;
        },
        set(val) {
            currentTitle = val;
            titleWrites.push(val);
        },
    });

    function MockNotification(t, opts) {
        if (notificationCtorImpl) {
            return notificationCtorImpl(t, opts);
        }
        const inst = {
            title: t,
            options: opts,
            onclick: null,
            closed: 0,
            close() {
                inst.closed += 1;
            },
        };
        notifCalls.push(inst);
        return inst;
    }
    MockNotification.permission = permission;
    MockNotification.requestPermission = async () => {
        reqPermCalls.push(Date.now());
        if (requestPermissionImpl) return requestPermissionImpl();
        MockNotification.permission = requestPermissionResult;
        return requestPermissionResult;
    };

    const win = {
        isSecureContext,
        focus() {
            focusCalls.push(true);
        },
    };
    if (withNotification) {
        win.Notification = MockNotification;
    }
    if (withMutationObserver) {
        win.MutationObserver = observerTracker.MutationObserver;
    }

    const nav = {};
    if (badgeMode === 'ok') {
        nav.setAppBadge = function setAppBadge(count) {
            assert.equal(this, nav);
            badgeCalls.push(['set', count]);
            return Promise.resolve();
        };
        nav.clearAppBadge = function clearAppBadge() {
            assert.equal(this, nav);
            badgeCalls.push(['clear']);
            return Promise.resolve();
        };
    } else if (badgeMode === 'reject') {
        nav.setAppBadge = function setAppBadge(count) {
            badgeCalls.push(['set', count]);
            return Promise.reject(new Error('badge denied'));
        };
        nav.clearAppBadge = function clearAppBadge() {
            badgeCalls.push(['clear']);
            return Promise.reject(new Error('clear denied'));
        };
    } else if (badgeMode === 'throw') {
        nav.setAppBadge = function setAppBadge(count) {
            badgeCalls.push(['set', count]);
            throw new Error('badge sync error');
        };
        nav.clearAppBadge = function clearAppBadge() {
            badgeCalls.push(['clear']);
            throw new Error('clear sync error');
        };
    }

    let isDesktop = desktopEnabled;
    let isTitle = titleEnabled;
    const opts = {
        win,
        doc,
        nav,
        isDesktopEnabled: () => isDesktop,
        isTitleEnabled: () => isTitle,
    };
    if (formatBody !== undefined) opts.formatBody = formatBody;
    if (titleText !== undefined) opts.titleText = titleText;

    const notifier = createBackgroundNotifier(opts);

    return {
        win,
        doc,
        nav,
        titleEl,
        notifier,
        notifCalls,
        reqPermCalls,
        focusCalls,
        badgeCalls,
        titleWrites,
        observers: observerTracker.instances,
        setDesktopEnabled(v) { isDesktop = v; },
        setTitleEnabled(v) { isTitle = v; },
        setExternalTitle(next) { currentTitle = next; },
        setVisibility(next) {
            doc.visibilityState = next;
            doc.dispatchEvent(new Event('visibilitychange'));
        },
        setPermission(p) {
            if (win.Notification) win.Notification.permission = p;
        },
    };
}

test('stripUnreadPrefix removes single leading (N) prefix and preserves rest of title', () => {
    assert.equal(stripUnreadPrefix('(3) Alice - SillyTavern'), 'Alice - SillyTavern');
    assert.equal(stripUnreadPrefix('(12)Alice - SillyTavern'), 'Alice - SillyTavern');
    assert.equal(stripUnreadPrefix('(3) (4) Alice - SillyTavern'), '(4) Alice - SillyTavern');
    assert.equal(stripUnreadPrefix('Alice (3) - SillyTavern'), 'Alice (3) - SillyTavern');
    assert.equal(stripUnreadPrefix('(abc) Alice'), '(abc) Alice');
    assert.equal(stripUnreadPrefix('Alice - SillyTavern'), 'Alice - SillyTavern');
    assert.equal(stripUnreadPrefix(''), '');
    assert.equal(stripUnreadPrefix(null), '');
    assert.equal(stripUnreadPrefix(undefined), '');
});

test('default OFF never calls requestPermission or fires Notification', () => {
    const f = makeFixture({
        isSecureContext: true,
        permission: 'granted',
        visibilityState: 'hidden',
        desktopEnabled: false,
        titleEnabled: false,
    });
    assert.equal(f.reqPermCalls.length, 0);
    assert.equal(f.notifCalls.length, 0);

    const fired = f.notifier.notifyIncoming({ unreadCount: 3, text: 'secret message' });
    assert.equal(fired, false);
    assert.equal(f.reqPermCalls.length, 0);
    assert.equal(f.notifCalls.length, 0);
    assert.equal(f.doc.title, 'Alice - SillyTavern');
});

test('requestDesktopPermission works on secure context and returns unsupported on LAN HTTP or errors', async () => {
    const secure = makeFixture({
        isSecureContext: true,
        permission: 'default',
        requestPermissionResult: 'granted',
    });
    assert.equal(secure.notifier.canUseDesktopNotification(), true);
    assert.equal(await secure.notifier.requestDesktopPermission(), 'granted');
    assert.equal(secure.reqPermCalls.length, 1);

    const denied = makeFixture({
        isSecureContext: true,
        permission: 'default',
        requestPermissionResult: 'denied',
    });
    assert.equal(await denied.notifier.requestDesktopPermission(), 'denied');

    const ignored = makeFixture({
        isSecureContext: true,
        permission: 'default',
        requestPermissionResult: 'default',
    });
    assert.equal(await ignored.notifier.requestDesktopPermission(), 'default');

    const unexpected = makeFixture({
        isSecureContext: true,
        permission: 'default',
        requestPermissionResult: 'weird',
    });
    assert.equal(await unexpected.notifier.requestDesktopPermission(), 'unsupported');

    const throwing = makeFixture({
        isSecureContext: true,
        permission: 'default',
        requestPermissionImpl: () => { throw new Error('blocked'); },
    });
    assert.equal(await throwing.notifier.requestDesktopPermission(), 'unsupported');

    const lanHttp = makeFixture({
        isSecureContext: false,
        permission: 'default',
    });
    assert.equal(lanHttp.notifier.canUseDesktopNotification(), false);
    assert.equal(await lanHttp.notifier.requestDesktopPermission(), 'unsupported');
    assert.equal(lanHttp.reqPermCalls.length, 0);

    const noNotif = makeFixture({
        isSecureContext: true,
        withNotification: false,
    });
    assert.equal(noNotif.notifier.canUseDesktopNotification(), false);
    assert.equal(await noNotif.notifier.requestDesktopPermission(), 'unsupported');
});

test('notifyIncoming fires only when enabled + secure + granted + hidden + unread > 0 with redacted body', () => {
    const f = makeFixture({
        isSecureContext: true,
        permission: 'granted',
        visibilityState: 'hidden',
        desktopEnabled: true,
        titleEnabled: true,
        titleText: '话梅糖',
    });

    // Does not fire when visible
    f.setVisibility('visible');
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 2, text: 'raw secret' }), false);
    assert.equal(f.notifCalls.length, 0);

    // Does not fire when unreadCount <= 0
    f.setVisibility('hidden');
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 0, text: 'raw secret' }), false);
    assert.equal(f.notifCalls.length, 0);

    // Does not fire when permission !== 'granted'
    f.setPermission('default');
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 2, text: 'raw secret' }), false);
    assert.equal(f.notifCalls.length, 0);

    // Fires when all conditions are met, ignoring any raw message text
    f.setPermission('granted');
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 2, text: 'raw secret', body: 'leak' }), true);
    assert.equal(f.reqPermCalls.length, 0);
    assert.equal(f.notifCalls.length, 1);

    const n = f.notifCalls[0];
    assert.equal(n.title, '话梅糖');
    assert.equal(n.options.body, '有 2 条新消息');
    assert.equal(n.options.tag, 'hmt-unread');
    assert.equal(n.options.silent, false);
    assert.equal(n.options.body.includes('raw secret'), false);
    assert.equal(n.options.body.includes('leak'), false);

    // onclick calls win.focus() and n.close() without calling event.preventDefault()
    let prevented = false;
    n.onclick({
        preventDefault() {
            prevented = true;
        },
    });
    assert.equal(prevented, false);
    assert.equal(f.focusCalls.length, 1);
    assert.equal(n.closed, 1);
});

test('Android Chrome new Notification() throwing TypeError returns false without throwing', () => {
    const f = makeFixture({
        isSecureContext: true,
        permission: 'granted',
        visibilityState: 'hidden',
        desktopEnabled: true,
        titleEnabled: true,
        notificationCtorImpl: () => {
            throw new TypeError('Illegal constructor');
        },
    });
    assert.doesNotThrow(() => {
        const fired = f.notifier.notifyIncoming({ unreadCount: 1 });
        assert.equal(fired, false);
    });
    assert.equal(f.doc.title, '(1) Alice - SillyTavern');
});

test('LAN HTTP skips desktop notification while document.title prefix still works when hidden', () => {
    const f = makeFixture({
        isSecureContext: false,
        permission: 'granted',
        visibilityState: 'hidden',
        desktopEnabled: true,
        titleEnabled: true,
    });
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 4 }), false);
    assert.equal(f.notifCalls.length, 0);
    assert.equal(f.doc.title, '(4) Alice - SillyTavern');

    f.setVisibility('visible');
    assert.equal(f.doc.title, 'Alice - SillyTavern');
});

test('dynamic ST title change while hidden preserves new character name via MutationObserver and strips on visible', () => {
    const f = makeFixture({
        visibilityState: 'hidden',
        titleEnabled: true,
        title: 'Alice - SillyTavern',
    });

    f.notifier.setUnreadCount(2);
    assert.equal(f.doc.title, '(2) Alice - SillyTavern');
    assert.equal(f.observers.length, 1);
    assert.equal(f.observers[0].target, f.titleEl);
    assert.equal(f.observers[0].disconnected, false);

    // Self-mutation guard: firing observer synchronously inside title setter should not recurse
    f.titleWrites.length = 0;
    const origSet = Object.getOwnPropertyDescriptor(f.doc, 'title').set;
    Object.defineProperty(f.doc, 'title', {
        configurable: true,
        enumerable: true,
        get: Object.getOwnPropertyDescriptor(f.doc, 'title').get,
        set(val) {
            origSet(val);
            f.observers[0].trigger();
        },
    });

    // ST changes character name while tab is hidden
    f.setExternalTitle('Bob - SillyTavern');
    f.observers[0].trigger();
    assert.equal(f.doc.title, '(2) Bob - SillyTavern');
    assert.deepEqual(f.titleWrites, ['(2) Bob - SillyTavern']);

    // Unread count increases without stacking prefix
    f.notifier.setUnreadCount(5);
    assert.equal(f.doc.title, '(5) Bob - SillyTavern');
    assert.equal(f.observers.length, 1);

    // Switching back to visible disconnects observer and preserves new ST title
    f.setVisibility('visible');
    assert.equal(f.observers[0].disconnected, true);
    assert.equal(f.doc.title, 'Bob - SillyTavern');
});

test('setAppBadge and clearAppBadge work progressively and catch rejected promises or sync errors', async () => {
    const ok = makeFixture({ badgeMode: 'ok' });
    ok.notifier.setUnreadCount(3);
    ok.notifier.setUnreadCount(0);
    assert.deepEqual(ok.badgeCalls, [['set', 3], ['clear']]);

    const rejected = makeFixture({ badgeMode: 'reject' });
    assert.doesNotThrow(() => {
        rejected.notifier.setUnreadCount(2);
        rejected.notifier.setUnreadCount(0);
    });
    await Promise.resolve();
    assert.deepEqual(rejected.badgeCalls, [['set', 2], ['clear']]);

    const throwing = makeFixture({ badgeMode: 'throw' });
    assert.doesNotThrow(() => {
        throwing.notifier.setUnreadCount(2);
        throwing.notifier.setUnreadCount(0);
    });
    assert.deepEqual(throwing.badgeCalls, [['set', 2], ['clear']]);

    const missing = makeFixture({ badgeMode: 'none' });
    assert.doesNotThrow(() => {
        missing.notifier.setUnreadCount(2);
        missing.notifier.setUnreadCount(0);
    });
});

test('setUnreadCount normalizes invalid numeric inputs safely', () => {
    const f = makeFixture({ visibilityState: 'hidden', titleEnabled: true, badgeMode: 'ok' });
    for (const bad of [-3, 0, 0.9, NaN, Infinity, -Infinity, null, undefined, 'abc']) {
        f.notifier.setUnreadCount(bad);
        assert.equal(f.doc.title, 'Alice - SillyTavern');
        assert.deepEqual(f.badgeCalls.at(-1), ['clear']);
    }
    f.notifier.setUnreadCount('3.7');
    assert.equal(f.doc.title, '(3) Alice - SillyTavern');
    assert.deepEqual(f.badgeCalls.at(-1), ['set', 3]);
});

test('dispose cleans up listeners, observer, title prefix, and badge, and is idempotent', () => {
    const f = makeFixture({
        visibilityState: 'hidden',
        desktopEnabled: true,
        titleEnabled: true,
        permission: 'granted',
        badgeMode: 'ok',
    });

    assert.equal(getEventListeners(f.doc, 'visibilitychange').length, 1);
    f.notifier.setUnreadCount(4);
    assert.equal(f.doc.title, '(4) Alice - SillyTavern');
    assert.equal(f.observers.length, 1);
    assert.equal(f.observers[0].disconnected, false);

    f.badgeCalls.length = 0;
    f.notifier.dispose();
    assert.equal(getEventListeners(f.doc, 'visibilitychange').length, 0);
    assert.equal(f.observers[0].disconnected, true);
    assert.equal(f.doc.title, 'Alice - SillyTavern');
    assert.deepEqual(f.badgeCalls, [['clear']]);

    // Second dispose is a no-op
    f.notifier.dispose();
    assert.deepEqual(f.badgeCalls, [['clear']]);

    // Disposed notifier ignores future updates and notifications
    f.notifier.setUnreadCount(9);
    assert.equal(f.doc.title, 'Alice - SillyTavern');
    assert.deepEqual(f.badgeCalls, [['clear']]);
    assert.equal(f.notifier.notifyIncoming({ unreadCount: 9 }), false);
    assert.equal(f.notifCalls.length, 0);
});
