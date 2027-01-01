import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const css = read('watch-shell.css');

test('1.4 CSS limits forced color overrides and preserves native ranges', () => {
    assert.match(css, /\.hmt-sr-only\s*\{[^}]*clip-path:\s*inset\(50%\)/);
    assert.match(css, /@media \(forced-colors: active\)/);
    const overrides = [...css.matchAll(/([^{}]+)\{[^{}]*forced-color-adjust:\s*none[^{}]*\}/g)];
    assert.equal(overrides.length, 1);
    for (const selector of overrides[0][1].split(',')) {
        assert.match(selector.trim(), /^\.(?:hmt-watch|hmt-settings) (?:button\[aria-pressed="true"\]|nav button\[aria-current="true"\])$/);
    }
    assert.ok(css.includes('input:not([type=checkbox]):not([type=range])'));
    assert.doesNotMatch(css, /input:not\(\[type=checkbox\]\)(?!:not\(\[type=range\]\))/);
    assert.doesNotMatch(css, /@layer|:where\(|backdrop-filter\s*:(?!\s*none\b)|\drem\b/i);
    for (const icon of ['2709', '263A', '2699']) assert.ok(css.includes('\\' + icon + '\\FE0E'));
    assert.match(css.slice(css.lastIndexOf('@media')), /prefers-reduced-motion: reduce/);
});

test('1.4 accessibility in a synthetic document', async t => {
    const { chromium } = createRequire(import.meta.url)(process.env.WATCH_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.WATCH_CHROME,
        args: ['--disable-background-networking', '--no-first-run'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2025-01-01T00:00:01Z'));
    await page.setContent('<!doctype html><main class="hmt-watch"><nav><button aria-current="true">A</button>' +
        '<button disabled>B</button><button hidden>C</button><button>D</button><button>E</button></nav>' +
        '<div class="hmt-compose"><button>Send</button></div><input><textarea id="send_textarea"></textarea>' +
        '<div contenteditable><span>edit</span></div></main>');
    await page.addStyleTag({ content: css });
    await page.evaluate(async source => {
        window.api = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));
    }, read('a11y-announcer.mjs'));

    await t.test('persistent polite status, repeated text and stream boundaries', async () => {
        const states = await page.evaluate(() => {
            window.ann = api.createA11yAnnouncer();
            window.region = document.querySelector('div.hmt-sr-only[role=status][aria-live=polite][aria-atomic=true]');
            const history = [];
            for (let i = 0; i < 3; i++) {
                ann.announce('通知');
                history.push(region.textContent);
            }
            for (const phase of ['start', 'token', 'done', 'stopped', 'error']) {
                ann.announceStreamState(phase, phase === 'error' ? '超时' : '');
                history.push(region.textContent);
            }
            document.querySelector('main').hidden = true;
            history.push(region.isConnected && !region.closest('[hidden]'));
            document.querySelector('main').hidden = false;
            return history;
        });
        assert.deepEqual(states, ['通知', '通知\u200B', '通知', '开始生成回复', '开始生成回复',
            '回复生成完成', '已停止生成回复', '回复生成失败，超时', true]);
    });

    await t.test('incoming batches reset the timer and dispose cancels pending work', async () => {
        await page.evaluate(() => { ann.announce('waiting'); ann.queueIncoming(); });
        await page.clock.runFor(200);
        await page.evaluate(() => ann.queueIncoming(3));
        await page.clock.runFor(200);
        assert.equal(await page.evaluate(() => region.textContent), 'waiting');
        await page.clock.runFor(200);
        assert.equal(await page.evaluate(() => region.textContent), '收到 4 封新来信');
        await page.evaluate(() => {
            ann.dispose();
            window.calls = [];
            const other = api.createA11yAnnouncer({ root: document.querySelector('main'),
                incomingDebounceMs: 50, formatIncoming: n => calls.push(n) });
            other.queueIncoming();
            other.dispose();
        });
        await page.clock.runFor(500);
        assert.deepEqual(await page.evaluate(() => [document.querySelectorAll('[role=status]').length, calls]), [0, []]);
    });

    await t.test('roving focus wraps, skips unavailable items and leaves editors alone', async () => {
        const result = await page.evaluate(() => {
            const main = document.querySelector('main');
            const options = { itemSelector: 'nav button:not([disabled]):not([hidden])' };
            const group = api.bindRovingTabindex(main, options);
            const buttons = [...main.querySelectorAll(options.itemSelector)];
            const tabs = () => buttons.map(b => b.tabIndex);
            const key = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown',
                { key, bubbles: true, cancelable: true }));
            buttons[0].focus();
            const history = [tabs()];
            for (const action of ['ArrowLeft', 'ArrowRight', 'End', 'Home', 'ArrowRight']) {
                key(document.activeElement, action);
                history.push([document.activeElement.textContent, tabs()]);
            }
            for (const editor of main.querySelectorAll('input,textarea,[contenteditable] span')) {
                history.push(key(editor, 'Home'));
            }
            buttons[1].disabled = true;
            group.sync();
            history.push(tabs());
            group.dispose();
            history.push(key(buttons[0], 'End'));
            const vertical = api.bindRovingTabindex(main, { ...options, orientation: 'vertical' });
            buttons[0].focus();
            key(buttons[0], 'ArrowUp');
            history.push(document.activeElement.textContent);
            vertical.dispose();
            return history;
        });
        assert.deepEqual(result, [[0,-1,-1], ['E',[-1,-1,0]], ['A',[0,-1,-1]], ['E',[-1,-1,0]],
            ['A',[0,-1,-1]], ['D',[-1,0,-1]], true, true, true, [0,-1,-1], true, 'E']);
    });

    await t.test('mobile targets and forced color selection', async () => {
        await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
        const metrics = await page.evaluate(() => {
            const targets = [...document.querySelectorAll('nav button:not([hidden]), .hmt-compose button')];
            return [targets.every(b => b.offsetWidth >= 44 && b.offsetHeight >= 44),
                ...['main', 'nav button', '.hmt-compose button'].map(s => getComputedStyle(document.querySelector(s)).forcedColorAdjust)];
        });
        assert.deepEqual(metrics, [true, 'auto', 'none', 'auto']);
    });

    await t.test('focus guard checks connection and excludes the host composer', async () => {
        assert.deepEqual(await page.evaluate(() => {
            const guard = api.createFocusGuard();
            const opener = document.querySelector('nav button');
            const fallback = document.querySelector('.hmt-compose button');
            const send = document.querySelector('#send_textarea');
            const input = document.querySelector('input');
            const history = [];
            for (const el of [opener, opener, send, send]) {
                el.focus();
                guard.capture();
                input.focus();
                if (history.length === 1) opener.remove();
                guard.restore(history.length === 3 ? send : fallback);
                history.push(document.activeElement.tagName === 'INPUT' ? 'input' : document.activeElement.textContent);
            }
            return history;
        }), ['A', 'Send', 'Send', 'input']);
    });
});
