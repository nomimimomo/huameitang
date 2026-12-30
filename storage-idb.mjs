// Only the scan cache is disposable. The mailbox and migration backup never expire.
const schemaVersion = 1;
// Safari counts non-Latin-1 strings at 2 bytes/char against a 5 MiB storage cap.
const MIRROR_MAX_CHARS = 262144;
function check(v) {
    if (v && ((!Number.isInteger(v.schemaVersion ?? 1) || (v.schemaVersion ?? 1) !== 1)
        || !Array.isArray(v.local) || !Array.isArray(v.read))) throw Error('未知会话格式，已禁止覆盖');
    return v;
}
export function mergeMail(...values) {
    const local = new Map(), read = new Set();
    for (const v of values) if (v) {
        for (const row of v.local) {
            if (!row?.msgKey) throw Error('缺少消息标识');
            if (local.has(row.msgKey) && JSON.stringify(local.get(row.msgKey)) !== JSON.stringify(row))
                throw Error('消息冲突，已保留原存档');
            local.set(row.msgKey,row);
        }
        for (const key of v.read) read.add(key);
    }
    return {schemaVersion,local:[...local.values()],read:[...read]};
}

export function exportLetters(data) {
    const letters=[];
    for(const [scope,value] of data) {
        const read=new Set(value.read);
        for(const row of value.local) {
            if(row.chatId!==scope || !row.convId || !row.msgKey?.startsWith('local:') || !row.sender || !['incoming','outgoing'].includes(row.direction)) throw Error('会话标识异常');
            letters.push({id:row.msgKey,scope,from:row.sender,to:row.convId,text:row.text,
                subject:row.direction,updatedAt:value.times?.[row.msgKey] ?? row.updatedAt ?? 0,
                read:read.has(row.msgKey)});
        }
    }
    return letters;
}

export function applyLetters(data,letters,deletedIds) {
    const deleted=new Set(deletedIds);
    const index=new Map();
    for(const [scope,value] of data) {
        value.local=value.local.filter(row=>!deleted.has(row.msgKey));
        value.read=value.read.filter(id=>!deleted.has(id));
        // The transaction stores tombstones once per account, including unopened chats.
        for(const row of value.local) index.set(row.msgKey,{scope,row});
    }
    for(const {scope,id,from,to,text,subject,updatedAt,read} of letters) {
        if(deleted.has(id)) continue;
        if(!scope || !id.startsWith('local:') || !from || !to || !text ||
            !['incoming','outgoing'].includes(subject)) throw Error('未知信件格式');
        const existing=index.get(id);
        if(existing && existing.scope!==scope) throw Error('信件归属冲突');
        if(!data.has(scope)) data.set(scope,{schemaVersion,local:[],read:[]});
        const value=data.get(scope);
        const priorTime=value.times?.[id] ?? existing?.row.updatedAt ?? 0;
        if(existing && priorTime>updatedAt) continue;
        if(existing && priorTime===updatedAt && (existing.row.text!==text ||
            existing.row.sender!==from || existing.row.convId!==to || existing.row.direction!==subject))
            throw Error('同时间信件冲突');
        const row={chatId:scope,msgKey:id,sender:from,convId:to,conversationId:to,text,
            direction:subject,unread:subject==='incoming'};
        if(existing) Object.assign(existing.row,row);
        else value.local.push(row);
        (value.times??={})[id]=updatedAt;
        value.read=value.read.filter(k=>k!==id);
        if(read) value.read.push(id);
    }
}

export function nativeStore(name, { lifecycle } = {}) {
    let opening, currentDb = null;
    function open() {
        return opening ??= new Promise((resolve,reject)=>{
            const req = indexedDB.open(name,1);
            req.onupgradeneeded = ()=> {
                for (const key of ['mail','backup','cache']) req.result.createObjectStore(key);
            };
            req.onerror = ()=>{ lifecycle?.cancelBlocked?.(); reject(req.error); };
            req.onblocked = ()=>{
                if (lifecycle) lifecycle.handleBlocked(1);
                else reject(Error('数据库被占用'));
            };
            req.onsuccess = ()=>{
                currentDb = req.result;
                if (lifecycle) lifecycle.attachDb(currentDb);
                else currentDb.onversionchange = ()=>{ currentDb.close(); currentDb = null; opening = null; };
                resolve(currentDb);
            };
        }).catch(e=>{ currentDb = null; opening = null; throw e; });
    }
    async function run(table,key,update) {
        const db = await open();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(table==='mail'?['mail','backup']:table,update?'readwrite':'readonly');
            const meta=table==='mail'?tx.objectStore('backup').get(['server',1]):null;
            const store=tx.objectStore(table), req=store.get(key);
            let result;
            tx.oncomplete=()=>resolve(result);
            tx.onabort=()=>reject(tx.error ?? Error('写入中止'));
            req.onsuccess=()=>{
                try {
                    result=req.result;
                    const deletedIds=meta?.result?.deletedIds;
                    if(deletedIds?.length) {
                        result??={schemaVersion,local:[],read:[]};
                        Object.defineProperty(result,'deletedIds',{value:deletedIds});
                    }
                    if (update) {
                        result=update(result);
                        store.put(result,key);
                        if (table==='cache') {
                            const keys=store.getAllKeys();
                            keys.onsuccess=()=>{
                                const order=keys.result.filter(k=>k!=='@order' && k!==key);
                                const list=store.get('@order');
                                list.onsuccess=()=>{
                                    const recent=[...new Set([key,...(list.result??[]),...order])];
                                    for (const k of recent.slice(40)) store.delete(k);
                                    store.put(recent.slice(0,40),'@order');
                                };
                            };
                        }
                    }
                } catch(e) { tx.abort(); reject(e); }
            };
        });
    }
    // Read the entire account consistently. Restore rows and revision in one transaction.
    run.snapshot=async incoming=>{
        const db=await open();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(['mail','backup'],incoming?'readwrite':'readonly');
            const store=tx.objectStore('mail'), meta=tx.objectStore('backup');
            const keys=store.getAllKeys(), values=store.getAll(), sync=meta.get(['server',1]);
            let result;
            tx.onabort=()=>reject(tx.error ?? Error('恢复中止'));
            tx.oncomplete=()=>resolve(result);
            sync.onsuccess=()=>{
                try {
                    const data=new Map(keys.result.map((k,i)=>[k,check(values.result[i])]));
                    const prior=sync.result ?? {lastSyncedRevision:0,deletedIds:[]};
                    if(!incoming) {
                        result={...prior,letters:exportLetters(data)};
                        return;
                    }
                    if(incoming.revision<prior.lastSyncedRevision) throw Error('远端版本回退');
                    const deletedIds=[...new Set([...prior.deletedIds,...incoming.payload.deletedIds])];
                    applyLetters(data,incoming.payload.letters,deletedIds);
                    for(const [key,value] of data) store.put(value,key);
                    meta.put({lastSyncedRevision:incoming.revision,deletedIds},['server',1]);
                    result=data;
                } catch(e) { tx.abort(); reject(e); }
            };
        });
    };
    run.getDb = () => currentDb;
    run.clearDb = () => { currentDb = null; opening = null; };
    return run;
}

export function createMailbox({scope,legacy,warn,db=nativeStore('hmt:'+scope),mirror,delay=2500,onError}) {
    const pending=new Map(), locked=new Set(), queues=new Map();
    const key=id=>'hmt:mail:'+scope+':'+id;
    const local=()=>mirror ?? globalThis.localStorage;
    const report=e=>{ onError?.(e); warn?.('手机存储异常，已保留可用副本。请勿清理站点数据。'+e.name); };
    function writeMirror(store,id,payload) {
        const serialized=JSON.stringify(payload);
        if (serialized.length<=MIRROR_MAX_CHARS) {
            store.setItem(key(id),serialized);
            return;
        }
        const metaOnly=JSON.stringify({schemaVersion,local:[],read:Array.isArray(payload?.read)?payload.read:[]});
        if (metaOnly.length<=MIRROR_MAX_CHARS) store.setItem(key(id),metaOnly);
    }
    async function persist(id,value,backup) {
        if (locked.has(id)) return;
        if (backup) await db('backup',id,old=>old ?? structuredClone(backup));
        const written=await db('mail',id,old=>{
            const deleted=new Set(old?.deletedIds);
            const merged=mergeMail(check(old),{...value,local:value.local.filter(row=>!deleted.has(row.msgKey))});
            merged.local=merged.local.filter(row=>!deleted.has(row.msgKey));
            merged.times=old?.times ?? {};
            const priorRead=new Set(old?.read), read=new Set(value.read);
            for(const row of merged.local) if(priorRead.has(row.msgKey)!==read.has(row.msgKey))
                merged.times[row.msgKey]=Date.now();
            merged.read=value.read.filter(k=>!deleted.has(k));
            return merged;
        });
        const readback=check(await db('mail',id));
        if (JSON.stringify(readback)!==JSON.stringify(written)) throw Error('读回不一致');
        return written;
    }
    async function load(id) {
        const oldKey='hmt:sync:v1:'+id;
        let raw,old,copy,saved,cache;
        try {
            raw=legacy?.getItem(oldKey);
            if(raw) old=structuredClone(check(JSON.parse(raw)));
        } catch(e) { locked.add(id); report(e); }
        try { copy=check(JSON.parse(local().getItem(key(id)) ?? 'null')); }
        catch(e) { if(e.name!=='SecurityError') locked.add(id); report(e); }
        try {
            await queues.get(id);
            saved=await db('mail',id);
            check(saved);
        } catch(e) {
            if(saved || e.name==='VersionError') locked.add(id);
            report(e);
        }
        let value;
        try {
            const deleted=new Set(saved?.deletedIds);
            const existing=new Set(Object.keys(saved?.times??{}));
            const fresh=v=>v && {...v,local:v.local.filter(row=>!deleted.has(row.msgKey) && !existing.has(row.msgKey))};
            value=mergeMail(fresh(old),saved,fresh(copy),fresh(pending.get(id)?.value));
            value.read=(pending.get(id)?.value ?? copy ?? saved ?? old ?? value).read;
            if (old || ((!saved || !saved.local.length) && copy)) {
                const written=await persist(id,value,old);
                if (written && old) {
                    local().setItem(key(id),JSON.stringify(written));
                    if (legacy.getItem(oldKey)===raw) legacy.removeItem?.(oldKey);
                }
            }
            cache=await db('cache',id);
            if (cache && cache.schemaVersion!==1) { locked.add(id); cache=null; }
        } catch(e) { report(e); }
        const data=value ?? copy ?? old ?? saved;
        return {local:Array.isArray(data?.local)?data.local:[],read:Array.isArray(data?.read)?data.read:[],
            cache:Array.isArray(cache?.rows)?cache.rows:[]};
    }
    function flush(id) {
        const job=pending.get(id);
        if (!job) return queues.get(id);
        clearTimeout(job.timer);
        const work=Promise.resolve(queues.get(id)).then(async()=>{
            if (locked.has(id)) return;
            try {
                await persist(id,job.value);
                if (pending.get(id)===job) pending.delete(id);
                await db('cache',id,old=>{
                    if(old && old.schemaVersion!==1) throw Error('缓存版本过高');
                    return {schemaVersion,rows:job.rows};
                });
            } catch(e) { report(e); }
        }).finally(()=>{ if(queues.get(id)===work) queues.delete(id); });
        queues.set(id,work);
        return work;
    }
    function save(id,value,rows,mailChanged=true) {
        if (locked.has(id)) { warn?.('未知版本，手机消息仅保留在内存中'); return; }
        clearTimeout(pending.get(id)?.timer);
        const snapshot=structuredClone({...value,schemaVersion});
        if (mailChanged) {
            try {
                const store=local(), prior=check(JSON.parse(store.getItem(key(id)) ?? 'null'));
                const merged=mergeMail(prior,snapshot);
                writeMirror(store,id,{...merged,read:snapshot.read});
            } catch(e) { onError?.(e); warn?.('手机备份不可写，请保持页面开启。'+e.name); }
        }
        pending.set(id,{value:snapshot,rows,timer:setTimeout(()=>flush(id),delay)});
    }
    const flushAll=()=>Promise.all([...pending.keys()].map(flush));
    async function snapshot(incoming) {
        await flushAll();
        if(pending.size || locked.size) throw Error('本地写入未完成');
        const data=await db.snapshot(incoming);
        if(!incoming) return data;
        for(const [id,value] of data) {
            try { writeMirror(local(),id,value); } catch(e) { report(e); }
        }
    }
    return {load,save,flush:flushAll,snapshot};
}
