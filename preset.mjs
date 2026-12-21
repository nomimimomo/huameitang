export function compileLocalMacros(messages, initial = {}) {
    let budget=200000;
    const vars = Object.assign(Object.create(null),initial);
    // Balanced parsing supports Chinese keys and nested values without touching Tavern state.
    function expand(text,depth=0){
        if(depth>32)throw Error('预设局部变量嵌套过深');
        let out='',pos=0;
        while(pos<text.length){
            const start=text.indexOf('{{',pos);if(start<0){out+=text.slice(pos);break;}
            out+=text.slice(pos,start);let end=start+2,level=1;
            while(end<text.length&&level){if(text.startsWith('{{',end)){level++;end+=2;}else if(text.startsWith('}}',end)){level--;end+=2;}else end++;}
            if(level){out+=text.slice(start);break;}
            const before=out.length,raw=text.slice(start,end),body=raw.slice(2,-2),match=body.match(/^(setvar|getvar)::([^:{}]+)(?:::(.*))?$/is);
            if(match){const op=match[1].toLowerCase(),key=match[2].trim();if(op==='setvar'&&match[3]!==undefined){vars[key]=expand(match[3],depth+1);}else if(op==='getvar'&&match[3]===undefined){out+=Object.hasOwn(vars,key)?String(vars[key]):raw;}else out+=raw;}
            else if(!/^\s*\/\//.test(body))out+=raw;
            budget-=out.length-before;
            if(budget<0) throw Error('预设展开过长');
            pos=end;
        }return out;
    }
    return {messages:messages.map(m=>({...m,content:expand(String(m.content||''))})),vars};
}

export function references(s) {
 const order=s?.prompt_order?.find(g=>String(g.character_id)==='100001')?.order
 if(!Array.isArray(order)||!Array.isArray(s.prompts))throw Error('此预设缺少全局顺序，请改选。')
 const rows=[]
 for(const o of order){
  if(!o.enabled||!o.identifier)continue
  const matches=s.prompts.filter(p=>p.identifier===o.identifier)
  if(matches.length>1)throw Error('此预设标识重复，请改选。')
  const p=matches[0]
  if(!p||p.marker||typeof p.content!=='string'||!p.content.trim())continue
  rows.push({name:String(p.name||p.identifier),content:p.content})
 }
 if(rows.reduce((n,p)=>n+p.content.length,0)>100000)throw Error('此预设过长，请改选。')
 const used=compileLocalMacros(rows).messages.filter(p=>p.content.trim())
 if(!used.length)throw Error('此预设没有可引用的静态文本。')
 if(used.reduce((n,p)=>n+p.content.length,0)>20000)throw Error('此预设展开超过两万字，请改选。')
 return used
}

// Only the selected native profile ID belongs to this plugin.
export function bindProfile(select,scope,ctx){
 const settings=ctx().extensionSettings
 if(!settings)return
 const id=settings.huameitang?.[scope+'ProfileId']
 if(id&&Array.from(select.options).some(o=>o.value===id))select.value=id
 select.addEventListener('change',()=>{
  const c=ctx()
  if(!c.extensionSettings)return
  const config=c.extensionSettings.huameitang??={}
  config[scope+'ProfileId']=select.value
  c.saveSettingsDebounced?.()
 })
}
