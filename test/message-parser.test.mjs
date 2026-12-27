import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessages } from '../message-parser.mjs';

const ctx = Object.freeze({ name1: '小梨', userPersonaName: '阿梨' });
function parse(mes, options = {}) {
    const floor = Object.freeze({ mes, extra: Object.freeze({ display_text: '无关' }), ...options });
    const before = JSON.stringify(floor);
    const result = parseMessages(floor, ctx);
    assert.equal(JSON.stringify(floor), before);
    return result;
}
const sms = '<SMS>From: 松原 To: 小梨 Message: 到了</SMS>';
const wx = '[微信|松原->我|18:01]到了';
const html = '<div class="phone-chat"><span class="sender">松原</span><p class="bubble">到了</p></div>';
const social = body => '<shrimp_social>' + body + '</shrimp_social>';
function check(block, text = '到了', options) {
    const mes = '🌙开场剧情\r\n' + block + '\r\n结尾剧情。';
    const rows = parse(mes, options);
    assert.deepEqual(rows.map(r => [r.sender, r.text, r.direction, r.unread]), [['松原', text, 'incoming', true]]);
    const [{ rawStart, rawEnd }] = rows;
    assert.equal(mes.slice(rawStart, rawEnd), block);
    assert.equal(mes.slice(0, rawStart) + mes.slice(rawEnd), '🌙开场剧情\r\n\r\n结尾剧情。');
}

test('同楼混合，原始顺序、重复内容、他人私聊与首尾剧情', () => {
    const other = '[微信|甲->乙|18:02]秘密';
    const mes = ['开场剧情', wx, sms, other, '结尾剧情'].join('\n');
    const rows = parse(mes);
    assert.deepEqual(rows.map(m => [m.occIndex, m.source, m.sender, m.text, m.time, mes.slice(m.rawStart,m.rawEnd)]),
        [[0,'L2','松原','到了','18:01',wx], [1,'L1','松原','到了','',sms]]);
    let rest = mes;
    for (const m of rows.reverse()) rest = rest.slice(0,m.rawStart) + rest.slice(m.rawEnd);
    assert.equal(rest, '开场剧情\n\n\n' + other + '\n结尾剧情');
});

for (const [name, block, text, options] of [
    ['正则关闭', sms, '到了', { extra: Object.freeze({}) }],
    ['孤立反斜杠', social('{"sender":"松原","content":"到\\家"}'), '到\\家'],
    ['漏闭合', '<SMS>From: 松原<br>Message: 到了'],
    ['空白吞没', '<ECHPHONE><ECHTIME>18:00</ECHTIME><ECHFROM>松原</ECHFROM>到了</ECHPHONE>', '到了', { extra: Object.freeze({ display_text: '' }) }],
    ['四空格代码块乱码', html, '到了', { extra: Object.freeze({ display_text: '<pre><code>乱码</code></pre>' }) }],
    ['尾逗号和缺括号', social('{"messages":[{"sender":"松原","content":"到了",},')],
    ['字段降级', social('{"sender":"松原" "content":"到了"}')],
    ['引用', '> 📱 **松原**：到了'],
    ['引用协议', '> [微信] 松原→阿梨: 到了'],
    ['围栏', '\x60\x60\x60json\n{"sender":"松原","receiver":"你","content":"到了"}\n\x60\x60\x60'],
]) test(name, () => {
    if (name === '四空格代码块乱码') {
        const raw = '前\n    ' + block + '\n后';
        const rows = parse(raw, options);
        assert.deepEqual(rows.map(r => [r.text, raw.slice(r.rawStart,r.rawEnd)]), [['到了',block]]);
        assert.equal(raw.slice(0,rows[0].rawStart)+raw.slice(rows[0].rawEnd),'前\n    \n后');
    } else check(block, text, options);
});

for (const tag of ['status','forum','moments','think','reasoning']) {
    test(tag, () => assert.deepEqual(parse('<'+tag+'>\n'+wx+'\n'+sms+'</'+tag+'>\n'+wx).map(r=>r.source), ['L2']));
}
for (const title of ['小剧场','番外','幕后','BTS','上帝视角','查手机','窥屏']) {
    test(title, () => assert.deepEqual(parse('<details><summary>'+title+'</summary>\n'+html+'\n'+wx+'\n</details>'), []));
}
for (const sample of [
    '[状态|好感度:88|'+wx+']', 'HP:50 '+sms, 'MP:30 '+sms, '衣着：白 '+sms,
    '1L '+wx,'2楼 '+wx,'#1 '+sms,'点赞 转发 评论 '+wx,'热搜 '+wx,'朋友圈 '+wx,
    '「'+wx+'」','“'+sms+'”','"'+wx+'"','[松原：到了]','> **松原**：到了','手机响了，松原说到了。',
    '[微信|甲->乙|12:00]你好','[群聊|秘密小群|甲]你好', '> 📱 甲→乙：你好',
    '<SMS>From: 松原 Receiver: 乙 Message: '+wx+'</SMS>',
    html.replace('<span','<h3 class="title">甲 ↔ 乙</h3><span'),
    social('{"sender":"松原" "to":"乙","content":"到了"}'),
    '{"sender":"松原","content":"到了"}',
]) test('排除 '+sample.slice(0,24), () => assert.deepEqual(parse(sample), []));

for (const alias of ['我','你','USER','{{user}}','小梨','阿梨']) {
    test('别名 '+alias, () => {
        check('[微信|松原->'+alias+']到了');
        const row = '[微信|'+alias+'->松原]到了';
        assert.deepEqual(parse(row), []);
        assert.deepEqual(parse(row,{is_user:true}).map(m=>[m.direction,m.unread]), [['outgoing',false]]);
    });
}
test('群成员与显式收件人冲突、AI 代发、同块混合', () => {
    const raw = JSON.stringify({ conversations: {
        a:{members:['甲','乙']}, b:{members:['我','甲','乙'],name:'朋友群'}, c:{members:['我','松原']}
    }, messages: [
        {sender:'甲',conversationId:'a',content:'秘密'},
        {sender:'甲',conversationId:'b',content:'集合'},
        {sender:'乙',conversationId:'b',to:'甲',content:'秘密'},
        {sender:'我',conversationId:'b',content:'代发'},
        {sender:'松原',conversationId:'c',content:'到了'},
    ] });
    assert.deepEqual(parse(raw).map(m=>[m.direction,m.text,m.group]), [['group','集合','朋友群'],['incoming','到了','']]);
    assert.deepEqual(parse(raw,{is_system:true}), []);
});
test('完全相同的两条保持独立位置', () => assert.deepEqual(parse(wx+'\n'+wx).map(m=>m.rawStart), [0,wx.length+1]));

for (const label of ['状态','论坛','朋友圈','小剧场']) {
    test('跨行排除 '+label, () => {
        const raw = '['+label+'|HP:3]\n'+wx+'\n[/'+label+']\n'+sms;
        assert.deepEqual(parse(raw).map(m=>raw.slice(m.rawStart,m.rawEnd)),[sms]);
    });
}
test('HTML 同容器多条气泡，继承标题、收件人和对齐方向', () => {
    const row = html.replace('phone-chat','row');
    const box = '<section class="chat">'+row+row.replace('到了','等你')+'</section>';
    assert.deepEqual(parse(box).map(m=>m.text), ['到了','等你']);
    assert.deepEqual(parse(box.replace('chat','chat right')), []);
    assert.deepEqual(parse(box.replace('class=', 'data-to="乙" class=')), []);
    assert.deepEqual(parse(box.replace('><div','><h3>甲 ↔ 乙</h3><div')), []);
});
test('残缺收件人不能降级成发给我', () => {
    for (const bad of ['"to":乙','"receiver":','"to":null','"to":""']) {
        assert.deepEqual(parse(social('{"sender":"甲","content":"你好",'+bad+'}')), []);
    }
    assert.deepEqual(parse('<SMS>From: 甲 To: Message: 到了</SMS>'), []);
});
test('会话成员表和消息成员表冲突，拒收', () => {
    assert.deepEqual(parse(JSON.stringify({ conversations:{a:{members:['甲','乙']}},
        messages:[{conversationId:'a',members:['甲','我'],sender:'甲',content:'秘密'}] })), []);
});
test('明确通信单聊和群聊，排除隐秘群聊', () => {
    const row = {sender:'甲',content:'集合'};
    assert.deepEqual(parse(JSON.stringify({...row,type:'sms'})).map(x=>x.direction),['incoming']);
    assert.deepEqual(parse('[群聊|同学群|甲]集合').map(x=>x.group),['同学群']);
    for (const flags of [{secret:true},{includesUser:false},{members:['甲','乙']}]) {
        assert.deepEqual(parse(JSON.stringify({...row,groupName:'同学群',...flags})),[]);
    }
});
test('多行漏闭合保留下一行剧情', () => check('<SMS>\nFrom: 松原\nMessage: 到了'));
test('协议头与内容分行', () => check('[微信|松原->我|18:01]\n到了'));
test('同一行相邻协议不吞掉他人私聊或空格', () => {
    const raw = wx+'  <SMS>From: 甲 To: 乙 Message: 秘密</SMS>结尾剧情';
    assert.deepEqual(parse(raw).map(m=>[m.text,raw.slice(m.rawStart,m.rawEnd)]), [['到了',wx]]);
});

test('duobi groups inherit membership and targets', () => {
    const messages = [{sender:'A',content:'ok'}, {sender:'A',text:'ok'},
        {sender:'user',text:'fake'}, {sender:'A',receiver:'B',text:'private'}];
    const groups = [{conversationId:'room',messages}, {conversationId:'hidden',members:['A','B'],messages},
        {conversationId:'private',to:'B',messages}, {conversationId:'secret',includesUser:false,messages}];
    const rows = parse('<shrimp_social>'+JSON.stringify({groups})+'</shrimp_social>');
    assert.deepEqual(rows.map(x=>[x.group,x.text,x.occIndex]), [['room','ok',0],['room','ok',1]]);
});
for (const tag of ['msg','wechat','message','phone']) test(tag+' attributes', () => {
    const wrap = attrs => '<'+tag+' '+attrs+'>ok<br>again</'+tag+'>';
    const [row] = parse(wrap('from="A" to="user" time="12:00" group="room"'));
    assert.deepEqual([row.sender,row.text,row.time,row.group],['A','ok\nagain','12:00','room']);
    assert.equal(parse(wrap("sender='A' receiver='user'"))[0].direction,'incoming');
    for (const attrs of ['from="A" to="B"', 'sender="user"', 'from="A" receiver="B" to="user"',
        'sender="A" to=B', 'from="A" sender="B"', 'time="12"']) assert.deepEqual(parse(wrap(attrs)),[]);
});
