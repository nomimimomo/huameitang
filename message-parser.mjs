import { parseWithCustomFormats } from './custom-formats.mjs';

// Offsets are half-open UTF-16 ranges in the original mes. Treat text as plain text.
const clean = value => typeof value === 'string' ? value.trim() : '';
const key = value => clean(value).normalize('NFKC').toLowerCase();
const plain = s => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').trim();
const negative = /状态栏|好感(?:度)?\s*[:：|+\-\d]|\b(?:HP|MP)\s*[:：|\d]|衣着\s*[:：|]|论坛|贴吧|热搜|朋友圈|(?:^|\s)(?:\d+L\b|\d+楼|#\d+)|点赞|转发|评论|小剧场|番外|\bBTS\b|幕后|上帝视角|查手机|窥屏|秘密小群|不含用户/i;

function exclusions(raw, aliases) {
    const ranges = [];
    const stack = [];
    for (const m of raw.matchAll(/<(\/?)(status|status_block|forum|moments|think(?:ing)?|thought|think_nya|reasoning|cot|os|summary|小总结|小剧场|comment|吐槽|options|updatevariable|ztl|peek_phone|details|div|section|aside|script|style|theater)(?=[\s/>])[^>]*>/gi)) {
        const tag = key(m[2]);
        if (!m[1]) {
            stack.push({ tag, start: m.index, open: m[0] });
            continue;
        }
        const i = stack.findLastIndex(x => x.tag === tag);
        if (i < 0) continue;
        const { start, open } = stack.splice(i, 1)[0];
        const body = raw.slice(start, m.index);
        const title = plain(body.match(/<(?:summary|h[1-6]|[^>]*class=["'][^"']*(?:title|header)[^"']*["'])[^>]*>([^<]*)</i)?.[1] ?? '');
        const people = title.split(/\s*(?:↔|⇄)\s*/);
        if ((people.length > 1 && !people.some(p => aliases.has(key(p))))
            || !/^(div|section|aside|details)$/.test(tag)
            || /\b(status|forum|moments|theater|bts)\b/i.test(open)
            || (tag === 'details' && negative.test(plain(body)))
            || negative.test(plain(body).split(/\n/)[0])) {
            ranges.push([start, m.index + m[0].length]);
        }
    }
    for (const { tag, start } of stack) {
        if (!/^(div|section|aside)$/.test(tag)) ranges.push([start, raw.length]);
    }
    for (const m of raw.matchAll(/\[(状态|论坛|贴吧|热搜|朋友圈|小剧场|番外|幕后|查手机|窥屏)[^\]]*\][\s\S]*?\[\/\1\]/g)) {
        ranges.push([m.index, m.index + m[0].length]);
    }
    for (const m of raw.matchAll(/「[^」]*」|“[^”]*”|"[^"\n]*"|\[(?:状态|论坛|朋友圈|小剧场)[^\]]*\]/g)) {
        ranges.push([m.index, m.index + m[0].length]);
    }
    return ranges;
}

function route(item, aliases, userFloor) {
    const mine = name => aliases.has(key(name));
    const { sender, text, group, targets } = item;
    if (!sender || !text || negative.test(text) || negative.test(sender) || negative.test(group)) return;
    if (item.memberships?.some(list => !list.some(mine))) return;
    if (targets.some(t => !clean(t))) return;
    if (mine(sender)) {
        if (!userFloor || (!group && !targets.length) || targets.some(mine)) return;
        return 'outgoing';
    }
    if (userFloor || targets.some(t => !mine(t))) return;
    return group ? 'group' : 'incoming';
}

// Repair only outside quoted strings, except for illegal escapes inside them.
function decode(source) {
    try { return JSON.parse(source); } catch {}
    let result = '', quoted = false;
    const closes = [];
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted && ch === '\\') {
            if (/^\\(?:["\\/bfnrt]|u[\da-fA-F]{4})/.test(source.slice(i, i + 6))) result += ch + source[++i];
            else result += '\\\\';
            continue;
        }
        if (ch === '"') quoted = !quoted;
        if (!quoted) {
            if (ch === '{' || ch === '[') closes.push(ch === '{' ? '}' : ']');
            if (ch === '}' || ch === ']') {
                if (closes.pop() !== ch) return;
                result = result.replace(/,\s*$/, '');
            }
        }
        result += ch;
    }
    try { return JSON.parse(result.replace(/,\s*$/, '') + closes.reverse().join('')); } catch {}
}

function jsonItems(source, explicit, emit) {
    let root = decode(source.trim());
    if (!root && explicit && !/[\[\]]|"sender"[\s\S]*"sender"/.test(source)) {
        const pairs = [...source.matchAll(/"(\w+)"\s*:\s*("(?:\\.|[^"\\])*")/g)];
        const residue = source.replace(/"(\w+)"\s*:\s*("(?:\\.|[^"\\])*")/g, '');
        if (/[^\s{},]/.test(residue) || new Set(pairs.map(p => p[1])).size !== pairs.length) return;
        root = Object.fromEntries(pairs.map(([, k, v]) => [k, decode(v)]));
    }
    const excluded = x => negative.test(x.type) || /^(forum|status|moments|think|reasoning|theater)$/i.test(x.type)
        || x.forum || x.status || x.secret || x.includesUser === false;
    if (!root || excluded(root)) return;
    function* entries() {
        const rows = Array.isArray(root) ? root : root.messages ?? [root];
        if (Array.isArray(rows)) for (const row of rows) yield [row];
        if (explicit && Array.isArray(root.groups)) for (const batch of root.groups) {
            if (!clean(batch?.conversationId) || !Array.isArray(batch.messages) ||
                excluded(batch) || negative.test(batch.name) || negative.test(batch.conversationId)) continue;
            for (const row of batch.messages) yield [row, batch];
        }
    }
    for (const [row, batch] of entries()) {
        if (!row || typeof row !== 'object' || excluded(row)) continue;
        if (batch && row.conversationId != null && row.conversationId !== batch.conversationId) continue;
        const id = row.conversationId ?? batch?.conversationId ?? root.conversationId;
        const table = root.conversations;
        const conv = Array.isArray(table) ? table.find(c => (c?.id ?? c?.conversationId) === id) : table?.[id];
        const memberships = [row, batch, conv, root].filter(x => x && Object.hasOwn(x, 'members')).map(x => x.members);
        if (memberships.some(list => !Array.isArray(list))) continue;
        const members = memberships[0];
        const group = row.groupName || batch?.groupName || conv?.groupName || root.groupName ||
            ((batch || row.isGroup || conv?.isGroup || root.isGroup || members?.length > 2 || [row, batch, conv, root].some(x => x?.type === 'group'))
                ? batch?.name || conv?.name || id || true : '');
        const targets = [...new Set([row, batch, root, conv].flatMap(x => x ?
            ['to', 'receiver'].filter(k => Object.hasOwn(x, k)).map(k => x[k]) : []))];
        if ((conv && excluded(conv)) || negative.test(conv?.name) || (table && id && !conv)) continue;
        if (!explicit && !targets.length && !members && !group && !/^(phone|sms|wechat|chat)$/i.test(row.type ?? root.type)) continue;
        emit({ sender: row.sender, text: row.content ?? row.text ?? row.message, time: row.time,
            targets, members, memberships, group, conversationId: id });
    }
}

function addressed(header, text, time) {
    const [sender, ...targets] = header.split(/\s*(?:->|→|=>)\s*/);
    return { sender: sender.replace(/\*\*/g, ''), targets, text, time };
}

function xml(block, emit) {
    const body = block.replace(/<\/?(?:SMS|ECHPHONE)\b[^>]*>/gi, '').replace(/<br\s*\/?>/gi, '\n');
    const field = name => body.match(new RegExp('<ECH' + name + '>([^<]*)', 'i'))?.[1];
    if (field('FROM')) {
        const text = field('MESSAGE') ?? field('TEXT') ?? field('CONTENT') ??
            plain(body.replace(/<ECH(?:FROM|TO|TIME)>[^<]*(?:<\/ECH\w+>)?/gi, ''));
        emit({ sender: field('FROM'), targets: field('TO') == null ? [] : [field('TO')], time: field('TIME'), text });
        return;
    }
    const parts = body.split(/\b(?:Message|Content)\s*[:：]/i);
    if (parts.length !== 2) return;
    const fields = [...parts[0].matchAll(/\b(From|To|Receiver|Time)\s*[:：]\s*([\s\S]*?)(?=\b(?:From|To|Receiver|Time)\s*[:：]|$)/gi)];
    const get = k => fields.filter(m => k.test(m[1])).map(m => plain(m[2]));
    if (get(/^from$/i).length === 1) emit({ sender: get(/^from$/i)[0], targets: get(/^(to|receiver)$/i), time: get(/^time$/i)[0], text: plain(parts[1]) });
}

function htmlBlocks(raw, take, aliases) {
    const stack = [];
    for (const m of raw.matchAll(/<(\/?)(div|section|article|details|li)\b[^>]*>/gi)) {
        const tag = key(m[2]);
        if (!m[1]) {
            stack.push({ tag, open: m[0], start: m.index });
            continue;
        }
        const node = stack.pop();
        if (node?.tag !== tag) continue;
        const parents = [...stack, node];
        const phone = parents.findIndex(x => /(?:class=["'][^"']*\b(?:phone|wechat|sms|chat)\b|data-phone\b)/i.test(x.open));
        if (phone < 0) continue;
        const end = m.index + m[0].length;
        const body = raw.slice(node.start, end);
        const value = (src, names) => plain(src.match(new RegExp('<(\\w+)[^>]*class=["\'][^"\']*\\b(?:' + names + ')\\b[^"\']*["\'][^>]*>([\\s\\S]*?)<\\/\\1>', 'i'))?.[2] ?? '');
        const sender = value(body, 'sender|from');
        const text = value(body, 'bubble|content|message|text');
        if (!sender || !text) continue;
        const title = value(body, 'title|header') || plain(body.match(/<summary>(.*?)<\/summary>/i)?.[1] ?? '');
        const people = title.split(/\s*(?:↔|⇄|<->)\s*/);
        take(node.start, end, 'L3', emit => {
            if (negative.test(title) || (people.length > 1 && !people.some(p => aliases.has(key(p))))) return;
            const context = stack.slice(phone).map(x => x.open).join('') + body;
            const targets = [...context.matchAll(/data-(?:to|receiver)=["']([^"']*)["']/gi)].map(x => x[1]);
            const receiver = value(body, 'receiver|to');
            if (receiver) targets.push(receiver);
            if (/<[^>]*\b(?:right|outgoing|sent)\b/i.test(context) && !aliases.has(key(sender))) return;
            emit({ sender, targets, text, time: value(body, 'time') });
        });
    }
}

/** Pure floor parser. Multiple rows in one JSON envelope share its raw range. */
export function parseMessages({ mes, is_user = false, is_system = false, name: floorName }, { name1, userPersonaName, customFormats } = {}) {
    if (is_system || typeof mes !== 'string') return [];
    const normalized=/[&\u200b-\u200f\u2060\ufeff]|<(?:think|thought|reasoning|cot|os|summary|小总结|小剧场|comment|吐槽|options|UpdateVariable|Status_block|ztl|peek_phone)/i.test(mes)
        ? preprocess(mes) : {text:mes};
    mes=normalized.text;
    const aliases = new Set([name1, userPersonaName, '你', '我', 'user', '{{user}}'].map(key).filter(Boolean));
    const blocked = exclusions(mes, aliases);
    const claimed = [];
    const messages = [];
    function take(start, end, source, extract) {
        if (claimed.some(([a, b]) => a < end && start < b)) return;
        claimed.push([start, end]);
        const prefix = mes.slice(mes.lastIndexOf('\n', start - 1) + 1, start);
        if (blocked.some(([a, b]) => a <= start && start < b) || negative.test(prefix)) return;
        extract(data => {
            const item = { ...data, sender: clean(data.sender), text: clean(data.text), time: clean(data.time),
                targets: data.targets ?? [], source, rawStart: normalized.offsets?.[start] ?? start, rawEnd: normalized.offsets?.[end] ?? end };
            const direction = route(item, aliases, is_user);
            if (direction) messages.push({ ...item, direction, unread: direction !== 'outgoing' });
        });
    }
    for (const m of mes.matchAll(/<(shrimp_social|SMS|ECHPHONE)\b[^>]*>(?:(?!<\/?\1\b)[\s\S])*?<\/\1\s*>/gi)) {
        take(m.index, m.index + m[0].length, 'L1', emit => {
            if (key(m[1]) === 'shrimp_social') jsonItems(m[0].replace(/^<[^>]+>|<\/[^>]+>$/g, ''), true, emit);
            else xml(m[0], emit);
        });
    }
    for (const m of mes.matchAll(/<(msg|wechat|message|phone)\s+([^<>]+)>((?:[^<]|<br\s*\/?>)*)<\/\1\s*>/gi)) {
        take(m.index, m.index + m[0].length, 'L1', emit => {
            const attrs = new Map();
            const rest = m[2].replace(/(?:^|\s+)(from|sender|to|receiver|time|group)\s*=\s*(["'])(.*?)\2/gi,
                (token, name, quote, value) => {
                    if (attrs.has(key(name)) || !clean(value)) return token;
                    attrs.set(key(name), clean(value));
                    return '';
                });
            if (rest.trim() || attrs.has('from') === attrs.has('sender')) return;
            emit({ sender: attrs.get('from') ?? attrs.get('sender'), text: plain(m[3]),
                targets: ['to', 'receiver'].filter(k => attrs.has(k)).map(k => attrs.get(k)),
                group: attrs.get('group'), time: attrs.get('time') });
        });
    }
    // An unclosed envelope may consume protocol lines only, never the next narrative line.
    for (const m of mes.matchAll(/<(SMS|ECHPHONE)>[^\r\n<]*(?:<(?!!|\/?(?:SMS|ECHPHONE)\b)[^>\n]+>[^\r\n<]*)*(?:\r?\n[ \t]*(?:From:|To:|Receiver:|Time:|Message:|Content:|<ECH\w+>)[^\r\n]*)*/gi)) {
        take(m.index, m.index + m[0].length, 'L1', emit => xml(m[0], emit));
    }
    for (const m of mes.matchAll(/\x60{3}(json|phone)?[ \t]*\r?\n([\s\S]*?)\x60{3}/gi)) {
        take(m.index, m.index + m[0].length, 'L1', emit => jsonItems(m[2], m[1] === 'phone', emit));
    }
    if (/^\s*(?:\{\s*"|\[\s*\{)/.test(mes)) {
        take(0, mes.length, 'L1', emit => jsonItems(mes, false, emit));
    }
    for (const m of mes.matchAll(/\[(?:微信|短信|SMS|QQ|私聊|群聊)\|([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\][ \t]*(?:\r?\n[ \t]*)?([^\r\n]*?)(?=\[(?:微信|短信|SMS|QQ|私聊|群聊)\||<(?:SMS|ECHPHONE|shrimp_social|msg|wechat|message|phone|div|details|section)\b|\r?$)/gim)) {
        const block = m[0].trimEnd();
        take(m.index, m.index + block.length, 'L2', emit => {
            if (block.startsWith('[群聊|')) emit({ group: m[1], sender: m[2], text: m[3] });
            else emit(addressed(m[1], m[3], m[2]));
        });
    }
    htmlBlocks(mes, take, aliases);
    for (const m of mes.matchAll(/^>[ \t]*(?:📱\s*|\[(?:微信|短信|SMS|QQ)\]\s*)([^:：\r\n]+)[:：][ \t]*([^\r\n]+)/gim)) {
        take(m.index, m.index + m[0].length, 'L4', emit => emit(addressed(m[1], m[2])));
    }
    if (customFormats) {
        try {
            const { messages: customRows } = parseWithCustomFormats(mes, customFormats);
            for (const row of customRows) {
                take(row.rawStart, row.rawEnd, 'custom', emit => {
                    emit({
                        sender: row.sender || (!is_user ? floorName : ''),
                        targets: row.targets,
                        text: row.text,
                        time: row.time,
                    });
                });
            }
        } catch { /* Ignore invalid custom format pack at scan time. */ }
    }
    return messages.sort((a, b) => a.rawStart - b.rawStart).map((m, occIndex) => ({ ...m, occIndex }));
}

// Keep an offset map so decoded protocol boundaries still refer to the original floor.
function preprocess(raw) {
    const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',lbrack:'[',rbrack:']',vert:'|',colon:':'};
    let text='';
    const offsets=[];
    for (const match of raw.matchAll(/&(?:#x[\da-f]+|#\d+|[a-z]+);|[\s\S]/gi)) {
        const token=match[0], name=token.slice(1,-1);
        const n=name.startsWith('#') ? Number(name.slice(1).replace(/^x/i,'0x')) : NaN;
        const value=n>0 && n<=0x10ffff && !(n>=0xd800 && n<=0xdfff)
            ? String.fromCodePoint(n) : (Object.hasOwn(entities,name) ? entities[name] : token);
        if (/^[\u200b-\u200f\u2060\ufeff]$/.test(value)) continue;
        text+=value;
        for(let i=0;i<value.length;i++) offsets.push(match.index);
    }
    offsets.push(raw.length);
    const stack=[];
    let masked='',last=0,detailsDepth=0;
    for(const m of text.matchAll(/<(\/?)(details|think_nya|think(?:ing)?|thought|reasoning|cot|os|summary|小总结|小剧场|comment|吐槽|options|updatevariable|status_block|ztl|peek_phone)(?=[\s/>])[^>]*>/gi)){
        const tag=m[2].toLowerCase();
        if(tag==='details'){
            if(!stack.length){
                if(!m[1]) detailsDepth++;
                else if(detailsDepth>0) detailsDepth--;
            }
            continue;
        }
        if(tag==='summary' && detailsDepth>0 && stack.at(-1)!=='summary') continue;
        if(!m[1]){
            if(!stack.length) masked+=text.slice(last,m.index);
            stack.push(tag);
        } else if(stack.at(-1)===tag){
            stack.pop();
            if(!stack.length){
                last=m.index+m[0].length;
                masked+=' '.repeat(last-masked.length);
            }
        }
    }
    return {text:stack.length ? masked.padEnd(text.length) : masked+text.slice(last),offsets};
}

export function richMessage(text,group=false) {
    if(typeof text!=='string' || /[\r\n<>]/.test(text)) return;
    if (/^(?:\[撤回\]|.{1,32}撤回了一条消息|\[拍一拍\](?: ?.{1,40})?|.{1,32}拍了拍.{1,32}|\[系统\] ?.+)$/.test(text))
        return {kind:'system'};
    const money=text.match(/^\[(转账|红包)\]\s*[¥￥]?(\d{1,9}(?:\.\d{1,2})?)(?:元)?(?:\s+(.+))?$/);
    if(money && Number(money[2])>0 || /^\[红包\]\s*[\p{L}][^\d]*$/u.test(text)) return {kind:'money'};
    const voice=text.match(/^\[语音\]\s*([1-9]\d{0,2})(?:秒|s|″|")\s*[:：]?\s*(\S.*)$/);
    if(voice) return {kind:'voice',seconds:voice[1],body:voice[2]};
    const picture=text.match(/^\[(图片|照片|表情包)\]\s*(\S.*)$/);
    if(picture) return {kind:'picture',body:picture[2]};
    const quote=text.match(/^\[引用[：:]([^\]]+)\]\s*(\S.*)$/);
    if(quote && quote[1].trim()) return {kind:'quote',quote:quote[1],body:quote[2]};
    if(group && /(?:^|\s)@[\p{L}\d_]+/u.test(text)) return {kind:'mention'};
}
