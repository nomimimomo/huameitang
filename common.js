export const ctx=()=>SillyTavern.getContext()
export const key=()=>{const c=ctx();return JSON.stringify([c.chatId,c.groupId,c.characterId,c.characters?.[c.characterId]?.avatar])}
export function el(tag,text){let e=document.createElement(tag);if(text!=null)e.textContent=text;return e}
export function button(t,f){const b=el('button',t);b.type='button';b.onclick=f;return b}
const refreshers=[]
export function refresh(){for(const f of refreshers)f()}
export function profiles(){
 const c=ctx(),s=c.ConnectionManagerRequestService
 try{
 if(c.extensionSettings.disabledExtensions?.includes('connection-manager')||!s.sendRequest)return []
 const raw=c.extensionSettings.connectionManager.profiles
 let supported
 try{supported=s.getSupportedProfiles?.()}catch{/* Check profiles individually below. */}
 return raw.filter(p=>{
  try{
   if(typeof p?.id!=='string'||!p.id||p.id.trim()!==p.id||!p.api||raw.filter(q=>q?.id===p.id).length!==1)return false
   if(supported&&!supported.some(x=>x?.id===p.id))return false
   return s.isProfileSupported?s.isProfileSupported(p)===true:!!supported
  }catch{return false}
 }).map(({id,name,model,api})=>({id,name:name||id,model:model||'',api}))
 }catch{return []}
}
export function picker(parent,title){
 const sel=el('select');sel.setAttribute('aria-label',title)
 const fill=()=>{const id=sel.value,list=profiles()
 sel.replaceChildren(new Option(list.length?'选择独立 API 连接':'请在连接管理器启用并保存配置',''),...list.map(p=>new Option([p.name,p.model].filter(Boolean).join(' · '),p.id)))
 sel.value=list.some(p=>p.id===id)?id:''}
 refreshers.push(fill);fill()
 parent.append(el('label',title),sel,button('刷新连接',()=>{refresh();sel.dispatchEvent(new Event('change'))}))
 const notice=el('small','打开酒馆 API 面板后，使用原生新增或编辑按钮。新建会选中新方案，切换方案也会影响当前聊天。返回可刷新列表。')
 const manage=button('新增／编辑共享连接',event=>{
  const target=document.querySelector('#sys-settings-button #rm_api_block #connection_profiles')
  if(!target){
   event.stopPropagation()
   notice.textContent='未找到酒馆连接管理器，请检查是否已启用。'
   return
  }
  let attempts=0
  function locate(){
   if(target.getClientRects().length){
    target.scrollIntoView({block:'center'})
    target.focus({preventScroll:true})
   }else if(++attempts<60)requestAnimationFrame(locate)
   else notice.textContent='请手动打开酒馆 API 面板。新建方案会改变主聊天选择。'
  }
  requestAnimationFrame(locate)
 })
 manage.classList.add('drawer-opener')
 manage.dataset.target='sys-settings-button'
 parent.append(notice,manage)
 return sel
}
export async function ask(id,messages,max){
 if(!profiles().some(p=>p.id===id))throw Error('请先选择可用的独立 API 连接')
 const r=await ctx().ConnectionManagerRequestService.sendRequest(id,messages,max,{stream:false,extractData:true,includePreset:false,includeInstruct:false,signal:AbortSignal.timeout(60000)})
 if(typeof r?.content!=='string'||!r.content.trim())throw Error('连接未返回文本')
 return r.content.trim()
}
