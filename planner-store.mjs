import {getActiveGroupAvatars} from './group-context.mjs';

export const editorKey = 'editor';
export function storyScope(c, persona) {
    const group = c?.groupId != null;
    const chat = group ? c.chatId : c.getCurrentChatId?.() ?? c.chatId;
    const avatars = group ? getActiveGroupAvatars(c) : [c.characters?.[c.characterId]?.avatar];
    const valid = x => typeof x === 'string' && x.trim() && x !== 'none';
    if (!valid(persona) || !(valid(chat) || Number.isSafeInteger(chat)) || !avatars.length ||
        !avatars.every(valid) || new Set(avatars).size !== avatars.length) return null;
    return { key:JSON.stringify([group?'group':'dm', group?c.groupId:avatars[0], chat, persona]), avatars };
}

const pad = n => String(n).padStart(2,'0');
export function localMinute(d = new Date()) {
    return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
}
export function monthCells(day, delta=0) {
    const d = new Date(day.slice(0,7)+'-01T00:00Z');
    d.setUTCMonth(d.getUTCMonth()+delta);
    const month=d.getUTCMonth(), cells=Array(d.getUTCDay()).fill('');
    while(d.getUTCMonth()===month){
        cells.push(d.toISOString().slice(0,10));
        d.setUTCDate(d.getUTCDate()+1);
    }
    return cells;
}
export function visible(row, scope) {
    if(!scope) return row.owner==='editor';
    return !row.todo && (row.owner==='user' || (row.owner==='char' && scope.avatars.includes(row.avatar)));
}
export function onDay(row, day) {
    return !!day && !!row.start && row.start.slice(0,10)<=day && (row.end||row.start).slice(0,10)>=day;
}
export function due(row, now) {
    return !!(now && row.start && row.remind && !row.done && !row.notified && row.start<=now);
}
export function upcoming(rows, now) {
    return rows.filter(r=>!r.done && r.start && (r.end||r.start)>=(r.start.length===10?now.slice(0,10):now))
        .sort((a,b)=>a.start.localeCompare(b.start))[0];
}

// One revision per timeline. All writes compare and replace inside the same transaction.
export async function plannerName(fallback){
    try {
        const users=await import('/scripts/user.js');
        if(users.accountsEnabled && !users.currentUser?.handle) return null;
        if(users.getCurrentUserHandle) return 'hmt:planner:account:'+users.getCurrentUserHandle();
    } catch { /* Older hosts may only expose the mailbox scope. */ }
    return fallback?'hmt:planner:mail:'+fallback:null;
}

export function openPlanner(name, { idb = globalThis.indexedDB } = {}) {
    let currentDb = null, opening = null, epoch = 0, closed = false;
    function reset(db) {
        if (!db || currentDb === db) {
            currentDb = null;
            opening = null;
        }
    }
    function close() {
        closed = true;
        epoch++;
        const db = currentDb;
        currentDb = null;
        opening = null;
        try { db?.close?.(); } catch {}
        return Promise.resolve();
    }
    function openDb() {
        if (currentDb) return Promise.resolve(currentDb);
        if (opening) return opening;
        closed = false;
        const token = epoch;
        const promise = Promise.resolve(name).then(dbName => new Promise((resolve, reject) => {
            if (!dbName) return reject(Error('NO_ACCOUNT'));
            if (!idb?.open) return reject(Error('NO_IDB'));
            const req = idb.open(dbName, 1);
            req.onupgradeneeded = () => req.result.createObjectStore('timelines');
            req.onblocked = () => reject(Error('BLOCKED'));
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
                const db = req.result;
                if (closed || token !== epoch) {
                    try { db.close?.(); } catch {}
                    return reject(Error('CLOSED'));
                }
                currentDb = db;
                // Reconnect after WebKit background eviction (Bug 273827) or peer versionchange.
                const onDisconnect = () => reset(db);
                const onVersionChange = () => {
                    try { db.close?.(); } catch {}
                    reset(db);
                };
                db.onclose = onDisconnect;
                db.addEventListener?.('close', onDisconnect);
                db.onversionchange = onVersionChange;
                db.addEventListener?.('versionchange', onVersionChange);
                resolve(db);
            };
        })).catch(err => {
            if (token === epoch) {
                currentDb = null;
                opening = null;
            }
            throw err;
        });
        opening = promise;
        return promise;
    }
    async function runOnce(key, revision, update) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            let tx;
            try {
                tx = db.transaction('timelines', update ? 'readwrite' : 'readonly');
            } catch (err) {
                if (err?.name === 'InvalidStateError' && currentDb === db) reset(db);
                return reject(err);
            }
            const store = tx.objectStore('timelines'), read = store.get(key);
            let value;
            read.onsuccess = () => {
                value = read.result ?? { revision: 0, rows: [], now: '' };
                if (!update) return;
                if (value.revision !== revision) { tx.abort(); return; }
                update(value);
                value.revision++;
                store.put(value, key);
            };
            tx.onabort = () => reject(tx.error ?? Error('STALE'));
            tx.oncomplete = () => resolve(value);
        });
    }
    async function access(key, revision, update) {
        try {
            return await runOnce(key, revision, update);
        } catch (err) {
            if (err?.name === 'InvalidStateError' && !closed) {
                reset();
                return runOnce(key, revision, update);
            }
            throw err;
        }
    }
    return { access, close };
}
