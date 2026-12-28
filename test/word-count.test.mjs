import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { countInputWords, createWordCountController } from '../word-count.mjs';

test('HTML, invisible characters, CJK boundaries and whitespace tokens', () => {
    assert.equal(countInputWords('<b class="x">你</b>好 hello\u200Bworld 123 あア한'), 7);
    assert.equal(countInputWords('one中two\t3.14\ncan’t 𠀀'), 6);
    assert.equal(countInputWords('a\u200Cb\u200Dc\uFEFFd'), 1);
    assert.equal(countInputWords('🍎 apple 👍🏽 42'), 2);
});

test('no text contributes zero, including emoji sequences and keycaps', () => {
    for (const text of [null, undefined, '', '   \n', '<br/>', '！？……—。!!!', '👩‍💻🇨🇳👍🏽❤️1️⃣', '\uFEFF\u200B']) {
        assert.equal(countInputWords(text), 0);
    }
});

const user = (mes, send_date = 1) => Object.freeze({ is_user: true, mes, send_date, extra: Object.freeze({}) });
const reply = Object.freeze({ is_user: false, mes: '模型回复' });
const name = 'hmt_target_words';

function fixture(version = '1.20.1', experimental = true) {
    const prompts = [];
    const calls = [];
    const config = { multiplier: 3 };
    let macro;
    function register(engine, key, value) {
        assert.equal(key, name);
        assert.equal(macro, undefined, 'duplicate registration');
        calls.push(engine);
        macro = value;
    }
    function remove(engine, key) {
        assert.equal(key, name);
        assert.ok(macro);
        calls.push(engine);
        macro = undefined;
    }
    const ctx = {
        chatId: 'test',
        groupId: null,
        eventTypes: { GENERATION_STARTED: 'start' },
        eventSource: new EventEmitter(),
        powerUserSettings: { experimental_macro_engine: experimental },
        registerMacro: register.bind(null, 'legacy'),
        unregisterMacro: remove.bind(null, 'legacy-off'),
        setExtensionPrompt(key, value, ...args) {
            assert.equal(key, 'hmt-dynamic-words');
            assert.deepEqual(args, [1, 0, false]);
            prompts.push(value);
        },
    };
    if (version === '1.20.1') {
        ctx.macros = {
            register: register.bind(null, 'modern'),
            registry: { unregisterMacro: remove.bind(null, 'modern-off') },
        };
    }
    const create = () => createWordCountController(() => ({ ...ctx }), () => config);
    const controller = create();
    function generate(chat, type = 'normal', options = {}, dryRun = false) {
        const before = prompts.length;
        ctx.eventSource.emit('start', type, options, dryRun);
        if (!dryRun) controller.onGenerateIntercept(Object.freeze(chat), 2048, assert.fail, type);
        assert.ok(prompts.length > before, 'must explicitly write every round');
        return prompts.at(-1);
    }
    return { ctx, calls, config, controller, create, generate, prompts, macro: () => macro };
}

for (const [version, experimental, engine] of [
    ['1.13.4', true, 'legacy'], ['1.20.1', false, 'legacy'], ['1.20.1', true, 'modern'],
]) {
    test(version + ' experimental=' + experimental + ' registration, expansion and disposal', () => {
        const f = fixture(version, experimental);
        assert.deepEqual(f.calls, [engine]);
        assert.match(f.generate([user('中文 hello')]), /9 字/);
        const macro = f.macro();
        if (engine === 'modern') {
            assert.equal(macro.unnamedArgs[0].optional, true);
            assert.equal(macro.handler({ unnamedArgs: ['5'] }), '15');
            assert.equal(macro.handler({ unnamedArgs: ['0'] }), '');
            assert.equal(macro.handler(), '9');
        } else assert.equal(macro(), '9');
        f.controller.dispose();
        f.controller.dispose();
        assert.deepEqual(f.calls, [engine, engine + '-off']);
        assert.equal(f.ctx.eventSource.listenerCount('start'), 0);
        assert.equal(f.prompts.at(-1), '');
        f.create().dispose();
    });
}

for (const type of ['quiet', 'impersonate', 'dryRun', 'automatic_trigger', 'continue']) {
    test(type + ' explicitly clears the interceptor prompt and macro', () => {
        const f = fixture();
        const chat = [user('hello')];
        assert.ok(f.generate(chat));
        f.controller.onGenerateIntercept(chat, 2048, assert.fail, type);
        assert.equal(f.prompts.at(-1), '');
        assert.equal(f.macro().handler(), '');
    });
}

test('1.13.4 event flags cover omitted interceptor and automatic normal, then reset', () => {
    const f = fixture('1.13.4');
    const chat = [user('hello')];
    assert.ok(f.generate(chat));
    assert.equal(f.generate(chat, 'normal', {}, true), '');
    assert.equal(f.macro()(), '');
    assert.ok(f.generate(chat));
    assert.equal(f.generate(chat, 'normal', { automatic_trigger: true }), '');
    assert.equal(f.macro()(), '');
    assert.ok(f.generate(chat));
});

test('retry and swipe find the latest real user behind system and assistant turns', () => {
    const f = fixture();
    for (const type of ['regenerate', 'swipe']) {
        assert.match(f.generate([user('早'), user('你好'), { ...user('abc'), is_system: true }, reply], type), /6 字/);
        assert.equal(f.generate([reply], type), '');
    }
});

test('group normal refreshes only on a new user tail and isolates chat IDs', () => {
    const f = fixture();
    f.ctx.groupId = 0;
    assert.equal(f.generate([user('旧记录'), reply]), '');
    assert.match(f.generate([user('你好')]), /6 字/);
    assert.match(f.generate([user('改'), reply]), /6 字/);
    assert.match(f.generate([user('改')]), /6 字/);
    assert.match(f.generate([user('改'), reply, user('新', 2)]), /3 字/);
    assert.match(f.generate([user('改'), reply, user('新的', 3)]), /6 字/);
    f.ctx.chatId = 'other';
    assert.equal(f.generate([reply]), '');
});

test('zero input skips or uses a fixed minimum even with a macro override', () => {
    const f = fixture();
    const chat = [user('旧'), user('🌟！')];
    f.config.minWords = 80;
    assert.equal(f.generate(chat), '');
    assert.equal(f.macro().handler(), '');
    f.config.zeroInput = 'minWords';
    assert.match(f.generate(chat), /80 字/);
    assert.equal(f.macro().handler({ unnamedArgs: ['5'] }), '80');
    assert.equal(f.generate([]), '');
    f.config.enabled = false;
    assert.equal(f.generate([user('你好')]), '');
});
