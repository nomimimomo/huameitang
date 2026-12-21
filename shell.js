const key='huameitang.launcher.v1'
const instance=Symbol.for('huameitang.shell')
const find=s=>document.querySelector(s)
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b))
function make(tag,id,text){
 const node=document.createElement(tag)
 if(id) node.id=id
 if(text) node.textContent=text
 return node
}
function button(label,fn,id){
 const b=make('button',id,label)
 b.type='button'
 b.onclick=fn
 return b
}

// Based on duobi/shrimp/layout.js. Keep a narrow column even on desktop.
export function panelBounds({x,y,w,h},bar,form){
 let top=Math.max(y+8,(bar?.bottom??y)+8)
 let bottom=Math.min(y+h-8,(form?.top??y+h)-8)
 if(bottom-top<Math.min(220,h*.45)){top=y+8;bottom=y+h-8}
 const width=Math.min(560,w*.96)
 return {left:x+(w-width)/2,top,width,height:Math.max(1,bottom-top)}
}
function viewport(){
 const v=window.visualViewport
 return {x:v?.offsetLeft||0,y:v?.offsetTop||0,w:v?.width||innerWidth,h:v?.height||innerHeight}
}
function bounds(selector){
 const r=find(selector)?.getBoundingClientRect()
 return r?.height?r:null
}
function place(node,rect){
 for(const [k,v] of Object.entries(rect)) node.style[k]=v+'px'
}

export function mountShell({pages,host={},deps={},refresh=()=>{},changeMode}){
 if(document[instance]) return document[instance]
 if(find('#pocket-letter')) throw Error('请先停用旧版口袋来信')
 const style=make('link','hmt-shell-css')
 style.rel='stylesheet'
 style.href=new URL('./shell.css',import.meta.url).href
 document.head.append(style)
 const root=make('section','pocket-letter'), bar=make('div'), title=make('strong'), nav=make('nav')
 root.className='hmt-phone'
 root.hidden=true
 root.setAttribute('role','dialog')
 root.setAttribute('aria-label','话梅糖')
 bar.className='hmt-bar'
 const previous=button('返回',()=>back()), collapse=button('收起',close)
 bar.append(previous,title)
 if(changeMode)bar.append(button(deps.demo?'退出示例':'本地示例',changeMode,'hmt-mode'))
 bar.append(collapse)
 if(deps.demo)nav.style.gridTemplateColumns='repeat(2,minmax(0,1fr))'
 root.append(bar,nav)
 const history=[], slots=new Map(), cleanups=[]
 let current=pages[0][0], origin=null, dead=false, frame=0
 const controller=new AbortController()
 const listen=(node,event,fn)=>node?.addEventListener(event,fn,{signal:controller.signal})
 style.onload=()=>{if(!dead)schedule()}
 const launch=button('糖',entry,'hmt-launcher')
 launch.setAttribute('aria-label','打开话梅糖，可拖动')
 const wand=button('话梅糖',entry,'hmt-wand')
 wand.className='list-group-item flex-container flexGap5'
 const settings=make('div','hmt-settings')
 settings.append(button('打开话梅糖',entry),button('找回悬浮糖',reset))
 document.body.append(root,launch)
 function entry(e){
  if(e.currentTarget===launch && moved && e.detail){moved=false;return}
  open(current,e.currentTarget)
 }
 function connect(){
  const menu=find('#extensionsMenu'), drawer=find('#extensions_settings2')||find('#extensions_settings')
  if(menu && wand.parentNode!==menu) menu.append(wand)
  if(drawer && settings.parentNode!==drawer) drawer.append(settings)
 }
 const observer=new MutationObserver(records=>{
  connect()
  if(records.some(r=>Array.from(r.addedNodes).some(n=>n.id==='awm-launcher-v54'||n.id==='shrimp-launcher')))schedule()
 })
 observer.observe(document.body,{childList:true,subtree:true})
 connect()
 let pos=null, drag=null, moved=false
 try{
  const p=JSON.parse(localStorage.getItem(key))
  if(Number.isFinite(p?.left)&&Number.isFinite(p?.top)) pos=p
 }catch{}
 function reset(){
  pos=null
  try{localStorage.removeItem(key)}catch{}
  layout()
  launch.focus()
 }
 function layout(){
  const v=viewport()
  const box=panelBounds(v,bounds('#top-bar,#top_bar'),bounds('#send_form,#chat-input-container'))
  place(root,box)
  const left=clamp(pos?.left??v.x+14,v.x+6,v.x+v.w-54)
  let top=clamp(pos?.top??box.top+box.height-66,v.y+6,v.y+v.h-54)
  for(const id of ['#awm-launcher-v54','#shrimp-launcher']){
   const r=bounds(id)
   if(r && left<r.right && left+48>r.left && top<r.bottom && top+48>r.top)
    top=r.top-56>=v.y+6?r.top-56:Math.min(r.bottom+8,v.y+v.h-54)
  }
  place(launch,{left,top})
 }
 function schedule(){
  cancelAnimationFrame(frame)
  frame=requestAnimationFrame(()=>{
   layout()
   const input=document.activeElement
   if(root.contains(input)&&input.matches('textarea,input,select,[contenteditable]'))
    input.scrollIntoView({block:'nearest'})
  })
 }
 const resize=new ResizeObserver(schedule)
 for(const el of document.querySelectorAll('#top-bar,#top_bar,#send_form,#chat-input-container')) resize.observe(el)
 listen(window,'resize',schedule)
 listen(window.visualViewport,'resize',schedule)
 listen(window.visualViewport,'scroll',schedule)
 listen(root,'focusin',schedule)
 layout()
 listen(launch,'pointerdown',e=>{
  if(!e.isPrimary||e.button!==0) return
  moved=false
  const r=launch.getBoundingClientRect()
  drag={id:e.pointerId,x:e.clientX-r.left,y:e.clientY-r.top,startX:e.clientX,startY:e.clientY}
  launch.setPointerCapture(e.pointerId)
 })
 listen(launch,'pointermove',e=>{
  if(drag?.id!==e.pointerId)return
  if(!moved && Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<6)return
  moved=true
  pos={left:e.clientX-drag.x,top:e.clientY-drag.y}
  layout()
 })
 listen(launch,'pointerup',e=>{
  if(drag?.id!==e.pointerId)return
  drag=null
  if(moved){
   pos={left:launch.offsetLeft,top:launch.offsetTop}
   try{localStorage.setItem(key,JSON.stringify(pos))}catch{}
  }
 })
 listen(launch,'lostpointercapture',()=>{drag=null})

 function invoke(slot,name,...args){
  const fail=()=>{title.textContent='话梅糖 · 页面更新失败'}
  try{Promise.resolve(slot.hooks?.[name]?.(...args)).catch(fail)}catch{fail()}
 }
 function notify(slot){
  if(!slot.ready)return
  if(!slot.hooks?.onVisibilityChange){
   const detail=slot.el.querySelector(':scope > details')
   if(detail) detail.open=slot.visible
  }
  invoke(slot,'onVisibilityChange',slot.visible)
 }
 async function mount(slot){
  slot.started=true
  try{
   slot.hooks=await slot.mount(slot.el,deps)
   slot.ready=true
   if(dead){invoke(slot,'destroy');return}
   if(slot.changed)invoke(slot,'onContextChange')
   notify(slot)
  }catch{
   slot.el.append(make('p',null,'页面加载失败，请检查宿主接口后刷新。'))
  }
 }
 for(const [id,label,fn] of pages){
  const el=make('div'),tab=button(label,()=>open(id))
  el.className='hmt-page'
  el.dataset.page=id
  el.hidden=true
  nav.append(tab)
  root.append(el)
  slots.set(id,{el,tab,mount:fn,visible:false})
 }
 function heading(){
  const name=deps.getCharacterName?.()??(deps.demo?'':window.SillyTavern?.getContext?.()?.name2??host.name2)
  title.textContent=[deps.demo?'示例':'话梅糖',name].filter(Boolean).join(' · ')
  title.title=title.textContent
 }
 function render(show){
  heading()
  previous.disabled=!history.length
  for(const [id,s] of slots){
   const active=show && id===current
   s.tab.setAttribute('aria-pressed',String(active))
   if(s.visible===active)continue
   if(!active)s.scroll=s.el.scrollTop
   s.visible=active
   s.el.hidden=!active
   if(active&&!s.started)mount(s)
   else notify(s)
  }
  root.hidden=!show
  launch.hidden=show
  if(show){
   layout()
   const s=slots.get(current)
   s.el.scrollTop=s.scroll||0
   refresh()
  }
 }
 function open(id=current,source=document.activeElement){
  if(dead||!slots.has(id))return
  if(root.hidden)origin=source
  else if(id===current)return
  if(id!==current){
   history.push(current)
   if(history.length>32)history.shift()
   current=id
  }
  render(true)
  slots.get(current).tab.focus({preventScroll:true})
 }
 function back(){
  if(dead||root.hidden||!history.length)return
  current=history.pop()
  render(true)
  slots.get(current).tab.focus({preventScroll:true})
 }
 function close(){
  if(dead||root.hidden)return
  render(false)
  layout()
  const target=origin===wand&&!wand.getClientRects().length?find('#extensionsMenuButton'):origin
  ;(target?.getClientRects().length?target:launch).focus({preventScroll:true})
 }
 listen(root,'keydown',e=>{
  if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented){
   e.stopPropagation()
   close()
  }
 })
 function onContextChange(){
  heading()
  for(const s of slots.values()){
   if(s.ready)invoke(s,'onContextChange')
   else if(s.started)s.changed=true
  }
 }
 function bind(name,fn){
  const type=host.eventTypes?.[name], bus=host.eventSource
  if(!type||!bus?.on)return
  bus.on(type,fn)
  cleanups.push(()=>(bus.off||bus.removeListener)?.call(bus,type,fn))
 }
 bind('CHAT_CHANGED',heading) // Current native pages already listen for CHAT_CHANGED.
 for(const action of ['CREATED','UPDATED','DELETED'])bind('CONNECTION_PROFILE_'+action,refresh)
 function destroy(){
  if(dead)return
  close()
  dead=true
  controller.abort()
  observer.disconnect()
  resize.disconnect()
  cancelAnimationFrame(frame)
  for(const off of cleanups)off()
  for(const s of slots.values())if(s.ready)invoke(s,'destroy')
  for(const el of [root,launch,settings,wand,style])el.remove()
  delete document[instance]
 }
 return document[instance]={open,back,close,onContextChange,updateHeading:heading,destroy}
}

