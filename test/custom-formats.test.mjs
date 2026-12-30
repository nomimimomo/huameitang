import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFormatPack, parseWithCustomFormats as parse } from '../custom-formats.mjs';

const attr = name => ({ source: 'attr', name });
const column = index => ({ source: 'column', index });
const kv = key => ({ source: 'kvKey', key });
const literal = value => ({ source: 'literal', value });
const xml = { mode: 'xml_tag', tagName: 'msg', fields: {
    body: { source: 'innerText' }, sender: attr('from'), recipient: attr('to'), timestamp: attr('at'),
} };
const line = { mode: 'line_prefix', linePrefix: '📱', fieldSeparator: '||',
    fields: { body: column(1), sender: column(0), timestamp: column(2), recipient: literal('我') } };
const block = { mode: 'delimited_block', openDelimiter: '[[', closeDelimiter: ']]', kvSeparator: ':',
    fields: { body: kv('内容'), sender: kv('人'), timestamp: kv('时间') } };
const pack = (...rules) => ({ schemaVersion: 1, rules });
const reject = input => assert.throws(() => validateFormatPack(input), TypeError);

test('defaults, safe copy and upper bounds', () => {
    const config = pack(structuredClone(xml));
    const p = validateFormatPack(config);
    config.rules[0].fields.sender.name = 'new';
    assert.equal(p.rules[0].fields.sender.name, 'from');
    assert.equal(p.maxInputChars, 65536);
    assert.equal(p.maxMatchesPerMessage, 100);
    assert.equal(validateFormatPack({ ...pack(...Array(20).fill(xml)),
        maxInputChars: 131072, maxMatchesPerMessage: 200 }).rules.length, 20);
});

test('reject invalid structure, modes, sources, lengths and limits', () => {
    for (const p of [null, [], {}, { ...pack(xml), schemaVersion: '1' }, pack(), pack(...Array(21).fill(xml)),
        { ...pack(xml), rules: new Array(1) }, { ...pack(xml), rules: {} }, { ...pack(xml), more: true },
        { ...pack(xml), maxInputChars: 131073 }, { ...pack(xml), maxMatchesPerMessage: 201 }]) reject(p);
    for (const v of [undefined, null, true, '1', NaN, Infinity, 0, -1, 1.2]) {
        reject({ ...pack(xml), maxInputChars: v });
        reject({ ...pack(xml), maxMatchesPerMessage: v });
    }
    for (const rule of [null, { ...xml, mode: 'html' }, { ...xml, linePrefix: '!' },
        { ...xml, tagName: 'a b' }, { ...xml, tagName: 'a'.repeat(65) },
        { ...line, linePrefix: '' }, { ...line, fieldSeparator: '\n' }, { ...block, closeDelimiter: '' },
        { ...xml, fields: {} }, { ...line, fields: { body: column(-1) } },
        { ...line, fields: { body: column(1.5) } }, { ...xml, fields: { ...xml.fields, to: attr('to') } }]) {
        reject(pack(rule));
    }
    for (const body of [column(1), kv('x'), literal('x'.repeat(257)), attr(''), { source: 'unknown' },
        { source: 'innerText', name: 'x' }, null, 1]) reject(pack({ ...xml, fields: { body } }));
});

test('reject pollution, executable keys and accessor properties without reading them', () => {
    for (const key of ['regex', 'pattern', 'script', '__proto__', 'constructor', 'prototype']) {
        const extra = JSON.parse('{"' + key + '":"(a+)+$"}');
        reject({ ...pack(xml), ...extra });
        reject(pack({ ...xml, ...extra }));
        reject(pack({ ...xml, fields: { ...xml.fields, ...extra } }));
        reject(pack({ ...xml, fields: { body: { ...attr('x'), ...extra } } }));
        reject(pack({ ...xml, fields: { body: attr(key) } }));
        assert.throws(() => parse('', [{ ...xml, ...extra }]), TypeError);
    }
    reject(pack({ ...xml, __proto__: { polluted: true } }));
    let touched = false;
    reject(pack({ ...xml, get mode() { touched = true; } }));
    reject(pack({ ...xml, [Symbol()]: 1 }));
    reject({ ...pack(xml), rules: Object.assign([xml], { script: true }) });
    assert.equal(touched, false);
    assert.equal({}.polluted, undefined);
});

test('quoted XML attributes and original UTF-16 ranges', () => {
    const item = `<msg from = 'a>b' to="我" at='08:00'> 早安 </msg>`;
    assert.deepEqual(parse('😀' + item + '尾', [xml]), { truncated: false, messages: [
        { sender: 'a>b', text: '早安', targets: ['我'], time: '08:00', source: 'custom',
            rawStart: 2, rawEnd: 2 + item.length, occIndex: 0 },
    ] });
    for (const n of [511, 512, 513]) {
        const value = 'x'.repeat(n);
        assert.equal(parse(`<msg from="${value}">ok</msg>`, [xml]).messages[0].sender, value);
    }
    for (const bad of ['<msgs>x</msg>', '<msg a=x>x</msg>', '<msg from="x>x</msg>',
        '<msg a="1" a="2">x</msg>', '<msg> </msg>', '<msg>x', '<msg/>']) {
        assert.deepEqual(parse(bad, [xml]).messages, []);
    }
    assert.equal(parse('<msg a="bad<msg>ok</msg>', [xml]).messages[0].text, 'ok');
});

test('literal prefix and separator, missing column, CRLF, plain text', () => {
    const text = '<img src=x onerror=alert(1)>';
    const raw = '📱甲||' + text + '||12:00';
    const input = ' 📱甲||no\r\n📱missing\n' + raw + '\r\n';
    const { messages: [m, ...rest] } = parse(input, [line]);
    assert.deepEqual(rest, []);
    assert.equal(input.slice(m.rawStart, m.rawEnd), raw);
    assert.deepEqual([m.sender, m.text, m.time, m.targets], ['甲', text, '12:00', ['我']]);
});

test('blocks use first separator, skip ambiguous or incomplete records', () => {
    const raw = '[[人: 甲\r\n时间: 08:30\n内容: a:b]]';
    const s = '[[内容:x\n内容:y]][[人:乙]]' + raw + '[[内容:不完整';
    const { messages } = parse(s, [block]);
    assert.equal(messages.length, 1);
    const [m] = messages;
    assert.deepEqual([m.sender, m.time, m.text, s.slice(m.rawStart, m.rawEnd)], ['甲', '08:30', 'a:b', raw]);
});

test('caps are global, input is sliced before scanning and results follow raw order', () => {
    const s = '📱甲||a\n<msg>b</msg>[[内容:c]]';
    const p = pack(xml, line, block);
    assert.deepEqual(parse(s, p).messages.map(m => m.text), ['a', 'b', 'c']);
    const limited = parse(s, { ...p, maxMatchesPerMessage: 2 });
    assert.equal(limited.truncated, true);
    assert.deepEqual(limited.messages.map(m => m.occIndex), [0, 1]);
    assert.deepEqual(parse('<msg>x</msg>', { ...p, maxInputChars: 11 }), { truncated: true, messages: [] });
    assert.deepEqual(parse('x'.repeat(65536) + s, p), { truncated: true, messages: [] });
    assert.deepEqual(parse(null, p), { truncated: false, messages: [] });
    const exact = parse('<msg>1</msg><msg>2</msg>', { ...pack(xml), maxMatchesPerMessage: 2 });
    assert.equal(exact.messages.length, 2);
    assert.equal(exact.truncated, false);
    const over = parse('<msg>1</msg><msg>2</msg><msg>3</msg>', { ...pack(xml), maxMatchesPerMessage: 2 });
    assert.equal(over.messages.length, 2);
    assert.equal(over.truncated, true);
});

test('100 KiB adversarial inputs and 1000 tags each take under 15 ms', t => {
    const p = { ...pack(xml), maxInputChars: 131072, maxMatchesPerMessage: 200 };
    const many = '<msg>x</msg>'.repeat(1000);
    for (const [label, s, count] of [
        ['repeat', 'a'.repeat(102400), 0],
        ['unclosed', '<msg>'.repeat(20480), 0],
        ['quote', '<msg a="' + 'x'.repeat(102400), 0],
        ['1000', many, 200],
        ['combined', 'a'.repeat(102400) + many + '<msg>', 200],
    ]) {
        const start = performance.now();
        const out = parse(s, p);
        const ms = performance.now() - start;
        t.diagnostic(label + ' ' + ms.toFixed(3) + ' ms');
        assert.ok(ms < 15, label + ' ' + ms);
        assert.equal(out.messages.length, count);
        assert.equal(out.truncated, count === 200);
    }
    assert.equal(parse(many, [xml]).messages.length, 100);
});
