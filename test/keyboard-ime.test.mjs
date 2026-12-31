import test from 'node:test';
import assert from 'node:assert/strict';
import { bindGlobalShortcuts, bindImeSafeSubmit, isStOverlayOpen,
    normalizeToggleShortcut, PRESET_TOGGLE_SHORTCUTS } from '../keyboard-ime.mjs';

function send(target, key, props = {}, type = 'keydown') {
    const event = new Event(type, { cancelable: true, bubbles: true });
    Object.assign(event, { key });
    // Node Event defaults to untrusted. Model a physical Escape unless explicitly overridden.
    if (key === 'Escape') props = { isTrusted: true, ...props };
    for (const [name, value] of Object.entries(props)) Object.defineProperty(event, name, { value });
    let stopped = false;
    event.stopPropagation = () => { stopped = true; };
    target.dispatchEvent(event);
    assert.equal(stopped, event.defaultPrevented);
    return event.defaultPrevented;
}

function phone(options = {}) {
    const win = new EventTarget();
    const nodes = new Map();
    const doc = { querySelectorAll: selector => nodes.get(selector) ?? [] };
    const state = { depth: 2, toggles: 0 };
    const dispose = bindGlobalShortcuts({
        win, doc, isOpen: () => state.depth > 0, isInsidePhone: node => node.phone,
        onToggle: () => state.toggles++, onEscapeStep: () => state.depth--, ...options,
    });
    return { win, doc, nodes, state, dispose };
}

test('untrusted Escape passes through without stepping back', () => {
    const { win, state } = phone();
    assert.equal(send(win, 'Escape', { isTrusted: false }), false);
    assert.equal(state.depth, 2);
});

test('settings normalize presets, disable empty values and fall back for unsupported chords', () => {
    assert.ok(Object.isFrozen(PRESET_TOGGLE_SHORTCUTS));
    assert.deepEqual(PRESET_TOGGLE_SHORTCUTS, ['Alt+Shift+H', 'Alt+Shift+P', 'Ctrl+Shift+H', '']);
    for (const value of PRESET_TOGGLE_SHORTCUTS) assert.equal(normalizeToggleShortcut(value), value);
    for (const value of [false, null, undefined, '  ']) assert.equal(normalizeToggleShortcut(value), '');
    assert.equal(normalizeToggleShortcut(' shift + ALT + p '), 'Alt+Shift+P');
    assert.equal(normalizeToggleShortcut('SHIFT+ctrl+h'), 'Ctrl+Shift+H');
    for (const value of [true, 0, {}, 'Ctrl+K', 'Alt++P', 'Shift+Shift+P', 'Alt+Shift+P+P', 'Escape']) {
        assert.equal(normalizeToggleShortcut(value), 'Alt+Shift+H');
    }
});

test('Escape yields to Popup, open dialogs, native editors, legacy panels and drawers', () => {
    const { win, nodes, state } = phone();
    win.Popup = { util: { isPopupOpen: () => true } };
    assert.equal(send(win, 'Escape'), false);
    win.Popup.util.isPopupOpen = () => false;
    for (const selector of [
        'dialog[open]:not([closing])', '#curEditTextarea', '#mes_stop', '#dialogue_popup',
        '#select_chat_popup', '#character_popup', '#dialogue_del_mes_cancel', '#logprobsViewer',
        '#cfgConfig', '#floatingPrompt', '#WorldInfo', '.drawer-content.openDrawer',
    ]) {
        nodes.set(selector, [{ hidden: true }, { style: { display: 'block' } }]);
        assert.equal(send(win, 'Escape'), false, selector);
        nodes.clear();
    }
    assert.equal(state.depth, 2);
});

test('hidden overlays yield to one Escape step per press while open and outside composition', () => {
    const { win, doc, nodes, state, dispose } = phone();
    nodes.set('#mes_stop', [{ parentElement: { style: { display: 'none' } } }]);
    nodes.set('#WorldInfo', [{ style: { visibility: 'hidden' } }, { getClientRects: () => [] }]);
    assert.equal(isStOverlayOpen(doc, win), false);
    assert.equal(send(win, 'Escape', { isComposing: true }), false);
    assert.equal(send(win, 'Escape'), true);
    assert.equal(state.depth, 1);
    assert.equal(send(win, 'Escape'), true);
    assert.equal(state.depth, 0);
    assert.equal(send(win, 'Escape'), false);
    state.depth = 1;
    dispose();
    assert.equal(send(win, 'Escape'), false);
});

test('external focus keeps both keys, phone focus permits Alt+Shift+P', () => {
    const { win, doc, state } = phone();
    const chord = { altKey: true, shiftKey: true };
    for (const node of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { isContentEditable: true }]) {
        doc.activeElement = node;
        assert.equal(send(win, 'P', chord), false);
        assert.equal(send(win, 'Escape'), false);
    }
    doc.activeElement = { tagName: 'TEXTAREA', phone: true };
    assert.equal(send(win, 'P', { ...chord, ctrlKey: true }), false);
    assert.equal(send(win, 'P', chord), true);
    assert.equal(send(win, '∏', { ...chord, code: 'KeyP' }), true);
    assert.equal(state.toggles, 2);
});

test('toggle chord can change or be disabled without rebinding', () => {
    let shortcut = 'Ctrl+K';
    const { win, state } = phone({ getToggleShortcut: () => shortcut });
    assert.equal(send(win, 'P', { altKey: true, shiftKey: true }), false);
    assert.equal(send(win, 'k', { ctrlKey: true }), true);
    for (shortcut of [false, null, '']) assert.equal(send(win, 'k', { ctrlKey: true }), false);
    assert.equal(state.toggles, 1);
});

test('Safari composition end, 229 and timestamp guard are independent per textarea', () => {
    const a = new EventTarget(), b = new EventTarget();
    let count = 0;
    const dispose = bindImeSafeSubmit(a, () => count++);
    bindImeSafeSubmit(b, () => count++);
    assert.equal(send(a, 'Enter', { isComposing: true }), false);
    send(a, '', { timeStamp: 80 }, 'compositionstart');
    assert.equal(send(a, 'Enter', { timeStamp: 90 }), false);
    send(a, '', { timeStamp: 100 }, 'compositionend');
    assert.equal(send(a, 'Enter', { timeStamp: 110, keyCode: 229 }), false);
    for (const timeStamp of [90, 110, 149]) assert.equal(send(a, 'Enter', { timeStamp }), false);
    assert.equal(send(a, 'Enter', { timeStamp: 200, keyCode: 229 }), false);
    assert.equal(count, 0);
    assert.equal(send(b, 'Enter', { timeStamp: 10 }), true);
    assert.equal(send(a, 'Enter', { timeStamp: 150 }), true);
    dispose();
    assert.equal(send(a, 'Enter', { timeStamp: 300 }), false);
    assert.equal(count, 2);
});

test('Android non-Enter 229, modified Enter and mobile newline remain native', () => {
    for (const isMobile of [false, true]) {
        const input = new EventTarget();
        let count = 0;
        bindImeSafeSubmit(input, () => count++, { isMobile });
        assert.equal(send(input, 'a', { keyCode: 229 }), false);
        for (const mod of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) {
            assert.equal(send(input, 'Enter', { [mod]: true }), false);
        }
        assert.equal(send(input, 'Enter'), !isMobile);
        assert.equal(count, isMobile ? 0 : 1);
    }
});
