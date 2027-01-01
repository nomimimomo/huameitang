import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMessageSync } from '../message-sync.mjs';
import { parseMessages } from '../message-parser.mjs';
import { normalizeSafeEntry } from '../worldbook-safe.mjs';
import { formatRequestError } from '../stream-request.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function mockRoot({ classes = [], hasIframeWrapper = false, siblingClass = '' } = {}) {
    const classSet = new Set(classes);
    let appended = 0;
    const makeEl = () => ({ nodeType: 1, parentNode: null, textContent: 'A hi', dataset: {}, remove() {} });
    const root = {
        nodeType: 1,
        childNodes: [],
        ownerDocument: { createElement: makeEl },
        classList: { contains: name => classSet.has(name) },
        matches: () => false,
        querySelector: selector => hasIframeWrapper && selector.includes('[data-iframe-wrapper]') ? {} : null,
        parentElement: {
            querySelector: selector => siblingClass && selector.includes('.' + siblingClass) ? {} : null,
        },
        append: (...nodes) => { appended += nodes.length; },
    };
    return { root, getAppended: () => appended };
}

for (const [label, opts, shouldPaint] of [
    ['.TH-streaming sibling', { siblingClass: 'TH-streaming' }, false],
    ['.mes_streaming sibling', { siblingClass: 'mes_streaming' }, false],
    ['.mes_text.hidden!', { classes: ['hidden!'] }, false],
    ['[data-iframe-wrapper]', { hasIframeWrapper: true }, false],
    ['plain .mes_text control', {}, true],
]) {
    test('createMessageSync auto-yield: ' + label, async () => {
        const { root, getAppended } = mockRoot(opts);
        const doc = { querySelector: s => s === '#chat > .mes[mesid="0"] .mes_text' ? root : null };
        const ctx = {
            chatId: 'compat07',
            name1: '我',
            chat: [{ mes: '<msg from="A" to="我">hi</msg>', swipe_id: 0, is_user: false }],
            eventSource: { on() {}, off() {} },
        };
        let rendered = 0;
        const sync = createMessageSync(() => ctx, {
            document: doc,
            renderBubble: () => {
                rendered++;
                return { nodeType: 1, parentNode: null, textContent: 'A hi', dataset: {}, remove() {} };
            },
        });
        try {
            await sync.mount();
            assert.equal(sync.getMessages('A').length, 1);
            assert.equal(rendered, shouldPaint ? 1 : 0);
            assert.equal(getAppended(), shouldPaint ? 1 : 0);
        } finally {
            sync.teardownAll();
        }
    });
}

const exclusionTags = [
    'thought', 'think_nya', 'cot', 'os', 'summary',
    '小总结', '小剧场', 'comment', '吐槽', 'options',
    'UpdateVariable', 'Status_block', 'ztl', 'peek_phone',
];

const customFormats = {
    schemaVersion: 1,
    rules: [{
        mode: 'delimited_block',
        openDelimiter: '[[',
        closeDelimiter: ']]',
        kvSeparator: ':',
        fields: { body: { source: 'kvKey', key: '内容' } },
    }],
};

for (const tag of exclusionTags) {
    test('parseMessages skips <' + tag + '> for L1-L4 and customFormats', () => {
        const mes = [
            '<' + tag + '>',
            '<msg from="A" to="我">假L1</msg>',
            '[微信|A->我|18:00]假L2',
            '<div class="phone-chat"><span class="sender">A</span><p class="bubble">假L3</p></div>',
            '> 📱 A：假L4',
            '[[内容:假custom]]',
            '</' + tag + '>',
            '[微信|松原->我|18:01]真L2',
            '[[内容:真custom]]',
        ].join('\n');
        const rows = parseMessages(
            { mes, name: '松原', is_user: false },
            { name1: '我', customFormats },
        );
        assert.deepEqual(
            rows.map(r => [r.source, r.sender, r.text]),
            [['L2', '松原', '真L2'], ['custom', '松原', '真custom']],
        );
    });
}

test('parseMessages still excludes negative <details><summary> and preserves neutral ones', () => {
    const blocked = parseMessages(
        { mes: '<details><summary>小剧场</summary>\n[微信|A->我|18:00]假\n[[内容:假]]\n</details>', name: 'A' },
        { name1: '我', customFormats },
    );
    assert.deepEqual(blocked, []);
    const allowed = parseMessages(
        { mes: '<details><summary>记录</summary>\n[微信|松原->我|18:01]真\n</details>', name: '松原' },
        { name1: '我' },
    );
    assert.deepEqual(allowed.map(r => [r.source, r.text]), [['L2', '真']]);
});

test('normalizeSafeEntry clears vectorized when constant is true and keeps 39 keys', () => {
    const keys = `uid key keysecondary comment content constant selective selectiveLogic addMemo order
        position disable excludeRecursion preventRecursion delayUntilRecursion probability useProbability
        depth group groupOverride groupWeight scanDepth caseSensitive matchWholeWords useGroupScoring
        automationId role vectorized sticky cooldown delay triggers ignoreBudget matchPersonaDescription
        matchCharacterDescription matchCharacterPersonality matchCharacterDepthPrompt matchScenario matchCreatorNotes`.split(/\s+/);
    const both = normalizeSafeEntry({ constant: true, vectorized: true });
    assert.equal(keys.length, 39);
    assert.deepEqual(Object.keys(both).sort(), keys.sort());
    assert.equal(both.constant, true);
    assert.equal(both.vectorized, false);
    const onlyVec = normalizeSafeEntry({ constant: false, vectorized: true });
    assert.equal(onlyVec.constant, false);
    assert.equal(onlyVec.vectorized, true);
});

test('formatRequestError handles Error, raw JSON, string, and fallback', () => {
    assert.equal(formatRequestError(new Error('  network down  ')), 'network down');
    assert.equal(formatRequestError({ error: { message: 'rate limited' } }), 'rate limited');
    assert.equal(formatRequestError({ message: 'bad gateway' }), 'bad gateway');
    assert.equal(formatRequestError('  timeout  '), 'timeout');
    assert.equal(formatRequestError(null), '请求失败');
    assert.equal(formatRequestError(undefined, 'custom fallback'), 'custom fallback');
    assert.equal(formatRequestError('   '), '请求失败');
    assert.equal(formatRequestError(new Error('')), '请求失败');
    assert.equal(formatRequestError({}), '请求失败');
});

test('watch-shell.css includes mobile scroll, viewport, z-index and 0.7 media rules', () => {
    const css = read('watch-shell.css');
    for (const token of [
        'touch-action: pan-y',
        'z-index: 2500',
        'z-index: 5000',
        'width: 100vw',
        'width: 100dvw',
        'height: 100vh',
        'height: 100dvh',
        '.hmt-subtabs',
        '.hmt-nowbar',
        '.hmt-media-card',
        '.hmt-media-row',
        '.hmt-media-link',
    ]) {
        assert.ok(css.includes(token), 'missing CSS token: ' + token);
    }
    assert.doesNotMatch(css, /backdrop-filter\s*:(?!\s*none\b)/i);
});
