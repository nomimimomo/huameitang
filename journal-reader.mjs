async function hash(text) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export async function readJournal({ chatMetadata, chat }) {
    const db = chatMetadata?.storyJournal;
    if (!db?.activeBranchId || !db.bookId || !Array.isArray(db.records) ||
        !globalThis.crypto?.subtle) return [];
    const blocked = new Set(db.settings?.excludedSourceIds ?? []);
    const byId = new Map();
    for (const m of chat) {
        const id = m.extra?.storyJournalId;
        if (!id) continue;
        if (byId.has(id) || m.is_system || typeof m.mes !== 'string') blocked.add(id);
        byId.set(id, m);
    }
    const cache = new Map();
    const output = [];
    for (const r of db.records) {
        if (!r || r.branchId !== db.activeBranchId || r.bookId !== db.bookId ||
            r.retired || r.imported || r.displayOnly || r.valid === false ||
            r.branchUnverified || r.pendingEvidence ||
            (r.sourceState != null && r.sourceState !== 'complete') ||
            typeof r.text !== 'string' || !r.text.trim()) continue;
        const ids = r.sourceIds ?? [r.sourceId];
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
            ids.some(id => blocked.has(id) || !byId.has(id))) continue;
        const hashes = await Promise.all(ids.map(id => {
            if (!cache.has(id)) cache.set(id, hash(byId.get(id).mes));
            return cache.get(id);
        }));
        if (hashes.join('+') === (r.contentVersion ?? r.hash)) output.push(r.text);
    }
    return output;
}