import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('1.3 manifest, README and 187 i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.3')
    assert.equal(manifest.minimum_client_version, '1.13.4')
    assert.equal(manifest.hooks?.clean, 'huameitangCleanHook')
    assert.equal(Object.keys(zh).length, 187)
    assert.equal(Object.keys(en).length, 187)
    assert.match(read('README.md'), /Current version: \*\*1\.3\*\*/)
    assert.match(read('README_zh.md'), /## 1\.3 更新说明/)
    assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, 'hmt.opml.result', 2, 1, 3), 'OPML 已导入：直连 2，iTunes 匹配 1，外链收藏 3')
    assert.equal(translate({getCurrentLocale: () => 'en'}, 'hmt.offline.confirm', 1, 2, 3), 'Merge offline backup? (Add 1, update 2, skip 3)')
    assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, 'hmt.sleep.active', 15), '将于约 15 分钟后停止播放')
})

test('1.3 wiring integrates theme surface, sleep timer, OPML and two-step offline backup', () => {
    const indexSrc = read('index.js')
    const uiSrc = read('podcast-bgm-ui.mjs')
    assert.match(indexSrc, /resolveThemeSurface/)
    assert.match(indexSrc, /THEME_UPDATED/)
    assert.match(indexSrc, /createTwoStepExporter/)
    assert.match(indexSrc, /parseAndValidateBackup/)
    assert.match(indexSrc, /planBackupImport/)
    assert.match(indexSrc, /applyBackupImport/)
    assert.match(indexSrc, /extensionVersion:'1\.3'/)
    assert.match(uiSrc, /createSleepTimer/)
    assert.match(uiSrc, /probeWritableVolume/)
    assert.match(uiSrc, /shouldPreventAutoNext/)
    assert.match(uiSrc, /parseOpml/)
    assert.match(uiSrc, /exportOpml/)
    assert.match(uiSrc, /resolveOpmlFeeds/)
    assert.doesNotMatch(indexSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
    assert.doesNotMatch(uiSrc, /innerHTML|outerHTML|insertAdjacentHTML|\.crossOrigin\s*=/)
})
