import {bindGlobalShortcuts, bindImeSafeSubmit, isStOverlayOpen} from './keyboard-ime.mjs';
import {buildSearchIndex, searchIndexChunked, buildHighlightFragment, jumpToHostFloor,
    sortConversations, formatCleanExport, sanitizeFilename, triggerSafeDownload} from './mail-search-export.mjs';
import {bindWatchSnap,bindSheetHandle,bindListPullToClose,resolveExtremeThemeColors} from './gestures-theme.mjs'
import {translate} from './i18n.mjs'
import { getAudioHost } from './audio-host.mjs';

function element(tag, parent, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
}

function renderMessage(bubble, text, item, tr) {
    if(!item) return element('span',bubble,text);
    bubble.classList.add('hmt-'+item.kind);
    switch(item.kind){
        case 'system':
            bubble.replaceChildren();
            element('span',bubble,text);
            break;
        case 'money': element('span',bubble,'◇ '+text+' · '+tr('hmt.message.readonly')); break;
        case 'voice':
            element('span',bubble,'▂▅▇▃▆▂  '+item.seconds+' '+tr('hmt.message.seconds'));
            element('span',bubble,item.body);
            break;
        case 'picture': {
            const desc=element('span',bubble,text);
            desc.className='hmt-description';
            // Only simple ST image paths. Never resolve remote URLs.
            if(/^\/user\/images\/(?:[\w-]+\/)*[\w-]+\.(?:png|jpe?g|webp|gif)$/i.test(item.body)){
                const img=element('img',bubble);
                img.alt=text;
                img.onload=()=>desc.hidden=true;
                img.onerror=()=>{img.remove();desc.hidden=false;};
                img.src=new URL(item.body,location.origin).href;
            }
            break;
        }
        case 'quote':
            element('span',bubble,item.quote).className='hmt-quote';
            element('span',bubble,item.body);
            break;
        case 'mention': {
            const line=element('span',bubble);
            for(const part of text.split(/((?<!\S)@[\p{L}\d_]+)/u)){
                if(part.startsWith('@')) element('span',line,part).className='hmt-at';
                else line.append(part);
            }
            break;
        }
        default: element('span',bubble,text);
    }
}

function button(parent, label, action) {
    const node = element('button', parent, label);
    node.type = 'button';
    node.tabIndex = -1;
    node.onclick = action;
    return node;
}

function applyTheme(root) {
    const css=getComputedStyle(root);
    const bgRgba=css.getPropertyValue('--SmartThemeBlurTintColor').trim() || '#222';
    const fgRgba=css.getPropertyValue('--SmartThemeBodyColor').trim() || '#fff';
    let colors;
    try {
        colors=resolveExtremeThemeColors({bgRgba,fgRgba});
        // Preserve the original high-contrast black/white ink for identical theme colors.
        if(bgRgba===fgRgba) colors=resolveExtremeThemeColors({bgRgba,
            fgRgba:colors.fgRgba==='#111111' || colors.fgRgba==='#000000' ? '#000' : '#fff'});
    } catch { colors=resolveExtremeThemeColors({bgRgba:'#222',fgRgba:'#fff'}); }
    root.dataset.light=String(colors.bgRgba.match(/\d+/g).slice(0,3).reduce((sum,v)=>sum+Number(v),0)>430);
    root.style.setProperty('--watch-bg',colors.bgRgba);
    root.style.setProperty('--edge',colors.borderRgba);
    for(const name of ['BodyColor','QuoteColor','EmColor'])
        root.style.setProperty('--watch-'+name,colors.fgRgba);
}

// One instance per active chat. Streams return unsubscribe functions.
// messages emits {sender,text,page?,silent?,outgoing?}, player emits {title}.
export function mountWatchShell({ ctx, planner, richMessage, messages, player, send, mountPage, onRead, sync, character, onPage,
    threadKey = id => id, threadMeta = {}, saveThreads, showMoreMessages, getToggleShortcut,
    audioHost = getAudioHost(), clock = { now: () => performance.now(),
        set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) } } = {}) {
    const tr=(key,...args)=>translate(ctx,key,...args);
    if (document.querySelector('.hmt-watch')) throw Error('请先卸载已有手表');
    const root = element('div', document.body);
    root.tabIndex = -1;
    root.className = 'hmt-watch';
    const face = element('div', root);
    face.tabIndex = -1;
    face.className = 'hmt-face';
    const track = button(face, '♫', () => open('home'));
    const toggle = button(face, '', async () => {
        try { await audioHost.toggle(); }
        catch (e) {
            toggle.title = e?.name === 'NotAllowedError' ? tr('hmt.watch.resume') : tr('hmt.watch.playFailed');
            toggle.setAttribute('aria-label', toggle.title);
            toggle.textContent = '▶';
            open('music');
        }
    });
    const preview = button(face, '', () => selectConversation(latest));
    preview.setAttribute('aria-live', 'polite');
    const sender = element('strong', preview);
    const snippet = element('span', preview);
    const badge = button(face, '', () => selectConversation(latest));
    badge.className = 'hmt-count';
    badge.hidden = preview.hidden = true;
    const shortcuts = element('div',face);
    shortcuts.className='hmt-glances';
    const mask = element('div', root);
    mask.className = 'hmt-mask';
    mask.onclick = close;
    const panel = element('section', root);
    mask.hidden = panel.hidden = true;
    const handle=element('div',panel);
    handle.className='hmt-handle';
    const header = element('header', panel);
    const back = button(header, tr('hmt.nav.back'), () => open('home'));
    back.className='hmt-chevron';
    const identity=element('div',header);
    identity.className='hmt-identity';
    const stamp=element('time',identity);
    const heading = element('strong', identity);
    const avatar=element('img',header);
    header.insertBefore(avatar,identity);
    avatar.alt='';
    avatar.onerror=()=>avatar.hidden=true;
    const expand = button(header, tr('hmt.nav.full'), () => {
        expand.textContent = panel.classList.toggle('full') ? tr('hmt.nav.half') : tr('hmt.nav.full');
    });
    expand.className='hmt-size';
    const dismiss=button(header, tr('hmt.nav.close'), close);
    dismiss.className='hmt-dismiss';
    for(const b of [back,dismiss])b.ariaLabel=b.textContent;
    const nav = element('nav', panel);
    const pages = {}, feeds = {};
    const homeKey=button(nav,tr('hmt.nav.home'),()=>open('home'));
    homeKey.ariaLabel=homeKey.textContent;
    homeKey.setAttribute('aria-current','true');
    const cleanups = [];
    if(planner)planner.onMode=mode=>{
        if(current==='calendar')heading.textContent=mode==='todo'?'Todo':labels.calendar;
    };
    const sheet={
        getState:()=>panel.hidden?'watch':panel.classList.contains('full')?'full':'half',
        onDrag:dy=>panel.style.translate='0 '+dy+'px',
        onSnap(state){
            panel.style.translate='';
            if(state==='watch')return close();
            panel.classList.toggle('full',state==='full');
            expand.textContent=tr(state==='full'?'hmt.nav.half':'hmt.nav.full');
        }
    };
    cleanups.push(bindSheetHandle(handle,sheet));
    let selected, latest, generation = 0;
    const drafts = new Map();
    const labels = { home: tr('hmt.nav.home'), music: tr('hmt.nav.music'), create: tr('hmt.nav.create'), settings: tr('hmt.nav.settings'), manage: tr('hmt.nav.manage'),
        conversation: tr('hmt.nav.conversation'), role: tr('hmt.nav.role') };
    const en = /^en/i.test(ctx?.getCurrentLocale?.());
    if(planner) labels.calendar = en?'Calendar':'日历';
    let current = 'home', unread = 0, timer, first, last, count = 0, disposed = false;
    for (const [key, label] of Object.entries(labels)) {
        const page = pages[key] = element('div', panel);
        page.dataset.page = key;
        page.hidden = true;
        page.className = 'hmt-page';
        const list = element('div', page);
        list.className = 'hmt-feed';
        feeds[key] = list;
        if (key === 'home') {
            const group = feeds.home = element('div', list);
            group.className = 'hmt-home';
            const grid=element('div',group);
            grid.className='hmt-apps';
            const app=(name,tint,path,go)=>{
                const b=button(grid,name,go);
                const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
                const shape=document.createElementNS(svg.namespaceURI,'path');
                svg.setAttribute('viewBox','0 0 24 24');
                svg.setAttribute('aria-hidden','true');
                svg.style.setProperty('--tint',tint);
                shape.setAttribute('d',path);
                svg.append(shape);
                b.prepend(svg);
            };
            app(labels.conversation,'#38db73','M5 18l-2 4 6-2a10 9 0 1 0-4-2Z M8 10h8m-8 4h5',()=>selectConversation(latest));
            app(labels.music,'#ff4666','M9 17V6l11-3v12M9 17a3 3 0 1 1-3-3h3M20 15a3 3 0 1 1-3-3h3',()=>open('music'));
            app(labels.role,'#65baff','M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',()=>open('role'));
            if(planner) {
                app(labels.calendar,'#ffad44','M3 6h18v15H3ZM3 11h18M8 3v5m8-5v5M8 16h3',()=>{open('calendar');planner.showCalendar()});
                app('Todo','#c8f45b','M3 6l2 2 4-5m3 3h9M3 16l2 2 4-5m3 3h9',()=>{open('calendar'); planner.showTodo()});
                app(en?'Podcasts':'播客','#c49bff','M8 19a9 9 0 1 1 8 0M9 15a5 5 0 1 1 6 0m-3-5v1m0 5v6',()=>{open('music');planner.podcast()});
            }
            app('AU','#64ded9','M11 3l3 7 7 3-7 3-3 6-3-6-6-3 6-3ZM19 2v5m-2-3h5',()=>open('create'));
            grid.lastChild.setAttribute('aria-label',labels.create);
            if(sync)app(labels.manage,'#ff8baf','M4 5h16v5H4ZM4 14h16v5H4ZM8 7v1m0 8v1',()=>open('manage'));
            app(labels.settings,'#b6bfcd','M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',()=>open('settings'));
            if(planner){
                for(const idx of [0,3,1]){
                    const source=grid.children[idx];
                    const shortcut=button(shortcuts,'',()=>source.click());
                    shortcut.ariaLabel=source.textContent;
                    shortcut.append(source.firstChild.cloneNode(true));
                }
            }
        }
        if (['conversation', 'role'].includes(key)) {
            cleanups.push(bindListPullToClose(list,sheet));
            const row = element('div', page);
            row.className = 'hmt-compose';
            const input = element('textarea', row);
            input.rows = 1;
            input.setAttribute('aria-label', label);
            const submit = button(row, tr('hmt.message.send'), async () => {
                const draft = input.value, token = generation;
                if (!draft.trim() || submit.disabled) return;
                submit.disabled = true;
                try {
                    if (await send(key, draft, selected) === false) throw Error();
                    if (token !== generation) return;
                    if (input.value === draft) input.value = '';
                    submit.textContent = tr('hmt.message.send');
                } catch { if(token===generation) submit.textContent = tr('hmt.error.retry'); }
                finally { submit.disabled = false; }
            });
            submit.disabled = !send;
            if (key === 'conversation') cleanups.push(bindImeSafeSubmit(input,
                () => submit.click(), {isMobile:ctx?.isMobile?.()}));
        }
        cleanups.push(mountPage?.(key, list, audioHost, page));
    }

    for(const key of ['conversation','role']){
        const row=pages[key].querySelector('.hmt-compose');
        const field=row.querySelector('textarea'),sendButton=row.querySelector('button');
        if(!field.placeholder)field.placeholder=en?'Message':'发送消息';
        sendButton.classList.add('hmt-send');
        const label=()=>{
            sendButton.setAttribute('aria-label',sendButton.textContent);
            sendButton.classList.toggle('retry',sendButton.textContent===tr('hmt.error.retry'));
        };
        const changes=new MutationObserver(label);
        changes.observe(sendButton,{childList:true});
        label();
        cleanups.push(()=>changes.disconnect());
    }
    const compose = pages.conversation.querySelector('textarea');
    const feed = feeds.conversation;
    const tools = element('div',feed);
    tools.className='hmt-mail-tools';
    tools.hidden=true;
    const bar=element('div',tools);
    const search=element('input',bar);
    search.type='search';
    search.placeholder=tr('hmt.mail.search');
    search.setAttribute('aria-label',search.placeholder);
    const actions=element('div',tools);
    actions.hidden=true;
    const menu=button(header,'⋯',()=>{
        tools.hidden=!tools.hidden;
        actions.hidden=tools.hidden;
        if(tools.hidden)resetSearch();
        else feed.scrollTop=0;
    });
    menu.className='hmt-more';
    header.insertBefore(menu,expand);
    menu.setAttribute('aria-label',tr('hmt.mail.menu'));
    const pin=button(actions,'',()=>{
        const chatKey=threadKey(selected), now=Date.now();
        if(threadMeta[chatKey]?.pinned) delete threadMeta[chatKey];
        else threadMeta[chatKey]={chatKey,pinned:true,pinnedAt:now,updatedAt:now};
        saveThreads?.();
        actions.hidden=true;
        snapshot();
    });
    button(actions,tr('hmt.mail.export'),()=>{
        const rows=sync.getMessages(selected).map(m=>({
            sender:m.sender, text:m.text,
            formattedTime:m.time || (m.updatedAt ? new Date(m.updatedAt).toLocaleString() : '')
        }));
        triggerSafeDownload(formatCleanExport(rows,{title:selected}),sanitizeFilename(selected,'md'),'md');
        actions.hidden=true;
    });
    const results=element('div',feed);
    results.className='hmt-results';
    const bubbles=new Map();
    let job, debounce;
    function cancelSearch(){
        clearTimeout(debounce);
        job?.abort();
        results.replaceChildren();
    }
    cleanups.push(cancelSearch);
    function resetSearch(){
        cancelSearch();
        tools.hidden=true;
        search.value='';
        actions.hidden=true;
        feed.classList.remove('hmt-searching');
    }
    function scheduleSearch(){
        cancelSearch();
        const query=search.value.trim();
        feed.classList.toggle('hmt-searching',!!query);
        if(!query)return;
        job=new AbortController();
        const {signal}=job;
        debounce=setTimeout(async()=>{
            try{
                const index=buildSearchIndex(sync.getMessages(selected).reverse());
                const hits=await searchIndexChunked(index,query,{signal});
                if(signal.aborted)return;
                if(!hits.length)results.textContent=tr('hmt.mail.empty');
                for(const hit of hits){
                    const row=element('div',results);
                    const locate=button(row,'',()=>{
                        const bubble=bubbles.get(hit.id);
                        if(!bubble)return globalThis.toastr?.info(tr('hmt.mail.missing'));
                        resetSearch();
                        bubble.scrollIntoView({block:'center'});
                        bubble.animate?.([{opacity:.45},{opacity:1}],500);
                    });
                    element('span',locate).append(buildHighlightFragment(hit.sender+' · '+hit.text,query));
                    if(Number.isInteger(hit.mesId))button(row,tr('hmt.mail.floor'),async()=>{
                        const result=await jumpToHostFloor(hit.mesId,{showMoreMessages});
                        if(disposed)return;
                        if(result.ok)close();
                        else globalThis.toastr?.info(tr('hmt.mail.missing'));
                    });
                }
            }catch(error){if(!signal.aborted)console.warn(error)}
        },210);
    }
    search.oninput=()=>{feed.scrollTop=0;scheduleSearch()};
    function selectConversation(id) {
        resetSearch();
        if (sync) {
            id ||= character()?.name;
            if (selected !== id) {
                if(selected) drafts.set(selected,compose.value);
                selected = id;
                ++generation;
                compose.value = drafts.get(id) || '';
                pages.conversation.querySelector('.hmt-compose button').textContent = tr('hmt.message.send');
            }
        }
        open('conversation');
    }
    function snapshot(event = {}) {
        if(event.type === 'reset'){
            ++generation;
            resetSearch();
            selected = latest = undefined;
            drafts.clear();
            compose.value = '';
            retract();
            updatePlayer();
            if(current==='conversation') open('home');
        }
        const groups = sync.getConversations();
        unread = sync.getUnreadCount();
        badge.hidden = !unread;
        badge.textContent = unread > 99 ? '99+' : unread;
        const fresh = event.silent ? [] : event.added || [];
        const target = fresh.at(-1)?.convId;
        if(target) latest = target;
        if(!groups.some(g=>g.convId===latest && g.unread)){
            latest = groups.findLast(g=>g.unread)?.convId || groups.at(-1)?.convId;
            retract();
        }
        const home = actions;
        home.querySelectorAll('[data-conv]').forEach(n=>n.remove());
        const threads=groups.map((g,i)=>({...g,chatKey:threadKey(g.convId),lastMessageAt:g.lastMessage.updatedAt??i}));
        for(const g of sortConversations(threads,threadMeta)){
            const b=button(home,g.convId+(g.unread?' · '+tr('hmt.watch.unread',g.unread):''),()=>selectConversation(g.convId));
            b.dataset.conv=g.convId;
            if(threadMeta[g.chatKey]?.pinned)b.prepend(tr('hmt.mail.pin')+' · ');
        }
        const list = feeds.conversation;
        const oldTop=list.scrollTop;
        menu.disabled=!selected;
        pin.textContent=tr(threadMeta[threadKey(selected)]?.pinned?'hmt.mail.unpin':'hmt.mail.pin');
        bubbles.clear();
        list.querySelectorAll('article').forEach(node=>node.remove());
        for(const m of sync.getMessages(selected)){
            receive({...m,silent:true,outgoing:m.direction==='outgoing'});
            bubbles.set(m.msgKey,list.lastElementChild);
        }
        scheduleSearch();
        list.scrollTop=oldTop;
        if(!panel.hidden && current==='conversation'){
            if(groups.some(g=>g.convId===selected && g.unread)) sync.markRead(selected);
            if(!search.value && (fresh.length || event.type==='outgoing'))list.scrollTop=list.scrollHeight;
        }
        for(const m of fresh) if(panel.hidden || current!=='conversation' || m.convId!==selected)
            receive({...m,noticeOnly:true});
        position();
    }
    function retract() {
        clock.clear(timer);
        count = 0;
        face.classList.remove('notice');
        preview.hidden = true;
        track.hidden = false;
        position();
    }
    function open(key = current) {
        if (disposed || !Object.hasOwn(pages, key)) return;
        retract();
        mask.hidden = panel.hidden = false;
        if(current==='conversation' && key!==current)resetSearch();
        pages[current].hidden = true;
        pages[key].hidden = false;
        if(key==='music'||key==='home')pages[key].firstElementChild.scrollTop=0;
        current = key;
        panel.dataset.view=key;
        header.lang=en?'en':'zh';
        nav.hidden=key==='home';
        menu.hidden=key!=='conversation'||!sync;
        const ch=key==='conversation'?character?.():null;
        avatar.hidden=!ch?.avatar||ch.name!==selected;
        if(!avatar.hidden)avatar.src=ch.avatar;
        tick();
        expand.hidden=key==='home';
        heading.textContent = key==='conversation' && selected ? selected : labels[key];
        onPage?.(key);
        back.hidden=key==='home';
        if (key === 'conversation' && sync) {
            if(sync.getMessages(selected).some(m=>m.unread)) sync.markRead(selected);
            else snapshot();
            feeds[key].scrollTop = feeds[key].scrollHeight;
        } else if (key === 'conversation' && unread) {
            unread = 0;
            badge.hidden = true;
            feeds[key].scrollTop = feeds[key].scrollHeight;
            onRead?.();
        }
        if(!planner) root.querySelectorAll('button').forEach(b=>b.tabIndex=-1);
        position();
    }
    function close() {
        resetSearch();
        panel.style.translate='';
        mask.hidden = panel.hidden = true;
        onPage?.();
        position();
    }
    function receive({ sender: name, text, page, silent, outgoing, noticeOnly, group, direction }) {
        if (disposed) return;
        const list = feeds[page === 'role' ? 'role' : 'conversation'];
        if (!noticeOnly) {
            const bubble = element('article', list);
            if (outgoing) bubble.className = 'outgoing';
            else if (name && (group || direction === 'group')) element('strong', bubble, name);
            try {
                renderMessage(bubble,text,page==='role'?null:richMessage?.(text,group || direction==='group'),tr);
            } catch {
                bubble.replaceChildren();
                bubble.className=outgoing?'outgoing':'';
                element('span',bubble,text);
            }
        }
        if (silent || outgoing || page === 'role') return;
        if (!sync && !panel.hidden && current === 'conversation') {
            list.scrollTop = list.scrollHeight;
            onRead?.();
            return;
        }
        const now = clock.now();
        if (!count || now - last > 3000) {
            count = 0;
            first = now;
        }
        last = now;
        count++;
        if(!sync) badge.textContent = ++unread > 99 ? '99+' : unread;
        badge.hidden = false;
        sender.textContent = (count > 1 ? tr('hmt.message.count',count) + ' · ' : '') + (name || tr('hmt.nav.conversation'));
        snippet.textContent = text;
        preview.hidden = false;
        track.hidden = true;
        face.classList.add('notice');
        position();
        clock.clear(timer);
        timer = clock.set(retract, Math.min(count > 1 ? 4500 : 5000, first + 12000 - now));
    }

    function playback(audio) {
        const paused = audio.paused || audio.ended;
        toggle.textContent = paused ? '▶' : 'Ⅱ';
        toggle.title = paused ? tr('hmt.watch.play') : tr('hmt.watch.pause');
        toggle.setAttribute('aria-label', toggle.title);
    }
    const dateFormat=new Intl.DateTimeFormat(en?'en':'zh-CN',{weekday:'short',day:'numeric',month:'short'});
    track.replaceChildren();
    const glyph=element('span',track,'♫');
    const name=element('span',track);
    const date=element('small',track);
    const digital=element('time',track);
    const next=element('small',track);
    track.setAttribute('aria-label',en?'Open apps':'打开应用');
    function tick(){
        const now=new Date();
        stamp.textContent=digital.textContent=now.toTimeString().slice(0,5);
        date.textContent=dateFormat.format(now);
    }
    function updatePlayer({title}={}){
        name.textContent=title||'';
        toggle.hidden=glyph.hidden=name.hidden=!title;
        digital.hidden=date.hidden=!!title;
        next.hidden=!!title||!next.textContent;
        tick();
    }
    const ticker=setInterval(tick,5000);
    cleanups.push(()=>clearInterval(ticker));
    if(planner) cleanups.push(planner.mount(feeds.calendar,face,next,feeds.settings));
    updatePlayer(player?.getState?.());
    playback(audioHost.audio);
    cleanups.push(audioHost.subscribe((audio, type) => {
        if (type !== 'timeupdate') playback(audio);
    }), player?.subscribe?.(updatePlayer), messages?.subscribe?.(receive));

    const viewport = window.visualViewport;
    const forms = [...document.querySelectorAll('#form_sheld, #send_form')];
    let preferred, origin, moved=false;
    face.addEventListener('pointerdown',e=>{
        origin={x:e.clientX,y:e.clientY};
        moved=false;
    });
    face.addEventListener('pointermove',e=>{
        if(origin && Math.hypot(e.clientX-origin.x,e.clientY-origin.y)>=5)moved=true;
    });
    cleanups.push(bindWatchSnap(face,{onPosition({x,y,snapped}){
        if(snapped)origin=null;
        if(!moved)return;
        preferred=y;
        const left=x<innerWidth/2;
        face.style.left=snapped?(left?'calc(16px + env(safe-area-inset-left, 0px))':'auto'):x+'px';
        face.style.right=snapped&&!left?'calc(16px + env(safe-area-inset-right, 0px))':'auto';
        position();
    }}));
    face.addEventListener('click',e=>{if(moved){e.stopPropagation();moved=false}},true);
    let frame;
    function schedulePosition() {
        frame ??= requestAnimationFrame(() => { frame = undefined; position(); });
    }
    function position() {
        const height = viewport?.height ?? innerHeight;
        const bottom = Math.max(0, innerHeight - height - (viewport?.offsetTop || 0));
        root.style.setProperty('--watch-safe', bottom > 0 ? '0px' : 'env(safe-area-inset-bottom, 0px)');
        let clearance = bottom;
        for (const form of forms) {
            const rect = form.getBoundingClientRect();
            if (rect.height && rect.top > 0) clearance = Math.max(clearance, innerHeight - rect.top);
        }
        root.style.setProperty('--watch-offset', clearance + 'px');
        root.style.setProperty('--watch-bottom', bottom + 'px');
        root.style.setProperty('--watch-height', height + 'px');
        if(!panel.hidden)return;
        const box=face.getBoundingClientRect(), extra=badge.hidden?0:36;
        const min=(viewport?.offsetTop||0)+48+extra;
        const max=Math.max(min,innerHeight-clearance-16-box.height);
        const desired=Math.max(min,Math.min(max,preferred??max));
        let choices=[desired,min,max], obstacles=[];
        for(const el of document.querySelectorAll('#chat .swipe_left,#chat .swipe_right,#chat .mes_buttons,#chat .extraMesButtons,#chat .mes_edit_buttons')){
            const r=el.getBoundingClientRect();
            if(!r.width||!r.height||r.right<=box.left||r.left>=box.right||r.bottom<min-extra||r.top>max+box.height)continue;
            obstacles.push(r);
            choices.push(r.top-box.height-8,r.bottom+extra+8);
        }
        const y=choices.filter(y=>y>=min&&y<=max&&obstacles.every(r=>y+box.height<=r.top||y-extra>=r.bottom))
            .sort((a,b)=>Math.abs(a-desired)-Math.abs(b-desired))[0]??desired;
        face.style.bottom='max(calc(var(--watch-safe) + 16px), '+(innerHeight-y-box.height)+'px)';
    }
    if(sync) cleanups.push(sync.subscribe(snapshot));
    if(planner){
        face.querySelectorAll('button').forEach(b=>b.tabIndex=0);
        header.querySelectorAll('button').forEach(b=>b.tabIndex=0);
        pages.home.querySelectorAll('button').forEach(b=>b.tabIndex=0);
    }
    const chat=document.querySelector('#chat');
    chat?.addEventListener('scroll',position);
    cleanups.push(()=>chat?.removeEventListener('scroll',position));
    const resize = new ResizeObserver(position);
    forms.forEach(form => resize.observe(form));
    window.addEventListener('resize', schedulePosition);
    viewport?.addEventListener('resize', schedulePosition);
    viewport?.addEventListener('scroll', schedulePosition);
    position();
    const refreshTheme = () => applyTheme(root);
    const observer = new MutationObserver(refreshTheme);
    for (const node of [document.documentElement, document.body])
        observer.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
    refreshTheme();
    for (const type of ['pointerdown', 'mousedown'])
        root.addEventListener(type, event => {
            if (face.contains(event.target) || event.target.closest('button')) event.preventDefault();
        }, true);
    cleanups.push(bindGlobalShortcuts({
        isOpen:()=>!panel.hidden,
        isInsidePhone:node=>node instanceof Node && root.contains(node),
        getToggleShortcut:()=>isStOverlayOpen()?false:(getToggleShortcut?.()??'Alt+Shift+P'),
        onToggle:()=>panel.hidden?open('home'):close(),
        onEscapeStep(){
            if(!tools.hidden)resetSearch();
            else if(search.value)resetSearch();
            else if(current!=='home')open('home');
            else close();
        }
    }));
    return { root, open, close, receive, updatePlayer, refreshTheme, destroy() {
        if (disposed) return;
        disposed = true;
        clock.clear(timer);
        cancelAnimationFrame(frame);
        resize.disconnect();
        observer.disconnect();
        window.removeEventListener('resize', schedulePosition);
        viewport?.removeEventListener('resize', schedulePosition);
        viewport?.removeEventListener('scroll', schedulePosition);
        root.remove();
        for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup();
    } };
}
