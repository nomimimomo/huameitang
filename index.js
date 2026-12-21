import {mountAU} from './au.js'
import {mountMusic} from './music.js'
import {mountTalk} from './talk.js'
import {mountStatus} from './status.js'
import {refresh} from './common.js'
import {mountShell} from './shell.js'

const regular=[
 ['music','听歌',mountMusic],['au','AU',mountAU],
 ['talk','聊角色',mountTalk],['status','状态',mountStatus]
]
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
 let pages=regular
 if(demo){
  const provider=demo.createMusicDemo()
  const getCharacterName=()=>{
   const c=provider.ctx()
   return c.characters[c.characterId].name
  }
  Object.assign(deps,{getCharacterName,musicDemo:provider})
  pages=[regular[0],['talk','示例讨论',mountSampleTalk]]
  const swap=provider.swap
  provider.swap=()=>{swap();active.updateHeading();deps.resetDiscussion?.()}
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
 active=mountShell({host,deps,pages,changeMode,refresh:demo?()=>{}:refresh})
 return active
}
export function start(){
 if(active)return active
 if(!document.getElementById('hmt-discussion-css')){
  const link=document.createElement('link')
  link.id='hmt-discussion-css'
  link.rel='stylesheet'
  link.href=new URL('./discussion.css',import.meta.url).href
  document.head.append(link)
 }
 return install(null)
}
if(!start()){
 const timer=setInterval(()=>{if(start())clearInterval(timer)},500)
 setTimeout(()=>clearInterval(timer),30000)
}
