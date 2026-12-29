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
    root.style.setProperty('--watch-bg',colors.bgRgba);
    root.style.setProperty('--edge',colors.borderRgba);
    for(const name of ['BodyColor','QuoteColor','EmColor'])
        root.style.setProperty('--watch-'+name,colors.fgRgba);
}

// One instance per active chat. Streams return unsubscribe functions.
// messages emits {sender,text,page?,silent?,outgoing?}, player emits {title}.
export function mountWatchShell({ ctx, richMessage, messages, player, send, mountPage, onRead, sync, character, onPage,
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
    const mask = element('div', root);
    mask.className = 'hmt-mask';
    mask.onclick = close;
    const panel = element('section', root);
    mask.hidden = panel.hidden = true;
    const handle=element('div',panel);
    handle.className='hmt-handle';
    const header = element('header', panel);
    const back = button(header, tr('hmt.nav.back'), () => open('home'));
    const heading = element('strong', header);
    const expand = button(header, tr('hmt.nav.full'), () => {
        expand.textContent = panel.classList.toggle('full') ? tr('hmt.nav.half') : tr('hmt.nav.full');
    });
    button(header, tr('hmt.nav.close'), close);
    const nav = element('nav', panel);
    const pages = {}, tabs = {}, feeds = {};
    const cleanups = [];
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
    let current = 'home', unread = 0, timer, first, last, count = 0, disposed = false;
    for (const [key, label] of Object.entries(labels)) {
        const page = pages[key] = element('div', panel);
        page.hidden = true;
        page.className = 'hmt-page';
        const list = element('div', page);
        list.className = 'hmt-feed';
        feeds[key] = list;
        if (key === 'home') {
            const group = feeds.home = element('div', list);
            group.className = 'hmt-home';
            button(group, tr('hmt.nav.conversation'), () => selectConversation(latest));
            button(group, tr('hmt.nav.role'), () => open('role'));
            if(sync) button(group, tr('hmt.nav.manage'), () => open('manage'));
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
        } else if(key!=='manage') tabs[key] = button(nav, label, () => open(key));
        cleanups.push(mountPage?.(key, list, audioHost, page));
    }

    const compose = pages.conversation.querySelector('textarea');
    const feed = feeds.conversation;
    const tools = element('div',feed);
    tools.className='hmt-mail-tools';
    tools.hidden=!sync;
    const bar=element('div',tools);
    const search=element('input',bar);
    search.type='search';
    search.placeholder=tr('hmt.mail.search');
    search.setAttribute('aria-label',search.placeholder);
    const actions=element('div',tools);
    actions.hidden=true;
    const menu=button(bar,'⋯',()=>{actions.hidden=!actions.hidden});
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
        const home = feeds.home;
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
        current = key;
        heading.textContent = key==='conversation' && selected ? selected : labels[key];
        onPage?.(key);
        back.hidden = !!tabs[key];
        for (const [id, tab] of Object.entries(tabs))
            tab.setAttribute('aria-current', String(id === (tabs[key] ? key : 'home')));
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
        root.querySelectorAll('button').forEach(b=>b.tabIndex=-1);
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
    function updatePlayer({ title } = {}) {
        const ch = character?.();
        const icon = track.firstChild;
        icon.textContent = title ? '♫' : ch?.name?.slice(0,1) || '◷';
        if (!title && ch?.avatar) {
            const img=document.createElement('img');
            img.alt=''; img.onerror=()=>img.remove();
            img.onload=()=>{if(toggle.hidden && character?.()?.avatar===ch.avatar)icon.replaceChildren(img)};
            img.src=ch.avatar;
        }
        track.lastChild.textContent = title || time();
        toggle.hidden = !title;
    }
    const time = () => new Date().toTimeString().slice(0,5);
    const ticker = setInterval(()=>{if(toggle.hidden)track.lastChild.textContent=time()},10000);
    cleanups.push(()=>clearInterval(ticker));
    track.replaceChildren();
    element('span', track, '♫');
    element('span', track);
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
            if(!actions.hidden)actions.hidden=true;
            else if(search.value)resetSearch();
            else if(!tabs[current])open('home');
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
