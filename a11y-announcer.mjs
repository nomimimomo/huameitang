const phases = new Map([
    ['start', '开始生成回复'],
    ['done', '回复生成完成'],
    ['stopped', '已停止生成回复'],
    ['error', '回复生成失败'],
]);

export function createA11yAnnouncer({
    doc = globalThis.document, root = doc.body, incomingDebounceMs = 350,
    formatIncoming = n => '收到 ' + n + ' 封新来信',
} = {}) {
    const status = doc.createElement('div');
    status.className = 'hmt-sr-only';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');
    root.appendChild(status);
    let timer, pending = 0, disposed = false;

    function announce(message) {
        if (disposed) return;
        const text = String(message);
        status.textContent = status.textContent === text ? text + '\u200B' : text;
    }
    function announceStreamState(phase, detail = '') {
        const label = phases.get(phase);
        if (label) announce(detail ? label + '，' + detail : label);
    }
    function queueIncoming(count = 1) {
        if (disposed || !Number.isSafeInteger(count) || count <= 0) return;
        pending += count;
        clearTimeout(timer);
        timer = setTimeout(() => {
            const total = pending;
            pending = 0;
            announce(formatIncoming(total));
        }, incomingDebounceMs);
    }
    function dispose() {
        disposed = true;
        clearTimeout(timer);
        status.remove();
    }
    return { announce, announceStreamState, queueIncoming, dispose };
}

export function bindRovingTabindex(container, {
    itemSelector = 'button:not([disabled]):not([hidden])', orientation = 'horizontal',
} = {}) {
    const [previous, next] = orientation === 'vertical'
        ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const originals = new Map();
    let active;
    function items() {
        return Array.from(container.querySelectorAll(itemSelector));
    }
    function activate(list, target) {
        if (active && active !== target && container.contains(active)) active.tabIndex = -1;
        active = target;
        for (const item of list) {
            if (!originals.has(item)) originals.set(item, item.getAttribute('tabindex'));
            item.tabIndex = item === target ? 0 : -1;
        }
    }
    function sync() {
        const list = items();
        const focused = container.ownerDocument.activeElement;
        activate(list, list.includes(focused) ? focused : list.includes(active) ? active :
            list.find(item => item.getAttribute('tabindex') === '0') || list[0]);
    }
    function onFocus(event) {
        const list = items();
        if (list.includes(event.target)) activate(list, event.target);
    }
    function onKey(event) {
        if (event.target.closest('input,textarea,[contenteditable],#send_textarea')) return;
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        const list = items();
        const index = list.findIndex(item => item.contains(event.target));
        if (index < 0) return;
        let destination;
        switch (event.key) {
            case previous: destination = (index + list.length - 1) % list.length; break;
            case next: destination = (index + 1) % list.length; break;
            case 'Home': destination = 0; break;
            case 'End': destination = list.length - 1; break;
            default: return;
        }
        event.preventDefault();
        activate(list, list[destination]);
        active.focus();
    }
    sync();
    container.addEventListener('keydown', onKey);
    container.addEventListener('focusin', onFocus);
    function dispose() {
        container.removeEventListener('keydown', onKey);
        container.removeEventListener('focusin', onFocus);
        for (const [item, value] of originals) {
            if (value === null) item.removeAttribute('tabindex');
            else item.setAttribute('tabindex', value);
        }
        originals.clear();
    }
    return { sync, dispose };
}

export function createFocusGuard({ doc = globalThis.document, sendTextareaId = 'send_textarea' } = {}) {
    let opener;
    function valid(el) {
        return el?.isConnected && el !== doc.body && el !== doc.documentElement &&
            el.id !== sendTextareaId && !el.disabled && !el.closest?.('[hidden],[inert]') &&
            typeof el.focus === 'function';
    }
    function capture() {
        opener = valid(doc.activeElement) ? doc.activeElement : null;
    }
    function restore(fallbackEl) {
        const target = valid(opener) ? opener : fallbackEl;
        opener = null;
        if (valid(target)) target.focus();
    }
    return { capture, restore };
}
