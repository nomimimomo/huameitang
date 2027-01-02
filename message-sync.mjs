import {localId} from './watch-entry.mjs';
import {classifyGroupMessage,resolveScopeKey,getActiveGroupAvatars} from './group-context.mjs';
import { parseMessages } from './message-parser.mjs';

export function routedMessages(floor,c) {
    const rows=parseMessages(floor,c);
    if(c.groupId==null) return rows;
    return rows.flatMap(row=>{
        const route=classifyGroupMessage(row,floor,c);
        if(!route || route.kind==='peer') return [];
        const conversationId=route.kind==='private'?route.avatar:'群聊 · '+row.group;
        return [{...row,conversationId,kind:route.kind}];
    });
}

const norm = s => String(s).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const plain = s => s.replace(/<[^>]*>/g, '');
async function shortHash(input) {
    if (!crypto.subtle) {
        // Non-secret deduplication keys only, scoped to this HTTP origin.
        const {getStringHash} = await import('/scripts/utils.js');
        return [0,1].map(seed=>getStringHash(input,seed).toString(16).padStart(14,'0')).join('').slice(0,24);
    }
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(bytes, 0, 12), b => b.toString(16).padStart(2, '0')).join('');
}

function bubble(row, doc) {
    const node = doc.createElement('span');
    node.className = 'hmt-bubble hmt-' + row.direction;
    node.textContent = [row.sender, row.time, row.text].filter(Boolean).join(' ');
    return node;
}

// Count source records before filtering. Missing senders and escaped JSON keys
// must not make a partially accepted envelope appear fully replaceable.
function partialEnvelope(block,accepted) {
    if (!/^\s*(?:<shrimp_social\b|\x60{3}|[\[{])/i.test(block)) return false;
    const source=block.trim().replace(/^<shrimp_social[^>]*>|<\/shrimp_social\s*>$/gi,'')
        .replace(/^\x60{3}(?:json|phone)?\s*|\x60{3}$/gi,'');
    try {
        const json=JSON.parse(source);
        const entries=Array.isArray(json)?json:[
            ...(json.messages ?? (json.groups ? [] : [json])),
            ...(json.groups ?? []).flatMap(g=>g.messages ?? [g])
        ];
        return entries.length!==accepted || entries.some(m=>!m?.sender);
    } catch {
        return /"sender"\s*:/i.test(block);
    }
}

// All positions refer to the untouched floor. Commit from right to left.
function locate(root, raw, rows) {
    const spans = [], leaves = [], bounds = new Map();
    let text = '', lastMatchedNodeIndex = 0;
    function visit(node) {
        const span = { node, start: text.length };
        bounds.set(node, span);
        if (node.nodeType === 3) {
            text += node.data;
            if (node.length) leaves.push(span);
        } else if (node.nodeType === 1) {
            if (node !== root) spans.push(span);
            for (const child of node.childNodes) visit(child);
        }
        span.end = text.length;
    }
    visit(root);
    const plans = [];
    for (const row of rows) {
        const previous = plans.at(-1);
        if (previous?.rawStart === row.rawStart) {
            previous.rows.push(row);
            continue;
        }
        const block = raw.slice(row.rawStart, row.rawEnd);
        // A shared envelope can contain rejected private rows. Never hide those.
        const mixed = partialEnvelope(block,rows.filter(r=>r.rawStart===row.rawStart).length);
        const forms = [...new Set([block, plain(block), row.sender + row.text, row.text].filter(Boolean))];
        const before = plain(raw.slice(0, row.rawStart)).trimEnd().slice(-32);
        const after = plain(raw.slice(row.rawEnd)).trimStart().slice(0, 32);
        const left = before ? text.indexOf(before, lastMatchedNodeIndex) : -1;
        const min = left < 0 ? lastMatchedNodeIndex : left + before.length;
        const right = after ? text.lastIndexOf(after) : -1;
        const max = right >= min ? right : text.length;
        const matches = (start, end) => {
            if (start < min || end > max || start === end) return false;
            const value = norm(text.slice(start,end));
            return forms.some(f => {
                const wanted = norm(f);
                if (!wanted || !value.includes(wanted) || wanted.length / value.length < .85) return false;
                return value === wanted || !value.replace(wanted,'').match(/[\p{L}\p{N}]/u);
            });
        };
        if (mixed) {
            // Preserve the entire original envelope, even when ST formatted it.
            const value = plain(block);
            const pos = text.indexOf(value,min);
            lastMatchedNodeIndex = pos >= min ? pos+value.length : max;
            continue;
        }
        let hit;
        for (const s of spans) {
            if (matches(s.start,s.end)) { hit = { ...s, nodes:[s.node] }; break; }
        }
        if (!hit) for (const s of [...spans,...leaves].sort((a,b)=>a.start-b.start)) {
            if (s.start < min || s.start >= max) continue;
            const nodes = [s.node];
            for (let n = s.node.nextSibling; n; n = n.nextSibling) {
                const end = bounds.get(n).end;
                if (end > max || end-s.start > block.length*2+32) break;
                nodes.push(n);
                if (matches(s.start,end)) { hit = { start:s.start,end,nodes }; break; }
            }
            if (hit) break;
        }
        for (const f of forms) {
            const start = text.indexOf(f,min), end = start + f.length;
            if (start >= min && end <= max && (!hit || start < hit.start)) {
                hit = {start,end};
                break;
            }
        }
        if (!hit) {
            if (text.trim() && left < 0 && right < min) continue;
            const anchor = left >= 0 ? min : max;
            hit = {start:anchor,end:anchor};
        }
        lastMatchedNodeIndex = hit.end;
        plans.push({...hit, rawStart:row.rawStart, rows:[row]});
    }
    return {plans,leaves};
}

const foreign = '.TH-render, iframe[id^="TH-message--"], iframe, [data-iframe-wrapper], .TH-collapse-code-block-button, [data-phone-img], [data-phone-vn], [data-phone-thread], .tmt-main-sms, .tmt-main-sms-bubble, .tmt-main-transfer, [data-phone-owner]';

function paint(root, raw, rows, render, undo) {
    const doc = root.ownerDocument;
    const {plans,leaves} = locate(root,raw,rows);
    function split(node, at) {
        const tail = node.splitText(at);
        undo.push(() => {
            if (tail.parentNode && tail.previousSibling === node) {
                node.appendData(tail.data);
                tail.remove();
            }
        });
        return tail;
    }
    function wrap(node) {
        const span = doc.createElement('span');
        node.before(span);
        span.append(node);
        undo.push(() => { if (span.parentNode) span.replaceWith(...span.childNodes); });
        return span;
    }
    for (const p of plans.reverse()) {
        // Even with whole-floor yielding disabled, never wrap or hide foreign content.
        const protectedNode = n => n.parentElement?.closest(foreign) ||
            n.matches?.(foreign) || n.querySelector?.(foreign);
        if (p.nodes?.some(protectedNode) || (!p.nodes && leaves.some(
            n => n.end > p.start && n.start <= p.end && protectedNode(n.node)))) continue;
        const mark = undo.length;
        try {
            const bubbles = p.rows.map(row => {
                const el = render(structuredClone(row),doc);
                if (el?.nodeType !== 1 || el.parentNode || !el.textContent.trim()) throw Error('Invalid bubble');
                el.dataset.msgKey = row.msgKey;
                return el;
            });
            const nodes = p.nodes ?? [];
            let anchor = nodes[0];
            if (!anchor && p.end > p.start) {
                for (const {node,start,end} of leaves) {
                    if (end <= p.start || start >= p.end) continue;
                    const range = doc.createRange();
                    range.setStart(node, Math.max(0,p.start-start));
                    range.setEnd(node, Math.min(node.length,p.end-start));
                    if (range.endOffset < node.length) split(node,range.endOffset);
                    nodes.push(range.startOffset ? split(node,range.startOffset) : node);
                }
                anchor = nodes[0];
            } else if (!anchor) {
                const leaf = leaves.find(x=>x.start<=p.start && x.end>p.start);
                if (leaf) anchor = leaf.start === p.start ? leaf.node : split(leaf.node,p.start-leaf.start);
            }
            if (anchor) anchor.before(...bubbles);
            else root.append(...bubbles);
            undo.push(() => bubbles.forEach(el=>el.remove()));
            for (const node of nodes) {
                const el = node.nodeType === 1 ? node : wrap(node);
                const cls = el.getAttribute('class'), hidden = el.getAttribute('hidden');
                undo.push(() => {
                    if (cls === null) el.removeAttribute('class');
                    else el.setAttribute('class',cls);
                    if (hidden === null) el.removeAttribute('hidden');
                    else el.setAttribute('hidden',hidden);
                });
                el.classList.add('hmt-orig-hidden');
                el.hidden = true;
            }
        } catch {
            while (undo.length > mark) undo.pop()();
        }
    }
}

// Pass ST.getContext as a getter when the host replaces its chat array.
// Await mount() before displaying the first snapshot. Storage is extension-owned.
export function createMessageSync(ctx, options = {}) {
    const context = typeof ctx === 'function' ? ctx : () => ctx;
    const chatId = c => c.groupId!=null ? resolveScopeKey(c) ?? "" : String(c.getCurrentChatId?.() ?? c.chatId ?? '');
    const states = new Map(), subscribers = new Set(), undo = [], unbind = [];
    const doc = options.document ?? globalThis.document;
    let prior = new Map();
    let active = false, scanGen = 0, id, floors = [], ready;
    const current = () => active && id && id === chatId(context()) ? states.get(id) : undefined;
    const {mailbox}=options;
    let observer, observed, visible, cache, loading, epoch=0, minObservedMesId=Infinity;
    const painted=new WeakMap();
    async function load(key,generation) {
        if (states.has(key)) return states.get(key);
        const value=mailbox ? await mailbox.load(key) : options.storage?.snapshots?.get(key);
        const state={read:new Set(value?.read ?? []),local:(value?.local ?? []).filter(x=>x?.chatId===key)};
        if (id===key && active && generation===epoch) {
            states.set(key,state);
            cache=new Map(value?.cache ?? []);
        }
        return state;
    }
    function save(state,mailChanged=true) {
        const value={read:[...state.read],local:state.local};
        if (mailbox) mailbox.save(id,value,[...cache],mailChanged);
        else if(options.storage) { // in-memory adapter for standalone callers
            (options.storage.snapshots ??= new Map()).set(id,structuredClone(value));
        }
    }
    const frame=()=>new Promise(resolve=>{
        if(globalThis.requestAnimationFrame && !doc?.hidden) requestAnimationFrame(resolve);
        else setTimeout(resolve,16);
    });
    function resetObserver() {
        observer?.disconnect();
        observer=null;
        observed=new WeakSet();
        visible=new Set();
        minObservedMesId=Infinity;
    }
    function observe(root, incremental=false) {
        if(!root) return;
        if(!observer) {
            const instance=new IntersectionObserver(entries=>{
                if(instance!==observer || !current()) return;
                let dirty=false;
                for(const {target,isIntersecting} of entries) {
                    if(isIntersecting && !visible.has(target)) { visible.add(target); dirty=true; }
                    if(!isIntersecting) visible.delete(target);
                }
                if(dirty) scan('viewport').catch(options.onError ?? console.warn);
            },{root,rootMargin:'400px 0px'});
            observer=instance;
        }
        // Prune detached nodes recreated by redisplayChat to avoid stale references.
        for(const node of [...visible]) {
            if(!root.contains?.(node)) {
                visible.delete(node);
                observer.unobserve?.(node);
            }
        }
        for(const node of root.querySelectorAll(':scope > .mes[mesid]')) {
            const mesId=Number(node.getAttribute?.('mesid'));
            if(incremental && Number.isFinite(mesId) && mesId>=minObservedMesId && observed.has(node)) continue;
            if (!observed.has(node)) {
                observed.add(node);
                observer.observe(node);
                if(Number.isFinite(mesId) && mesId<minObservedMesId) minObservedMesId=mesId;
            }
        }
    }
    function all() {
        const state = current();
        const c=context();
        const local=c.groupId==null ? state?.local : state?.local.filter(m=>getActiveGroupAvatars(c).includes(m.convId));
        return state ? [...floors,...local].map(m=>({...m, unread:m.unread && !state.read.has(m.msgKey)})) : [];
    }
    function notify(type,silent,added=[]) {
        for (const fn of subscribers) {
            try { fn({type,chatId:id,silent,added:structuredClone(added)}); }
            catch (e) { options.onError?.(e); }
        }
    }
    function restore() { while (undo.length) undo.pop()(); }
    async function scan(type, index) {
        if (!active) return;
        if(type==='MORE_MESSAGES_LOADED' && observer && current()) {
            // Defer incremental observation so ST's serial eventSource.emit is never blocked.
            await frame();
            if(!active || !observer || !current()) return;
            observe(doc?.querySelector('#chat'), true);
            return;
        }
        const token = ++scanGen, c = context(), next = chatId(c);
        const changed = next !== id || type === 'CHAT_CHANGED';
        if (changed) {
            restore();
            floors = [];
            prior.clear();
            resetObserver();
            states.clear();
            id = next;
            epoch++;
            loading=id ? load(id,epoch) : null;
            notify('reset',true);
        }
        if (!id) return;
        const state = await loading;
        const valid=()=>active && token===scanGen && next===chatId(context());
        if(!valid()) return;
        const previous = new Set(floors.map(m=>m.msgKey));
        const chat = c.chat ?? [];
        // Deletion supplies the new length. Recompute every shifted mesId.
        const count = type === 'MESSAGE_DELETED' && Number.isInteger(index)
            ? Math.min(Math.max(0, index), chat.length) : chat.length;
        if (type === 'MESSAGE_SWIPED') {
            // ST can signal a non-final swipe before the cached signature changes.
            if (!Number.isInteger(index)) index = chat.length - 1;
            cache.delete(index);
        }
        const root=doc?.querySelector('#chat');
        const lazy=count>100 && root && globalThis.IntersectionObserver;
        if(lazy) observe(root);
        else if(observer) resetObserver();
        const viewport=new Set([...visible].filter(n=>root?.contains(n)).map(n=>Number(n.getAttribute('mesid'))));
        if(type!=='MESSAGE_DELETED' && Number.isInteger(index)) viewport.add(index);
        const batches=[];
        // For a long chat, only mounted viewport rows and previously indexed positions
        // need inspection. Unrendered history stays untouched until ST mounts it.
        const positions=lazy && type!=='MESSAGE_DELETED'
            ? [...new Set([...viewport,...cache.keys()])].filter(i=>i>=0 && i<count).sort((a,b)=>a-b)
            : Array.from({length:count},(_,i)=>i);
        let start=performance.now();
        for (const mesId of positions) {
            if (performance.now()-start>=4) {
                await frame();
                if(!valid()) return;
                start=performance.now();
            }
            const floor=chat[mesId];
            if(!floor) continue;
            const raw = floor.mes, swipeId = floor.swipe_id ?? 0;
            const signature=JSON.stringify([swipeId,floor.is_user,floor.is_system,c.name1,c.userPersonaName,c.customFormats?JSON.stringify(c.customFormats):'']);
            const cached=c.groupId==null && cache.get(mesId);
            if (cached && cached.raw===raw && cached.signature===signature && cached.rows.every(r=>r.chatId===next)) {
                batches.push({...cached,mesId,floor});
                continue;
            }
            if(lazy && !viewport.has(mesId) && !(type==='MESSAGE_DELETED' && prior.has(floor))) {
                cache.delete(mesId);
                continue;
            }
            const rows = await Promise.all(routedMessages(floor,c).map(async row => {
                const convId = String(row.conversationId || row.group ||
                    (row.direction === 'outgoing' ? row.targets[0] : row.sender));
                const msgKey = await shortHash([next,mesId,swipeId,row.occIndex,
                    row.rawStart+':'+row.rawEnd,norm(row.sender),norm(row.text)].join('|'));
                return {...row,convId,conversationId:convId,chatId:next,mesId,swipeId,msgKey};
            }));
            if(!valid()) return;
            if(rows.length) cache.set(mesId,{raw,rows,signature});
            else cache.delete(mesId);
            batches.push({raw,rows,mesId,floor});
        }
        for(const k of cache.keys()) if(k>=count) cache.delete(k);
        if (!active || token !== scanGen || next !== chatId(context())) return;
        if(type!=='viewport') restore();
        if (type === 'MESSAGE_DELETED') {
            // ST splices the array in place. Transfer flags by surviving floor identity,
            // including when a duplicate takes the deleted row's exact old key.
            const oldRead = new Set(state.read);
            for (const row of floors) state.read.delete(row.msgKey);
            for (const {floor,rows} of batches) {
                const old = prior.get(floor);
                for (const row of rows) {
                    const prev = old?.[row.occIndex];
                    if (oldRead.has(prev?.msgKey ?? row.msgKey)) state.read.add(row.msgKey);
                }
            }
        }
        save(state,type === 'MESSAGE_DELETED');
        prior = new Map(batches.map(b=>[b.floor,b.rows]));
        floors = batches.flatMap(b=>b.rows);
        for (const {mesId,raw,rows} of batches) {
            if (!rows.length || (lazy && !viewport.has(mesId))) continue;
            if(performance.now()-start>=4){
                await frame();
                if(!valid()) return;
                start=performance.now();
            }
            const root = doc?.querySelector('#chat > .mes[mesid="'+mesId+'"] .mes_text');
            if (!root || root.matches(foreign)) continue;
            if (options.autoYield?.() !== false && (
                root.querySelector(foreign) ||
                root.classList?.contains('hidden!') ||
                root.parentElement?.querySelector?.(':scope > .TH-streaming, :scope > .mes_streaming')
            )) continue;
            if(painted.get(root)===rows && root.querySelector('.hmt-bubble')) continue;
            const mark=undo.length;
            paint(root,raw,rows,options.renderBubble ?? bubble,undo);
            if(undo.length>mark){
                painted.set(root,rows);
                undo.push(()=>painted.delete(root));
            }
        }
        const added = all().filter(m=>!previous.has(m.msgKey) && m.mesId === Number(index) && m.unread);
        const silent = changed || type !== 'CHARACTER_MESSAGE_RENDERED' || !added.length;
        notify(type,silent,silent ? [] : added);
    }
    function mount() {
        if (active) return ready;
        active = true;
        const {eventSource:bus,eventTypes={}} = context();
        for (const type of ['CHAT_CHANGED','MORE_MESSAGES_LOADED','CHARACTER_MESSAGE_RENDERED',
            'USER_MESSAGE_RENDERED','MESSAGE_UPDATED','MESSAGE_SWIPED','MESSAGE_DELETED']) {
            if (!bus) break;
            const name = eventTypes[type] ?? type;
            const handler = index => scan(type,index);
            bus.on(name,handler);
            unbind.push(()=> (bus.off ?? bus.removeListener).call(bus,name,handler));
        }
        return ready = scan('mount');
    }
    function teardownAll() {
        ++epoch;
        resetObserver();
        mailbox?.flush();
        active = false;
        ++scanGen;
        restore();
        while (unbind.length) unbind.pop()();
        floors = [];
        prior.clear();
        id = undefined;
        notify('teardown',true);
        subscribers.clear();
    }
    function append(convId,msg,outgoing) {
        const state = current();
        if (!state || !convId || !msg?.text?.trim() || (msg.chatId != null && msg.chatId !== id)) return;
        const msgKey = msg.msgKey ?? 'local:'+localId();
        if (all().some(m=>m.msgKey===msgKey)) return msgKey;
        const row = {updatedAt:Date.now(),...structuredClone(msg),msgKey,chatId:id,convId,conversationId:convId,
            sender:msg.sender ?? (outgoing ? context().name1 : convId),
            direction:outgoing ? 'outgoing':'incoming', unread:!outgoing};
        state.local.push(row);
        save(state);
        notify(outgoing ? 'outgoing':'proactive',outgoing,[row]);
        return msgKey;
    }
    return {
        mount,teardownAll,reload:()=>scan('CHAT_CHANGED'),
        refresh: () => scan('settings'),
        getMessages:convId=>structuredClone(all().filter(m=>m.convId===convId)),
        getUnreadCount:()=>all().filter(m=>m.unread).length,
        getConversations() {
            const groups = new Map();
            for (const row of all()) {
                const conv = groups.get(row.convId) ?? {convId:row.convId,id:row.convId,unread:0};
                if (row.unread) conv.unread++;
                conv.lastMessage = row;
                groups.set(row.convId,conv);
            }
            return structuredClone([...groups.values()]);
        },
        markRead(convId) {
            const state = current();
            if (!state) return;
            for (const row of all()) if (row.convId===convId && row.unread) state.read.add(row.msgKey);
            save(state);
            notify('read',true);
        },
        subscribe(fn) { subscribers.add(fn); return ()=>subscribers.delete(fn); },
        appendProactive:(convId,msg)=>append(convId,msg,false),
        appendOutgoing:(convId,msg)=>append(convId,msg,true)
    };
}
