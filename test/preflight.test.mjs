import test from 'node:test'
import assert from 'node:assert/strict'
import {createMusicAPI,qrState} from '../music-api.mjs'
import {listRegex} from '../regex-preview.mjs'
import {mediaControls,getAudioHost} from '../audio-host.mjs'
import {createWorldbook} from '../worldbook-safe.mjs'

test('1.13 global and scoped, 1.14 inserts preset before scoped',()=>{
 const script=Object.freeze({disabled:true})
 const ctx={extensionSettings:{regex:[script]},characters:[{data:{extensions:{regex_scripts:[script]}}}],characterId:0}
 const order=e=>listRegex(ctx,e).map(r=>r.scope)
 assert.deepEqual(order({}),['global','character'])
 assert.deepEqual(order({SCRIPT_TYPES:{PRESET:2},getScriptsByType:i=>i===2?[script]:[]}),['global','character','preset'])
})
test('only 801 and 802 keep polling',()=>{
 assert.deepEqual([800,'801',802,803,-460,-462,8821,200,null,[801]].map(qrState),
  ['expired','waiting','confirm','success','risk','risk','risk','unknown','unknown','unknown'])
})
test('same-origin writes use fresh host headers, redact risk payload',async()=>{
 let calls=0
 const api=createMusicAPI({getHeaders:()=>({'X-CSRF-Token':++calls}),request:async(path,options)=>{
  assert.match(path,/^\/api\/plugins\/rainday-music\//)
  assert.equal(options.method,'POST')
  assert.equal(options.headers['X-CSRF-Token'],calls)
  return Response.json({code:-460,secret:'fixture'})
 }})
 await api.start()
 assert.deepEqual(await api.poll('fake'),{code:-460})
 await api.logout()
 assert.equal(calls,3)
})
test('absent, throwing and partially supported media sessions',()=>{
 for(const nav of [{},{get mediaSession(){throw Error()}}])mediaControls({}, {}, nav)()
 const calls=[]
 const nav={mediaSession:{setActionHandler(k,h){if(k==='bad')throw Error();calls.push(h)}}}
 const next=()=>{}
 mediaControls({}, {bad:next,nexttrack:next},nav)()
 assert.deepEqual(calls,[next,null])
})
test('single audio primes immediately and signals NotAllowedError',async()=>{
 const a=new EventTarget()
 let plays=0,denied=0
 Object.assign(a,{parentNode:{},paused:true,hasAttribute:()=>!!a.src,getAttribute:()=>a.src,
  play(){plays++;return Promise.reject(new DOMException('','NotAllowedError'))},pause(){},removeAttribute(){a.src=''},load(){}})
 const body={},doc={body,getElementById:()=>({parentNode:body,querySelector:()=>a})}
 const h=getAudioHost(doc)
 h.unlock();getAudioHost(doc).unlock()
 assert.equal(plays,1)
 await Promise.resolve()
 a.addEventListener('hmt-denied',()=>denied++)
 await assert.rejects(h.toggle(),{name:'NotAllowedError'})
 assert.equal(denied,1)
})
test('worldbook drops obsolete filters only on the saved copy',async()=>{
 const entry=Object.freeze({characterFilter:{},characterFilterNames:['fake'],content:'ok'})
 let saved
 await createWorldbook({updateWorldInfoList:()=>saved?['test']:[],equalsIgnoreCaseAndAccents:()=>false,
  saveWorldInfo:(_,data)=>{saved=data}},'test',{0:entry})
 assert.deepEqual(saved.entries[0],{content:'ok'})
 assert.equal(Object.keys(entry).length,3)
})
