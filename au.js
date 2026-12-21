import {picker,ask} from './common.js';
import {bindProfile} from './preset.mjs';
import { sourceSnapshot, pitches, draft, entries, prompt } from './core.mjs';
import { createWorldInfoEntry, getWorldInfoSettings, updateWorldInfoList, world_names } from '/scripts/world-info.js';
import { getCharaFilename } from '/scripts/utils.js';

const ctx=()=>globalThis.SillyTavern?.getContext?.();
const character=(s)=>s?.characters?.[s.characterId];
const user=(s)=>({name:s?.name1,description:s?.powerUserSettings?.persona_description});
const identity=(s)=>JSON.stringify([s?.chatId,character(s)?.avatar,s?.groupId,user(s),s?.powerUserSettings?.persona_description_lorebook]);
function el(tag,text){const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;}
function button(text,action){const e=el('button',text);e.type='button';e.className='menu_button';e.addEventListener('click',action);return e;}
function hostPost(route,body){
 const s=ctx();return fetch(route,{method:'POST',headers:s.getRequestHeaders(),cache:'no-store',body:JSON.stringify(body)});
}
async function readBook(name){
 const res=await hostPost('/api/worldinfo/get',{name});
 if(!res.ok)throw Error('世界书读取失败（HTTP '+res.status+'）：'+name);
 const b=await res.json();if(!b?.entries||typeof b.entries!=='object')throw Error('世界书格式不可识别：'+name);
 return b;
}
function boundBooks(s,c){
 const info=getWorldInfoSettings().world_info;
 const key=getCharaFilename(s.characterId);
 return new Set([c.data?.extensions?.world,s.chatMetadata?.world_info,s.powerUserSettings?.persona_description_lorebook,...(info?.charLore?.find(x=>x.name===key)?.extraBooks??[])].filter(Boolean));
}
export function mountAU(container,deps={}){
 if(!container||container.querySelector('.hmt-au'))return false;
 const root=el('details');root.className='hmt-au hmt-c';root.open=true;
 const summary=el('summary','万象 AU · CU 世界观工坊');
 const desc=el('p','使用当前 C / U 设定与勾选的世界书，不读取聊天正文。生成会向下方独立连接发送这些素材并使用该渠道额度。');
 const api=el('div'),connection=picker(api,'AU 用 API 连接');
 bindProfile(connection,'au',ctx);
 const request=({systemPrompt,prompt})=>(deps.ask??ask)(connection.value,[{role:'system',content:systemPrompt},{role:'user',content:prompt}],5000);
 const area=el('div');area.className='au-books';
 const hint=el('textarea');hint.placeholder='可选：想试的脑洞、想保留的关系、明确不想要的题材';
 const status=el('p');status.setAttribute('role','status');
 const results=el('div');const actions=el('div');
 let signature='',busy=false,epoch=0,source=null,finalDraft=null,written=false,refreshPending=false;
 function current(){return signature===identity(ctx());}
 function setBusy(v){busy=v;controls();}
 function controls(){
  root.querySelectorAll('button,input,textarea,select').forEach(b=>{b.disabled=busy;});
  download.disabled=busy||!finalDraft||!current();
  save.disabled=busy||!finalDraft||written||!current()||refreshPending;
  generate.disabled=busy||!current()||!character(ctx())||ctx()?.groupId!=null;
 }
 function reset(){
  epoch++;source=null;finalDraft=null;written=false;results.replaceChildren();
  const s=ctx(),c=character(s);signature=identity(s);area.replaceChildren();status.textContent='';
  if(!c||s.groupId!=null){status.textContent='请先打开一个单角色聊天。';controls();return;}
  const bound=boundBooks(s,c);
  const books=[...new Set([...bound,...(world_names??[])])];
  if(!books.length)area.append(el('p','没有可选的世界书。'));
  for(const name of books){
   const checkbox=el('input');checkbox.type='checkbox';checkbox.value=name;checkbox.checked=false;
   const label=el('label');label.append(checkbox,document.createTextNode(' '+name));area.append(label);
  }
  const embedded=c.data?.character_book?.entries;
  if(Array.isArray(embedded)&&embedded.length){const cb=el('input');cb.type='checkbox';cb.checked=false;cb.dataset.embedded='true';
   const l=el('label');l.append(cb,document.createTextNode(' C 卡内嵌世界书'));area.append(l);}
  controls();
 }
 const reload=button('重新读取来源',reset);
 const generate=button('发散 3 个 AU',()=>run(async token=>{
   finalDraft=null;source=null;written=false;refreshPending=false;results.replaceChildren();
   const s=ctx(),c=character(s);if(!c||s.groupId!=null||!current())throw Error('聊天已切换，请重新读取来源。');
   const u=user(s);const selected=Array.from(area.querySelectorAll('input:checked'));
   const loaded=await Promise.all(selected.map(async e=>e.dataset.embedded
    ?{name:'C 卡内嵌世界书',entries:(c.data.character_book.entries??[]).map(x=>({...x,disable:x.enabled===false||x.disable===true}))}
    :{name:e.value,entries:(await readBook(e.value)).entries}));
   if(!valid(token))return;
   source=sourceSnapshot(c,u,loaded);
   if(!source.C.description&&!source.C.personality&&!source.U.description&&!source.books.some(x=>x.contents.length))throw Error('没有可供参考的 CU 设定；请补充人设或勾选来源。');
   const omitted=source.books.reduce((n,b)=>n+b.skipped,0);
   const options=pitches(await request(prompt('ideas',source,hint.value.trim().slice(0,900))));
   if(!valid(token))return;
   status.textContent=omitted?'构想已生成。因资料上限，部分条目已截短或未发送（'+omitted+'）。':'请选择一条展开。';
   for(const v of options){
    const card=el('section');card.append(el('h4',v.title),el('p',v.rule),el('p',v.cu),el('p',v.hook),button('展开这条',()=>run(async t=>{
      const d=draft(await request(prompt('draft',source,v)),source);
      if(!valid(t))return;finalDraft=d;written=false;
      root.querySelector('.au-draft')?.remove();
      const pane=el('section');pane.className='au-draft';pane.append(el('h3',d.title));
      for(const item of entries(d)){const part=el('details');part.append(el('summary',item.title),el('p',item.content));pane.append(part);}
      for(const n of d.npcs)pane.append(el('small',n.name+' · '+(n.origin==='new'?'新创':'来源已核对 · '+n.quote)));
      results.append(pane);status.textContent='请预览后下载独立世界书。不会自动启用。';
    })));results.append(card);
   }
 }));
 function build(){
   const slug=finalDraft.title.replace(/[^\p{L}\p{N} -]/gu,'').trim().slice(0,32)||'世界观';
   const name='AU '+slug+' '+Array.from(crypto.getRandomValues(new Uint8Array(8)),x=>x.toString(16).padStart(2,'0')).join('');
   if((world_names??[]).includes(name))throw Error('书名冲突，未写入。');
   const data={entries:{}};
   for(const item of entries(finalDraft)){const e=createWorldInfoEntry(name,data);if(!e)throw Error('无法建立世界书条目。');Object.assign(e,{comment:item.title,content:item.content,key:item.keys,keysecondary:[],constant:item.constant,disable:false,excludeRecursion:true,preventRecursion:true});}
   return {name,data};
 }
 const download=button('下载独立世界书 JSON',()=>run(async()=>{
   if(!finalDraft)return;
   const {name,data}=build();
   const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
   const link=el('a');link.href=url;link.download=name+'.json';link.click();
   setTimeout(()=>URL.revokeObjectURL(url),30000);
   status.textContent='已请求下载，未写入酒馆。手动导入前请确认没有重名。';
 }));
 const save=button('新建独立世界书',()=>run(async t=>{
   if(!valid(t)||!finalDraft||written||!deps.createBookIfAbsent)return;
   const {name,data}=build();
   written=true;
   let result;
   try{result=await deps.createBookIfAbsent(name,data);}catch{}
   let back;
   try{if(result?.created===true)back=await readBook(name);}catch{}
   if(!back || Object.keys(back.entries).length!==Object.keys(data.entries).length||Object.entries(data.entries).some(([k,v])=>back.entries[k]?.content!==v.content))
    throw Error('未能确认写入：'+name+'。请先到世界书列表检查；没有自动重试。'+(result&&!result.ok?' HTTP '+result.status:''));
   try{await updateWorldInfoList();}catch{refreshPending=true;}
   if(valid(t))status.textContent='已写入并读回：'+name+'。'+(refreshPending?'列表刷新未确认，可刷新酒馆后查找。':'')+' 未自动启用。';
 }));
 function valid(t){return t===epoch&&current();}
 async function run(fn){
   if(busy||!current())return;
   const token=epoch;setBusy(true);status.textContent='处理中…';
   try{await fn(token);}catch(e){if(valid(token))status.textContent=e?.name==='SyntaxError'?'模型没有返回可用 JSON。未写入；可手动重试。':String(e?.message??'操作失败。');}
   finally{if(token===epoch){setBusy(false);if(!current())change();}}
 }
 root.addEventListener('toggle',()=>{if(root.open&&!busy&&(!signature||!current()))reset();});
 function change(){busy=false;hint.value='';reset();}
 const events=ctx()?.eventSource,event=ctx()?.eventTypes?.CHAT_CHANGED??'chat_id_changed';
 events?.on(event,change);
 actions.append(reload,generate,download);
 if(typeof deps.createBookIfAbsent==='function')actions.append(save);
 else actions.append(el('small','宿主未提供防覆盖新建接口，仅支持下载。'));
 root.append(summary,desc,api,area,hint,actions,status,results);container.append(root);reset();
 return {onContextChange:change,onVisibilityChange(v){if(v&&!current())change()},destroy(){epoch++;events?.off?.(event,change);root.remove()}};
}
