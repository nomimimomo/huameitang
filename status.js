import {ctx,el,button,key} from './common.js'
export function mountStatus(root,deps={}){
 root.classList.add('hmt-c')
 const c=ctx(),cleanups=[]
 const on=(name,f)=>{
  const event=c.eventTypes?.[name]
  if(event&&c.eventSource){
   c.eventSource.on(event,f)
   cleanups.push(()=>c.eventSource.off?.(event,f))
  }
 }
 const note=el('p','仅本聊天下一次正式生成生效，预览不改变楼层。')
 let active=null,armed=null
 function cancel(){active=armed=null;note.textContent='未选择状态栏'}
 root.append(note,button('取消选择',cancel))
 for(const top of [true,false]){
  const title=top?'文首 · 行踪':'文末 · 心绪'
  const prompt=top?'在回复第一行写【时间｜地点】，以故事中的具体时间和地点填充。':'在回复最后一行写【心情｜牵挂】，概括角色此刻心情和最牵挂的事。'
  const pattern=(top?'^':'')+'【([^｜】\\n]+)｜([^】\\n]+)】'+(top?'':'$')
  const template=top?'<header>◷ $1　⌖ $2</header>':'<footer>♡ $1　· $2</footer>'
  const sample=top?'【傍晚｜旧车站】\n最后一班车到了。':'他把车票折好。\n【不舍｜未寄的信】'
  const card=el('section'),frame=el('div')
  frame.className='hmt-status'
  function preview(){
   const match=new RegExp(pattern).exec(sample)
   if(!match){note.textContent='样例未匹配';return}
   const bar=el(top?'header':'footer',match[0].replace(new RegExp(pattern),template.replace(/<[^>]+>/g,'')))
   frame.replaceChildren(sample.slice(0,match.index),bar,sample.slice(match.index+match[0].length))
  }
  card.append(el('h3',title),frame,el('p','匹配正则 '+pattern),el('p','替换 '+template),el('p',prompt),button('预览',preview),button('选用'+title,()=>{
   if(!ctx().chatId){cancel();return}
   active={owner:key(),prompt};armed=null;note.textContent='待使用 · '+title
  }))
  root.append(card);preview()
 }
 on('CHAT_CHANGED',cancel)
 on('GENERATION_STARTED',(type,opts,dry)=>{
  if(dry)return
  armed=null
  if(active&&['normal','regenerate','swipe','continue',undefined].includes(type)&&!opts?.quiet_prompt){
   armed=active;active=null;note.textContent='已分配给本次生成，失败后需重新选择'
  }
 })
 on('GENERATION_STOPPED',()=>armed=null)
 on('GENERATION_ENDED',()=>armed=null)
 on('GENERATE_AFTER_DATA',(data,dry)=>{
  if(dry||!armed||armed.owner!==key())return
  if(Array.isArray(data.prompt))data.prompt.unshift({role:'system',content:armed.prompt})
  else if(typeof data.prompt==='string')data.prompt=armed.prompt+'\n'+data.prompt
  else{note.textContent='当前后端不支持状态栏';armed=null;return}
  cancel();note.textContent='本次已加入指令'
 })
 return {onContextChange:cancel,destroy(){cancel();cleanups.forEach(f=>f());root.replaceChildren()}}
}
