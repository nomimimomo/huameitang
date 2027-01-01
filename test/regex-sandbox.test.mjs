import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { registerHooks } from 'node:module';
import { listRegex, previewRegexSafe } from '../regex-preview.mjs';
import { WRITE_VARIABLE_MACROS, SIDE_EFFECT_MACROS, sanitizeDepth, parseFindRegex,
    evaluateReadOnlyMacros, runRegexInWorker } from '../regex-sandbox.mjs';

test('script order, avatar and per-API preset permissions, depth copies', () => {
    const script = Object.freeze({ disabled:true, minDepth:NaN, maxDepth:3 });
    const settings = { regex:[script], character_allowed_regex:['a.png'], preset_allowed_regex:{api:['test']} };
    const ctx = { extension_settings:settings, characterId:0, characters:[{
        avatar:'a.png', data:{extensions:{regex_scripts:[script]}},
    }], getPresetManager:()=>({apiId:'api',getSelectedPresetName:()=>'test'}) };
    const engine = { getPresetRegexScripts:()=>[script] };
    const scopes = () => listRegex(ctx,engine).map(x=>x.scope);
    assert.deepEqual(scopes(), ['global','character','preset']);
    for (const row of listRegex(ctx,engine)) {
        assert.notEqual(row.script,script);
        assert.deepEqual(row.script,{disabled:true,minDepth:null,maxDepth:3});
    }
    assert.ok(Number.isNaN(script.minDepth));
    ctx.groupId=0;
    assert.deepEqual(scopes(), ['global','preset']);
    ctx.groupId=null;
    settings.character_allowed_regex=[];
    settings.preset_allowed_regex={other:['test']};
    assert.deepEqual(scopes(), ['global']);
    engine.getPresetRegexScripts=()=>[];
    settings.preset_allowed_regex={api:['test']};
    assert.deepEqual(scopes(), ['global']);
    for (const v of [null,undefined,'',' ',NaN,Infinity,1.5,false]) assert.equal(sanitizeDepth(v),null);
    for (const v of [-1,0,5]) assert.equal(sanitizeDepth(v),v);
});

const writes = ['var','globalvar'].flatMap(v=>[
    'set'+v,'add'+v,'inc'+v,'dec'+v,'delete'+v,'flush'+v,'set'+v+'key','set'+v+'index',
]);
const effects = [...writes,'banned','pick'];
test('inline, nested arguments and paired blocks are inert', () => {
    assert.equal(evaluateReadOnlyMacros('{{unknown::{{setvar::x::1}}}}').text,'{{unknown::}}');
    assert.deepEqual([...WRITE_VARIABLE_MACROS].sort(),writes.slice().sort());
    for (const name of effects) {
        assert.ok(SIDE_EFFECT_MACROS.includes(name));
        const vars = {localVars:{x:'L'},globalVars:{x:'G'},user:'U',char:'C'};
        const before = structuredClone(vars);
        const source = '{{'+name+'::x::{{char}}}}{{'+name+'}}hidden{{/'+name+'}}';
        const result = evaluateReadOnlyMacros(source+'{{user}}{{char}}{{getvar::x}}{{getglobalvar::x}}',vars);
        assert.equal(result.text,'UCLG');
        assert.equal(result.hasSideEffects,true);
        assert.ok(result.intercepted.includes(name));
        assert.deepEqual(vars,before);
    }
});

test('all three script fields independently intercept every write and alias', async () => {
    const ctx={chat_metadata:{variables:{k:'a.b'}},extension_settings:{variables:{global:{x:'G'}}},
        chat:[{mes:'!a.b! !axb!',extra:{keep:true}}],name1:'U',name2:'C'};
    const before=structuredClone(ctx);
    for (const field of ['findRegex','replaceString','trimStrings']) {
        for (const mode of [1,2]) {
            const commands=effects.map(n=>'{{'+n+'::x::1}}{{'+n+'}}hidden{{/'+n+'}}').join('');
            const script={disabled:true,substituteRegex:mode,findRegex:'/(!{{getvar::k}}!)/g',
                replaceString:'{{user}}{{char}}{{getglobalvar::x}}:{{match}}/$1',trimStrings:['!']};
            if (field==='trimStrings') script.trimStrings[0]+=commands;
            else script[field]=commands+script[field];
            const copy=structuredClone(script);
            const r=await previewRegexSafe(ctx,script,0,{allowSyncFallback:true,WorkerCtor:null});
            assert.deepEqual(r.intercepted,effects);
            assert.equal(r.html,'UCG:a.b/a.b '+(mode===1?'UCG:axb/axb':'!axb!'));
            assert.deepEqual(script,copy);
            assert.deepEqual(ctx,before);
        }
    }
});

test('invalid regex or flags rejected, escaped slash preserved',()=>{
    for(const s of ['',null,'//g','/(/','/a/gg','/a/z','/a']) assert.equal(parseFindRegex(s),null);
    assert.deepEqual(parseFindRegex('/a\\/b/gi'),{pattern:'a\\/b',flags:'gi'});
});

function harness(mode) {
    const events=[];
    const urlApi={
        createObjectURL(blob){events.push('create');return blob},
        revokeObjectURL(blob){assert.ok(blob instanceof Blob);events.push('revoke')},
    };
    class WorkerCtor {
        constructor(blob,...options) {
            assert.deepEqual(options,[]);
            if(mode==='blocked') throw new DOMException('blocked','SecurityError');
            this.blob=blob;
        }
        async postMessage(data) {
            const code=await this.blob.text();
            const shim="const {parentPort:p}=require('node:worker_threads');const self={postMessage:x=>p.postMessage(x)};";
            this.worker=new Worker(shim+code+';p.on("message",data=>self.onmessage({data}));',{eval:true});
            this.worker.on('message',data=>this.onmessage({data}));
            this.worker.on('error',error=>this.onerror({error}));
            this.worker.postMessage(data);
        }
        terminate(){ events.push('terminate'); this.worker?.terminate(); }
    }
    return { WorkerCtor,urlApi,events };
}

test('classic Blob code executes off thread and releases resources',async()=>{
    const h=harness();
    const r=await runRegexInWorker({...h,pattern:'(ab!)',input:'ab! ab!',trimStrings:['!'],
        replaceString:'[$1]',timeoutMs:3000});
    assert.deepEqual(r,{ok:true,matched:true,html:'[ab] [ab]'});
    assert.deepEqual(h.events,['create','terminate','revoke']);
});
test('default deadline terminates expensive worker and revokes URL',async()=>{
    const h=harness();
    const r=await runRegexInWorker({...h,pattern:'^(a+)+$',input:'a'.repeat(60)+'!'});
    assert.deepEqual(r,{ok:false,reason:'TIMEOUT'});
    assert.deepEqual(h.events,['create','terminate','revoke']);
});
test('no implicit fallback and no SecurityError fallback even when opted in',async()=>{
    const h=harness('blocked');
    const data={input:'a',pattern:'a'};
    assert.deepEqual(await runRegexInWorker({...data,WorkerCtor:null}),{ok:false,reason:'NO_WORKER'});
    assert.deepEqual(await runRegexInWorker({...data,...h,allowSyncFallback:true}),{ok:false,reason:'CSP_BLOCKED'});
    assert.deepEqual(h.events,['create','revoke']);
});

test('status preview button ignores stale floor and displays isolated result and warnings',async t=>{
    const hooks=registerHooks({resolve(id,context,next){
        if(id==='/scripts/extensions/regex/engine.js') return {shortCircuit:true,url:'data:text/javascript,export default {}'};
        return next(id,context);
    }});
    t.after(()=>hooks.deregister());
    class Element {
        children=[];
        setAttribute(k,v){this[k]=v}
        append(...items){this.children.push(...items)}
        add(item){this.value??=item.value;this.append(item)}
        replaceChildren(...items){this.children=items}
    }
    const pending=[];
    const ctx={chat:[{mes:'one'},{mes:'two'}],extensionSettings:{regex:[
        {scriptName:'test',findRegex:'/./g',replaceString:'{{setvar::x::1}}a'},
    ]}};
    const mocks={
        SillyTavern:{getContext:()=>ctx},document:{createElement:()=>new Element()},
        window:{addEventListener(){},removeEventListener(){}},
        Option:class {constructor(label,value){this.value=String(value)}},
        Worker:class {postMessage(data){pending.push(()=>this.onmessage({data:{ok:true,matched:true,html:data.input+'!'}}))}
            terminate(){}},
    };
    for(const [k,v] of Object.entries(mocks)){
        const prev=Object.getOwnPropertyDescriptor(globalThis,k);
        t.after(()=>{if(prev) Object.defineProperty(globalThis,k,prev);else delete globalThis[k]});
        globalThis[k]=v;
    }
    const {mountStatus}=await import('../status.js');
    const root=new Element();
    const view=mountStatus(root);
    await view.refresh();
    const [,,floors,button,,hint,result]=root.children;
    const old=button.onclick();
    floors.value='1';
    floors.onchange();
    const current=button.onclick();
    pending[1]();
    await current;
    pending[0]();
    await old;
    assert.match(hint.textContent,/只读预览已拦截写变量宏：setvar/);
    assert.equal(result.children[0].sandbox,'');
    assert.ok(result.children[0].srcdoc.endsWith('two!'));
    globalThis.Worker=harness('blocked').WorkerCtor;
    await button.onclick();
    assert.match(hint.textContent,/当前网络策略禁止 Worker 沙箱，已跳过高风险正则执行/);
    assert.equal(result.children.length,0);
    globalThis.Worker=mocks.Worker;
    await button.onclick();
    assert.match(hint.textContent,/正则执行超时（疑似 ReDoS），已中止预览/);
    view.destroy();
});
