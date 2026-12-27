import {listRegex,previewRegex,sandboxAttributes,receiveHeight} from './regex-preview.mjs'
import {ctx,button,el} from './common.js'

export function mountStatus(root){
 const scripts=el('select'), floors=el('select'), result=el('div'), hint=el('p')
 scripts.setAttribute('aria-label','已有正则')
 floors.setAttribute('aria-label','预览楼层')
 let engine,items=[],frame,html,token=0
 const resize=e=>{if(frame)receiveHeight(frame,e)}
 window.addEventListener('message',resize)
 function clear(){
  frame=null
  html=''
  result.replaceChildren()
  run.hidden=true
  hint.textContent=''
 }
 function show(active){
  frame=el('iframe')
  frame.title='隔离预览'
  for(const [name,value] of Object.entries(sandboxAttributes(html,active)))frame.setAttribute(name,value)
  result.replaceChildren(frame)
  run.hidden=active||!/<script\b/i.test(html)
 }
 const run=button('在隔离沙箱中试运行',()=>show(true))
 const preview=button('预览',()=>{
  clear()
  try{
   const script=items[scripts.value]?.script
   if(!script||!floors.value){hint.textContent='请选择正则和楼层';return}
   const c=ctx()
   // ST expands macros even in capture groups. Avoid running stateful commands.
   if([script.findRegex,script.replaceString?.replace(/{{match}}/gi,''),...(script.trimStrings||[]),c.chat[floors.value]?.mes]
      .some(s=>s?.includes('{{'))){hint.textContent='含宏，已暂停预览以免改动聊天';return}
   const r=previewRegex(c,engine,script,Number(floors.value))
   if(!r.matched){hint.textContent=r.reason;return}
   html=r.html
   show(false)
  }catch{hint.textContent='此正则无法预览'}
 })
 async function refresh(){
  clear()
  scripts.replaceChildren()
  floors.replaceChildren()
  const t=++token
  try{
   engine=await import('/scripts/extensions/regex/engine.js')
   if(t!==token)return
   items=listRegex(ctx(),engine)
   items.forEach(({scope,script},i)=>scripts.add(new Option(({global:'全局',character:'角色',preset:'预设'})[scope]+' · '+script.scriptName,i)))
   ctx().chat.forEach((m,i)=>floors.add(new Option('#'+i+' '+String(m.mes).slice(0,32),i)))
   floors.selectedIndex=floors.length-1
   if(!items.length)hint.textContent='没有可预览的正则'
  }catch{hint.textContent='宿主正则接口不可用'}
 }
 scripts.onchange=floors.onchange=clear
 root.append(el('strong','已有正则预览'),scripts,floors,preview,run,hint,result)
 clear()
 return {refresh,reset(){token++;clear();floors.replaceChildren();scripts.replaceChildren();if(root.getClientRects().length)refresh()},destroy(){token++;clear();window.removeEventListener('message',resize)}}
}
