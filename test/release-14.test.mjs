import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('1.4 manifest, README and 193 i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.4')
    assert.equal(manifest.minimum_client_version, '1.13.4')
    assert.equal(manifest.hooks?.clean, 'huameitangCleanHook')
    assert.equal(Object.keys(zh).length, 193)
    assert.equal(Object.keys(en).length, 193)
    assert.match(read('README.md'), /Current version: \*\*1\.4\*\*/)
    assert.match(read('README_zh.md'), /## 1\.4 更新说明/)
    assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, 'hmt.a11y.incoming', 2), '收到 2 封新来信')
    assert.equal(translate({getCurrentLocale: () => 'en'}, 'hmt.a11y.incoming', 2), '2 new messages received')
    assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, 'hmt.reasoning.thinking'), '思考中…')
})

test('1.4 wiring integrates reasoning guard, regex sandbox, chapters and persistent a11y', () => {
    const talkSrc = read('talk.js')
    const mailSrc = read('proactive-mail.mjs')
    const auSrc = read('au.js')
    const uiSrc = read('podcast-bgm-ui.mjs')
    const indexSrc = read('index.js')
    const cssSrc = read('watch-shell.css')
    assert.match(talkSrc, /stripStreamingThink/)
    assert.match(talkSrc, /aria-live','off'/)
    assert.match(talkSrc, /announceStreamState/)
    assert.match(mailSrc, /stripStreamingThink/)
    assert.match(auSrc, /stripStreamingThink/)
    assert.match(auSrc, /aria-live','off'/)
    assert.match(uiSrc, /createChapterSeekController/)
    assert.match(uiSrc, /loadEpisodeChapters/)
    assert.match(uiSrc, /buildChapterImageProps/)
    assert.match(indexSrc, /createA11yAnnouncer/)
    assert.match(indexSrc, /bindRovingTabindex/)
    assert.match(indexSrc, /createFocusGuard/)
    assert.match(indexSrc, /extensionVersion:'1\.4'/)
    assert.match(cssSrc, /\.hmt-sr-only/)
    assert.match(cssSrc, /@media \(forced-colors: active\)/)
    assert.doesNotMatch(indexSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
    assert.doesNotMatch(uiSrc, /innerHTML|outerHTML|insertAdjacentHTML|\.crossOrigin\s*=/)
})
