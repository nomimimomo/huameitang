import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { listRegex, previewRegex, sandboxAttributes, receiveHeight } from '../regex-preview.mjs';

test('legacy and preset, copy only, actual input or no match', () => {
    const script = Object.freeze({disabled:true});
    const ctx = {extensionSettings:{regex:[script]}, characterId:0,
        characters:[{data:{extensions:{regex_scripts:[script]}}}],chat:[{mes:'abc'}]};
    const before = JSON.stringify(ctx);
    const engine = { runRegexScript(copy, raw) {
        assert.notEqual(copy,script);
        assert.equal(copy.disabled,false);
        return raw.replace('a','A');
    }};
    assert.equal(listRegex(ctx,engine).length,2);
    engine.SCRIPT_TYPES = {PRESET:2};
    engine.getScriptsByType = type => type === 2 ? [script] : [];
    assert.equal(listRegex(ctx,engine).length,3);
    assert.deepEqual(previewRegex(ctx,engine,script,0),{matched:true,html:'Abc'});
    engine.runRegexScript = (_,raw) => raw;
    assert.equal(previewRegex(ctx,engine,script,0).matched,false);
    assert.equal(JSON.stringify(ctx),before);
});

test('static default, height accepts only same frame finite numbers', () => {
    const attrs = sandboxAttributes('<script>1</script>');
    assert.equal(attrs.sandbox,'');
    assert.equal(attrs.referrerpolicy,'no-referrer');
    assert.match(attrs.srcdoc,/script-src 'none'/);
    assert.equal(sandboxAttributes('',true).sandbox,'allow-scripts');
    const source = {};
    const frame = {contentWindow:source, style:{}};
    for (const data of ['42',NaN,Infinity,-1,{}]) receiveHeight(frame,{source,data});
    receiveHeight(frame,{source:{},data:100});
    assert.equal(frame.style.height,undefined);
    receiveHeight(frame,{source,data:999});
    assert.equal(frame.style.height,'600px');
});

test('headless CSP blocks data fetch and parent DOM', {skip: !process.env.HMT_CHROME}, t => {
    const dir=mkdtempSync(join(tmpdir(),'hmt-csp-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
    const attrs = sandboxAttributes(`<script>
        let isolated = false;
        try { parent.document.title = 'bad'; } catch { isolated = true; }
        fetch('data:text/plain,probe').catch(() => parent.postMessage(isolated,'*'));
    </script>`,true);
    const html = `<body><script>
        const f = document.createElement('iframe');
        onmessage = e => {
            if (e.source === f.contentWindow && e.data === true) document.body.textContent='PASS';
        };
        for(const [k,v] of Object.entries(${JSON.stringify(attrs).replaceAll('<','\\u003c')})) f.setAttribute(k,v);
        document.body.append(f);
    </script>`;
    const result = spawnSync(process.env.HMT_CHROME, [
        '--headless','--user-data-dir='+dir,'--disable-background-networking','--no-first-run','--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND','--virtual-time-budget=2000','--dump-dom',
        'data:text/html,' + encodeURIComponent(html),
    ], {encoding:'utf8',timeout:20000,windowsHide:true});
    assert.equal(result.status,0,result.error?.message ?? result.stderr.slice(-300));
    assert.match(result.stdout,/<body>PASS<\/body>/);
});