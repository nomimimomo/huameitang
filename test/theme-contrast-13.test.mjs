import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeCssColorToRgba as normalize, resolveThemeSurface as surface,
    resolveExtremeThemeColors as legacy } from '../gestures-theme.mjs';

test('simple colors preserve precision without a canvas', () => {
    assert.deepEqual(normalize('#abc'), [170, 187, 204, 1]);
    assert.deepEqual(normalize('#1234'), [17, 34, 51, 68 / 255]);
    assert.deepEqual(normalize('#11223380'), [17, 34, 51, 128 / 255]);
    assert.deepEqual(normalize('rgb(100% 0% 50% / 25%)'), [255, 0, 127.5, 0.25]);
    assert.deepEqual(normalize('rgba(23,23,23,0)'), [23, 23, 23, 0]);
    assert.deepEqual(normalize([1, 2, 3]), [1, 2, 3, 1]);
    assert.deepEqual(normalize({ r: 300, g: 2, b: -5, a: 0 }), [255, 2, 0, 0]);
    for (const bad of ['#12', 'rgb(1,2)', [0, NaN, 0], null, {}]) assert.equal(normalize(bad), null);
});

const samples = new Map([
    ['oklch(60% 0.1 20)', [180, 100, 100, 255]],
    ['color-mix(in srgb, red, transparent)', [255, 0, 0, 128]],
    ['color(srgb 0 0 0)', [0, 0, 0, 255]],
    ['lab(100% 0 0)', [255, 255, 255, 255]],
]);

function canvasFactory() {
    let fill, drawn;
    return {
        getContext(type, options) {
            assert.deepEqual([this.width, this.height, type, options],
                [1, 1, '2d', { colorSpace: 'srgb', willReadFrequently: true }]);
            return {
                get fillStyle() { return fill; },
                set fillStyle(value) {
                    if (samples.has(value) || value.startsWith('#')) fill = value;
                },
                fillRect(...rect) {
                    assert.deepEqual(rect, [0, 0, 1, 1]);
                    drawn = fill;
                },
                getImageData(...rect) {
                    assert.deepEqual(rect, [0, 0, 1, 1]);
                    return { data: new Uint8ClampedArray(samples.get(drawn) ?? [0, 0, 0, 255]) };
                },
            };
        },
    };
}

test('CSS Color 4 uses a single sRGB pixel and rejects ignored fills and unavailable canvas', () => {
    for (const [value, [r, g, b, a]] of samples)
        assert.deepEqual(normalize(value, { canvasFactory }), [r, g, b, a / 255]);
    assert.equal(normalize('lab(broken)', { canvasFactory }), null);
    assert.equal(normalize('lab(100% 0 0)', { doc: null }), null);
    assert.equal(normalize('lab(100% 0 0)', { canvasFactory() { throw Error('blocked'); } }), null);
    assert.equal(surface({ bgColor: 'lab(100% 0 0)', canvasFactory }).bgRgba, 'rgba(255, 255, 255, 1)');
});

test('legacy resolver accepts modern colors with a document and still throws on invalid input', t => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
    t.after(() => {
        if (original) Object.defineProperty(globalThis, 'document', original);
        else delete globalThis.document;
    });
    globalThis.document = { createElement: canvasFactory };
    assert.equal(legacy({ bgRgba: 'color(srgb 0 0 0)', fgRgba: 'lab(100% 0 0)' }).contrast, 21);
    assert.throws(() => legacy({ bgRgba: 'lab(broken)', fgRgba: '#fff' }), TypeError);
});

test('Azure and light transparent themes composite before checking both wallpaper extremes', () => {
    const dark = surface({ bgColor: 'rgba(23,23,23,0)', fgColor: '#777' });
    assert.equal(dark.bgRgba, 'rgba(23, 23, 23, 0.94)');
    assert.equal(dark.clamped, true);
    assert.equal(dark.fgRgba, '#f2f2f2');
    assert.equal(dark.borderRgba, dark.fgRgba);
    assert.equal(dark.secondaryRgba, dark.fgRgba);
    assert.ok(Math.abs(dark.contrast - 13.70617799) < 1e-7);
    const light = surface({ bgColor: '#fff0', fgColor: '#777' });
    assert.equal(light.bgRgba, 'rgba(245, 245, 245, 0.94)');
    assert.equal(light.fgRgba, '#1a1a1a');
    assert.ok(light.contrast >= 4.6);
    assert.equal(surface({ bgColor: [43, 43, 43, 0.5] }).bgRgba, 'rgba(33, 33, 33, 0.94)');
    assert.equal(surface({ bgColor: [23, 23, 23, 0.92] }).clamped, false);
    assert.deepEqual(surface({ bgColor: 'bad', fgColor: 'bad' }), surface({ bgColor: '#171717', fgColor: '#f2f2f2' }));
});

test('opaque fallback covers the narrow midtone gap even with transparent ink', () => {
    for (let g = 0; g <= 255; g += 0.5) {
        const result = surface({ bgColor: [g, g, g, 0.92], fgColor: '#0000' });
        assert.ok(result.contrast >= 4.6, String(g));
    }
    const middle = surface({ bgColor: '#777', fgColor: '#777' });
    assert.equal(middle.fgRgba, '#000000');
    assert.equal(middle.bgRgba, 'rgba(119, 119, 119, 1)');
});

test('watch CSS resets controls locally and disables blur on mobile, drag and expansion', () => {
    const css = readFileSync(new URL('../watch-shell.css', import.meta.url), 'utf8');
    assert.doesNotMatch(css, /@layer|:where\s*\(|[\d.]rem\b/i);
    assert.match(css, /\.hmt-watch,\s*\.hmt-watch \*\s*{\s*text-shadow:\s*none/);
    assert.match(css, /\.hmt-watch :is\(button, input, textarea, select, svg\)\s*{\s*all: revert;\s*box-sizing: border-box;/);
    assert.match(css, /\.hmt-watch > :is\(\.hmt-face, section\)/);
    for (const selector of ['@media (max-width: 1000px)', '.hmt-watch.dragging',
        '.hmt-watch[data-dragging="true"]', '.hmt-watch:has(> section:not([hidden])), .hmt-watch:has']) {
        const start = css.indexOf(selector);
        assert.ok(start >= 0, selector);
        const body = css.slice(start, css.indexOf('}', start));
        assert.match(body, /-webkit-backdrop-filter:\s*none/);
        assert.match(body, /\sbackdrop-filter:\s*none/);
    }
    assert.match(css, /@media \(display-mode: standalone\)/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});
