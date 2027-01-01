import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('1.2 manifest hooks, README and 171 i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.4')
    assert.equal(manifest.minimum_client_version, '1.13.4')
    assert.equal(manifest.hooks?.clean, 'huameitangCleanHook')
    assert.equal(Object.keys(zh).length, 193)
    assert.equal(Object.keys(en).length, 193)
    assert.match(read('README.md'), /Current version: \*\*1\.4\*\*/)
    assert.match(read('README_zh.md'), /## 1\.2 更新说明/)
    for (const key of [
        'hmt.clean.button',
        'hmt.clean.confirm',
        'hmt.clean.done',
        'hmt.clean.partial',
        'hmt.pwa.restored',
        'hmt.pwa.bgmHint',
    ]) {
        assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, key, 3), zh[key].replace('${0}', '3'))
        assert.equal(translate({getCurrentLocale: () => 'en'}, key, 3), en[key].replace('${0}', '3'))
    }
})

test('1.2 wiring integrates cleanup hook, lifecycle channel, shortcuts, standalone restore and CSS', () => {
    const indexSrc = read('index.js')
    const cssSrc = read('watch-shell.css')
    assert.match(indexSrc, /export async function huameitangCleanHook/)
    assert.match(indexSrc, /bindLifecycleChannel/)
    assert.match(indexSrc, /runCleanHook/)
    assert.match(indexSrc, /runStandaloneRestore/)
    assert.match(indexSrc, /PRESET_TOGGLE_SHORTCUTS/)
    assert.match(indexSrc, /normalizeToggleShortcut/)
    assert.match(indexSrc, /shortcutChord/)
    assert.match(indexSrc, /extensionVersion:'1\.4'/)
    assert.match(indexSrc, /activeChatScope===startChatId/)
    assert.match(cssSrc, /@media \(display-mode: standalone\)/)
    assert.match(cssSrc, /max\(20px, env\(safe-area-inset-left/)
    assert.doesNotMatch(indexSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
    assert.doesNotMatch(indexSrc, /\.crossOrigin\s*=/)
})

test('1.2 message-sync test server serves custom-formats.mjs', () => {
    const src = read('test/message-sync.test.mjs')
    assert.match(src, /'\/custom-formats\.mjs'/)
})
