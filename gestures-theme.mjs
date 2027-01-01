// Channels are encoded sRGB bytes. Alpha is a fraction. Keep full precision until CSS output.
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

function parseColor(value) {
    if (typeof value === 'string') {
        const s = value.trim();
        if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(s)) {
            const hex = s.length <= 5 ? s.slice(1).replace(/./g, '$&$&') : s.slice(1);
            return hex.match(/../g).map((v, i) => parseInt(v, 16) / (i === 3 ? 255 : 1));
        }
        const match = /^rgba?\(([^()]+)\)$/i.exec(s);
        if (!match) throw new TypeError('Expected rgb(), rgba() or hex');
        value = match[1].trim().split(/\s*[,/]\s*|\s+/).map((token, i) => {
            if (!token) return NaN;
            return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 * (i === 3 ? 1 : 255)
                : Number(token);
        });
    } else if (value && !Array.isArray(value)) {
        value = [value.r, value.g, value.b, value.a ?? 1];
    }
    if (![3, 4].includes(value?.length) || !value.every(Number.isFinite))
        throw new TypeError('Expected finite RGB(A) channels');
    return value.map((v, i) => clamp(v, 0, i === 3 ? 1 : 255));
}

/** Parse into unpremultiplied sRGB bytes and fractional alpha. */
export function normalizeCssColorToRgba(value, { doc = globalThis.document, canvasFactory } = {}) {
    try {
        if (typeof value !== 'string' || !/^(?:color-mix|oklch|oklab|lab|lch|color)\(/i.test(value.trim())) {
            const [r, g, b, a = 1] = parseColor(value);
            return [r, g, b, a].every(Number.isFinite) ? [r, g, b, a] : null;
        }
        const canvas = canvasFactory ? canvasFactory(1, 1) : doc?.createElement('canvas');
        if (!canvas) return null;
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
        if (!ctx) return null;
        // Invalid assignments silently retain the previous fill. Try two different
        // sentinels so a valid color matching the first is still accepted.
        ctx.fillStyle = '#010203';
        const first = ctx.fillStyle;
        ctx.fillStyle = value;
        if (ctx.fillStyle === first) {
            ctx.fillStyle = '#040506';
            ctx.fillStyle = value;
            if (ctx.fillStyle !== first) return null;
        }
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        if (![r, g, b, a].every(n => Number.isFinite(n) && n >= 0 && n <= 255)) return null;
        return [r, g, b, a / 255];
    } catch {
        return null;
    }
}

function over([r, g, b, a = 1], background) {
    return [r, g, b].map((v, i) => v * a + background[i] * (1 - a));
}

function luminance(rgb) {
    const [r, g, b] = rgb.map(byte => {
        const v = byte / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function score(bg, fg) {
    return Math.min(...[0, 255].map(w => {
        const surface = over(bg, [w, w, w]);
        const a = luminance(surface), b = luminance(over(fg, surface));
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }));
}

const rgba = channels => `rgba(${channels.join(', ')})`;

/** Like resolveExtremeThemeColors, return CSS strings suitable for custom properties. */
export function resolveThemeSurface({ bgColor, fgColor, minAlpha = 0.92, clampedAlpha = 0.94,
    minContrast = 4.6, doc = globalThis.document, canvasFactory } = {}) {
    const read = value => normalizeCssColorToRgba(value, { doc, canvasFactory });
    let bg = read(bgColor) ?? read('#171717');
    let fg = read(fgColor) ?? read('#f2f2f2');
    const clamped = bg[3] < minAlpha;
    if (clamped) {
        const base = luminance(bg) < 0.5 ? '#171717' : '#f5f5f5';
        bg = [...over(bg, parseColor(base)), clamp(Math.max(minAlpha, clampedAlpha), 0, 1)];
    }
    let fgRgba = rgba(fg);
    function choose(dark, light) {
        fgRgba = score(bg, parseColor(dark)) >= score(bg, parseColor(light)) ? dark : light;
        fg = parseColor(fgRgba);
    }
    if (score(bg, fg) < minContrast) choose('#1a1a1a', '#f2f2f2');
    if (score(bg, fg) < minContrast) {
        bg[3] = 1;
        choose('#000000', '#ffffff');
        // Near luminance 0.179 even the better ink can score only sqrt(21).
        // Shift toward the opposite endpoint just enough to meet the target.
        const step = fg[0] === 0 ? 1 : -1;
        for (let i = 0; i < 255 && score(bg, fg) < minContrast; i++) {
            for (let channel = 0; channel < 3; channel++)
                bg[channel] = clamp(bg[channel] + step, 0, 255);
        }
    }
    return { bgRgba: rgba(bg), fgRgba, contrast: score(bg, fg), clamped,
        borderRgba: fgRgba, secondaryRgba: fgRgba };
}

/** Return CSS colors and the minimum contrast across both wallpaper extremes. */
export function resolveExtremeThemeColors({ bgRgba, fgRgba, minAlpha = 0.92 }) {
    if (!Number.isFinite(minAlpha)) throw new TypeError('Expected finite minAlpha');
    const bg = normalizeCssColorToRgba(bgRgba), fg = normalizeCssColorToRgba(fgRgba);
    if (!bg || !fg) throw new TypeError('Expected valid theme colors');
    bg[3] = clamp(Math.max(bg[3] ?? 1, minAlpha), 0, 1);
    let color = typeof fgRgba === 'string' ? fgRgba : `rgba(${[...fg.slice(0, 3), fg[3] ?? 1].join(', ')})`;
    let contrast = score(bg, fg);
    function choose(dark, light) {
        const d = score(bg, parseColor(dark)), l = score(bg, parseColor(light));
        color = d >= l ? dark : light;
        contrast = Math.max(d, l);
    }
    if (contrast < 4.5) choose('#111111', '#F2F2F2');
    if (contrast < 4.5) {
        // Mid-tones can defeat both preferred inks even on an opaque surface.
        bg[3] = 1;
        choose('#000000', '#FFFFFF');
    }
    return { bgRgba: `rgba(${bg.join(', ')})`, fgRgba: color, contrast,
        borderRgba: color, secondaryRgba: color };
}

// Install before hit-testing. Preserve existing inline declarations on teardown.
function binding(el, styles) {
    const cleanup = [];
    for (const [key, value] of Object.entries(styles)) {
        const old = el.style[key];
        el.style[key] = value;
        cleanup.push(() => { if (el.style[key] === value) el.style[key] = old; });
    }
    return {
        on(type, listener, options) {
            el.addEventListener(type, listener, options);
            cleanup.push(() => el.removeEventListener(type, listener, options));
        },
        dispose() { for (const undo of cleanup.splice(0).reverse()) undo(); },
    };
}

function pointerDrag(el, start, update) {
    const events = binding(el, { touchAction: 'none', userSelect: 'none' });
    let active;
    function release() {
        const {id,capture} = active;
        active = null;
        if (capture.hasPointerCapture?.(id) !== false) capture.releasePointerCapture?.(id);
    }
    events.on('pointerdown', e => {
        if (active || e.isPrimary === false || e.button !== 0) return;
        const data = start(e);
        // Keep nested watch buttons as click targets after pointer capture.
        const capture = e.target?.setPointerCapture ? e.target : el;
        capture.setPointerCapture(e.pointerId);
        active = { id: e.pointerId, data, capture };
    });
    events.on('pointermove', e => {
        if (active && active.id === e.pointerId) update(active.data, e, false);
    });
    function finish(e) {
        if (!active || active.id !== e.pointerId) return;
        const { data } = active;
        release();
        // Cancellation and lost capture can report zero coordinates.
        update(data, e.type === 'pointerup' ? e : null, true);
    }
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) events.on(type, finish);
    return () => {
        events.dispose();
        if (active) release();
    };
}

const states = ['watch', 'half', 'full'];
/** onDrag(dyPx, velocityPxPerMs), onSnap(state). getState may read external sheet state. */
export function bindSheetHandle(handleEl, { onDrag, onSnap, getState } = {}) {
    let current = 'half';
    return pointerDrag(handleEl, e => ({
        initial: states.indexOf(getState?.() ?? current),
        origin: e.clientY, y: e.clientY, time: e.timeStamp, velocity: 0,
    }), (p, e, done) => {
        if (e) {
            const elapsed = e.timeStamp - p.time;
            if (elapsed > 100) p.velocity = 0;
            else if (elapsed > 0 && p.y !== e.clientY) p.velocity = (e.clientY - p.y) / elapsed;
            if (p.y !== e.clientY) p.time = e.timeStamp;
            p.y = e.clientY;
        }
        const dy = p.y - p.origin;
        if (!done) return onDrag?.(dy, p.velocity);
        const direction = Math.abs(dy) >= 48 ? Math.sign(dy)
            : Math.abs(dy) >= 6 && Math.abs(p.velocity) >= 0.5 ? Math.sign(p.velocity) : 0;
        current = states[clamp(p.initial - direction, 0, 2)];
        onSnap?.(current);
    });
}

/** onDrag(dyPx), onSnap('watch' | startingState). No callbacks for native scrolling. */
export function bindListPullToClose(listEl, { onDrag, onSnap, getState } = {}) {
    const events = binding(listEl, { overflowY: 'auto', overscrollBehaviorY: 'contain', touchAction: 'pan-y' });
    let pull;
    function finish(cancel = false) {
        const p = pull;
        pull = null;
        if (p?.dy) onSnap?.(!cancel && p.dy >= 48 ? 'watch' : p.state);
    }
    events.on('touchstart', e => {
        finish(true);
        if (e.touches.length !== 1) return;
        const touch = e.touches[0];
        pull = { top: listEl.scrollTop, y: touch.clientY, id: touch.identifier,
            state: getState?.() ?? 'half', dy: 0 };
    }, { passive: true });
    events.on('touchmove', e => {
        if (!pull) return;
        const touch = e.touches[0];
        if (e.touches.length !== 1 || touch.identifier !== pull.id) return finish(true);
        const dy = touch.clientY - pull.y;
        if (pull.top <= 0 && listEl.scrollTop <= 0 && dy > 0 && e.cancelable) {
            e.preventDefault();
            pull.dy = dy;
            onDrag?.(dy);
        } else if (pull.dy) finish(true);
    }, { passive: false });
    events.on('touchend', () => finish());
    events.on('touchcancel', () => finish(true));
    return () => { pull = null; events.dispose(); };
}

function watchBounds(el, rect, margin) {
    const doc = el.ownerDocument, view = doc.defaultView;
    const probe = doc.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:' +
        ['top', 'right', 'bottom', 'left'].map(side => `env(safe-area-inset-${side}, 0px)`).join(' ');
    doc.body.appendChild(probe);
    try {
        const css = view.getComputedStyle(probe);
        const inset = side => margin + (parseFloat(css['padding' + side]) || 0);
        const left = inset('Left'), top = inset('Top');
        return { left, top, right: Math.max(left, view.innerWidth - rect.width - inset('Right')),
            bottom: Math.max(top, view.innerHeight - rect.height - inset('Bottom')) };
    } finally { probe.remove(); }
}

/** onPosition({ x, y, snapped }) uses viewport top-left coordinates in CSS pixels. */
export function bindWatchSnap(watchEl, { safeMargin = 16, onPosition } = {}) {
    const margin = Number.isFinite(safeMargin) ? Math.max(16, safeMargin) : 16;
    return pointerDrag(watchEl, e => {
        const rect = watchEl.getBoundingClientRect();
        return { ...watchBounds(watchEl, rect, margin), x: rect.left, y: rect.top,
            dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    }, (p, e, snapped) => {
        p.x = clamp(e ? e.clientX - p.dx : p.x, p.left, p.right);
        p.y = clamp(e ? e.clientY - p.dy : p.y, p.top, p.bottom);
        if (snapped) p.x = p.x - p.left <= p.right - p.x ? p.left : p.right;
        onPosition?.({ x: p.x, y: p.y, snapped });
    });
}
