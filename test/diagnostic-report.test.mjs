import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDiagnosticReport as build, redactDiagnosticText as clean } from '../diagnostic-report.mjs'

const samples = [
    ['https://my-proxy.example.com:8443/v1', 'URL'], ['http://user:pw@host/path?a=b', 'URL'],
    ['sk-test1234567890', 'KEY'], ['AIza123_A-b', 'KEY'], ['ghp_secret', 'KEY'],
    ['Bearer xyz+/==', 'KEY'], ['C:\\Users\\Alice', 'PATH'], ['/Users/Ame', 'PATH'],
    ['/home/user', 'PATH'], ['192.168.1.42', 'IP'], ['::1', 'IP'], ['::', 'IP'],
    ['2001:db8::dead:beef', 'IP'], ['::ffff:192.0.2.1', 'IP'],
    ['2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'IP'],
    ['Cookie: sid=abc; foo=bar', 'SECRET'], ['Authorization: Basic xyz', 'SECRET'],
    ['token = "very private"', 'SECRET'],
]
test('exact replacements and mixed lines', () => {
    const input = samples.map(([s]) => s).join('\n')
    const output = samples.map(([, k]) => '[REDACTED_' + k + ']').join('\n')
    assert.equal(clean(input), output)
    assert.equal(clean(output), output)
    assert.equal(clean('C:\\Users\\Alice\\SillyTavern'), '[REDACTED_PATH]\\SillyTavern')
    assert.equal(clean('host=[fe80::1]:443'), 'host=[[REDACTED_IP]]:443')
    assert.equal(clean('10:20:30 1.13.4'), '10:20:30 1.13.4')
    assert.equal(clean('wss://proxy.example.com/ws'), '[REDACTED_URL]')
    assert.equal(clean('file:///Users/Alice/test.json'), '[REDACTED_URL]')
    assert.ok(!clean(JSON.stringify({token:'abc\\"def',path:'C:\\Users\\Alice\\ST'})).match(/abc|def|Alice/))
    assert.equal(clean(null), '')
})
test('long near misses and large matches', () => {
    const s = 'a:b:c '.repeat(50000) + 'token' + ' '.repeat(200000)
    assert.equal(clean(s), s)
    assert.equal(clean('https://' + 'x'.repeat(500000)), '[REDACTED_URL]')
})
const ctx = {
    extensionSettings:{disabledExtensions:['third-party/off']},
    powerUserSettings:{theme:'Dark Lite'}, isMobile:()=>true,
}
const win = {
    innerWidth:412, innerHeight:860, devicePixelRatio:2.5, isSecureContext:true,
    BroadcastChannel:class {}, indexedDB:{}, navigator:{userAgent:'private',locks:{request(){}}},
    SillyTavern:{libs:{Bowser:{parse:()=>({browser:{name:'Chrome',version:'125.0.1'},os:{name:'Android',version:'private'}})}}},
}
const fixture = {
    ctx,win,extensionVersion:'0.5',
    fetchFn:async path=>({ok:path==='/version',json:async()=>({pkgVersion:'1.20.1-rc.2',branch:'private'})}),
    loadExtensionNames:async()=>['built-in','third-party/on','third-party/off','third-party/on','third-party/../p','third-party/中文','third-party/','third-party/..',null],
}
test('only explicitly projected values reach the returned text', async () => {
    const hmtMetrics = {messageCount:3,unreadCount:0,storageMode:'indexedDB',syncMode:'storage',lastErrorCode:'IDB_BLOCKED'}
    const report = JSON.parse(await build({...fixture,hmtMetrics}))
    assert.match(report.generatedAt,/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/)
    assert.deepEqual(report,{
        reportVersion:1,generatedAt:report.generatedAt,extensionVersion:'0.5',stClientVersion:'1.20.1-rc.2',
        enabledThirdPartyExtensions:['on','中文'],themeMode:'Dark Lite',
        viewport:{width:412,height:860,dpr:2.5,isMobile:true,isSecureContext:true},
        browser:{name:'Chrome',majorVersion:125,os:'Android'},
        capabilities:{broadcastChannel:true,webLocks:true,indexedDB:true},hmtMetrics,
    })
})
test('fallback requires a valid version and rejects response errors',async()=>{
    const doc = {querySelector:id=>id==='#version_display'?{textContent:'SillyTavern 1.13.4 release'}:null}
    for (const fetchFn of [()=>{throw Error('private')},()=>({ok:false,json:()=>({pkgVersion:'9.9.9'})}),
        ()=>({json:()=>({pkgVersion:'1.20.1 private'})}),()=>({json:()=>({pkgVersion:'1.2.3+build'})})]) {
        assert.equal(JSON.parse(await build({...fixture,fetchFn,doc})).stClientVersion,'1.13.4')
    }
    const result = JSON.parse(await build({win:{},doc:{getElementById:()=>({textContent:'bad1.2.3'})}}))
    assert.equal(result.stClientVersion,'unknown')
    assert.deepEqual(result.enabledThirdPartyExtensions,[])
    assert.equal(result.themeMode,'custom')
    assert.deepEqual(result.capabilities,{broadcastChannel:false,webLocks:false,indexedDB:false})
})
test('private objects are never traversed and hostile input has zero hits',async()=>{
    const bad = ['聊天正文','角色密名','人设密名','角色专用主题','Alice','sid=abc','my-proxy.example.com',
        'C:\\Users\\Alice\\SillyTavern',...samples.map(([s])=>s)]
    const secret = bad.join(' ')
    const touches = []
    const restricted = obj=>new Proxy(obj,{
        ownKeys(){ touches.push('keys');throw Error(secret) },
        get(target,key){ if (!Object.hasOwn(target,key)) touches.push(key);return target[key] },
    })
    const text = await build({...fixture,
        ctx:restricted({
            extensionSettings:restricted({disabledExtensions:[],config:secret}),
            powerUserSettings:restricted({theme:'角色专用主题',persona:secret}),
            get chat(){touches.push('chat');return [secret]},
            get characters(){touches.push('characters');return [secret]},
            get chatMetadata(){touches.push('metadata');return {secret}},
            isMobile:()=>secret,
        }),
        extensionVersion:secret,
        win:{innerWidth:secret,devicePixelRatio:{toJSON:()=>secret},get indexedDB(){throw Error(secret)},
            navigator:{userAgent:secret},SillyTavern:{libs:{Bowser:{parse:()=>({browser:{name:secret,version:secret},os:{name:secret}})}}}},
        loadExtensionNames:()=>({extensionNames:['third-party/sk-test1234567890','third-party/192.168.1.42','third-party/'+secret]}),
        fetchFn:()=>({json:()=>({pkgVersion:secret})}),
        hmtMetrics:{error:{stack:secret},stack:secret,messageCount:-1,backupCount:1.2,errorCount:Infinity,
            unreadCount:secret,lastErrorCode:secret,storageMode:secret,syncMode:secret,[secret]:42},
    })
    assert.deepEqual(touches,[])
    const report = JSON.parse(text)
    assert.deepEqual(report.hmtMetrics,{})
    assert.equal(report.themeMode,'custom')
    assert.deepEqual(report.enabledThirdPartyExtensions,['[REDACTED_IP]','[REDACTED_KEY]'])
    for (const needle of bad) assert.equal(text.split(needle).length-1,0,needle)
})
test('browser parser fallback, module namespace and denied storage', async () => {
    const parsed = JSON.parse(await build({...fixture,
        loadExtensionNames:()=>({extensionNames:['third-party/ok','third-party/off']}),
        win:{...win,get indexedDB(){throw Error('blocked')},
            SillyTavern:{libs:{Bowser:{getParser:()=>({getResult:()=>({
                browser:{name:'Safari',version:'18.5'},os:{name:'iOS'},
            })})}}}},
    }))
    assert.deepEqual(parsed.browser,{name:'Safari',majorVersion:18,os:'iOS'})
    assert.equal(parsed.capabilities.indexedDB,false)
    assert.deepEqual(parsed.enabledThirdPartyExtensions,['ok'])
})
