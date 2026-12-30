// Keep the cursor moving forward. Fixed prefixes precede arbitrary-length
// runs. IP groups are unrolled so even malformed candidates have bounded cost.
function createScanner() {
    return /(?:cookie|authorization|token)["']?[ \t]*[:=][ \t]*|(?:https?|wss?|file):\/\/[^\s"'<>]+|(?:sk-|AIza|ghp_|Bearer[ \t]+)[^\s"',;<>]+|(?:[a-z]:[\\/]{1,2}Users[\\/]{1,2}|\/Users\/|\/home\/)[^\\/\r\n"'<>]+|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|(?=[a-f0-9:]{0,39}::|[a-f0-9:]{0,39}:\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[a-f0-9]{1,4}:[a-f0-9]{1,4}:[a-f0-9]{1,4}:[a-f0-9]{1,4}:[a-f0-9]{1,4}:[a-f0-9]{1,4}:[a-f0-9]{1,4}:)[a-f0-9]{0,4}:[a-f0-9]{0,4}:[a-f0-9:.]{0,45}/gi
}

export function redactDiagnosticText(raw) {
    if (typeof raw !== 'string') return ''
    // A private cursor per call also permits reentrant use.
    const scanner = createScanner()
    const parts = []
    let start = 0
    for (let match; (match = scanner.exec(raw));) {
        const value = match[0]
        let kind = 'IP'
        if (/^(cookie|authorization|token)/i.test(value)) {
            kind = 'SECRET'
            let end = scanner.lastIndex
            const quote = raw[end]
            if (quote === '"' || quote === "'") {
                end++
                while (end < raw.length && raw[end] !== quote) {
                    if (raw[end] === '\\') end++
                    end++
                }
                end = Math.min(end + 1, raw.length)
            } else {
                while (end < raw.length && !/[\r\n]/.test(raw[end])) end++
            }
            scanner.lastIndex = end
        } else if (/^(?:https?|wss?|file):/i.test(value)) kind = 'URL'
        else if (/^(sk-|AIza|ghp_|Bearer)/i.test(value)) kind = 'KEY'
        else if (/^(\/|[a-z]:[\\/])/i.test(value)) kind = 'PATH'
        parts.push(raw.slice(start, match.index), '[REDACTED_' + kind + ']')
        start = scanner.lastIndex
    }
    parts.push(raw.slice(start))
    return parts.join('')
}

// default/content/index.json, ST 1.13.4 and 1.20.1
const themes = new Set(['Dark Lite', 'Cappuccino', 'Celestial Macaron', 'Dark V 1.0', 'Azure'])
const browsers = ['Chrome', 'Chromium', 'Firefox', 'Safari', 'Microsoft Edge', 'Opera', 'Samsung Internet for Android']
const systems = ['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'Chrome OS', 'iPadOS']

function read(get, fallback) {
    try { return get() ?? fallback } catch { return fallback }
}

function isVersion(value) {
    return typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(value)
}

async function clientVersion(fetchFn, doc) {
    try {
        const response = await fetchFn('/version')
        if (response.ok !== false) {
            const version = (await response.json()).pkgVersion
            if (isVersion(version)) return version
        }
    } catch { /* never include exception details */ }
    const text = read(() => (doc.querySelector?.('#version_display') ??
        doc.getElementById('version_display')).textContent, '')
    if (typeof text !== 'string') return 'unknown'
    const version = text.trim().replace(/^SillyTavern\s+/i, '').replace(/^v/i, '').split(/\s/, 1)[0]
    return isVersion(version) ? version : 'unknown'
}

async function enabledExtensions(load, ctx) {
    try {
        const loaded = await load()
        const names = Array.isArray(loaded) ? loaded : loaded.extensionNames
        const disabled = ctx.extensionSettings?.disabledExtensions ?? []
        if (!Array.isArray(names) || !Array.isArray(disabled)) return []
        const omit = new Set(disabled)
        const result = new Set()
        for (const path of names) {
            if (typeof path !== 'string' || !path.startsWith('third-party/') || omit.has(path)) continue
            const name = path.slice('third-party/'.length)
            if (name.length <= 255 && /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(name) && !omit.has(name)) result.add(name)
        }
        return Array.from(result).sort()
    } catch { return [] }
}

function browserInfo(win) {
    const info = read(() => {
        const bowser = win.SillyTavern.libs.Bowser
        const ua = win.navigator.userAgent
        return bowser.parse?.(ua) ?? bowser.getParser(ua).getResult()
    })
    const name = read(() => info.browser.name)
    const version = read(() => info.browser.version)
    const os = read(() => info.os.name)
    const major = typeof version === 'string' && version.match(/^\d{1,4}(?=\.|$)/)
    return {
        name: browsers.includes(name) ? name : 'unknown',
        majorVersion: major ? Number(major[0]) : null,
        os: systems.includes(os) ? os : 'unknown',
    }
}

function metricsOf(input) {
    const result = {}
    for (const key of ['messageCount', 'conversationCount', 'unreadCount', 'pinnedCount', 'errorCount', 'backupCount']) {
        const value = read(() => input[key])
        if (Number.isSafeInteger(value) && value >= 0) result[key] = value
    }
    for (const [key, choices] of Object.entries({
        storageMode: ['indexedDB', 'localStorage', 'memory', 'unknown'],
        syncMode: ['broadcastChannel', 'storage', 'disabled'],
        lastErrorCode: ['IDB_BLOCKED', 'IDB_UNAVAILABLE', 'QUOTA_EXCEEDED', 'BACKUP_FAILED', 'LOCK_TIMEOUT'],
    })) {
        const value = read(() => input[key])
        if (choices.includes(value)) result[key] = value
    }
    return result
}

function number(value) {
    return Number.isFinite(value) && value >= 0 ? value : null
}

// Plain JSON text for preview and copy. Only serialize newly built data.
export async function buildDiagnosticReport({
    ctx, win = globalThis, doc = win?.document, fetchFn = win?.fetch?.bind(win),
    extensionVersion, hmtMetrics, loadExtensionNames = () => import('/scripts/extensions.js'),
} = {}) {
    const theme = read(() => ctx.powerUserSettings.theme)
    const report = {
        reportVersion: 1,
        generatedAt: new Date().toISOString().slice(0, 16) + 'Z',
        extensionVersion: typeof extensionVersion === 'string' && /^\d+\.\d+$/.test(extensionVersion) ? extensionVersion : 'unknown',
        stClientVersion: await clientVersion(fetchFn, doc),
        enabledThirdPartyExtensions: await enabledExtensions(loadExtensionNames, ctx),
        themeMode: themes.has(theme) ? theme : 'custom',
        viewport: {
            width: number(read(() => win.innerWidth)),
            height: number(read(() => win.innerHeight)),
            dpr: number(read(() => win.devicePixelRatio)),
            isMobile: read(() => ctx.isMobile()) === true,
            isSecureContext: read(() => win.isSecureContext) === true,
        },
        browser: browserInfo(win),
        capabilities: {
            broadcastChannel: typeof read(() => win.BroadcastChannel) === 'function',
            webLocks: typeof read(() => win.navigator.locks.request) === 'function',
            indexedDB: Boolean(read(() => win.indexedDB)),
        },
        hmtMetrics: metricsOf(hmtMetrics),
    }
    return redactDiagnosticText(JSON.stringify(report, null, 2))
}
