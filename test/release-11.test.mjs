import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'
import {createPodcastBgmStore} from '../podcast-bgm-store.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('1.1 manifest, README and 165 i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.4')
    assert.equal(Object.keys(zh).length, 193)
    assert.match(read('README.md'), /Current version: \*\*1\.4\*\*/)
    assert.match(read('README_zh.md'), /## 1\.1 更新说明/)
    for (const key of ['hmt.settings.bgNotify', 'hmt.settings.bgTitle', 'hmt.notify.body', 'hmt.media.idbBadge', 'hmt.media.clearIdb', 'hmt.media.renamePrompt']) {
        assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, key), zh[key])
        assert.equal(translate({getCurrentLocale: () => 'en'}, key), en[key])
    }
})

test('1.1 wiring integrates bgm-idb-store, slash-commands, bg-notify, duration probe and inline rename', () => {
    const indexSrc = read('index.js')
    const uiSrc = read('podcast-bgm-ui.mjs')
    const musicSrc = read('music.js')
    assert.match(indexSrc, /registerHuameitangCommands/)
    assert.match(indexSrc, /createBackgroundNotifier/)
    assert.match(indexSrc, /handleBgmCommand/)
    assert.match(musicSrc, /handleBgmCommand/)
    assert.match(uiSrc, /createBgmIdbStore/)
    assert.match(uiSrc, /probeAudioDurations/)
    assert.match(uiSrc, /releaseIdbPlaybackUrl/)
    assert.match(uiSrc, /renameBgm/)
    assert.match(uiSrc, /clearDatabase/)
    assert.doesNotMatch(uiSrc, /\.crossOrigin\s*=/)
    assert.doesNotMatch(uiSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
})

test('1.1 store supports renameBgm and keeps kind idb isolated from localStorage', () => {
    const data = new Map()
    const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
    const store = createPodcastBgmStore({ storage })
    store.addBgm({ id: 'remote1', title: 'Old', url: 'https://cdn.example.com/a.mp3', kind: 'remote' })
    store.addBgm({ id: 'idb1', title: 'Track 1', url: 'idb:idb1', kind: 'idb' })
    assert.equal(store.renameBgm('remote1', 'New Name'), true)
    assert.equal(store.renameBgm('idb1', 'Rain Loop'), true)
    assert.equal(store.renameBgm('missing', 'X'), false)
    assert.deepEqual(store.listBgm().map(x => [x.id, x.title]), [['remote1', 'New Name'], ['idb1', 'Rain Loop']])
    const persisted = JSON.parse(data.get('hmt:media:v1'))
    assert.deepEqual(persisted.bgm.map(x => [x.id, x.title]), [['remote1', 'New Name']])
})
