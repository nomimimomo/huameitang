export const BACKUP_APP = 'huameitang';
export const BACKUP_SCHEMA_VERSION = 1;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
export const MAX_NESTING_DEPTH = 16;
export const REVOKE_DELAY_MS = 60_000;
export const IMPORT_BATCH_SIZE = 100;

const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const record = v => v !== null && typeof v === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(v));
const scalar = v => v === null || typeof v === 'boolean' || Number.isFinite(v) ||
    (typeof v === 'string' && !/^\s*data\s*:/i.test(v));
const validKey = v => Number.isSafeInteger(v) ||
    (typeof v === 'string' && v.trim() && !forbidden.has(v));
const time = v => Number.isFinite(v) && v >= 0;

function check(ok, message) {
    if (!ok) throw new TypeError(message);
}

// Only read own data properties. Never retain a source object or invoke its toJSON.
function project(source, names) {
    const result = {};
    for (const name of names.split(' ')) {
        const value = Object.getOwnPropertyDescriptor(source, name)?.value;
        if (scalar(value)) result[name] = value;
    }
    return result;
}

const columns = {
    settings: 'key value theme language locale enabled volume bgNotify interval mailEnabled fontSize darkMode',
    mailboxes: 'scope from to subject title body content text read chatId convId conversationId sender recipient direction unread timestamp',
    podcasts: 'title name url mode isSignedExpiring ephemeral position duration rate',
    bgmMeta: 'title name url kind playlistId mimeType size duration isSignedExpiring ephemeral',
    playlists: 'name title',
    customFormats: 'name title enabled schemaVersion maxInputChars maxMatchesPerMessage',
};

function ruleCopy(rule) {
    check(record(rule), 'Invalid format rule');
    const copy = project(rule, 'mode tagName linePrefix fieldSeparator openDelimiter closeDelimiter kvSeparator');
    if (record(rule.fields)) {
        copy.fields = {};
        for (const name of ['body', 'sender', 'recipient', 'timestamp']) {
            const spec = rule.fields[name];
            if (spec === 'innerText') copy.fields[name] = spec;
            else if (record(spec)) copy.fields[name] = project(spec, 'source name index key value');
        }
    }
    return copy;
}

function cleanRow(table, source) {
    check(record(source), 'Invalid row in ' + table);
    const row = project(source, 'id msgKey updatedAt createdAt ' + columns[table]);
    if (Object.hasOwn(source, 'updatedAt')) check(time(row.updatedAt), 'Invalid updatedAt');
    if (table === 'playlists') {
        for (const key of ['trackIds', 'ids', 'tracks', 'items']) {
            if (Array.isArray(source[key])) row[key] = source[key].filter(v => scalar(v) && validKey(v));
        }
    }
    if (table === 'podcasts' && record(source.bookmark)) {
        row.bookmark = project(source.bookmark, 'position duration updatedAt');
    }
    if (table === 'customFormats' && Array.isArray(source.rules)) row.rules = source.rules.map(ruleCopy);
    if (typeof row.url === 'string' && /^(blob|javascript):/i.test(row.url.trim())) delete row.url;
    return row;
}

function sanitizeExportData(data = {}) {
    check(record(data), 'Invalid backup data');
    const result = {};
    for (const table of Object.keys(columns)) {
        if (!Object.hasOwn(data, table)) continue;
        const rows = data[table];
        if (table === 'settings' && record(rows)) result[table] = cleanRow(table, rows);
        else {
            check(Array.isArray(rows), 'Expected rows in ' + table);
            result[table] = rows.map(row => cleanRow(table, row));
        }
    }
    return result;
}

export function buildBackupEnvelope({ data, exportedAt = Date.now(), version = '1.3' } = {}) {
    check(time(exportedAt) && typeof version === 'string', 'Invalid backup metadata');
    return { app: BACKUP_APP, schemaVersion: BACKUP_SCHEMA_VERSION, version, exportedAt,
        excludes: ['localAudioBlobs'], data: sanitizeExportData(data) };
}

export function parseAndValidateBackup(input) {
    const string = typeof input === 'string';
    check(string || input instanceof ArrayBuffer || input instanceof Uint8Array, 'Invalid backup input');
    if (string ? input.length > MAX_IMPORT_BYTES || new TextEncoder().encode(input).length > MAX_IMPORT_BYTES
        : input.byteLength > MAX_IMPORT_BYTES) throw new RangeError('Backup exceeds 20 MiB');
    const text = string ? input : new TextDecoder('utf-8', { fatal: true }).decode(input);
    // Check all containers, including discarded fields, before recursive reviver traversal.
    let depth = 0, quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted && ch === '\\') i++;
        else if (ch === '"') quoted = !quoted;
        else if (!quoted && (ch === '[' || ch === '{')) {
            if (++depth > MAX_NESTING_DEPTH) throw new RangeError('Backup nesting depth exceeds 16');
        } else if (!quoted && (ch === ']' || ch === '}')) depth--;
    }
    const value = JSON.parse(text, (key, v) => forbidden.has(key) ? undefined : v);
    check(record(value) && value.app === BACKUP_APP, 'Invalid backup app');
    check(value.schemaVersion === BACKUP_SCHEMA_VERSION, 'Unsupported schemaVersion');
    check(record(value.data), 'Invalid backup data');
    return buildBackupEnvelope(value);
}

export function createTwoStepExporter({
    collectData, win = globalThis, doc = win.document, nav = win.navigator, urlApi = win.URL,
    FileCtor = win.File, BlobCtor = win.Blob, setTimeoutFn = win.setTimeout,
    clearTimeoutFn = win.clearTimeout, revokeDelayMs = REVOKE_DELAY_MS,
} = {}) {
    const active = new Map();
    let current, generation = 0;
    function release(url) {
        if (!active.delete(url)) return;
        if (current?.url === url) current = undefined;
        urlApi.revokeObjectURL(url);
    }
    function schedule(url) {
        const timer = active.get(url);
        if (timer !== undefined) clearTimeoutFn(timer);
        active.set(url, setTimeoutFn(() => release(url), revokeDelayMs));
    }
    function canShare(file) {
        try {
            return !!file && typeof nav?.share === 'function' && !!nav.canShare?.({ files: [file] });
        } catch { return false; }
    }
    async function prepare() {
        const token = ++generation;
        const data = await collectData();
        if (generation !== token) throw new Error('Preparation cancelled');
        const envelope = buildBackupEnvelope({ data });
        const fileName = 'huameitang-' + envelope.exportedAt + '.json';
        const blob = new BlobCtor([JSON.stringify(envelope)], { type: 'application/json' });
        const file = FileCtor ? new FileCtor([blob], fileName, { type: blob.type }) : null;
        const url = urlApi.createObjectURL(blob);
        if (current) schedule(current.url);
        current = { url, file, fileName };
        active.set(url, undefined);
        return { fileName, byteLength: blob.size, canShareFiles: canShare(file), ready: true };
    }
    function triggerDownload() {
        check(current, 'Call prepare() first');
        const { url, fileName } = current;
        const link = doc.createElement('a');
        link.download = fileName;
        link.href = url;
        doc.body?.appendChild(link);
        try { link.click(); }
        finally {
            link.remove?.();
            if (active.has(url)) schedule(url);
        }
    }
    async function triggerShare() {
        check(current, 'Call prepare() first');
        const { file, fileName } = current;
        if (!canShare(file)) return { ok: false, reason: 'unsupported' };
        try {
            // Invoke share before the first await to preserve transient activation.
            await nav.share({ files: [file], title: fileName });
            return { ok: true, reason: null };
        } catch (error) { return { ok: false, reason: error?.name || 'failed' }; }
    }
    function dispose() {
        generation++;
        for (const [url, timer] of active) {
            if (timer !== undefined) clearTimeoutFn(timer);
            release(url);
        }
    }
    return { prepare, triggerDownload, triggerShare, dispose };
}

// A singleton settings object uses one implicit key. Table arrays require explicit keys.
function indexRows(table, rows) {
    const singleton = !Array.isArray(rows);
    const index = new Map();
    for (const row of singleton ? [rows] : rows) {
        const key = singleton ? 'settings' : row.id ?? row.msgKey;
        check(validKey(key), 'Missing or unsafe primary key in ' + table);
        const prior = index.get(key);
        if (!prior || (row.updatedAt ?? 0) > (prior.updatedAt ?? 0)) index.set(key, row);
    }
    return index;
}

function plan(incoming, existing, mode) {
    check(mode === 'merge' || mode === 'overwrite', 'Invalid import mode');
    const data = sanitizeExportData(incoming?.data ?? incoming);
    const local = sanitizeExportData(existing?.data ?? existing);
    const summary = {}, writes = {};
    for (const [table, rows] of Object.entries(data)) {
        const prior = indexRows(table, local[table] ?? []);
        const total = Array.isArray(rows) ? rows.length : 1;
        const stats = { added: 0, updated: 0, skipped: total, total };
        if (mode === 'overwrite') stats.replaced = 0;
        const changes = [];
        for (const [key, row] of indexRows(table, rows)) {
            const old = prior.get(key);
            if (!old) stats.added++;
            else if (mode === 'overwrite') stats.replaced++;
            else if ((row.updatedAt ?? 0) > (old.updatedAt ?? 0)) stats.updated++;
            else continue;
            changes.push(row);
            stats.skipped--;
        }
        summary[table] = stats;
        writes[table] = changes;
    }
    return { summary, writes };
}

export function planBackupImport({ incoming, existing, mode = 'merge' } = {}) {
    return plan(incoming, existing, mode).summary;
}

// Each callback owns its transaction. Overwrite replaces matching keys, never clears a table.
export async function applyBackupImport({ incoming, existing, mode = 'merge', writeBatch,
    batchSize = IMPORT_BATCH_SIZE, yieldFn = () => new Promise(r => setTimeout(r, 0)) } = {}) {
    check(Number.isSafeInteger(batchSize) && batchSize > 0, 'Invalid batchSize');
    check(typeof writeBatch === 'function' && typeof yieldFn === 'function', 'Invalid import callback');
    const { summary, writes } = plan(incoming, existing, mode);
    let batchesWritten = 0;
    for (const [table, rows] of Object.entries(writes)) {
        for (let i = 0; i < rows.length; i += batchSize) {
            if (batchesWritten) await yieldFn();
            await writeBatch(table, rows.slice(i, i + batchSize), mode);
            batchesWritten++;
        }
    }
    return { summary, batchesWritten };
}
