const normalize=v=>String(v??'').normalize('NFKC').replace(/[\u200b-\u200d]/g,'').trim();
const field=v=>normalize(v).replace(/^[《「『]|[》」』]$/g,'').slice(0,90);
export function songsFromText(raw){
 const result=[],seen=new Set(),text=String(raw??'').slice(-24000);
 function add(a,b,action){
  const title=field(a),artist=field(b),key=[title,artist].join('-').toLowerCase();
  if(!title||seen.has(key)||result.length>=8)return;
  seen.add(key);result.push({title,artist,action:action==='切歌'?'replace-next':'queue'});
 }
 for(const match of text.matchAll(/<ring\b[^<>]*>([\s\S]{0,1600}?)<\/ring>/gi)){
  const song=match[1].match(/^\s*(?:歌曲|切歌|点歌)\s*[：:]\s*(.+)$/m);
  if(!song)continue;
  const [title,...parts]=song[1].split(/\s+(?:-|—|–|－)\s+/);
  const explicit=match[1].match(/^\s*(?:操作|动作)\s*[：:]\s*(切歌|点歌)\s*$/m)?.[1];
  add(title,parts.join(' - '),explicit??song[0].trim().slice(0,2));
 }
 const plain=text.replace(/<ring\b[^<>]*>[\s\S]*?(?:<\/ring>|$)/gi,'');
 for(const m of plain.matchAll(/(?:播放|点播|点一首|切(?:歌)?到|切(?:了|成)|放起(?:了)?|放一首|响起(?:了)?|听一首|听过|在听|听着|想听|听到|爱听|听|点歌[：:]?|这首歌|歌曲[：:]?|唱起|单曲循环)\s*(?:一首\s*)?(?:([^，。；！？\n《]{1,24})的\s*)?《([^》\n]{1,70})》/gu)){
  add(m[2],m[1]??'',m[0].startsWith('切')?'切歌':'点歌');
 }
 for(const m of plain.matchAll(/《([^》\n]{1,70})》\s*(?:这首歌|的(?:歌词|旋律|副歌|前奏)|在耳机里响起)/gu)){
  if(!result.some(t=>t.title===field(m[1])))add(m[1],'','点歌');
 }
 return result;
}
export function songId(value){const id=String(value??'');return /^\d{1,20}$/.test(id)?id:'';}
export function audioUrl(value){try{const u=new URL(value);return (/^https?:$/.test(u.protocol)&&!u.username&&!u.password&&/(^|\.)(music\.126\.net|music\.163\.com|music\.127\.net)$/i.test(u.hostname))?u.href:'';}catch{return '';}}
export function accountQr(value){return /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]{1,1500000}$/i.test(String(value??''))?value:'';}
export function createQueue(){
 let rows=[];
 return {put(song,behavior='queue'){
  if(!song?.id)return;
  rows=rows.filter(x=>x.song.id!==song.id);
  if(behavior==='replace-next'){rows=rows.filter(x=>x.behavior!=='replace-next');rows.unshift({song,behavior});}
  else rows.push({song,behavior});
  rows=rows.slice(0,40);
 },list:()=>rows.map(x=>x.song),take:id=>{rows=rows.filter(x=>x.song.id!==id);}};
}

