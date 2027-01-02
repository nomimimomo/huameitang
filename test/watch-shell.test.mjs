import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('watch shell with synthetic host', async t => {
    const { chromium } = createRequire(import.meta.url)(process.env.WATCH_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ executablePath: process.env.WATCH_CHROME,
        args: ['--disable-background-networking', '--no-first-run'] });
    t.after(() => browser.close());
    for (const [width, height] of [[320,568],[390,844],[1440,900]]) {
        for (const light of [false,true]) await t.test(width + (light ? ' light' : ' dark'), async t => {
            const page = await browser.newPage({ viewport: {width,height}, hasTouch: true });
            t.after(() => page.close());
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.route('**/*', route => {
                const path = new URL(route.request().url()).pathname;
                if (path === '/') return route.fulfill({contentType:'text/html',body:
                    '<!doctype html><meta charset=utf-8><link rel=stylesheet href="/watch-shell.css">' +
                    '<div id=form_sheld style="position:fixed;bottom:0;height:64px"><textarea id=send_textarea></textarea></div>'});
                if (!['/watch-shell.css','/watch-shell.mjs','/audio-host.mjs','/gestures-theme.mjs','/i18n.mjs','/keyboard-ime.mjs','/mail-search-export.mjs'].includes(path)) return route.abort();
                return route.fulfill({ contentType:path.endsWith('css')?'text/css':'text/javascript',
                    body:readFileSync(new URL('..'+path,import.meta.url)) });
            });
            await page.goto('https://watch.invalid/');
            await page.evaluate(async light => {
                const {mountWatchShell} = await import('/watch-shell.mjs');
                const {getAudioHost} = await import('/audio-host.mjs');
                const bg = light ? '#eee' : '#222';
                document.body.style.cssText = '--SmartThemeBlurTintColor:'+bg+';--SmartThemeBodyColor:'+bg;
                const host = getAudioHost();
                const audio = host.audio;
                let playing = false, now = 0, timer;
                window.eventsSeen = [];
                host.subscribe((_,type)=>eventsSeen.push(type));
                Object.defineProperties(audio,{
                    paused:{get:()=>!playing}, currentTime:{get:()=>now/1000},
                    play:{value:()=>{playing=true; audio.dispatchEvent(new Event('play'));}},
                    pause:{value:()=>{playing=false; audio.dispatchEvent(new Event('pause'));}}
                });
                window.tick = ms => {
                    now += ms;
                    if (timer && now >= timer.at) timer.fn();
                    if (playing) audio.dispatchEvent(new Event('timeupdate'));
                };
                window.shell = mountWatchShell({
                    messages:{subscribe(fn){window.deliver = text=>fn({sender:'甲',text});}},
                    player:{getState:()=>({title:'合成测试'.repeat(20)})},
                    clock:{now:()=>now, set(fn,ms){timer={fn,at:now+ms};},clear(){timer=null;}},
                    send:()=>false,
                });
                window.checkAudio = ()=>audio===getAudioHost().audio && audio.isConnected &&
                    audio===document.querySelector('#hmt-audio-host > audio') && !audio.paused &&
                    audio.currentTime===now/1000 && document.querySelectorAll('audio').length===1;
                window.box = s => document.querySelector(s).getBoundingClientRect();
                window.focusOK = ()=>document.activeElement.id==='send_textarea';
                document.querySelector('#send_textarea').focus();
            },light);
            const face = page.locator('.hmt-face');
            const snap = async label => {
                const png = await page.screenshot();
                t.diagnostic(label+' '+createHash('sha256').update(png).digest('hex').slice(0,12));
            };
            const mobile = width <= 640;
            const rect = await face.boundingBox();
            assert.deepEqual([rect.width,rect.height,rect.y+rect.height],
                [mobile?148:184,mobile?44:48,height-80]);
            assert.equal(await face.evaluate(n=>getComputedStyle(n).color), light?'rgb(0, 0, 0)':'rgb(255, 255, 255)');
            if (mobile) assert.equal(await face.evaluate(n=>getComputedStyle(n).backdropFilter),'none');
            await page.getByLabel('播放').tap();
            assert.ok(await page.evaluate(()=>focusOK() && checkAudio()));
            await snap('watch');
            await page.evaluate(()=>{deliver('一');tick(4999);});
            assert.equal((await face.boundingBox()).width,Math.min(296,width-32));
            await page.evaluate(()=>tick(1));
            assert.equal((await face.boundingBox()).width,rect.width);
            await page.evaluate(()=>{deliver('二');tick(3000);deliver('三');tick(4499);});
            assert.match(await face.innerText(),/2 条/);
            await page.evaluate(()=>tick(1));
            assert.equal((await face.boundingBox()).width,rect.width);
            await page.evaluate(()=>{deliver('四');for(let i=0;i<4;i++){tick(2500);deliver('五');}tick(1999);});
            assert.match(await face.innerText(),/5 条/);
            await page.evaluate(()=>tick(1));
            assert.equal(await page.locator('.hmt-count').innerText(),'8');
            await page.evaluate(()=>deliver('<img>'.repeat(60)));
            await snap('notice');
            assert.ok(await page.evaluate(()=>box('.hmt-count').bottom<=box('.hmt-face').top &&
                box('.hmt-face').height===56 && !document.querySelector('.hmt-face img') &&
                [...document.querySelectorAll('.hmt-face,.hmt-watch button')].every(n=>n.tabIndex===-1)));
            await page.locator('[aria-live]').click();
            assert.ok(await page.locator('article span').count() > 0);
            assert.equal(await page.locator('article strong').count(), 0);
            assert.ok(await page.evaluate(()=>focusOK() && document.querySelector('.hmt-count').hidden));
            const click = name => page.getByRole('button',{name,exact:true}).click();
            for (const key of ['消息','聊角色']) {
                if (key==='聊角色') {
                    await click('返回');
                    await click('聊角色');
                }
                for (const full of mobile?[false,true]:[false]) {
                    if(full) await click('全屏');
                    const gaps = await page.evaluate(()=>{
                        const p=box('section'), h=box('header'), f=box('.hmt-page:not([hidden]) .hmt-feed');
                        const c=box('.hmt-page:not([hidden]) .hmt-compose'), n=box('nav');
                        if (innerWidth<=640 && (p.top!==0 || p.bottom!==innerHeight || p.width!==innerWidth))
                            throw Error('mobile app must cover the host');
                        if (document.querySelector('nav').children.length!==1 ||
                            document.querySelector('.hmt-mail-tools').getClientRects().length ||
                            document.querySelector('.hmt-handle').getClientRects().length)
                            throw Error('persistent toolbar or drawer');
                        const active=box('nav [aria-current=true]');
                        if (active.top-n.top!==8 || n.bottom-active.bottom!==8) throw Error('tab spacing');
                        const a=box('.hmt-page:not([hidden]) textarea'), b=box('.hmt-page:not([hidden]) .hmt-compose button');
                        if (p.left<0 || p.right>innerWidth || p.top<0 || n.bottom>innerHeight ||
                            a.height<34 || b.height<34 || f.height<=0 || !focusOK() || !checkAudio() ||
                            [...document.querySelectorAll('section,section *')].some(el=>el.scrollWidth>el.clientWidth+1 && el.clientWidth))
                            throw Error('layout, focus or audio');
                        return [h.left-p.left,f.top-h.bottom,c.top-f.bottom,n.top-c.bottom,b.left-a.right];
                    });
                    assert.deepEqual(gaps,[24,16,16,16,8]);
                    await snap(key+(full?' full':''));
                    if(full) await click('半屏');
                }
            }
            for(const label of ['返回','一起听','返回','创作','返回','设置','此刻','收起']) await click(label);
            assert.equal(await page.evaluate(()=>box('.hmt-face button span + span').left-box('.hmt-face button span').right),4);
            assert.ok(await page.evaluate(()=>{
                tick(100);
                const ok=focusOK() && checkAudio() && !eventsSeen.includes('pause');
                shell.destroy();
                const audio = document.querySelector('#hmt-audio-host audio');
                audio.dispatchEvent(new Event('pause'));
                audio.dispatchEvent(new Event('ended'));
                return ok && checkAudio() && ['play','pause','timeupdate','ended'].every(e=>eventsSeen.includes(e));
            }));
            assert.deepEqual(errors,[]);
        });
    }
});
