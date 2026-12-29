import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { translate } from '../i18n.mjs';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const zh = JSON.parse(read('i18n/zh-cn.json'));
const en = JSON.parse(read('i18n/en.json'));
const slots = text => (text.match(/\$\{\d+\}/g) ?? []).sort();

test('catalogs match each other and both offline tables', () => {
    const keys = Object.keys(zh);
    assert.ok(keys.length);
    assert.deepEqual(keys.sort(), Object.keys(en).sort());
    for (const key of keys) {
        assert.match(key, /^hmt\.[\w.-]+$/);
        for (const value of [zh[key], en[key]]) {
            assert.equal(typeof value, 'string', key);
            assert.ok(value.trim(), key);
        }
        assert.deepEqual(slots(zh[key]), slots(en[key]), key);
        assert.equal(translate(null, key), zh[key]);
        assert.equal(translate({ getCurrentLocale: () => 'EN_us' }, key), en[key]);
    }
});

test('context binding, locale switches, misses and literal substitutions', () => {
    const key = 'hmt.message.from';
    const calls = [];
    const ctx = {
        locale: 'en-US',
        getCurrentLocale() { return this.locale; },
        translate(...args) { calls.push(args); return this.result; },
    };
    ctx.result = '${1} ${0} ${1}';
    assert.equal(translate(ctx, key, '$&${1}', 0), '0 $&${1} 0');
    assert.deepEqual(calls, [[en[key], key]]);
    for (ctx.result of [null, '', ' ', key, false]) assert.equal(translate(ctx, key), en[key]);
    ctx.locale = 'zh-cn';
    ctx.translate = () => { throw Error(); };
    assert.equal(translate(ctx, key, 'A'), 'A发来${1}条消息');
    ctx.getCurrentLocale = ctx.translate;
    assert.equal(translate(ctx, key), zh[key]);
    assert.equal(translate(ctx, 'hmt.unknown'), 'hmt.unknown');
});

// Lexical checks for direct source patterns and common settings aliases.
function secretWrite(source) {
    const targets = ['extensionSettings'];
    for (const [, alias] of source.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*[^;\n]*?\bextensionSettings\b/g)) {
        targets.push(alias);
    }
    const member = String.raw`(?:\s*(?:\.\s*\w+|\[[^\]]+\]))`;
    const secret = /^(?:[\w-]*(?:api[_-]?key|secret|token|password|credential)s?|key|authorization)$/i;
    const assignment = new RegExp('\\b(?:' + targets.join('|') + ')(' + member + '*)\\s*(?:\\?\\?|\\|\\||&&)?=(?!=|>)\\s*(\\{[^;]*?\\}(?=\\s*(?:[;\\n]|$)))?', 'g');
    for (const [, path, object] of source.matchAll(assignment)) {
        if (path.match(/[\w-]+/g)?.some(name => secret.test(name))) return true;
        if (object && [...object.matchAll(/[{,]\s*["'`]?([\w-]+)["'`]?\s*(?=[:,}])/g)].some(([, name]) => secret.test(name))) return true;
    }
    return false;
}

const checks = {
    dynamicCode: source => /\beval\s*\(|\bnew\s+Function\s*\(/.test(source),
    remoteScript: source => /(?:https?:)?\/\/[^\s"'<>`]+?\.m?js\b|(?:\bsrc\s*=|\bimport\s*\(|\bfrom|\bimport)\s*["'`](?:https?:)?\/\//i.test(source),
    fetchWrite: source => /\bwindow\s*(?:\.\s*fetch|\[\s*["'`]fetch["'`]\s*\])\s*(?:[|&?]{2})?=(?!=|>)/.test(source),
    secretWrite,
};

test('release checks detect synthetic violations', () => {
    const samples = {
        dynamicCode: ['eval (x)', 'new Function ("x")'],
        remoteScript: ['import("https://example.invalid/mod")', 'const url="//example.invalid/script.js?v=1"'],
        fetchWrite: ['window.fetch = stub', 'window["fetch"] ??= stub'],
        secretWrite: ['c.extensionSettings.x.apiKey = value', 'extensionSettings.x = { token: value }',
            'const config = c.extensionSettings.x;\nconfig["api_key"] = value'],
    };
    for (const [name, cases] of Object.entries(samples)) {
        for (const code of cases) assert.ok(checks[name](code), code);
    }
    assert.equal(secretWrite('const token = ctx.extensionSettings.x.token'), false);
});

const files = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.m?js$/.test(entry.name));
for (const [name, check] of Object.entries(checks)) {
    test('release check: ' + name, () => {
        assert.ok(files.some(file => file.name === 'index.js'));
        assert.deepEqual(files.filter(file => check(read(file.name))).map(file => file.name), []);
    });
}
