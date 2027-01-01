import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'
import {createAudioDucking} from '../audio-ducking.mjs'
import {createAudioSession} from '../audio-session.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('0.7 manifest, README and new media i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const readme = read('README_zh.md')
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.3')
    assert.equal(manifest.display_name, '话梅糖')
    assert.match(readme, new RegExp('当前版本为 \\*\\*' + manifest.version.replace(/\./g, '\\.') + '\\*\\*'))
    assert.match(readme, /## 0\.7 更新说明/)
    const keys = Object.keys(zh).filter(k => k.startsWith('hmt.media.'))
    assert.equal(keys.length, 66)
    for (const key of keys) {
        assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, key), zh[key])
        assert.equal(translate({getCurrentLocale: () => 'en'}, key), en[key])
    }
})

test('0.7 wiring connects audio-session, podcast-bgm-ui, ducking preferPause/canResume and preserves no-crossOrigin', () => {
    const indexSrc = read('index.js')
    const musicSrc = read('music.js')
    const uiSrc = read('podcast-bgm-ui.mjs')
    const duckSrc = read('audio-ducking.mjs')
    assert.match(indexSrc, /createAudioSession/)
    assert.match(indexSrc, /preferPause/)
    assert.match(indexSrc, /canResume/)
    assert.match(indexSrc, /cancelResume/)
    assert.match(musicSrc, /mountPodcastBgm/)
    assert.match(musicSrc, /claimOwner\('music'/)
    assert.match(musicSrc, /keepExternal/)
    assert.match(uiSrc, /validateAudioSourceUrl/)
    assert.match(uiSrc, /probePlaybackSupport/)
    assert.match(uiSrc, /buildSafeExternalLinkProps/)
    assert.match(uiSrc, /createPodcastBgmStore/)
    assert.match(uiSrc, /cancelPendingResume/)
    assert.match(uiSrc, /'canplay'/)
    assert.match(uiSrc, /'durationchange'/)
    assert.match(uiSrc, /'progress'/)
    assert.doesNotMatch(uiSrc, /\.crossOrigin\s*=/)
    assert.doesNotMatch(uiSrc, /innerHTML|outerHTML|insertAdjacentHTML/)
    assert.match(duckSrc, /cancelResume/)
})

test('0.7 podcast TTS ducking pauses across platforms and refuses resume after TAB_PREEMPTED', () => {
    const ttsListeners = new Map()
    const tts = {
        currentSrc: 'https://example.invalid/tts.mp3',
        paused: false,
        ended: false,
        isConnected: true,
        addEventListener: (k, fn) => ttsListeners.set(k, fn),
        removeEventListener: k => ttsListeners.delete(k),
    }
    let playCalls = 0
    const audio = Object.assign(new EventTarget(), {
        volume: 1,
        paused: false,
        ended: false,
        readyState: 1,
        duration: 120,
        currentTime: 30,
        playbackRate: 1,
        seekable: { length: 1, start: () => 0, end: () => 120 },
        pause() { this.paused = true },
        play() { this.paused = false; playCalls++; return Promise.resolve() },
    })
    const doc = {
        defaultView: {
            cancelAnimationFrame: () => {},
            requestAnimationFrame: () => 1,
            clearTimeout: () => {},
            setTimeout: () => 1,
            clearInterval: () => {},
            setInterval: () => 1,
            performance: { now: () => 0 },
            MutationObserver: class { observe() {} disconnect() {} },
        },
        body: {},
        visibilityState: 'visible',
        addEventListener: () => {},
        removeEventListener: () => {},
        getElementById: id => id === 'tts_audio' ? tts : null,
    }
    const win = { addEventListener: () => {}, removeEventListener: () => {} }
    const session = createAudioSession({ audio, win, doc, nav: {} })
    session.claimOwner('podcast', { itemId: 'ep1', title: 'Test' })

    const duck = createAudioDucking({
        musicAudio: audio,
        doc,
        getBaseVolume: () => 1,
        isEnabled: () => true,
        preferPause: () => session.shouldPreferDuckPause(),
        canResume: () => session.canDuckResume(),
        onDuckPause: () => session.setPauseReason('TTS_DUCK_PAUSE'),
        onDuckRestore: () => session.setPauseReason('NONE'),
    })

    // TTS starts -> pauses podcast even though volume is writable
    ttsListeners.get('playing')()
    assert.equal(audio.paused, true)
    assert.equal(session.getState().pauseReason, 'TTS_DUCK_PAUSE')

    // Another tab preempts -> cancelResume + TAB_PREEMPTED prevents auto-resume
    duck.cancelResume()
    session.setPauseReason('TAB_PREEMPTED')
    duck.restoreNow()
    assert.equal(audio.paused, true)
    assert.equal(playCalls, 0)

    // Fresh TTS pause + restore resumes podcast when claim is still local
    audio.paused = false
    session.setPauseReason('NONE')
    ttsListeners.get('playing')()
    assert.equal(audio.paused, true)
    duck.restoreNow()
    assert.equal(playCalls, 1)
    assert.equal(audio.paused, false)
    assert.equal(session.getState().pauseReason, 'NONE')

    duck.dispose()
    session.dispose()
})
