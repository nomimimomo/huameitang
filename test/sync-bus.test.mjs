import test from 'node:test';
import assert from 'node:assert/strict';
import {createSyncBus, bindDbLifecycle} from '../sync-bus.mjs';

function pair(t, mode = 'channel') {
    const windows = [], channels = new Set(), sent = [], data = new Map();
    function deliver(msg) {
        sent.push(msg);
        // Intentionally echo back to sender, unlike native BC/storage.
        if (mode === 'channel') {
            for (const c of channels) c.onmessage({data:msg});
        } else {
            for (const w of windows) w.dispatchEvent(Object.assign(new Event('storage'),
                {key:'hmt_sync_v1', newValue:JSON.stringify(msg)}));
        }
    }
    const storage = {
        setItem(k,v) {
            data.set(k,v);
            if (k === 'hmt_sync_v1') deliver(JSON.parse(v));
        },
        getItem:k => data.get(k) ?? null,
        removeItem:k => data.delete(k),
    };
    function tab() {
        const win = new EventTarget(), doc = new EventTarget();
        windows.push(win);
        doc.visibilityState = 'visible';
        if (mode !== 'storage') win.BroadcastChannel = class {
            constructor(name) {
                if (mode === 'denied') throw Error('denied');
                assert.equal(name,'hmt_sync_v1');
                channels.add(this);
            }
            postMessage(msg) { deliver(msg); }
            close() { channels.delete(this); }
        };
        const bus = createSyncBus({win,doc,storage});
        t.after(() => bus.dispose());
        return {win, doc, bus, show(state) {
            doc.visibilityState = state;
            doc.dispatchEvent(new Event('visibilitychange'));
        }};
    }
    return {a:tab(), b:tab(), data, sent, deliver, channels};
}

for (const mode of ['channel','storage','denied']) {
    test(mode + ' audio ignores echoes and old claims, accepts ties without rebroadcast', t => {
        const {a,b,sent,data,channels,deliver} = pair(t,mode);
        assert.equal(channels.size,mode === 'channel' ? 2 : 0);
        assert.notEqual(a.bus.tabId,b.bus.tabId);
        const received = [];
        const off = a.bus.onAudioClaim(m => received.push(m.ts));
        a.bus.claimAudio(30);
        b.bus.claimAudio(29);
        b.bus.claimAudio(30);
        b.bus.claimAudio(31);
        assert.deepEqual(sent[0],{type:'AUDIO_CLAIM',tabId:a.bus.tabId,ts:30});
        assert.equal(sent.length,4);
        assert.equal(data.size,0);
        deliver({type:'AUDIO_CLAIM',tabId:b.bus.tabId,ts:'32'});
        off();
        b.bus.claimAudio(33);
        assert.deepEqual(received,[30,31]);
    });

    test(mode + ' metadata only, debounce on visibility and cancel when hidden again', t => {
        t.mock.timers.enable({apis:['setTimeout']});
        const {a,b,sent} = pair(t,mode), seen = [];
        a.bus.onDirty(scopes => seen.push(scopes));
        b.bus.onDirty(() => assert.fail('echo'));
        a.show('hidden');
        b.bus.markDirty('read','k',1);
        b.bus.markDirty('read','k',2);
        assert.throws(() => b.bus.markDirty('read',{text:'body'},3),TypeError);
        assert.equal(sent.length,2);
        assert.deepEqual(sent[0],{type:'STATE_DIRTY',scope:'read',key:'k',rev:1,tabId:b.bus.tabId});
        t.mock.timers.tick(500);
        a.show('visible');
        t.mock.timers.tick(150);
        b.bus.markDirty('pin','j',4);
        t.mock.timers.tick(199);
        assert.deepEqual(seen,[]);
        t.mock.timers.tick(1);
        assert.deepEqual(seen,[['read','pin']]);
        b.bus.markDirty('backup','k',5);
        a.show('hidden');
        t.mock.timers.tick(300);
        a.show('visible');
        t.mock.timers.tick(200);
        assert.deepEqual(seen,[['read','pin'],['backup']]);
        b.bus.markDirty('pin','k',6);
        a.bus.dispose();
        t.mock.timers.tick(200);
        assert.equal(seen.length,2);
    });
}

test('secure Web Locks forwards options, skips unavailable, propagates results', async t => {
    const {a,data} = pair(t);
    a.win.isSecureContext = true;
    a.win.navigator = {locks:{request(name,options,cb) {
        assert.equal(name,'job');
        return cb(options.ifAvailable ? null : {});
    }}};
    assert.equal(await a.bus.withSafeLease('job',assert.fail),undefined);
    assert.equal(await a.bus.withSafeLease('job',() => 42,{ifAvailable:false}),42);
    assert.equal(data.size,0);
});

test('HTTP TTL, contention, expired owner recovery, preserve successor', async t => {
    const {a,b,data} = pair(t);
    a.win.isSecureContext = false;
    a.win.navigator = {locks:{request:assert.fail}};
    const start = Date.now();
    const result = await a.bus.withSafeLease('job',async () => {
        const [[key,value]] = data;
        const lease = JSON.parse(value);
        assert.ok(lease.expires >= start+15000 && lease.expires <= Date.now()+15000);
        assert.equal(await b.bus.withSafeLease('job',assert.fail),undefined);
        data.set(key,JSON.stringify({...lease,expires:Date.now()-1}));
        const successor = JSON.stringify({owner:'other',expires:Date.now()+5000});
        await b.bus.withSafeLease('job',() => data.set(key,successor));
        assert.equal(data.get(key),successor);
        return successor;
    });
    assert.deepEqual([...data.values()],[result]);
});

test('secure without locks queues a waiter and releases even after rejection', async t => {
    const {a,b,data} = pair(t);
    a.win.isSecureContext = true;
    let waiting;
    await assert.rejects(a.bus.withSafeLease('job',() => {
        waiting = b.bus.withSafeLease('job',() => 9,{ifAvailable:false});
        throw Error('interrupted');
    }),/interrupted/);
    assert.equal(await waiting,9);
    assert.equal(data.size,0);
});

test('blocked request closes peers only, timeout at 3s and cancellation on success', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {a,b,sent} = pair(t,'storage');
    const expired = [];
    let db, closed = 0;
    const peer = bindDbLifecycle({win:b.win,bus:b.bus,getDb:()=>db,clearDb:()=>{db=null;}});
    db = peer.attachDb({close(){closed++;},transaction:assert.fail});
    const opener = bindDbLifecycle({win:a.win,bus:a.bus,getDb:assert.fail,clearDb:assert.fail,
        onBlockedTimeout:v=>expired.push(v)});
    opener.handleBlocked(2);
    assert.deepEqual(sent,[{type:'DB_CLOSE_REQUEST',targetVersion:2,tabId:a.bus.tabId}]);
    assert.equal(closed,1);
    assert.equal(db,null);
    t.mock.timers.tick(2999);
    assert.deepEqual(expired,[]);
    t.mock.timers.tick(1);
    assert.deepEqual(expired,[2]);
    opener.handleBlocked(3);
    opener.attachDb({close:assert.fail});
    t.mock.timers.tick(4000);
    assert.deepEqual(expired,[2]);
    peer.dispose();
    opener.dispose();
});

test('versionchange and persisted pagehide close synchronously without transactions', t => {
    const {a} = pair(t);
    let db;
    const actions = [];
    const lifecycle = bindDbLifecycle({win:a.win,bus:a.bus,getDb:()=>db,
        clearDb(){actions.push('clear'); db=null;}});
    const open = () => lifecycle.attachDb({close(){actions.push('close');},transaction:assert.fail});
    db = open();
    db.onversionchange();
    assert.equal(db,null);
    db = open();
    a.win.dispatchEvent(Object.assign(new Event('pagehide'),{persisted:true}));
    assert.equal(db,null);
    lifecycle.dispose();
    db = open();
    a.win.dispatchEvent(new Event('pagehide'));
    assert.deepEqual(actions,['close','clear','close','clear']);
});

test('onDirty passes scopes and entries, mode reports transport, storage errors degrade safely', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const ch = pair(t, 'channel');
    const st = pair(t, 'storage');
    assert.equal(ch.a.bus.mode, 'broadcastChannel');
    assert.equal(st.a.bus.mode, 'storage');
    const payloads = [];
    ch.a.bus.onDirty((scopes, entries) => payloads.push({scopes, entries}));
    ch.b.bus.markDirty('read', 'chat-1', 10);
    ch.b.bus.markDirty('read', 'chat-1', 11);
    ch.b.bus.markDirty('pin', 'chat-2', 3);
    t.mock.timers.tick(200);
    assert.deepEqual(payloads, [{
        scopes: ['read', 'pin'],
        entries: [
            {scope: 'read', key: 'chat-1', rev: 11},
            {scope: 'pin', key: 'chat-2', rev: 3},
        ],
    }]);
    t.mock.timers.reset();

    const win = new EventTarget();
    const doc = new EventTarget();
    doc.visibilityState = 'visible';
    let removeThrows = false;
    const throwingStore = {
        getItem: () => null,
        setItem() { throw new DOMException('blocked', 'SecurityError'); },
        removeItem() { if (removeThrows) throw new DOMException('blocked', 'SecurityError'); },
    };
    const bus = createSyncBus({win, doc, storage: throwingStore});
    t.after(() => bus.dispose());
    assert.doesNotThrow(() => bus.claimAudio(100));
    assert.doesNotThrow(() => bus.markDirty('read', 'k', 1));

    const leaseStore = new Map();
    const flakyLeaseStore = {
        getItem: k => leaseStore.get(k) ?? null,
        setItem: (k, v) => leaseStore.set(k, v),
        removeItem() { throw new DOMException('blocked', 'SecurityError'); },
    };
    const leaseBus = createSyncBus({win, doc, storage: flakyLeaseStore});
    t.after(() => leaseBus.dispose());
    assert.equal(await leaseBus.withSafeLease('job', () => 'ok', {ttlMs: 1000}), 'ok');
    removeThrows = true;
    await assert.rejects(leaseBus.withSafeLease('job2', () => { throw Error('boom'); }, {ttlMs: 1000}), /boom/);
});
