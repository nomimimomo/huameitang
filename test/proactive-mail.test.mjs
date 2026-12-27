import test from 'node:test';
import assert from 'node:assert/strict';
import { createMail } from '../proactive-mail.mjs';

function setup(sendRequest) {
    const ctx = { chatId: 'a', chat: Array.from({length: 11}, (_, i) => ({mes: String(i)})),
        ConnectionManagerRequestService: { sendRequest } };
    const replies = [];
    const options = { enabled: true, interval: 5, profileId: 'p', onReply: r => replies.push(r) };
    return { mail: createMail(() => ctx), ctx, replies, options };
}

test('10 normal floors, organic letters on 2 and 10', async t => {
    const calls = [];
    const {mail, options, replies} = setup((...args) => {
        calls.push(args);
        return {content: 'reply'};
    });
    for (let i = 1; i <= 10; i++) {
        options.hasLetter = [2,10].includes(i);
        const status = await mail.rendered(i, 'normal', options);
        t.diagnostic([i, options.hasLetter, status, mail.state().organicCountSinceLast].join(' '));
        assert.equal(status, i === 5 ? 'sent' : i === 10 ? 'skipped' : 'counted');
        assert.equal(mail.state().organicCountSinceLast, i % 5);
        for (const type of ['normal','swipe','regenerate',undefined])
            assert.equal(mail.rendered(i, type, options), 'ignored');
    }
    assert.equal(replies.length, 1);
    assert.equal(calls.length, 1);
    const [id, messages, limit, custom] = calls[0];
    assert.equal(id, 'p');
    assert.equal(limit, 180);
    assert.equal(custom.includePreset, false);
    assert.ok(custom.signal instanceof AbortSignal);
    assert.equal(messages.length, 2);
});

test('manual independent, retry, no silent truncation', async () => {
    let fail = true;
    const {mail, options} = setup(() => {
        if (fail) throw Error();
        return {content:'ok'};
    });
    options.enabled = false;
    assert.equal(mail.rendered(1,'normal',options),'off');
    assert.equal(await mail.send(options,'x'.repeat(301)), 'too-long');
    assert.equal(await mail.send(options,'draft'), 'failed');
    assert.equal(mail.state().draft, 'draft');
    fail = false;
    assert.equal(await mail.send(options), 'sent');
    assert.equal(mail.state().draft,'');
});

test('abort, ABA, live chat guard, isolated counters', async () => {
    let finish, signal;
    const {mail, options, ctx, replies} = setup((id,m,n,o) => {
        signal = o.signal;
        return new Promise(resolve => { finish = resolve; });
    });
    mail.rendered(1,'normal',options);
    const first = mail.send(options,'draft');
    ctx.chatId = 'b';
    mail.chatChanged();
    assert.ok(signal.aborted);
    assert.equal(mail.state().organicCountSinceLast,0);
    ctx.chatId = 'a';
    mail.chatChanged();
    assert.equal(mail.chatEpoch,2);
    finish({content:'late'});
    assert.equal(await first,'stale');
    assert.equal(mail.state().organicCountSinceLast,1);
    const second = mail.send(options);
    ctx.chatId = 'b';
    finish({content:'late'});
    assert.equal(await second,'stale');
    assert.deepEqual(replies,[]);
});

test('excluded floors and missing connection', async () => {
    const {mail, options, ctx} = setup();
    for (const flag of ['is_system','is_user','isPhone']) {
        ctx.chat[1] = {[flag]:true};
        assert.equal(mail.rendered(1,'normal',options),'ignored');
    }
    assert.equal(await mail.send(options,'draft'),'unavailable');
});