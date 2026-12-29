import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {streamOptions} from '../common.js'
import {runStreamRequest} from '../stream-request.mjs'

test('0.4 registers both exact ST locale keys',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../manifest.json',import.meta.url)))
 assert.deepEqual(manifest.i18n,{'zh-cn':'i18n/zh-cn.json',en:'i18n/en.json'})
})
test('stream profile gating, bound service and isolated cancellation',async t=>{
 t.after(()=>delete globalThis.SillyTavern)
 const controller=new AbortController(),updates=[]
 const service={isProfileSupported:()=>true,async sendRequest(id,msg,max,opts){
  assert.equal(this,service)
  assert.deepEqual([id,max,opts.stream,opts.includePreset,opts.includeInstruct],['p',1200,true,false,false])
  return async function*(){
   yield {text:'一'}
   yield {text:'一二'}
   assert.fail('read after cancel')
  }
 }}
 const connectionManager={profiles:[{id:'p',api:'mock'}],selectedProfile:'untouched'}
 globalThis.SillyTavern={getContext:()=>({ConnectionManagerRequestService:service,extensionSettings:{connectionManager},stopGeneration:()=>assert.fail()})}
 const options=streamOptions('p',[],1200,controller.signal)
 const result=await runStreamRequest({...options,onUpdate(text){updates.push(text);if(updates.length===2)controller.abort()}})
 assert.deepEqual(updates,['一','一二'])
 assert.deepEqual(result,{aborted:true,text:'一二'})
 assert.equal(connectionManager.selectedProfile,'untouched')
 connectionManager.profiles=[]
 assert.throws(()=>streamOptions('p',[],1200,controller.signal),/独立/)
})
