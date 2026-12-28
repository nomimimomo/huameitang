// Only the scan cache is disposable. The mailbox and migration backup never expire.
const schemaVersion = 1;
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

export function nativeStore(name) {
    let opening;
    function open() {
        return opening ??= new Promise((resolve,reject)=>{
            const req = indexedDB.open(name,1);
            req.onupgradeneeded = ()=> {
                for (const key of ['mail','backup','cache']) req.result.createObjectStore(key);
            };
            req.onerror = ()=>reject(req.error);
            req.onblocked = ()=>reject(Error('数据库被占用'));
            req.onsuccess = ()=>{
                const db = req.result;
                db.onversionchange = ()=>{ db.close(); opening = null; };
                resolve(db);
            };
        }).catch(e=>{ opening=null; throw e; });
    }
    async function run(table,key,update) {
        const db = await open();
        return new Promise((resolve,reject)=>{
            const tx=db.transaction(table,update?'readwrite':'readonly');
            const store=tx.objectStore(table), req=store.get(key);
            let result;
            tx.oncomplete=()=>resolve(result);
            tx.onabort=()=>reject(tx.error ?? Error('写入中止'));
            req.onsuccess=()=>{
                try {
                    result=req.result;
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
    return run;
}

export function createMailbox({scope,legacy,warn,db=nativeStore('hmt:'+scope),mirror,delay=2500}) {
    const pending=new Map(), locked=new Set(), queues=new Map();
    const key=id=>'hmt:mail:'+scope+':'+id;
    const local=()=>mirror ?? globalThis.localStorage;
    const report=e=>warn?.('手机存储异常，已保留可用副本。请勿清理站点数据。'+e.name);
    async function persist(id,value,backup) {
        if (locked.has(id)) return;
        if (backup) await db('backup',id,old=>old ?? structuredClone(backup));
        const written=await db('mail',id,old=>{
            const merged=mergeMail(check(old),value);
            merged.read=value.read;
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
            value=mergeMail(old,saved,copy,pending.get(id)?.value);
            value.read=(pending.get(id)?.value ?? copy ?? saved ?? old ?? value).read;
            if (old || (!saved && copy)) {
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
                store.setItem(key(id),JSON.stringify({...merged,read:snapshot.read}));
            } catch(e) { warn?.('手机备份不可写，请保持页面开启。'+e.name); }
        }
        pending.set(id,{value:snapshot,rows,timer:setTimeout(()=>flush(id),delay)});
    }
    return {load,save,flush:()=>Promise.all([...pending.keys()].map(flush))};
}
