import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {translate} from '../i18n.mjs'
import {parseMessages} from '../message-parser.mjs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('0.6 manifest, README and new i18n keys stay aligned', () => {
    const manifest = JSON.parse(read('manifest.json'))
    const readme = read('README_zh.md')
    const zh = JSON.parse(read('i18n/zh-cn.json'))
    const en = JSON.parse(read('i18n/en.json'))
    assert.equal(manifest.version, '1.4')
    assert.equal(manifest.display_name, '话梅糖')
    assert.match(readme, new RegExp('当前版本为 \\*\\*' + manifest.version.replace(/\./g, '\\.') + '\\*\\*'))
    assert.match(readme, /## 0\.6 更新说明/)
    const keys = [
        'hmt.formats.title', 'hmt.formats.placeholder', 'hmt.formats.apply',
        'hmt.formats.clear', 'hmt.formats.saved', 'hmt.formats.cleared',
        'hmt.formats.invalid', 'hmt.diag.title', 'hmt.diag.desc',
        'hmt.diag.open', 'hmt.diag.copy', 'hmt.diag.copied',
        'hmt.diag.copyFailed', 'hmt.error.dbBlocked',
    ]
    for (const key of keys) {
        assert.equal(translate({getCurrentLocale: () => 'zh-cn'}, key), zh[key])
        assert.equal(translate({getCurrentLocale: () => 'en'}, key), en[key])
    }
})

test('0.6 wiring connects sync-bus, custom-formats, diagnostic-report and drops pagehide flush', () => {
    const indexSrc = read('index.js')
    const idbSrc = read('storage-idb.mjs')
    const parserSrc = read('message-parser.mjs')
    const syncSrc = read('message-sync.mjs')
    assert.match(indexSrc, /createSyncBus/)
    assert.match(indexSrc, /bindDbLifecycle/)
    assert.match(indexSrc, /withSafeLease/)
    assert.match(indexSrc, /validateFormatPack/)
    assert.match(indexSrc, /buildDiagnosticReport/)
    assert.match(indexSrc, /registerDebugFunction/)
    assert.match(indexSrc, /visibilitychange/)
    assert.doesNotMatch(indexSrc, /addEventListener\(['"]pagehide['"],\s*flush\)/)
    assert.match(idbSrc, /run\.getDb\s*=/)
    assert.match(idbSrc, /run\.clearDb\s*=/)
    assert.match(idbSrc, /handleBlocked/)
    assert.match(parserSrc, /parseWithCustomFormats/)
    assert.match(syncSrc, /customFormats/)
})

test('0.6 parseMessages integrates customFormats with think exclusion, whitelist, dedup and sender fallback', () => {
    const customFormats = {
        schemaVersion: 1,
        rules: [
            {
                mode: 'delimited_block',
                openDelimiter: '[[',
                closeDelimiter: ']]',
                kvSeparator: ':',
                fields: { body: { source: 'kvKey', key: '内容' } },
            },
            {
                mode: 'xml_tag',
                tagName: 'card',
                fields: {
                    body: { source: 'innerText' },
                    sender: { source: 'attr', name: 'from' },
                    recipient: { source: 'attr', name: 'to' },
                },
            },
            {
                mode: 'xml_tag',
                tagName: 'msg',
                fields: {
                    body: { source: 'innerText' },
                    sender: { source: 'attr', name: 'from' },
                    recipient: { source: 'attr', name: 'to' },
                },
            },
        ],
    }
    const mes = [
        '<think>[[内容:假消息]]</think>',
        '[[内容:你好]]',
        '<card from="林" to="乙">私聊他人</card>',
        '<card from="林" to="我">给我</card>',
        '<msg from="甲" to="我">重复</msg>',
    ].join('\n')
    const rows = parseMessages({ mes, name: '松原', is_user: false }, { name1: '我', customFormats })
    assert.deepEqual(
        rows.map(r => [r.source, r.sender, r.text, r.direction]),
        [
            ['custom', '松原', '你好', 'incoming'],
            ['custom', '林', '给我', 'incoming'],
            ['L1', '甲', '重复', 'incoming'],
        ],
    )
})
