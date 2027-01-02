import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createMessageSync } from '../message-sync.mjs';

function host() {
    const events = new Map();
    const ctx = {chatId:'one',name1:'user',chat:[],eventTypes:{MESSAGE_UPDATED:'updated'},
        eventSource:{on:(k,f)=>events.set(k,f),off:k=>events.delete(k)}};
    function floor(mes,swipe_id=0,is_user=false) {
        return Object.freeze({mes,swipe_id,is_user,extra:Object.freeze({display_text:'unchanged'})});
    }
    return {ctx,events,floor,emit:(k,i)=>events.get(k)(i)};
}

test('hash, silent history, subscriptions, local idempotence and chat isolation',async()=>{
    const {ctx,events,floor,emit}=host();
    const storage = new Map();
    const options={storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}};
    const sync=createMessageSync(()=>ctx,options);
    const notices=[];
    sync.subscribe(e=>notices.push(e));
    await sync.mount();
    assert.equal(events.size,7);
    assert.ok(!events.has('MESSAGE_EDITED'));
    const raw='<msg from="A">Hi</msg>';
    ctx.chat.push(floor(raw));
    await emit('CHARACTER_MESSAGE_RENDERED',0);
    assert.equal(notices.at(-1).silent,false);
    assert.equal(sync.getMessages('A')[0].msgKey, createHash('sha256')
        .update('one|0|0|0|0:'+raw.length+'|a|hi').digest('hex').slice(0,24));
    await emit('CHARACTER_MESSAGE_RENDERED',0);
    assert.equal(notices.at(-1).silent,true);
    ctx.chat.push(floor(raw));
    await emit('MORE_MESSAGES_LOADED');
    assert.equal(notices.at(-1).silent,true);
    sync.appendOutgoing('A',{text:'sent'});
    for(let i=0;i<2;i++) sync.appendProactive('A',{text:'local',msgKey:'local:test'});
    assert.equal(sync.getUnreadCount(),3);
    sync.markRead('A');
    assert.equal(sync.getUnreadCount(),0);
    const stale=emit('updated',1);
    ctx.chatId='two';
    await emit('CHAT_CHANGED');
    await stale;
    assert.equal(sync.getMessages('A').length,2);
    assert.equal(sync.getUnreadCount(),2);
    sync.teardownAll();
    assert.equal(events.size,0);
    ctx.chatId='one';
    const restored=createMessageSync(ctx,options);
    await restored.mount();
    assert.equal(restored.getMessages('A').length,4);
    assert.equal(restored.getUnreadCount(),0);
    restored.teardownAll();
});

test('deletion rekeys surviving read flags',async()=>{
    const {ctx,emit,floor}=host();
    ctx.chat=[floor('story'),floor('<msg from="A">ok</msg>')];
    const sync=createMessageSync(ctx);
    await sync.mount();
    sync.markRead('A');
    ctx.chat.shift();
    await emit('MESSAGE_DELETED',1);
    assert.equal(sync.getUnreadCount(),0);
    sync.teardownAll();
});

async function browser(createMessageSync,host) {
    const {ctx,events,floor,emit}=host();
    const check=(ok,label)=>{if(!ok)throw Error(label)};
    const chat=document.querySelector('#chat');
    const msg=t=>'<msg from="A">'+t+'</msg>';
    const raw='start'+msg('same')+msg('same')+'end';
    ctx.chat=[floor(raw),floor(msg('middle')),floor(msg('last'))];
    function draw(htmls){
        chat.replaceChildren();
        return htmls.map((html,i)=>{
            const mes=document.createElement('div');
            mes.className='mes';
            mes.setAttribute('mesid',i);
            mes.setAttribute('swipeid',ctx.chat[i].swipe_id);
            const root=document.createElement('div');
            root.className='mes_text';
            root.innerHTML=html;
            mes.append(root);
            chat.append(mes);
            return root;
        });
    }
    const roots=draw(['startsamesameend','<p>middle</p>','<pre><code>last</code></pre>']);
    const original=chat.innerHTML, data=JSON.stringify(ctx.chat), first=roots[0].firstChild;
    const sync=createMessageSync(ctx);
    const count=()=>chat.querySelectorAll('.hmt-bubble').length;
    await sync.mount();
    check(count()===4 && roots[0].innerText==='startA sameA sameend','range and duplicates '+roots[0].innerText);
    check(chat.querySelector('pre.hmt-orig-hidden'),'pre');
    check(new Set(sync.getMessages('A').map(m=>m.msgKey)).size===4,'keys');
    sync.teardownAll();
    check(chat.innerHTML===original && roots[0].firstChild===first && JSON.stringify(ctx.chat)===data,'restore');
    await sync.mount();
    await sync.mount();
    check(count()===4,'reopen');
    ctx.chat[1]=floor(msg('retry'));
    roots[1].innerHTML='<i>A</i><b>retry</b>';
    await emit('CHARACTER_MESSAGE_RENDERED',1);
    check(roots[1].querySelectorAll('.hmt-orig-hidden').length===2 && count()===4,'retry siblings');
    ctx.chat[1]=floor(msg('swipe'),1);
    roots[1].textContent='swipe';
    await emit('MESSAGE_SWIPED',1);
    check(sync.getMessages('A')[2].swipeId===1 && count()===4,'swipe');
    ctx.chat[1]=floor('left'+msg('edit')+'right');
    roots[1].textContent='leftright';
    await emit('updated',1);
    check(roots[1].innerText==='leftA editright','anchor');
    ctx.chat.splice(1,1);
    draw(['startsamesameend','last']);
    await emit('MESSAGE_DELETED',2);
    check(count()===3 && sync.getMessages('A')[2].mesId===1,'delete');
    ctx.chat=[floor('<msg from="user" to="B">sent</msg>',0,true)];
    ctx.chatId='other';
    draw(['sent']);
    await emit('CHAT_CHANGED');
    await emit('USER_MESSAGE_RENDERED',0);
    check(!sync.getMessages('A').length && sync.getMessages('B').length===1 && !sync.getUnreadCount(),'switch');
    sync.teardownAll();
    check(!events.size && !count() && chat.innerText==='sent','disable');
    const broken=createMessageSync(ctx,{renderBubble:()=>{throw Error('fixture')}});
    await broken.mount();
    check(!chat.querySelector('.hmt-orig-hidden') && chat.innerText==='sent','atomic');
    broken.teardownAll();
    const json=JSON.stringify({groups:[{conversationId:'room',messages:[
        {sender:'A',text:'hello'},{sender:'B',to:'C',text:'private'}]}]});
    ctx.chat=[floor('<shrimp_social>'+json+'</shrimp_social>')];
    draw([json]);
    await sync.mount();
    check(count()===0 && chat.innerText===json && sync.getMessages('room').length===1 && sync.getUnreadCount()===1,'mixed JSON');
    sync.teardownAll();
    check(chat.innerText===json,'JSON restore');
}

const chrome=process.env.HMT_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
test('headless Chromium with synthetic ST 1.13.4 DOM and event bus',{skip:!existsSync(chrome)},async()=>{
    const page='<div id="chat"></div><script type="module">import {createMessageSync} from "/message-sync.mjs";('
        +browser+')(createMessageSync,'+host+').then(()=>document.body.textContent="PASS",e=>document.body.textContent=e.stack)</script>';
    const server=createServer((req,res)=>{
        if(['/watch-entry.mjs','/message-sync.mjs','/message-parser.mjs','/group-context.mjs','/custom-formats.mjs'].includes(req.url)){
            res.setHeader('Content-Type','text/javascript');
            res.end(readFileSync(new URL('..'+req.url,import.meta.url)));
        }else{
            res.setHeader('Content-Type','text/html');
            res.end(page);
        }
    });
    const profile=mkdtempSync(join(tmpdir(),'hmt-dom-'));
    try{
        await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
        const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
            '--disable-background-networking','--disable-sync','--disable-component-update','--disable-extensions',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+profile,
            '--virtual-time-budget=5000','--dump-dom','http://127.0.0.1:'+server.address().port+'/'],
            {timeout:25000,windowsHide:true});
        assert.match(stdout,/<body>PASS<\/body>/);
    }finally{
        server.close();
        rmSync(profile,{recursive:true,force:true,maxRetries:5});
    }
});
