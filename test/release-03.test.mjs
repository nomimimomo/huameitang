import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createMessageSync} from '../message-sync.mjs'
import {applyLetters,exportLetters} from '../storage-idb.mjs'
import {createServerBackup} from '../server-backup.mjs'
import {createMail} from '../proactive-mail.mjs'

test('release manifest and global entry agree',()=>{
 const m=JSON.parse(readFileSync(new URL('../manifest.json',import.meta.url)))
 assert.deepEqual([m.display_name,m.version,m.minimum_client_version,m.auto_update,m.generate_interceptor],
 ['话梅糖','0.7','1.13.4',true,'huameitangGenerateInterceptor'])
})

test('group chat routes by avatar, rechecks members and fails closed on numeric zero',async()=>{
 const group={id:'1700000000000',members:['a.png','b.png']}
 const ctx={groupId:group.id,groups:[group],chatId:'x',name1:'我',characters:[{avatar:'a.png',name:'甲'},{avatar:'b.png',name:'乙'}],
  get name2(){assert.fail()},get characterId(){assert.fail()},
  chat:['我','乙'].map(to=>({original_avatar:'a.png',mes:'<msg from="a.png" to="'+to+'">好</msg>'}))}
 const sync=createMessageSync(ctx)
 await sync.mount()
 assert.equal(sync.getMessages('a.png').length,1)
 group.disabled_members=['a.png']
 await sync.refresh()
 assert.deepEqual(sync.getConversations(),[])
 group.disabled_members=[]
 ctx.groupId=0
 await sync.refresh()
 assert.equal(sync.appendProactive('a.png',{text:'不能写'}),undefined)
 assert.equal(sync.getUnreadCount(),0)
 sync.teardownAll()
})

test('backup projection round trips scope, directions, read flags, excludes chat cache and respects tombstones',()=>{
 const local=['incoming','outgoing'].map((direction,i)=>({msgKey:'local:'+i,chatId:'group:1:2',convId:'a.png',sender:'甲',text:'虚构',direction,updatedAt:3,token:'never'}))
 const data=new Map([['group:1:2',{local,read:['local:0'],cache:['never']}]])
 const letters=exportLetters(data)
 assert(!JSON.stringify(letters).includes('never'))
 const restored=new Map()
 applyLetters(restored,letters,[])
 assert.deepEqual(exportLetters(restored),letters)
 applyLetters(restored,letters,['local:0'])
 assert.deepEqual(exportLetters(restored),letters.slice(1))
})

for(const tail of ['13800138000','１３８ ００１３ ８０００','密钥：synthetic','api_key=synthetic']){
 test('reject sensitive tail before file write or independent model transmission '+tail.slice(0,2),async()=>{
  const text='虚构'.repeat(100)+tail
  let writes=0
  const client=createServerBackup({ctx:{},deviceId:'demo',fetch:async(_,o)=>{
   if(o.method!=='GET')writes++
   return new Response(null,{status:404})
  }})
  await assert.rejects(client.upload({letters:[{id:'local:1',text,updatedAt:1}]}),/敏感/)
  assert.equal(writes,0)
  const mail=createMail(()=>({chatId:'fixture',chat:[{mes:text}],ConnectionManagerRequestService:{
   sendRequest:async(_,messages)=>{assert(!JSON.stringify(messages).includes(tail));return {content:'ok'}}
  }}))
  assert.equal(await mail.send({profileId:'test',onReply(){}},'好'),'sent')
 })
}

test('group retry uses real user count, empty fallback never raises nonempty targets',async()=>{
 const {createWordCountController}=await import('../word-count.mjs')
 let value
 const c={groupId:'1700000000000',chatId:'x',setExtensionPrompt:(_,v)=>value=v}
 const wc=createWordCountController(()=>c,()=>({enabled:true,multiplier:5,minWords:80,zeroInput:'minWords'}))
 const generate=(type,mes)=>{
  wc.onGenerateIntercept([{is_user:true,mes},{is_user:true,is_system:true,mes:'系统消息'}, {mes:'bot'}],0,null,type)
  return value
 }
 assert.match(generate('regenerate','一二'),/10 字/)
 assert.match(generate('swipe','！'),/80 字/)
 assert.equal(generate('retry','一二'),'')
 wc.dispose()
})

test('native IDB rejects partial restores and tombstones survive stale mirrors and legacy imports',async t=>{
 const {createRequire}=await import('node:module')
 const {chromium}=createRequire(import.meta.url)(process.env.WATCH_PLAYWRIGHT||'playwright')
 const b=await chromium.launch({executablePath:process.env.WATCH_CHROME})
 t.after(()=>b.close())
 const p=await b.newPage()
 await p.route('**/*',r=>r.request().url()==='https://fixture.invalid/' ?
  r.fulfill({body:'<!doctype html>',contentType:'text/html'}) :
  r.fulfill({body:readFileSync(new URL('../storage-idb.mjs',import.meta.url)),contentType:'text/javascript'}))
 await p.goto('https://fixture.invalid/')
 const result=await p.evaluate(async()=>{
  const {createMailbox}=await import('/storage-idb.mjs')
  const scope='test',legacy={getItem:key=>localStorage.getItem(key)}
  const box=createMailbox({scope,legacy})
  const letter={id:'local:1',updatedAt:1,scope:'one',text:'测试',from:'甲',to:'甲',subject:'incoming'}
  await box.snapshot({revision:1,payload:{letters:[letter],deletedIds:[]}})
  const stale=localStorage.getItem('hmt:mail:test:one')
  let rejected=false
  try{await box.snapshot({revision:2,payload:{letters:[{...letter,id:'local:2'},{}],deletedIds:['local:1']}})}catch{rejected=true}
  const prior=await box.snapshot()
  await box.snapshot({revision:2,payload:{letters:[],deletedIds:['local:1']}})
  localStorage.setItem('hmt:mail:test:one',stale)
  localStorage.setItem('hmt:sync:v1:one',stale)
  const next=createMailbox({scope,legacy})
  const value=await next.load('one')
  next.save('one',JSON.parse(stale),[])
  const last=await next.snapshot()
  return [rejected,prior.lastSyncedRevision,prior.letters.map(l=>l.id),value.local,last.letters,last.deletedIds]
 })
 assert.deepEqual(result,[true,1,['local:1'],[],[],['local:1']])
})
