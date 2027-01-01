import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, existsSync} from 'node:fs'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')

test('1.0 manifest, AGPLv3 license, .gitignore and index diagnostic version align', () => {
    const manifest = JSON.parse(read('manifest.json'))
    assert.equal(manifest.display_name, '话梅糖')
    assert.equal(manifest.version, '1.3')
    assert.equal(manifest.minimum_client_version, '1.13.4')
    assert.equal(manifest.homePage, 'https://github.com/nomimimomo/huameitang')
    assert.equal(manifest.auto_update, true)
    assert.equal(existsSync(new URL('../LICENSE', import.meta.url)), true)
    assert.match(read('LICENSE'), /GNU AFFERO GENERAL PUBLIC LICENSE/)
    assert.equal(existsSync(new URL('../.gitignore', import.meta.url)), true)
    assert.match(read('index.js'), /extensionVersion:'1\.3'/)
})

test('1.0 bilingual README.md and README_zh.md meet directory requirements', () => {
    const en = read('README.md')
    const zh = read('README_zh.md')
    assert.match(en, /\[简体中文\]\(README_zh\.md\)/)
    const manifest = JSON.parse(read('manifest.json'))
    const verRe = manifest.version.replace(/\./g, '\\.')
    assert.match(en, new RegExp('Current version: \\*\\*' + verRe + '\\*\\*'))
    assert.match(en, /https:\/\/github\.com\/nomimimomo\/huameitang/)
    assert.match(en, /## Privacy & Network Disclosure/)
    assert.match(en, /AGPLv3/)
    assert.match(zh, /\[English\]\(README\.md\)/)
    assert.match(zh, new RegExp('当前版本为 \\*\\*' + verRe + '\\*\\*'))
    assert.match(zh, /## 1\.0 更新说明/)
    const jsonMatch = zh.match(/```json\r?\n([\s\S]*?)\r?\n```/)
    assert.ok(jsonMatch)
    const pack = JSON.parse(jsonMatch[1])
    assert.equal(pack.schemaVersion, 1)
    assert.ok(Array.isArray(pack.rules) && pack.rules.length === 3)
})
