import {editorKey,storyScope,openPlanner,localMinute,monthCells,onDay,visible,due,upcoming} from './planner-store.mjs';
import {localId} from './watch-entry.mjs';

function add(parent,tag,text='',cls=''){
    const el=document.createElement(tag);
    el.className=cls;
    el.textContent=text;
    parent.append(el);
    return el;
}
const div=(parent,cls)=>add(parent,'div','',cls);
function button(parent,text,fn,pressed){
    const b=add(parent,'button',text);
    b.type='button';
    b.onclick=fn;
    if(pressed!=null)b.setAttribute('aria-pressed',pressed);
    return b;
}
function input(parent,name,type,value=''){
    const label=add(parent,'label',name+' ');
    const field=add(label,'input');
    field.type=type;
    if(type==='checkbox')field.checked=!!value;
    else field.value=value;
    return field;
}
function select(parent,name,items,value,change){
    const el=add(parent,'select');
    el.setAttribute('aria-label',name);
    for(const [id,text] of items)el.add(new Option(text,id));
    el.value=value;
    el.onchange=()=>change?.(el.value);
    return el;
}

export function createPlanner(ctx,scope,podcast){
    const en=/^en/i.test(ctx().getCurrentLocale?.());
    const t=(zh,english)=>en?english:zh;
    const db=openPlanner(scope);
    let feed,face,next,theme,persona,story,avatar,editor,data,disposed=false;
    let mode='editor',calendarMode='editor',compact=false,days=new Map(),editing=false,loading=0,signature='',busy=false,cleaned=false;
    const current=()=>storyScope(ctx(),persona?.user_avatar||ctx().userAvatar);
    const key=()=>mode==='story'?story?.key:editorKey;
    const source=()=>mode==='story'?data:editor;
    const today=()=>mode==='story'?data?.now.slice(0,10):localMinute().slice(0,10);
    const day=()=>days.get(key())||today();
    const go=date=>{days.set(key(),date);render()};
    const switchTo=value=>{
        mode=value;
        api.onMode?.(value);
        if(value!=='todo')calendarMode=value;
        feed.scrollTop=0;
        render();
    };
    const error=()=>{if(!disposed)globalThis.toastr?.warning(t('日历未保存，请重新打开','Calendar unavailable. Reopen to retry.'))};
    function applyTheme(){
        const id=editor?.theme||'black';
        theme.disabled=false;
        theme.value=id;
        face.parentNode?.style.setProperty('--dial',({black:'#050507',berry:'linear-gradient(145deg,#4a1436,#10081f)',ocean:'linear-gradient(145deg,#07384b,#040717)'})[id]);
    }
    function updateFace(){
        const row=upcoming(editor.rows,localMinute());
        next.textContent=row?(row.start.slice(0,10)===localMinute().slice(0,10)?row.start.slice(11)||t('全天','All day'):row.start.slice(5,10))+' · '+row.title:'';
        next.hidden=!row;
        applyTheme();
    }
    async function load(force=false){
        const context=current(), stamp=JSON.stringify(context);
        if(signature!==stamp){
            signature=stamp;
            story=context;
            avatar=context?.avatars[0];
            data=null;
            editing=false;
            if(mode==='story')feed.replaceChildren();
            force=true;
        }
        const id=++loading;
        try{
            const [real,fiction]=await Promise.all([db.access(editorKey),context&&db.access(context.key)]);
            if(disposed||id!==loading||stamp!==JSON.stringify(current()))return;
            const changed=real.revision!==editor?.revision||fiction?.revision!==data?.revision;
            editor=real;data=fiction;
            updateFace();
            if(force||(!editing&&changed))render();
            for(const [value,who,now] of [[real,null,localMinute()],[fiction,context,fiction?.now]]){
                const alarms=value?.rows.filter(r=>visible(r,who)&&due(r,now));
                if(!alarms?.length)continue;
                const ids=new Set(alarms.map(a=>a.id));
                const saved=await db.access(who?.key||editorKey,value.revision,v=>{
                    for(const row of v.rows)if(ids.has(row.id))row.notified=true;
                });
                if(disposed||stamp!==JSON.stringify(current()))return;
                if(who)data=saved;else editor=saved;
                for(const row of alarms)globalThis.toastr?.info(row.title,who?t('剧情','Story'):'Editor',{escapeHtml:true});
            }
        }catch{if(force){
            if(!editor)feed.textContent=t('无法打开本地日历','Local calendar unavailable');
            error();
        }}
    }
    async function save(change,target=key(),revision=source()?.revision){
        if(busy||disposed||!target)return;
        if(target!==editorKey&&JSON.stringify(current())!==signature)return load(true);
        busy=true;
        try{
            await db.access(target,revision,change);
            await load(true);
        }catch{error();await load(true)}
        finally{busy=false}
    }
    function render(){
        if(!editor||disposed)return;
        editing=false;
        feed.replaceChildren();
        const tabs=div(feed,'plan-row');
        for(const [id,label] of [['editor','Editor'],['story',t('剧情','Story')],['todo','Todo']])
            button(tabs,label,()=>switchTo(id),mode===id);
        const fiction=mode==='story',todo=mode==='todo';
        if(fiction){
            if(!story||!data){add(feed,'p',t('等待聊天与身份','Waiting for chat and persona'));return}
            const time=div(feed,'plan-row');
            button(time,data.now?.replace('T',' ')||t('剧情时间未知 · 设置','Unknown story time · Set'),clock);
            if(!data.now)return;
            const members=ctx().characters||[];
            const options=story.avatars.map(id=>{
                const name=members.find(c=>c.avatar===id)?.name;
                const duplicate=members.some(c=>c.name===name&&c.avatar!==id&&story.avatars.includes(c.avatar));
                return [id,'Char · '+(name&&!duplicate?name:id)];
            });
            select(feed,'Char',options,avatar,a=>{avatar=a;render()});
        }
        const rows=source().rows.filter(r=>visible(r,fiction?story:null));
        if(!todo){
            const bar=div(feed,'plan-row'), date=day();
            const move=n=>go(monthCells(date,n).find(Boolean));
            button(bar,'‹',()=>move(-1)).ariaLabel=t('上月','Previous month');
            button(bar,date.slice(0,7),()=>go(today())).title=t('回到当天','Today');
            button(bar,'›',()=>move(1)).ariaLabel=t('下月','Next month');
            button(bar,compact?t('月','Month'):t('日','Day'),()=>{
                compact=!compact;
                render();
            }).className='plan-view';
            if(compact){
                const selected=input(feed,t('日期','Date'),'date',date);
                selected.onchange=()=>{if(selected.value)go(selected.value)};
            }
            const grid=div(feed,'plan-grid');
            grid.hidden=compact;
            for(const d of en?'SMTWTFS':'日一二三四五六')add(grid,'small',d);
            for(const d of monthCells(date)){
                if(!d){add(grid,'span');continue}
                const b=button(grid,String(+d.slice(-2)),()=>go(d),d===date);
                b.ariaLabel=d;
                if(rows.some(r=>!r.done&&onDay(r,d)&&(!fiction||r.owner==='user'||r.avatar===avatar)))b.dataset.mark='';
            }
        }
        const cols=div(feed,fiction?'plan-cols':'plan-list');
        for(const owner of fiction?['user','char']:['editor']){
            const list=div(cols,'plan-list');
            const label=fiction?(owner==='user'?'User':'Char'):todo?'Editor · Todo':day();
            button(list,'＋ '+label,()=>edit({id:localId(),owner,todo,avatar:owner==='char'?avatar:undefined},true)).className='plan-primary';
            const matches=rows.filter(r=>todo?r.todo:onDay(r,day())&&
                (r.owner===owner&&(owner!=='char'||r.avatar===avatar)||fiction&&r.shared===avatar));
            matches.sort((a,b)=>todo?Number(a.done)-Number(b.done)||b.priority-a.priority||a.start.localeCompare(b.start):a.start.localeCompare(b.start));
            for(const r of matches){
                const line=div(list,'plan-item');
                button(line,r.done?'✓':'○',()=>save(v=>{v.rows.find(x=>x.id===r.id).done=!r.done}),r.done).ariaLabel=t('完成','Complete')+' '+r.title;
                const when=todo?r.start.replace('T',' '):r.start.slice(11)||t('全天','All day');
                const end=r.end?' – '+(r.end.slice(0,10)===day()?r.end.slice(11):r.end.replace('T',' ')):'';
                button(line,[when+end,r.todo?(en?['','Low','Medium','High']:['','低优先级','中优先级','高优先级'])[r.priority]:'',r.shared?'↔':'',r.remind?'◷':''].filter(Boolean).join(' ')+'\n'+r.title,()=>edit(r));
            }
        }
    }
    function clock(){
        editing=true;
        feed.replaceChildren();
        const field=input(feed,t('剧情时间','Story time'),'datetime-local',data.now);
        button(feed,t('保存','Save'),()=>{
            if(!field.value)return;
            days.delete(key());
            save(v=>v.now=field.value);
        });
        if(data.now)button(feed,t('时间未知','Unknown time'),()=>save(v=>v.now=''));
        button(feed,t('取消','Cancel'),render);
    }
    function edit(row,fresh=false){
        editing=true;
        feed.replaceChildren();
        const fiction=mode==='story',todo=row.todo;
        const originalRevision=source().revision;
        const title=input(feed,t('标题','Title'),'text',row.title);
        title.maxLength=160;
        title.required=true;
        const all=!todo&&input(feed,t('全天','All day'),'checkbox',row.start?.length===10);
        const start=input(feed,todo?t('截止（可选）','Due (optional)'):t('开始','Start'),all.checked?'date':'datetime-local',row.start??(todo?'':day()+'T09:00'));
        const end=!todo&&input(feed,t('结束','End'),'datetime-local',row.end||day()+'T10:00');
        if(all){
            end.parentNode.hidden=all.checked;
            all.onchange=()=>{
                const date=start.value.slice(0,10)||day();
                start.type=all.checked?'date':'datetime-local';
                start.value=date+(all.checked?'':'T09:00');
                end.parentNode.hidden=all.checked;
                if(!all.checked)end.value=date+'T10:00';
            };
        }
        const priority=todo&&select(feed,t('优先级','Priority'),[['1',t('低','Low')],['2',t('中','Medium')],['3',t('高','High')]],row.priority||2);
        const shared=fiction&&input(feed,'User ↔ '+(row.shared||avatar), 'checkbox',!!row.shared);
        const remind=input(feed,t('到时提醒','Remind at start'), 'checkbox',row.remind);
        add(feed,'small',fiction?t('仅随手动设置的剧情时间提醒','Follows the manual story clock'):t('浏览器关闭后无法保证提醒','Reminders require an open browser'));
        const warning=add(feed,'small');
        warning.role='alert';
        const bar=div(feed,'plan-row');
        button(bar,t('取消','Cancel'),render);
        button(bar,t('保存','Save'),()=>{
            const from=start.value,to=todo||all.checked?'':end.value;
            if(!title.value.trim()||(!from&&(!todo||remind.checked))||(!todo&&!all.checked&&(!to||to<=from))){
                warning.textContent=t('请检查标题和起止时间','Check title and times');return;
            }
            const updated={...row,title:title.value.trim(),start:from,end:to,priority:+priority.value||0,
                shared:shared.checked?(row.shared||avatar):null,remind:remind.checked,
                notified:from===row.start&&remind.checked&&row.notified};
            if(!todo)days.set(key(),from.slice(0,10));
            save(v=>{if(fresh)v.rows.push(updated);else v.rows=v.rows.map(x=>x.id===row.id?updated:x)},key(),originalRevision);
        }).className='plan-primary';
        if(!fresh)button(feed,t('删除','Delete'),()=>{
            if(confirm(t('删除此项？','Delete this entry?')))save(v=>v.rows=v.rows.filter(x=>x.id!==row.id),key(),originalRevision);
        });
        feed.scrollTop=0;
    }
    const api={podcast,showCalendar:()=>switchTo(calendarMode),showTodo:()=>switchTo('todo'),refresh:()=>cleaned?Promise.resolve():load(),
        closeDb:()=>{db.close()},
        stopPolling:()=>{cleaned=true;db.close()},
        mount(list,dial,slot,settings){
        feed=list;face=dial;next=slot;
        theme=select(settings,t('表盘背景','Dial background'),[['black',t('午夜','Midnight')],['berry',t('莓果','Berry')],['ocean',t('深海','Ocean')]],'black',
            value=>save(v=>v.theme=value,editorKey,editor.revision));
        import('/script.js').then(m=>{persona=m;if(!disposed&&!cleaned)load(true)}).catch(()=>{});
        load(true);
        theme.disabled=true;
        const timer=setInterval(()=>{if(!cleaned&&document.visibilityState!=='hidden')load()},5000);
        return ()=>{disposed=true;clearInterval(timer);db.close()};
    }};
    return api;
}
