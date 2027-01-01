import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, existsSync} from 'node:fs'
import {createMailbox} from '../storage-idb.mjs'
import {createMessageSync} from '../message-sync.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('0.9 manifest, README, privacy disclosure and .gitignore are present', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const readme = read('README.md')
    const readmeZh = read('README_zh.md')
    assert.equal(manifest.version, '1.4')
    assert.equal(manifest.minimum_client_version, '1.13.4')
    assert.match(readmeZh, new RegExp('当前版本为 \\*\\*' + manifest.version.replace(/\./g, '\\.') + '\\*\\*'))
    assert.match(readmeZh, /## 0\.9 更新说明/)
    assert.match(readme, /## Privacy & Network Disclosure/)
    assert.equal(existsSync(new URL('../.gitignore', import.meta.url)), true)
    assert.match(read('.gitignore'), /node_modules\//)
})

test('0.9 dialog a11y, Escape isolation, reduced motion and safe-area rules are wired', () => {
    const indexSrc = read('index.js')
    const cssSrc = read('watch-shell.css')
    assert.match(indexSrc, /navigator\.storage\?\.persist/)
    assert.match(indexSrc, /e\.key==='Escape'\)e\.stopPropagation\(\)/)
    assert.match(indexSrc, /send_textarea/)
    assert.match(indexSrc, /ta\.blur\(\)/)
    assert.match(cssSrc, /touch-action:\s*pan-x pan-y/)
    assert.match(cssSrc, /env\(safe-area-inset-left/)
    assert.match(cssSrc, /prefers-reduced-motion:\s*reduce/)
    assert.doesNotMatch(cssSrc, /animation:\s*none\s*!important/)
})

test('0.9 localStorage mirror degrades large Chinese payloads to metadata only while IDB retains all mail', async () => {
    const mirrorMap = new Map()
    const disk = new Map()
    const mirror = {
        getItem: k => mirrorMap.get(k) ?? null,
        setItem: (k, v) => mirrorMap.set(k, v),
        removeItem: k => mirrorMap.delete(k),
    }
    const db = async (table, id, fn) => {
        const key = table + ':' + id
        if (fn) disk.set(key, fn(disk.get(key)))
        return disk.get(key)
    }
    const box = createMailbox({ scope: 's09', mirror, db, delay: 5 })
    const bigText = '中文长消息测试'.repeat(50000) // > 262144 UTF-16 chars
    box.save('chat1', { local: [{ chatId: 'chat1', msgKey: 'local:big', text: bigText, direction: 'incoming' }], read: ['local:big'] }, [])
    const mirrored = JSON.parse(mirrorMap.get('hmt:mail:s09:chat1'))
    assert.deepEqual(mirrored.local, [])
    assert.deepEqual(mirrored.read, ['local:big'])
    await box.flush()
    assert.equal(disk.get('mail:chat1').local[0].text.length, bigText.length)
})

test('0.9 message-sync prunes detached nodes and handles MORE_MESSAGES_LOADED incrementally', async t => {
    const events = {}
    const unobserved = []
    const observed = []
    let nodes = Array.from({ length: 2 }, (_, i) => ({ getAttribute: () => String(100 - i) }))
    const root = { querySelectorAll: () => nodes, contains: n => nodes.includes(n) }
    const doc = { querySelector: s => s === '#chat' ? root : null, hidden: true }
    let instance
    globalThis.IntersectionObserver = class {
        constructor(cb) { this.cb = cb; instance = this }
        observe(n) { observed.push(n) }
        unobserve(n) { unobserved.push(n) }
        disconnect() {}
    }
    const chat = Array.from({ length: 120 }, (_, i) => ({ mes: '[微信|A] ' + i }))
    const ctx = { chat, chatId: 'big', eventSource: { on: (k, f) => events[k] = f, off: () => {} } }
    const sync = createMessageSync(ctx, { document: doc })
    t.after(() => { sync.teardownAll(); delete globalThis.IntersectionObserver })
    await sync.mount()
    instance.cb([{ target: nodes[0], isIntersecting: true }])
    const detached = nodes[0]
    const older = { getAttribute: () => '50' }
    nodes = [older, nodes[1]]
    await events.MORE_MESSAGES_LOADED()
    assert.ok(unobserved.includes(detached))
    assert.ok(observed.includes(older))
})
