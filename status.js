import {listRegex,previewRegexSafe,sandboxAttributes,receiveHeight} from './regex-preview.mjs'
import {ctx,button,el} from './common.js'

export function mountStatus(root){
 const scripts=el('select'), floors=el('select'), result=el('div'), hint=el('p')
 scripts.setAttribute('aria-label','已有正则')
 floors.setAttribute('aria-label','预览楼层')
 let items=[],frame,html,token=0
 const resize=e=>{if(frame)receiveHeight(frame,e)}
 window.addEventListener('message',resize)
 function clear(){
  token++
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
 const preview=button('预览',async()=>{
  clear()
  const t=token
  try{
   const script=items[scripts.value]?.script
   if(!script||!floors.value){hint.textContent='请选择正则和楼层';return}
   const c=ctx()
   const r=await previewRegexSafe(c,script,Number(floors.value))
   if(t!==token)return
   const warning=r.intercepted.length?'只读预览已拦截写变量宏：'+r.intercepted.join('、'):''
   const reason=r.timedOut?'正则执行超时（疑似 ReDoS），已中止预览':
    r.cspBlocked?'当前网络策略禁止 Worker 沙箱，已跳过高风险正则执行':
    r.reason==='NO_WORKER'?'当前环境不支持 Worker 沙箱，已跳过预览':
    r.reason==='WORKER_ERROR'?'Worker 沙箱执行失败，已跳过预览':r.reason
   hint.textContent=[reason,warning].filter(Boolean).join('。')
   if(!r.matched)return
   html=r.html
   show(false)
  }catch{if(t===token)hint.textContent='此正则无法预览'}
 })
 async function refresh(){
  clear()
  scripts.replaceChildren()
  floors.replaceChildren()
  const t=token
  try{
   const engine=await import('/scripts/extensions/regex/engine.js')
   if(t!==token)return
   items=listRegex(ctx(),engine)
   items.forEach(({scope,script},i)=>scripts.add(new Option(({global:'全局',character:'角色',preset:'预设'})[scope]+' · '+script.scriptName,i)))
   ctx().chat.forEach((m,i)=>floors.add(new Option('#'+i+' '+String(m.mes).slice(0,32),i)))
   floors.selectedIndex=floors.length-1
   if(!items.length)hint.textContent='没有可预览的正则'
  }catch{if(t===token)hint.textContent='宿主正则接口不可用'}
 }
 scripts.onchange=floors.onchange=clear
 root.append(el('strong','已有正则预览'),scripts,floors,preview,run,hint,result)
 clear()
 return {refresh,reset(){clear();floors.replaceChildren();scripts.replaceChildren();if(root.getClientRects().length)refresh()},destroy(){clear();window.removeEventListener('message',resize)}}
}
