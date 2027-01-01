import {translate} from './i18n.mjs'
import {formatRequestError,isAbort} from './stream-request.mjs'
import {stripStreamingThink} from './reasoning-guard.mjs'
export {formatRequestError}
export const ctx=()=>SillyTavern.getContext()
import {resolveScopeKey} from './group-context.mjs'
export const key=()=>{const c=ctx();return c.groupId!=null?resolveScopeKey(c):JSON.stringify([c.chatId,c.characterId,c.characters?.[c.characterId]?.avatar])}
export function el(tag,text){let e=document.createElement(tag);if(text!=null)e.textContent=text;return e}
export function button(t,f){const b=el('button',t);b.type='button';b.onclick=f;return b}
const refreshers=new Set()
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
 sel.replaceChildren(new Option(list.length?translate(ctx(),'hmt.settings.profile'):translate(ctx(),'hmt.settings.noProfile'),''),...list.map(p=>new Option([p.name,p.model].filter(Boolean).join(' · '),p.id)))
 sel.value=list.some(p=>p.id===id)?id:''}
 refreshers.add(fill);sel.destroy=()=>refreshers.delete(fill);fill()
 parent.append(el('label',title),sel)
 return sel
}
export async function ask(id,messages,max,signal){
 if(!profiles().some(p=>p.id===id))throw Error('请先选择可用的独立 API 连接')
 let r
 try{
  r=await ctx().ConnectionManagerRequestService.sendRequest(id,messages,max,{stream:false,extractData:true,includePreset:false,includeInstruct:false,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000)})
 }catch(err){
  if(isAbort(err,signal))throw err
  throw new Error(formatRequestError(err))
 }
 const text=typeof r?.content==='string'?stripStreamingThink(r.content,{streaming:false}).text.trim():''
 if(!text)throw Error('连接未返回文本')
 return text
}

export function listenTo(bus,type,handler){
 if(!bus||!type)return ()=>{}
 bus.on(type,handler)
 return ()=>(bus.off??bus.removeListener)?.call(bus,type,handler)
}

export function streamOptions(profileId,messages,maxTokens,signal,ask){
 if(!ask&&!profiles().some(p=>p.id===profileId))throw Error('请先选择可用的独立 API 连接')
 const service=ctx().ConnectionManagerRequestService
 return {profileId,messages,maxTokens,signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]),
  custom:{extractData:true,includePreset:false,includeInstruct:false},
  sendRequest:ask?((id,msg,max,opts)=>ask(id,msg,max,opts.signal)):service.sendRequest.bind(service)}
}
