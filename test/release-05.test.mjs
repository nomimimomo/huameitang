import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'
import {createAudioDucking} from '../audio-ducking.mjs'
import {buildSearchIndex,searchIndexChunked,sortConversations,formatCleanExport,sanitizeFilename} from '../mail-search-export.mjs'
import {bindImeSafeSubmit} from '../keyboard-ime.mjs'

test('0.5 manifest, README and new i18n keys stay aligned',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../manifest.json',import.meta.url),'utf8'))
 const readme=readFileSync(new URL('../README_zh.md',import.meta.url),'utf8')
 const zh=JSON.parse(readFileSync(new URL('../i18n/zh-cn.json',import.meta.url),'utf8'))
 const en=JSON.parse(readFileSync(new URL('../i18n/en.json',import.meta.url),'utf8'))
 assert.equal(manifest.version,'1.3')
 assert.equal(manifest.display_name,'话梅糖')
 assert.match(readme,new RegExp('当前版本为 \\*\\*'+manifest.version.replace(/\./g,'\\.')+'\\*\\*'))
 for(const key of ['hmt.settings.duck','hmt.settings.shortcut','hmt.mail.search','hmt.mail.menu','hmt.mail.pin','hmt.mail.unpin','hmt.mail.export','hmt.mail.floor','hmt.mail.missing','hmt.mail.empty']){
  assert.equal(translate({getCurrentLocale:()=>'zh-cn'},key),zh[key])
  assert.equal(translate({getCurrentLocale:()=>'en'},key),en[key])
 }
})

test('0.5 wiring integrates ducking, search/export, shortcuts and IME guard',()=>{
 const indexSrc=readFileSync(new URL('../index.js',import.meta.url),'utf8')
 const shellSrc=readFileSync(new URL('../watch-shell.mjs',import.meta.url),'utf8')
 const talkSrc=readFileSync(new URL('../talk.js',import.meta.url),'utf8')
 assert.match(indexSrc,/createAudioDucking/)
 assert.match(indexSrc,/showMoreMessages/)
 assert.match(shellSrc,/bindGlobalShortcuts/)
 assert.match(shellSrc,/bindImeSafeSubmit/)
 assert.match(shellSrc,/searchIndexChunked/)
 assert.match(shellSrc,/sortConversations/)
 assert.match(shellSrc,/triggerSafeDownload/)
 assert.match(shellSrc,/jumpToHostFloor/)
 assert.match(talkSrc,/bindImeSafeSubmit/)
})

test('0.5 core contracts: silence filter, chunked search, clean export and Safari IME guard',async()=>{
 // 1. TTS silence unlock should not trigger ducking
 const listeners=new Map()
 const tts={
  currentSrc:'http://localhost/sounds/silence.mp3',
  addEventListener:(k,fn)=>listeners.set(k,fn),
  removeEventListener:(k)=>listeners.delete(k),
 }
 const music={volume:0.8,paused:false,ended:false,pause(){},play(){return Promise.resolve()}}
 const doc={defaultView:globalThis,body:{},getElementById:id=>id==='tts_audio'?tts:null}
 const duck=createAudioDucking({musicAudio:music,doc,getBaseVolume:()=>0.8,isEnabled:()=>true})
 listeners.get('playing')?.()
 assert.equal(duck.active,false)
 assert.equal(music.volume,0.8)
 duck.dispose()

 // 2. Search, pin sort and clean export
 const index=buildSearchIndex([
  {id:'1',chatKey:'a',mesId:2,sender:'松原',text:'今晚天台见 <img src=x onerror=alert(1)>'},
  {id:'2',chatKey:'a',mesId:3,sender:'松原',text:'带把伞'},
 ])
 const hits=await searchIndexChunked(index,'松原 天台')
 assert.deepEqual(hits.map(h=>h.id),['1'])
 const sorted=sortConversations(
  [{chatKey:'a',lastMessageAt:200},{chatKey:'b',lastMessageAt:100}],
  {b:{pinned:true,pinnedAt:50}}
 )
 assert.deepEqual(sorted.map(x=>x.chatKey),['b','a'])
 const md=formatCleanExport([{sender:'松原',formattedTime:'22:00',text:'到了',secret:'sk-123',msgKey:'internal'}],{title:'松原'})
 assert.ok(md.includes('到了') && !md.includes('sk-123') && !md.includes('internal'))
 assert.equal(sanitizeFilename('CON','md'),'_CON.md')

 // 3. Safari reversed compositionend -> Enter(229) must not submit
 let submitted=0
 const evMap=new Map()
 const ta={addEventListener:(k,fn)=>evMap.set(k,fn),removeEventListener:(k)=>evMap.delete(k)}
 const unbind=bindImeSafeSubmit(ta,()=>{submitted++})
 evMap.get('compositionstart')?.()
 evMap.get('compositionend')?.({timeStamp:100})
 evMap.get('keydown')?.({key:'Enter',keyCode:229,isComposing:false,timeStamp:110,preventDefault(){},stopPropagation(){}})
 assert.equal(submitted,0)
 evMap.get('keydown')?.({key:'Enter',keyCode:13,isComposing:false,timeStamp:200,preventDefault(){},stopPropagation(){}})
 assert.equal(submitted,1)
 unbind()
})
