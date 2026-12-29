import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveExtremeThemeColors as resolve, bindSheetHandle, bindListPullToClose,
    bindWatchSnap } from '../gestures-theme.mjs';

test('white wallpaper under translucent black, keep compliant ink', () => {
    const theme = resolve({ bgRgba: 'rgba(0,0,0,0.15)', fgRgba: '#fff' });
    assert.equal(theme.bgRgba, 'rgba(0, 0, 0, 0.92)');
    assert.equal(theme.fgRgba, '#fff');
    assert.ok(theme.contrast >= 13);
    assert.ok(Math.abs(theme.contrast - 1.05 / (0.05 + ((0.08 + 0.055) / 1.055) ** 2.4)) < 1e-10);
    assert.equal(resolve({ bgRgba: [0,0,0,0.95], fgRgba: '#fff' }).bgRgba, 'rgba(0, 0, 0, 0.95)');
});

test('invert unsafe colors and composite translucent foreground before scoring', () => {
    assert.equal(resolve({ bgRgba: '#fff', fgRgba: '#eee' }).fgRgba, '#111111');
    assert.equal(resolve({ bgRgba: '#000', fgRgba: 'rgba(255,255,255,.1)' }).fgRgba, '#F2F2F2');
    assert.equal(resolve({ bgRgba: '#000', fgRgba: '#fff', minAlpha: 1 }).contrast, 21);
    assert.throws(() => resolve({ bgRgba: '#000', fgRgba: 'bad' }), TypeError);
});

test('middle grey keeps RGB when neither preferred ink passes', () => {
    const theme = resolve({ bgRgba: 'rgba(119,119,119,0.92)', fgRgba: '#777' });
    assert.equal(theme.bgRgba, 'rgba(119, 119, 119, 1)');
    assert.equal(theme.fgRgba, '#000000');
    assert.ok(Math.abs(theme.contrast - 4.68949989) < 1e-7);
});

test('saturated surfaces and complete gray ramp meet text and border thresholds', () => {
    const colors = ['#f00','#0f0','#00f','#ff0','#f0f','#0ff',
        ...Array.from({ length: 256 }, (_, i) => [i, i, i, 0.1])];
    for (const bgRgba of colors) {
        const theme = resolve({ bgRgba, fgRgba: bgRgba });
        assert.ok(theme.contrast >= 4.5);
        assert.equal(theme.secondaryRgba, theme.fgRgba);
        assert.equal(theme.borderRgba, theme.fgRgba);
    }
});

function fixture() {
    const listeners = new Map(), captured = new Set();
    const el = {
        style: { touchAction: 'auto' }, scrollTop: 0,
        addEventListener(type, fn, opts) { listeners.set(type, { fn, opts }); },
        removeEventListener(type, fn) { if (listeners.get(type)?.fn === fn) listeners.delete(type); },
        setPointerCapture(id) { captured.add(id); },
        releasePointerCapture(id) { captured.delete(id); },
        getBoundingClientRect: () => ({ left: 100, top: 100, width: 40, height: 50 }),
        ownerDocument: {
            defaultView: { innerWidth: 360, innerHeight: 640, getComputedStyle: () => ({}) },
            body: { appendChild() {} }, createElement: () => ({ style: {}, remove() {} }),
        },
    };
    function fire(type, y, t = 0, extra = {}) {
        let blocked = false;
        listeners.get(type)?.fn({ clientY: y, clientX: 110, button: 0, pointerId: 1,
            timeStamp: t, cancelable: true, preventDefault() { blocked = true; },
            touches: [{ clientY: y, identifier: 9 }], ...extra });
        return blocked;
    }
    return { el, fire, captured, listeners };
}

for (const end of ['pointerup', 'pointercancel']) {
    test('sheet distance, velocity, capture and teardown via ' + end, () => {
        const { el, fire, captured, listeners } = fixture();
        const snaps = [], moves = [];
        const remove = bindSheetHandle(el, { onDrag: dy => moves.push(dy), onSnap: s => snaps.push(s) });
        for (const [dy, ms] of [[80, 200], [-10, 10], [-60, 200], [10, 90]]) {
            fire('pointerdown', 100);
            assert.ok(captured.has(1));
            fire('pointermove', 300, 5, { pointerId: 2 });
            fire('pointermove', 100 + dy, ms);
            assert.equal(el.style.touchAction, 'none');
            fire(end, end === 'pointerup' ? 100 + dy : 0, ms + 1);
            fire('lostpointercapture', 0);
            assert.equal(captured.size, 0);
        }
        assert.deepEqual(snaps, ['watch','half','full','full']);
        assert.deepEqual(moves, [80,-10,-60,10]);
        fire('pointerdown', 1);
        remove();
        remove();
        assert.equal(captured.size + listeners.size, 0);
        assert.equal(el.style.touchAction, 'auto');
    });

    test('watch docks inside viewport with safe area via ' + end, () => {
        const { el, fire, captured, listeners } = fixture();
        const positions = [];
        const remove = bindWatchSnap(el, { safeMargin: 2, onPosition: p => positions.push(p) });
        for (const [clientX, y] of [[45, -100], [225, 800]]) {
            fire('pointerdown', 110);
            fire('pointermove', y, 10, { clientX });
            fire(end, y, 20, { clientX: end === 'pointerup' ? clientX : 0 });
            el.ownerDocument.defaultView.getComputedStyle = () => ({ paddingRight: '8px' });
        }
        assert.deepEqual(positions.filter(p => p.snapped), [
            { x: 16, y: 16, snapped: true }, { x: 296, y: 574, snapped: true },
        ]);
        remove();
        assert.equal(captured.size + listeners.size, 0);
    });
}

test('native scrolling wins unless both scroll positions, direction and cancelability allow pull', () => {
    const { el, fire, listeners } = fixture();
    const snaps = [], moves = [];
    const remove = bindListPullToClose(el, { onDrag: d => moves.push(d), onSnap: s => snaps.push(s) });
    assert.equal(listeners.get('touchmove').opts.passive, false);
    for (const [start, now, dy, cancelable] of [[10,0,80,true],[0,1,80,true],[0,0,-1,true],
        [0,0,0,true],[0,0,80,false]]) {
        el.scrollTop = start;
        fire('touchstart', 10);
        el.scrollTop = now;
        assert.equal(fire('touchmove', 10 + dy, 0, { cancelable }), false);
        fire('touchend');
    }
    assert.deepEqual(snaps, []);
    for (const end of ['touchcancel','touchend']) {
        el.scrollTop = -1;
        fire('touchstart', 20);
        assert.ok(fire('touchmove', 100));
        fire(end);
        assert.equal(fire('touchmove', 160), false);
    }
    assert.deepEqual(moves, [80,80]);
    assert.deepEqual(snaps, ['half','watch']);
    remove();
    assert.equal(listeners.size, 0);
    assert.equal(el.style.touchAction, 'auto');
});
