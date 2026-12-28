import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createMailbox} from '../storage-idb.mjs';
import {parseMessages,richMessage} from '../message-parser.mjs';
import {createMessageSync} from '../message-sync.mjs';

const pairs=[
    ['system','松原撤回了一条消息','他说撤回'],
    ['system','林拍了拍我','拍照'],
    ['money','[红包] 8.50 元','[转账] 0元'],
    ['voice','[语音] 5秒：快到了','[语音] 5秒'],
    ['picture','[图片] 一片海','[图片] <script>bad()</script>'],
    ['quote','[引用：几点] 现在','[引用：几点]'],
    ['mention','在吗 @松原','test@example.org']
];
for(const [i,[kind,yes,no]] of pairs.entries()) test('P'+(i+1)+' positive and fallback',()=>{
    assert.equal(richMessage(yes,true).kind,kind);
    assert.equal(richMessage(no,true),undefined);
    assert.equal(richMessage('@A',false),undefined);
});
test('mask before detection, preserve original UTF-16 offsets',()=>{
    const part='&#91;微\u200b信|A&#93; &amp;😀';
    const mes='<think>[微信|X]a</think>&lt;thinking&gt;[微信|B]fake&lt;/thinking&gt;<reasoning>[微信|C]c</reasoning>'+part;
    const rows=parseMessages({mes});
    assert.equal(rows.length,1);
    assert.equal(rows[0].text,'&😀');
    assert.equal(mes.slice(rows[0].rawStart,rows[0].rawEnd),part);
});
function fixture(){
    const values=new Map(), warnings=[],disk=new Map();
    const mirror={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
    const db=async(table,id,fn)=>{
        const key=table+id;
        if(fn) disk.set(key,fn(disk.get(key)));
        return disk.get(key);
    };
    const conf={scope:'test',mirror,legacy:mirror,db,warn:t=>warnings.push(t)};
    const old={local:['incoming','outgoing'].map(direction=>({chatId:'a',msgKey:direction,text:'local',direction})),read:['incoming']};
    mirror.setItem('hmt:sync:v1:a',JSON.stringify(old));
    return {values,disk,warnings,old,conf};
}
test('migration verifies cloned backup, readback and idempotence',async()=>{
    const {values,disk,old,conf}=fixture();
    for(let i=0;i<2;i++) assert.deepEqual((await createMailbox(conf).load('a')).local,old.local);
    assert.deepEqual(disk.get('backupa'),old);
    assert(!values.has('hmt:sync:v1:a'));
    assert.deepEqual(disk.get('maila').read,old.read);
});
test('quota and unavailable IDB preserve legacy and new local messages',async()=>{
    for(const name of ['QuotaExceededError','SecurityError']){
        const {values,warnings,old,conf}=fixture();
        conf.db=async()=>{throw new DOMException('fixture',name)};
        const box=createMailbox(conf);
        const state=await box.load('a');
        state.local.push({chatId:'a',msgKey:'new',text:'manual'});
        box.save('a',state,[]);
        await box.flush();
        assert.deepEqual(JSON.parse(values.get('hmt:sync:v1:a')),old);
        assert.equal((await createMailbox(conf).load('a')).local.length,3);
        assert(warnings.length);
    }
});
test('future mailbox is read only',async()=>{
    const {values,disk,old,conf}=fixture();
    disk.set('maila',{...old,schemaVersion:2});
    const box=createMailbox(conf);
    await box.load('a');
    box.save('a',old,[]);
    await box.flush();
    assert.equal(disk.get('maila').schemaVersion,2);
    assert(values.has('hmt:sync:v1:a'));
});
test('failed verification retains legacy',async()=>{
    const {values,conf}=fixture();
    const box=createMailbox({...conf,db:async(t,id,f)=>f?f():undefined});
    await box.load('a');
    assert(values.has('hmt:sync:v1:a'));
});
test('yield between frames, cancel old chat immediately',async t=>{
    const events={},frames=[];
    const ctx={chatId:'old',chat:Array.from({length:2000},()=>({mes:'[微信|A] hi'})),
        eventSource:{on:(k,f)=>events[k]=f,off:()=>{}}};
    const sync=createMessageSync(ctx);
    globalThis.requestAnimationFrame=f=>frames.push(f);
    t.after(()=>{delete globalThis.requestAnimationFrame;sync.teardownAll()});
    const mounting=sync.mount();
    while(!frames.length) await new Promise(r=>setTimeout(r,2));
    ctx.chatId='new';ctx.chat=[];
    await events.CHAT_CHANGED();
    frames.shift()();
    await mounting;
    assert.equal(sync.getMessages('A').length,0);
});
test('native IndexedDB LRU keeps mail, restores after cache eviction and database loss',async t=>{
    const {chromium}=createRequire(import.meta.url)(process.env.WATCH_PLAYWRIGHT||'playwright');
    const b=await chromium.launch({executablePath:process.env.WATCH_CHROME});
    t.after(()=>b.close());
    const p=await b.newPage();
    await p.route('**/*',r=>r.request().url()==='https://fixture.invalid/' ?
        r.fulfill({body:'<!doctype html>',contentType:'text/html'}) :
        r.fulfill({body:readFileSync(new URL('../storage-idb.mjs',import.meta.url)),contentType:'text/javascript'}));
    await p.goto('https://fixture.invalid/');
    const results=await p.evaluate(async()=>{
        const {nativeStore,createMailbox}=await import('/storage-idb.mjs');
        const db=nativeStore('fixture'),box=createMailbox({scope:'fake',db});
        const mail={read:[],local:[{msgKey:'only',text:'manual'}]};
        for(let i=0;i<41;i++) box.save(String(i),mail,[]);
        await box.flush();
        const empty=createMailbox({scope:'fake',db:nativeStore('new')});
        return [(await db('cache','@order')).length,!!await db('cache','0'),!!await db('cache','1'),
            (await db('mail','0')).local.length,(await empty.load('0')).local.length];
    });
    assert.deepEqual(results,[40,false,true,1,1]);
});

test('viewport scans visible floors, observes newly loaded nodes only and ignores stale callbacks',async t=>{
    const events={},seen=[],instances=[];
    const nodes=[{getAttribute:()=>'1999'}];
    const root={querySelectorAll:()=>nodes,contains:n=>nodes.includes(n)};
    const document={querySelector:s=>s==='#chat'?root:null};
    globalThis.IntersectionObserver=class{
        constructor(cb,opts){this.cb=cb;this.opts=opts;instances.push(this)}
        observe(n){seen.push(n)}
        disconnect(){this.done=true}
    };
    const chat=Array.from({length:2000},(_,i)=>({mes:'[微信|A] '+i}));
    const ctx={chat,chatId:'one',eventSource:{on:(k,f)=>events[k]=f,off:()=>{}}};
    const sync=createMessageSync(ctx,{document});
    t.after(()=>{sync.teardownAll();delete globalThis.IntersectionObserver});
    await sync.mount();
    assert.equal(sync.getMessages('A').length,0);
    assert.deepEqual(instances[0].opts,{root,rootMargin:'400px 0px'});
    const painted=new Promise(resolve=>sync.subscribe(e=>e.type==='viewport' && resolve()));
    instances[0].cb([{target:nodes[0],isIntersecting:true}]);
    await painted;
    assert.equal(sync.getMessages('A')[0].text,'1999');
    nodes.push({getAttribute:()=>'1998'});
    await events.MORE_MESSAGES_LOADED();
    assert.deepEqual(seen,nodes);
    ctx.chatId='two';ctx.chat=[];
    await events.CHAT_CHANGED();
    assert(instances[0].done);
    instances[0].cb([{target:nodes[0],isIntersecting:true}]);
    assert.deepEqual(sync.getMessages('A'),[]);
});
test('debounce consolidates rapid updates without mixing chat keys',async()=>{
    const {conf,disk}=fixture();
    const box=createMailbox({...conf,delay:15});
    for(const id of ['one','two','one']) box.save(id,{local:[],read:[id]},[]);
    assert(!disk.has('mailone'));
    await new Promise(r=>setTimeout(r,60));
    for(const id of ['one','two']) assert.deepEqual(disk.get('mail'+id).read,[id]);
});
