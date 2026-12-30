import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHuameitangCommands } from '../slash-commands.mjs';

function createParserMock({ withArgHelper = true, withArgType = true, forbidEnumValue = false, throwOn } = {}) {
    const commands = {};
    const added = [];
    const ctx = {
        SlashCommandParser: {
            commands,
            addCommandObject(cmd) {
                if (throwOn && throwOn(cmd.name)) {
                    throw new Error(`boom:${cmd.name}`);
                }
                added.push(cmd.name);
                commands[cmd.name] = cmd;
            },
        },
        SlashCommand: {
            fromProps: (props) => ({ ...props }),
        },
    };
    if (withArgHelper) {
        ctx.SlashCommandArgument = {
            fromProps: (props) => ({ ...props }),
        };
    }
    if (withArgType) {
        ctx.ARGUMENT_TYPE = { STRING: 'string' };
    }
    if (forbidEnumValue) {
        Object.defineProperty(ctx, 'SlashCommandEnumValue', {
            enumerable: true,
            get() {
                throw new Error('SlashCommandEnumValue must not be read');
            },
        });
    }
    return { ctx, commands, added };
}

test('ST 1.13.4 mock registers all 3 commands once with plain-text helpString', () => {
    const { ctx, commands, added } = createParserMock({ forbidEnumValue: true });
    const handle = registerHuameitangCommands({
        getCtx: () => ctx,
        onOpen() {},
        onClose() {},
        getUnreadCount: () => 0,
        onBgmAction: async () => 'idle',
    });

    assert.deepEqual(handle.registered, ['hmt-open', 'hmt-unread', 'hmt-bgm']);
    assert.deepEqual(added, ['hmt-open', 'hmt-unread', 'hmt-bgm']);

    for (const name of ['hmt-open', 'hmt-unread', 'hmt-bgm']) {
        const cmd = commands[name];
        assert.equal(typeof cmd.helpString, 'string');
        assert.ok(cmd.helpString.length > 0);
        assert.equal(/[<>]/.test(cmd.helpString), false);
    }

    assert.equal(commands['hmt-open'].unnamedArgumentList.length, 1);
    assert.deepEqual(commands['hmt-open'].unnamedArgumentList[0].typeList, ['string']);
    assert.equal(commands['hmt-open'].unnamedArgumentList[0].isRequired, false);
    assert.deepEqual(commands['hmt-open'].unnamedArgumentList[0].enumList, [
        'home', 'conversation', 'role', 'music', 'create', 'settings', 'manage', 'close',
    ]);

    assert.deepEqual(commands['hmt-unread'].unnamedArgumentList, []);

    assert.equal(commands['hmt-bgm'].unnamedArgumentList.length, 1);
    assert.deepEqual(commands['hmt-bgm'].unnamedArgumentList[0].typeList, ['string']);
    assert.equal(commands['hmt-bgm'].unnamedArgumentList[0].isRequired, false);
    assert.deepEqual(commands['hmt-bgm'].unnamedArgumentList[0].enumList, [
        'status', 'toggle', 'play', 'pause', 'next', 'prev', 'stop',
    ]);

    handle.dispose();
});

test('ST 1.20.2 mock callbacks return strings suitable for pipe', async () => {
    const { ctx, commands } = createParserMock();
    const events = [];
    let unread = 3;

    const handle = registerHuameitangCommands({
        getCtx: () => ctx,
        onOpen: (page) => events.push(['open', page]),
        onClose: () => events.push(['close']),
        getUnreadCount: () => unread,
        onBgmAction: async (action) => {
            events.push(['bgm', action]);
            return action === 'play' ? 'playing' : null;
        },
    });

    assert.equal(commands['hmt-open'].callback({}, ''), 'home');
    assert.equal(commands['hmt-open'].callback({}, undefined), 'home');
    assert.equal(commands['hmt-open'].callback({}, '  MUSIC '), 'music');
    assert.equal(commands['hmt-open'].callback({}, 'Close'), 'closed');
    assert.equal(commands['hmt-unread'].callback({}, ''), '3');
    unread = 3.9;
    assert.equal(commands['hmt-unread'].callback({}, ''), '3');
    unread = -2;
    assert.equal(commands['hmt-unread'].callback({}, ''), '0');
    unread = NaN;
    assert.equal(commands['hmt-unread'].callback({}, ''), '0');
    unread = Infinity;
    assert.equal(commands['hmt-unread'].callback({}, ''), '0');

    assert.equal(await commands['hmt-bgm'].callback({}, 'PLAY'), 'playing');
    assert.equal(await commands['hmt-bgm'].callback({}, ''), 'idle');
    assert.equal(await commands['hmt-bgm'].callback({}, undefined), 'idle');

    assert.deepEqual(events, [
        ['open', 'home'],
        ['open', 'home'],
        ['open', 'music'],
        ['close'],
        ['bgm', 'play'],
        ['bgm', 'status'],
        ['bgm', 'status'],
    ]);

    handle.dispose();
});

test('invalid page and action return invalid without calling handlers', async () => {
    const { ctx, commands } = createParserMock();
    let calls = 0;
    const handle = registerHuameitangCommands({
        getCtx: () => ctx,
        onOpen: () => { calls += 1; },
        onClose: () => { calls += 1; },
        getUnreadCount: () => 0,
        onBgmAction: async () => {
            calls += 1;
            return 'playing';
        },
    });

    assert.equal(commands['hmt-open'].callback({}, 'nonexistent'), 'invalid');
    assert.equal(commands['hmt-open'].callback({}, 'constructor'), 'invalid');
    assert.equal(await commands['hmt-bgm'].callback({}, 'rewind'), 'invalid');
    assert.equal(await commands['hmt-bgm'].callback({}, 'toString'), 'invalid');
    assert.equal(calls, 0);

    handle.dispose();
});

test('re-registration reuses existing commands and stale dispose preserves new mount', async () => {
    const { ctx, commands, added } = createParserMock();
    const log = [];

    const first = registerHuameitangCommands({
        getCtx: () => ctx,
        onOpen: (p) => log.push(`first:${p}`),
        onClose: () => log.push('first:close'),
        getUnreadCount: () => 1,
        onBgmAction: async () => 'paused',
    });
    assert.equal(added.length, 3);

    const second = registerHuameitangCommands({
        getCtx: () => ctx,
        onOpen: (p) => log.push(`second:${p}`),
        onClose: () => log.push('second:close'),
        getUnreadCount: () => 7,
        onBgmAction: async () => 'playing',
    });
    assert.equal(added.length, 3);
    assert.deepEqual(second.registered, ['hmt-open', 'hmt-unread', 'hmt-bgm']);

    assert.equal(commands['hmt-open'].callback({}, 'role'), 'role');
    assert.equal(commands['hmt-unread'].callback({}, ''), '7');
    assert.equal(await commands['hmt-bgm'].callback({}, 'toggle'), 'playing');

    // Old dispose must not clear the active second mount.
    first.dispose();
    assert.equal(commands['hmt-open'].callback({}, 'settings'), 'settings');
    assert.equal(commands['hmt-unread'].callback({}, ''), '7');
    assert.equal(await commands['hmt-bgm'].callback({}, 'status'), 'playing');

    // Disposing the active mount clears callbacks safely.
    second.dispose();
    second.dispose();
    assert.equal(commands['hmt-open'].callback({}, 'home'), 'unavailable');
    assert.equal(commands['hmt-unread'].callback({}, ''), '0');
    assert.equal(await commands['hmt-bgm'].callback({}, 'status'), 'unavailable');

    assert.deepEqual(log, ['second:role', 'second:settings']);
});

test('missing parser, helper absence, and thrown registration degrade gracefully', async () => {
    const missing = registerHuameitangCommands({ getCtx: () => ({}) });
    assert.deepEqual(missing.registered, []);
    missing.dispose();

    const throwingCtx = registerHuameitangCommands({
        getCtx() {
            throw new Error('no context');
        },
    });
    assert.deepEqual(throwingCtx.registered, []);
    throwingCtx.dispose();

    const noHelper = createParserMock({ withArgHelper: false, withArgType: false });
    const h1 = registerHuameitangCommands({ getCtx: () => noHelper.ctx });
    assert.deepEqual(noHelper.commands['hmt-open'].unnamedArgumentList, []);
    assert.deepEqual(noHelper.commands['hmt-bgm'].unnamedArgumentList, []);
    h1.dispose();

    const noType = createParserMock({ withArgHelper: true, withArgType: false });
    const h2 = registerHuameitangCommands({ getCtx: () => noType.ctx });
    assert.deepEqual(noType.commands['hmt-open'].unnamedArgumentList[0].typeList, []);
    h2.dispose();

    const partialFail = createParserMock({ throwOn: (name) => name === 'hmt-bgm' });
    const h3 = registerHuameitangCommands({
        getCtx: () => partialFail.ctx,
        onOpen() {},
        getUnreadCount: () => 2,
    });
    assert.deepEqual(h3.registered, ['hmt-open', 'hmt-unread']);
    assert.equal(partialFail.commands['hmt-unread'].callback({}, ''), '2');
    assert.equal(partialFail.commands['hmt-bgm'], undefined);
    h3.dispose();
});
