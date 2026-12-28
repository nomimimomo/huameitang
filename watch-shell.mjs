import { getAudioHost } from './audio-host.mjs';

function element(tag, parent, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
}

function renderMessage(bubble, text, item) {
    if(!item) return element('span',bubble,text);
    bubble.classList.add('hmt-'+item.kind);
    switch(item.kind){
        case 'system':
            bubble.replaceChildren();
            element('span',bubble,text);
            break;
        case 'money': element('span',bubble,'◇ '+text+' · 只读'); break;
        case 'voice':
            element('span',bubble,'▂▅▇▃▆▂  '+item.seconds+' 秒');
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

// Resolve translucent theme colors over a known opaque base, including text alpha.
function applyTheme(root) {
    const css = getComputedStyle(root);
    const ctx = document.createElement('canvas').getContext('2d');
    function paint(color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    }
    function luminance(rgb) {
        return rgb.reduce((sum, value, i) => {
            const v = value / 255;
            return sum + [0.2126, 0.7152, 0.0722][i] *
                (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        }, 0);
    }
    const theme = name => css.getPropertyValue('--SmartTheme' + name).trim();
    paint('#222');
    const tint = theme('BlurTintColor') || '#222';
    paint(tint);
    const bg = paint(tint);
    const l = luminance(bg);
    const rgb = values => 'rgb(' + values.join(',') + ')';
    root.style.setProperty('--watch-bg', rgb(bg));
    for (const name of ['BodyColor', 'QuoteColor', 'EmColor']) {
        paint(rgb(bg));
        const fg = paint(theme(name) || theme('BodyColor') || '#fff');
        const f = luminance(fg);
        const ratio = (Math.max(l, f) + .05) / (Math.min(l, f) + .05);
        root.style.setProperty('--watch-' + name, ratio >= 4.5 ? rgb(fg) : l > .179 ? '#000' : '#fff');
    }
}

// One instance per active chat. Streams return unsubscribe functions.
// messages emits {sender,text,page?,silent?,outgoing?}, player emits {title}.
export function mountWatchShell({ richMessage, messages, player, send, mountPage, onRead, sync, character, onPage,
    audioHost = getAudioHost(), clock = { now: () => performance.now(),
        set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) } } = {}) {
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
            toggle.title = e?.name === 'NotAllowedError' ? '点击继续播放' : '播放失败，请重新选歌';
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
    const header = element('header', panel);
    const back = button(header, '返回', () => open('home'));
    const heading = element('strong', header);
    const expand = button(header, '全屏', () => {
        expand.textContent = panel.classList.toggle('full') ? '半屏' : '全屏';
    });
    button(header, '收起', close);
    const nav = element('nav', panel);
    const pages = {}, tabs = {}, feeds = {};
    const cleanups = [];
    let selected, latest, generation = 0;
    const drafts = new Map();
    const labels = { home: '此刻', music: '一起听', create: '创作', settings: '设置', manage: '管理',
        conversation: '消息', role: '聊角色' };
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
            button(group, '消息', () => selectConversation(latest));
            button(group, '聊角色', () => open('role'));
            if(sync) button(group, '管理', () => open('manage'));
        }
        if (['conversation', 'role'].includes(key)) {
            const row = element('div', page);
            row.className = 'hmt-compose';
            const input = element('textarea', row);
            input.rows = 1;
            input.setAttribute('aria-label', label);
            const submit = button(row, '发送', async () => {
                const draft = input.value, token = generation;
                if (!draft.trim() || submit.disabled) return;
                submit.disabled = true;
                try {
                    if (await send(key, draft, selected) === false) throw Error();
                    if (token !== generation) return;
                    if (input.value === draft) input.value = '';
                    submit.textContent = '发送';
                } catch { if(token===generation) submit.textContent = '重试'; }
                finally { submit.disabled = false; }
            });
            submit.disabled = !send;
        } else if(key!=='manage') tabs[key] = button(nav, label, () => open(key));
        cleanups.push(mountPage?.(key, list, audioHost, page));
    }

    const compose = pages.conversation.querySelector('textarea');
    function selectConversation(id) {
        if (sync) {
            id ||= character()?.name;
            if (selected !== id) {
                if(selected) drafts.set(selected,compose.value);
                selected = id;
                ++generation;
                compose.value = drafts.get(id) || '';
                pages.conversation.querySelector('button').textContent = '发送';
            }
        }
        open('conversation');
    }
    function snapshot(event = {}) {
        if(event.type === 'reset'){
            ++generation;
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
        for(const g of groups){
            const b=button(home,g.convId+(g.unread?' · '+g.unread+' 未读':''),()=>selectConversation(g.convId));
            b.dataset.conv=g.convId;
        }
        const list = feeds.conversation;
        const oldTop=list.scrollTop;
        list.replaceChildren();
        for(const m of sync.getMessages(selected)) receive({...m,silent:true,outgoing:m.direction==='outgoing'});
        list.scrollTop=oldTop;
        if(!panel.hidden && current==='conversation'){
            if(groups.some(g=>g.convId===selected && g.unread)) sync.markRead(selected);
            if(fresh.length || event.type==='outgoing')list.scrollTop=list.scrollHeight;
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
                renderMessage(bubble,text,page==='role'?null:richMessage?.(text,group || direction==='group'));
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
        sender.textContent = (count > 1 ? count + ' 条 · ' : '') + (name || '消息');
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
        toggle.title = paused ? '播放' : '暂停';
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
    let preferred, drag, moved=false;
    face.addEventListener('pointerdown',e=>{
        moved=false;
        e.target.setPointerCapture(e.pointerId);
        drag={id:e.pointerId, y:e.clientY, top:face.getBoundingClientRect().top};
    });
    face.addEventListener('pointermove',e=>{
        if(drag?.id!==e.pointerId || Math.abs(e.clientY-drag.y)<5 && !moved)return;
        moved=true;
        preferred=drag.top+e.clientY-drag.y;
        position();
    });
    face.onpointerup=face.onpointercancel=()=>{drag=null};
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
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !event.isComposing) tabs[current] ? close() : open('home');
    });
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
