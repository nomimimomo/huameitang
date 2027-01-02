import test from 'node:test';
import assert from 'node:assert/strict';
import {storyScope,openPlanner,localMinute,monthCells,onDay,visible,due,upcoming} from '../planner-store.mjs';
import {localId,bindEntry} from '../watch-entry.mjs';

test('group plans never read idle DM identifiers, infer names or include disabled members',()=>{
    const ctx={groupId:'g',chatId:'c',groups:[{id:'g',members:['a','b','x'],disabled_members:['x']}],
        get name2(){throw Error()},get characterId(){throw Error()},get getCurrentChatId(){throw Error()}};
    const a=storyScope(ctx,'person');
    assert.deepEqual(a.avatars,['a','b']);
    assert.equal(visible({owner:'char',avatar:'x'},a),false);
    assert.equal(visible({owner:'char',avatar:'b'},a),true);
    assert.equal(visible({owner:'editor',todo:true},a),false);
    assert.equal(visible({owner:'user'},null),false);
    assert.equal(storyScope(ctx,''),null);
    assert.notEqual(storyScope(ctx,'other').key,a.key);
    ctx.chatId='other';
    assert.notEqual(storyScope(ctx,'person').key,a.key);
    ctx.groups[0].members=[];
    assert.equal(storyScope(ctx,'person'),null);
});
test('same name and same chat with distinct avatars are isolated',()=>{
    const c={characterId:0,chatId:'same',characters:['a','b'].map(avatar=>({name:'同名',avatar}))};
    const key=storyScope(c,'p').key;
    c.characterId=1;
    assert.notEqual(key,storyScope(c,'p').key);
    c.chatId='';
    assert.equal(storyScope(c,'p'),null);
});
test('unknown, early, completed, undated and acknowledged reminders stay silent',()=>{
    const task={start:'2042-01-03T10:00',remind:true};
    for(const now of [undefined,'','2042-01-03T09:59'])assert.equal(due(task,now),false);
    assert.equal(due(task,task.start),true);
    for(const extra of [{done:true},{notified:true},{start:''},{remind:false}])
        assert.equal(due({...task,...extra},task.start),false);
});
test('calendar uses device wall time, leap months, all-day and multi-day entries',()=>{
    assert.equal(localMinute(new Date(2032,1,29,9,4)),'2032-02-29T09:04');
    assert.equal(monthCells('2032-03-08',-1).at(-1),'2032-02-29');
    const a={start:'2032-02-29'},b={start:'2032-02-28T22:00',end:'2032-03-01T08:00'};
    assert.ok(onDay(b,a.start));
    assert.equal(onDay({start:''},a.start),false);
    assert.equal(upcoming([{start:''},{...b,done:true},a],'2032-02-29T21:45'),a);
    assert.equal(upcoming([a],'2032-03-01T00:00'),undefined);
});
test('LAN local IDs work without secure-context UUID',()=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'crypto');
    const crypto=globalThis.crypto;
    try{
        Object.defineProperty(globalThis,'crypto',{value:{getRandomValues:crypto.getRandomValues.bind(crypto)},configurable:true});
        assert.match(localId(),/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
        assert.notEqual(localId(),localId());
    }finally{Object.defineProperty(globalThis,'crypto',original)}
});

test('openPlanner reconnects after close/versionchange/InvalidStateError and rejects blocked open',async()=>{
    let opens=0, lastDb=null, blockNext=false;
    const rows=new Map();
    const fakeIdb={
        open(){
            const req={};
            queueMicrotask(()=>{
                if(blockNext){req.onblocked?.();return;}
                opens++;
                const db={
                    closed:false,
                    listeners:new Map(),
                    addEventListener(type,fn){this.listeners.set(type,fn);},
                    close(){this.closed=true;},
                    transaction(_store,mode){
                        if(this.closed){const e=new Error('closed');e.name='InvalidStateError';throw e;}
                        let aborted=false;
                        const tx={
                            abort(){aborted=true;queueMicrotask(()=>tx.onabort?.());},
                            objectStore(){
                                return {
                                    get(k){
                                        const r={};
                                        queueMicrotask(()=>{
                                            r.result=rows.get(k);
                                            r.onsuccess?.();
                                            if(mode!=='readwrite'&&!aborted)queueMicrotask(()=>tx.oncomplete?.());
                                        });
                                        return r;
                                    },
                                    put(v,k){rows.set(k,structuredClone(v));queueMicrotask(()=>tx.oncomplete?.());},
                                };
                            }
                        };
                        return tx;
                    },
                };
                lastDb=db;
                req.result=db;
                req.onsuccess?.();
            });
            return req;
        }
    };
    const planner=openPlanner('test-db',{idb:fakeIdb});
    const first=await planner.access('editor');
    assert.equal(opens,1);
    assert.equal(first.revision,0);

    // Simulate WebKit background eviction via onclose.
    lastDb.closed=true;
    lastDb.onclose?.();
    const afterEvict=await planner.access('editor',0,v=>{v.rows.push({id:'1',title:'ok'});});
    assert.equal(opens,2);
    assert.equal(afterEvict.revision,1);

    // Simulate peer versionchange.
    lastDb.onversionchange?.();
    assert.equal(lastDb.closed,true);
    const afterVersion=await planner.access('editor');
    assert.equal(opens,3);
    assert.equal(afterVersion.rows.length,1);

    // Explicit close then blocked open rejects cleanly.
    await planner.close();
    blockNext=true;
    await assert.rejects(planner.access('editor'),/BLOCKED/);
});

test('bindEntry short-circuits MutationObserver when entry is already connected',()=>{
    const prevDoc=globalThis.document, prevMo=globalThis.MutationObserver;
    let queries=0, moCallback;
    const menu={append(el){el.isConnected=true;}};
    globalThis.document={
        createElement(){return {id:'',type:'',className:'',textContent:'',isConnected:false,remove(){this.isConnected=false;}};},
        getElementById(id){if(id==='extensionsMenu')queries++;return menu;},
        body:{},
    };
    globalThis.MutationObserver=class{
        constructor(cb){moCallback=cb;}
        observe(){}
        disconnect(){}
    };
    try{
        const dispose=bindEntry({open(){}});
        assert.equal(queries,1);
        moCallback();
        moCallback();
        assert.equal(queries,1);
        dispose();
    }finally{
        globalThis.document=prevDoc;
        globalThis.MutationObserver=prevMo;
    }
});
