import test from 'node:test'
import assert from 'node:assert/strict'
import {createMail} from '../proactive-mail.mjs'
import {createMessageSync} from '../message-sync.mjs'
import {listenTo,refresh,picker,ask} from '../common.js'

test('native ST removeListener releases each registered callback',()=>{
 const handlers=new Set()
 const bus={on(_,fn){handlers.add(fn)},removeListener(_,fn){handlers.delete(fn)}}
 for(let i=0;i<20;i++)listenTo(bus,'message',()=>{})()
 assert.equal(handlers.size,0)
})

test('mixed room and direct letters maintain independent unread counts',async()=>{
 const raw={groups:[{conversationId:'room',messages:[
  {sender:'A',to:'B',text:'private'},{sender:'A',to:'user',text:'public'}
 ]}]}
 const ctx={chatId:'a',name1:'user',chat:[{mes:'<shrimp_social>'+JSON.stringify(raw)+'</shrimp_social><msg from="B">direct</msg>'}]}
 const sync=createMessageSync(ctx)
 await sync.mount()
 assert.deepEqual(sync.getMessages('room').map(m=>m.text),['public'])
 assert.equal(sync.getUnreadCount(),2)
 sync.markRead('room')
 assert.equal(sync.getUnreadCount(),1)
 assert.equal(sync.getMessages('B')[0].unread,true)
 sync.teardownAll()
})

test('manual failure leaves no local echo and retry commits exactly one pair',async()=>{
 let fail=true
 const ctx={chatId:'a',chat:[],ConnectionManagerRequestService:{sendRequest(){if(fail)throw Error();return {content:'answer'}}}}
 const sync=createMessageSync(ctx),mail=createMail(()=>ctx)
 await sync.mount()
 const options={profileId:'p',onReply:({draft,text,chatId})=>{
  sync.appendOutgoing('A',{text:draft,chatId})
  sync.appendProactive('A',{text,chatId})
 }}
 assert.equal(await mail.send(options,'draft'),'failed')
 assert.equal(sync.getMessages('A').length,0)
 fail=false
 assert.equal(await mail.send(options),'sent')
 assert.deepEqual(sync.getMessages('A').map(m=>m.text),['draft','answer'])
 assert.equal(sync.getUnreadCount(),1)
 sync.teardownAll()
})

test('picker cleanup after twenty mounts and deleted profile never falls back',async t=>{
 let fills=0,calls=0
 const profiles=[{id:'p',api:'mock'}]
 const ctx={extensionSettings:{connectionManager:{selectedProfile:'main',profiles}},ConnectionManagerRequestService:{
  sendRequest(){calls++},getSupportedProfiles:()=>profiles}}
 globalThis.SillyTavern={getContext:()=>ctx}
 globalThis.document={createElement:()=>({setAttribute(){},replaceChildren(){fills++}})}
 globalThis.Option=class {}
 t.after(()=>{delete globalThis.document;delete globalThis.Option;delete globalThis.SillyTavern})
 for(let i=0;i<20;i++)picker({append(){}},'mock').destroy()
 const live=picker({append(){}},'live')
 live.value='p'
 profiles.pop()
 refresh()
 assert.equal(fills,22)
 assert.equal(live.value,'')
 await assert.rejects(ask('p',[],1),/独立/)
 assert.equal(calls,0)
 assert.equal(ctx.extensionSettings.connectionManager.selectedProfile,'main')
 live.destroy()
})
