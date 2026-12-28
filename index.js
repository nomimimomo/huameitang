import {mountAU} from './au.js'
import {mountMusic} from './music.js'
import {mountTalk} from './talk.js'
import {mountStatus} from './status.js'
import {ctx,listenTo,profiles,refresh,picker,el,button} from './common.js'
import {bindProfile} from './preset.mjs'
import {mountWatchShell} from './watch-shell.mjs'
import {createMessageSync} from './message-sync.mjs'
import {createMail} from './proactive-mail.mjs'
import {createMailbox} from './storage-idb.mjs'
import {parseMessages,richMessage} from './message-parser.mjs'

// No host context, preset, summary or model access in this local view.
function mountSampleTalk(root,deps){
 const note=document.createElement('p'),log=document.createElement('div')
 const input=document.createElement('textarea'),send=document.createElement('button')
 input.placeholder='他为什么没上车？'
 send.type='button'
 send.textContent='查看固定回答'
 log.setAttribute('role','log')
 let turn=0
 deps.resetDiscussion=()=>{
  note.textContent=deps.getCharacterName()+' · 本地示例，仅演示两轮固定回答。可追问「那张票呢？」'
  log.replaceChildren()
  input.value=''
  turn=0
 }
 send.onclick=()=>{
  if(!input.value.trim())return
  const q=document.createElement('p'),a=document.createElement('p')
  q.textContent='你 · '+input.value.trim()
  a.textContent='固定回答 · '+(turn++%2?'那张票留在口袋里，提醒他还有一次选择的机会。':'他在站台上等一个人，决定让这班车先走。')
  log.append(q,a)
  input.value=''
 }
 deps.resetDiscussion()
 root.append(note,log,input,send)
 return {destroy(){delete deps.resetDiscussion}}
}
let active
function install(demo){
 const host=demo?{}:window.SillyTavern?.getContext?.()
 if(!host||!document.body)return
 const deps={demo:!!demo}
 let provider
 if(demo){
  provider=demo.createMusicDemo()
  const getCharacterName=()=>{
   const c=provider.ctx()
   return c.characters[c.characterId].name
  }
  Object.assign(deps,{getCharacterName,musicDemo:provider})

  const swap=provider.swap
  provider.swap=()=>{swap();active.updatePlayer();deps.resetDiscussion?.()}
 }
 async function changeMode(event){
  const b=event.currentTarget
  if(b.disabled)return
  if(!window.confirm('切换将停止播放、清空未保存的页面内容和本次讨论。'+
   (demo?'退出本地示例，回到正式功能？':'进入本地双角色示例？仅有合成音乐和固定讨论，不连接账号或模型。')))return
  b.disabled=true
  try{
   const next=demo?null:await import('./demo/music-fixtures.mjs')
   if(!demo&&!b.isConnected)return
   if(demo&&!window.SillyTavern?.getContext?.())throw Error()
   active.destroy()
   active=null
   install(next)?.open()
  }catch{
   window.alert('模式切换失败，请检查扩展文件和宿主状态后重试。')
  }finally{b.disabled=false}
 }
 const config=demo?{}:(host.extensionSettings.huameitang??={})
 const settings=el('div'),connections={},pages={},cleanup=[]
 settings.className='hmt-settings'
 const live=()=>{
  const c=ctx(),id=c.getCurrentChatId?.()??c.chatId
  const scope=id && JSON.stringify([c.groupId,c.characters?.[c.characterId]?.avatar,id])
  return {...c,getCurrentChatId:()=>scope}
 }
 const character=()=>{
  const c=demo?provider.ctx():ctx(),ch=c.characters?.[c.characterId]
  let avatar
  if(ch?.avatar && ch.avatar!=='none' && c.getThumbnailUrl){
   const url=new URL(c.getThumbnailUrl('avatar',ch.avatar),location.origin)
   if(url.origin===location.origin && url.pathname==='/thumbnail')avatar=url.href
  }
  return {name:ch?.name||c.name2,avatar}
 }
 let mailbox
 if(!demo){
  const warn=text=>globalThis.toastr?.warning(text) ?? console.warn(text)
  if(config.schemaVersion!=null && config.schemaVersion!==1){
   warn('设置版本不兼容，手机消息仅保留在内存中')
  }else{
   if(!config.mailScope || !config.schemaVersion){
    config.schemaVersion=1
    config.mailScope??=crypto.randomUUID()
    host.saveSettingsDebounced?.()
   }
   mailbox=createMailbox({scope:config.mailScope,legacy:host.accountStorage,warn})
   const flush=()=>mailbox.flush()
   window.addEventListener('pagehide',flush)
   cleanup.push(()=>window.removeEventListener('pagehide',flush))
  }
 }
 const sync=demo?null:createMessageSync(live,{mailbox,onError:console.warn,autoYield:()=>config.autoYield!==false})
 const mail=createMail(live)
 function listen(type,handler){
  const event=host.eventTypes?.[type]
  if(!event)return
  cleanup.push(listenTo(host.eventSource,event,handler))
 }
 if(!demo){
  for(const [scope,title] of Object.entries({talk:'聊角色与手机来信',music:'一起听',au:'AU 创作'})){
   const group=el('div')
   settings.append(group)
   const select=connections[scope]=picker(group,title)
   bindProfile(select,scope,ctx)
   cleanup.push(select.destroy)
  }
  settings.append(button('刷新连接',refresh))
  for(const name of ['CONNECTION_PROFILE_UPDATED','CONNECTION_PROFILE_DELETED','CONNECTION_PROFILE_CREATED'])listen(name,refresh)
  const label=el('label','角色主动来信'),enabled=el('input'),interval=el('input')
  enabled.type='checkbox'
  enabled.checked=config.enabled===true
  label.prepend(enabled)
  interval.type='number'
  interval.min=1
  interval.value=config.interval||5
  interval.setAttribute('aria-label','间隔楼层')
  enabled.onchange=interval.onchange=()=>{
   config.enabled=enabled.checked
   config.interval=Number.isSafeInteger(interval.valueAsNumber)&&interval.valueAsNumber>0?interval.valueAsNumber:5
   interval.value=config.interval
   ctx().saveSettingsDebounced?.()
  }
  settings.append(label,el('label','间隔楼层'),interval,el('small','手机使用聊角色连接，发送角色简介、近期正文与手机记录。删除配置后需重新选择。'))
  const coexist=el('label','检测到其他小手机/前端块时自动退让'),yieldInput=el('input')
  yieldInput.type='checkbox'
  yieldInput.checked=config.autoYield!==false
  yieldInput.onchange=()=>{
   config.autoYield=yieldInput.checked
   ctx().saveSettingsDebounced?.()
   sync.refresh().catch(console.warn)
  }
  coexist.prepend(yieldInput)
  settings.append(coexist)
 }
 settings.append(button(demo?'退出示例':'本地示例',changeMode))
 function options(id){
  const c=ctx(),ch=c.characters?.[c.characterId],profileId=connections.talk.value
  return {
   profileId:profiles().some(p=>p.id===profileId)?profileId:null,
   summary:id+' '+(ch?.description||'').slice(0,140),
   phone:sync.getMessages(id).slice(-4).map(m=>m.sender+'：'+m.text),
   onReply({chatId,text,draft}){
    if((!draft&&!config.enabled)||connections.talk.value!==profileId||!profiles().some(p=>p.id===profileId))throw Error()
    if(draft&&!sync.appendOutgoing(id,{chatId,text:draft}))throw Error()
    if(!sync.appendProactive(id,{chatId,text,sender:id}))throw Error()
   }
  }
 }
 const shell=mountWatchShell({richMessage,sync,character,
  async send(key,text,id){
   if(!sync||!id||!live().getCurrentChatId())return false
   return await mail.send(options(id),text)==='sent'
  },
  mountPage(key,list,audio,page){
   if(key==='settings')list.append(settings)
   if(key==='music')pages.music=mountMusic(list,{...deps,connection:connections.music,onTrack:t=>shell.updatePlayer(t)})
   if(key==='role'){
    const row=page.querySelector('.hmt-compose')
    if(demo){row.hidden=true;pages.role=mountSampleTalk(list,deps)}
    else pages.role=mountTalk(list,{connection:connections.talk,input:row.querySelector('textarea'),send:row.querySelector('button')})
   }
   if(demo && key==='conversation')page.querySelector('.hmt-compose').hidden=true
   if(demo && ['conversation','create'].includes(key))list.append(el('p','示例仅提供听歌与讨论'))
   if(!demo && key==='manage')pages.manage=mountStatus(list)
   if(!demo && key==='create')pages.create={list}
  },
  onPage(key){
   if(key==='settings')refresh()
   if(key==='create'&&pages.create?.list)pages.create=mountAU(pages.create.list,{connection:connections.au})
   if(key==='manage')pages.manage.refresh()
   for(const [name,page] of Object.entries(pages))page?.onVisibilityChange?.(name===key)
  }
 })
 if(sync){
  listen('CHAT_CHANGED',()=>{mail.chatChanged();pages.manage.reset()})
  sync.mount().catch(console.warn)
  listen('CHARACTER_MESSAGE_RENDERED',(i,type)=>{
   const c=live(),id=character().name
   if(!id||!c.chat[i]||type!=='normal')return
   void mail.rendered(Number(i),type,{...options(id),enabled:config.enabled===true,interval:config.interval||5,
    hasLetter:parseMessages(c.chat[i],c).some(m=>m.unread)})
  })
 }
 const name=decodeURIComponent(new URL('.',import.meta.url).pathname.split('/extensions/').pop().slice(0,-1))
 const disabled=e=>{if(e.target.closest?.('.toggle_disable')?.dataset.name===name)stop()}
 document.addEventListener('click',disabled,true)
 cleanup.push(()=>document.removeEventListener('click',disabled,true))
 return active={...shell,destroy(){
  mail.chatChanged()
  sync?.teardownAll()
  for(const fn of cleanup)fn()
  for(const page of Object.values(pages))page?.destroy?.()
  shell.destroy()
  active=null
 }}
}
export function stop(){active?.destroy()}
export function start(){return active||install(null)}
if(!start()){
 const timer=setInterval(()=>{if(start())clearInterval(timer)},500)
 setTimeout(()=>clearInterval(timer),30000)
}
