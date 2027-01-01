import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'
import {validateAudioSourceUrl, probePlaybackSupport} from '../podcast-url.mjs'
import {createLocalAudioRegistry, LOCAL_AUDIO_ACCEPT} from '../local-audio-registry.mjs'
import {createPodcastBgmStore} from '../podcast-bgm-store.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('0.8 manifest, README and all 155 i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const readme = read('README_zh.md')
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.4')
    assert.equal(manifest.display_name, '话梅糖')
    assert.match(readme, new RegExp('当前版本为 \\*\\*' + manifest.version.replace(/\./g, '\\.') + '\\*\\*'))
    assert.match(readme, /## 0\.8 更新说明/)
    const keys = Object.keys(zh)
    assert.equal(keys.length, 193)
    for (const key of ['hmt.media.searchOrUrl', 'hmt.media.importLocal', 'hmt.media.rateLabel', 'hmt.media.newPlaylist', 'hmt.media.platformShort']) {
        assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, key), zh[key])
        assert.equal(translate({getCurrentLocale: () => 'en'}, key), en[key])
    }
})

test('0.8 wiring connects podcast-search, local-audio-registry, playback rate and scene playlists', () => {
    const uiSrc = read('podcast-bgm-ui.mjs')
    assert.match(uiSrc, /createPodcastSearch/)
    assert.match(uiSrc, /createLocalAudioRegistry/)
    assert.match(uiSrc, /isMintedBlobUrl/)
    assert.match(uiSrc, /LOCAL_AUDIO_ACCEPT/)
    assert.match(uiSrc, /setPodcastRate/)
    assert.match(uiSrc, /createPlaylist/)
    assert.match(uiSrc, /playingPlaylistId/)
    assert.doesNotMatch(uiSrc, /\.crossOrigin\s*=/)
    assert.doesNotMatch(uiSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
    assert.doesNotMatch(LOCAL_AUDIO_ACCEPT, /audio\/\*/)
})

test('0.8 end-to-end contracts: blob isolation, short links external-only, playlist-scoped shuffle', () => {
    // 1. Pasted blob: stays blocked; minted blob: passes registry only
    assert.equal(validateAudioSourceUrl('blob:https://example.com/123').ok, false)
    const reg = createLocalAudioRegistry({
        urlApi: { createObjectURL: () => 'blob:local/1', revokeObjectURL: () => {} },
        win: new EventTarget(),
    })
    const added = reg.registerFile('loc1', { name: 'rain.opus', type: '' })
    assert.equal(added.ok, true)
    assert.equal(reg.isMintedBlobUrl('blob:local/1'), true)
    assert.equal(reg.isMintedBlobUrl('blob:https://example.com/123'), false)
    reg.dispose()

    // 2. Platform short links route to external safe open
    for (const shortUrl of ['https://apple.co/3xyz', 'https://xyzfm.link/abc', 'https://xima.tv/def']) {
        const info = validateAudioSourceUrl(shortUrl)
        assert.equal(info.ok, true)
        assert.equal(info.isShortLink, true)
        assert.equal(probePlaybackSupport(info, null).fallback, 'external')
    }

    // 3. Playlist-scoped playback & local item non-persistence
    const data = new Map()
    const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
    const store = createPodcastBgmStore({ storage })
    const rain = store.createPlaylist('雨夜')
    const daily = store.createPlaylist('日常')
    store.addBgm({ id: 'r1', title: 'R1', url: 'https://cdn.example.com/r1.mp3', playlistId: rain.id })
    store.addBgm({ id: 'd1', title: 'D1', url: 'https://cdn.example.com/d1.mp3', playlistId: daily.id })
    store.addBgm({ id: 'l1', title: 'L1', url: 'blob:local/1', kind: 'local', playlistId: rain.id })
    store.setPodcastRate(1.5)
    assert.equal(store.pickNextBgm('r1', 1, Math.random, rain.id).id, 'l1')
    assert.equal(store.pickNextBgm('l1', 1, Math.random, rain.id).id, 'r1')
    const persisted = JSON.parse(data.get('hmt:media:v1'))
    assert.equal(persisted.podcastRate, 1.5)
    assert.deepEqual(persisted.bgm.map(x => x.id), ['r1', 'd1'])
})
