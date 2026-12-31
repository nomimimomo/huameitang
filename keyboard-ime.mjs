export const PRESET_TOGGLE_SHORTCUTS = Object.freeze(['Alt+Shift+H', 'Alt+Shift+P', 'Ctrl+Shift+H', '']);

// Settings accept only presets, ignoring case, whitespace and modifier order.
// Direct bindGlobalShortcuts callers can still supply custom chords.
export function normalizeToggleShortcut(value) {
    if (value == null || value === false) return '';
    if (typeof value !== 'string') return PRESET_TOGGLE_SHORTCUTS[0];
    if (!value.trim()) return '';
    const parts = value.split('+').map(part => part.trim().toLowerCase());
    const key = parts.pop();
    if (parts.length === 2 && parts.includes('shift')) {
        if (parts.includes('alt') && key === 'p') return 'Alt+Shift+P';
        if (parts.includes('ctrl') && key === 'h') return 'Ctrl+Shift+H';
    }
    return PRESET_TOGGLE_SHORTCUTS[0];
}

const overlaySelectors = [
    'dialog[open]:not([closing])', '#curEditTextarea', '#mes_stop', '#dialogue_popup',
    '#select_chat_popup', '#character_popup', '#dialogue_del_mes_cancel', '#logprobsViewer',
    '#cfgConfig', '#floatingPrompt', '#WorldInfo', '.drawer-content.openDrawer',
];

function visible(element, win) {
    if (element.checkVisibility) {
        return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    for (let node = element; node; node = node.parentElement) {
        const style = win.getComputedStyle?.(node) ?? node.style;
        if (node.hidden || style?.display === 'none' || style?.visibility === 'hidden'
            || style?.visibility === 'collapse' || style?.opacity === '0') return false;
    }
    return !element.getClientRects || element.getClientRects().length > 0;
}

export function isStOverlayOpen(doc = document, win = window) {
    if (win.Popup?.util?.isPopupOpen?.()) return true;
    return overlaySelectors.some(selector => {
        const nodes = doc.querySelectorAll?.(selector) ?? [doc.querySelector(selector)];
        return Array.from(nodes).some(node => node && visible(node, win));
    });
}

function editable(node) {
    return node?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(node?.tagName)
        || node?.closest?.('[role="textbox"]');
}

function matchesShortcut(event, shortcut) {
    if (typeof shortcut !== 'string' || !shortcut.trim()) return false;
    const parts = shortcut.toLowerCase().split('+').map(part => part.trim());
    const key = parts.pop();
    // Option on macOS can turn the letter in event.key into a symbol.
    if (!key || (key !== event.key?.toLowerCase() && event.code?.toLowerCase() !== 'key' + key)) return false;
    const modifiers = new Set(parts);
    for (const name of ['alt', 'shift', 'ctrl', 'meta']) {
        if (modifiers.delete(name) !== Boolean(event[name + 'Key'])) return false;
    }
    return modifiers.size === 0;
}

// getToggleShortcut returns a chord such as "Ctrl+Shift+K", or false/null/'' to disable.
export function bindGlobalShortcuts({
    win = window, doc = document, isOpen, isInsidePhone = () => false, onToggle, onEscapeStep,
    getToggleShortcut = () => 'Alt+Shift+P',
}) {
    function keydown(event) {
        if (event.defaultPrevented || event.isComposing) return;
        const escape = event.key === 'Escape';
        if (escape && event.isTrusted === false) return;
        if (escape ? !isOpen() : !matchesShortcut(event, getToggleShortcut())) return;
        const target = event.composedPath?.()[0] ?? event.target;
        if ([target, doc.activeElement].some(node => editable(node) && !isInsidePhone(node))) return;
        if (escape && isStOverlayOpen(doc, win)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
            if (escape) onEscapeStep(event);
            else onToggle(event);
        }
    }
    const options = { capture: true };
    win.addEventListener('keydown', keydown, options);
    return () => win.removeEventListener('keydown', keydown, options);
}

export function bindImeSafeSubmit(textarea, onSubmit, { isMobile = false } = {}) {
    let composing = false;
    let lastCompEndTs = -Infinity;
    function start() { composing = true; }
    function end(event) {
        composing = false;
        lastCompEndTs = event.timeStamp;
    }
    function keydown(event) {
        if (isMobile || event.defaultPrevented || event.key !== 'Enter'
            || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        // Keep candidate selection native, including Safari's reversed event order.
        if (event.isComposing || event.keyCode === 229 || composing
            || Math.abs(event.timeStamp - lastCompEndTs) < 50) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onSubmit(event);
    }
    textarea.addEventListener('compositionstart', start);
    textarea.addEventListener('compositionend', end);
    textarea.addEventListener('keydown', keydown);
    return () => {
        textarea.removeEventListener('compositionstart', start);
        textarea.removeEventListener('compositionend', end);
        textarea.removeEventListener('keydown', keydown);
    };
}
