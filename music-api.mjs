import {songId} from './songs.mjs';
export function qrState(code) {
 if (typeof code !== 'number' && typeof code !== 'string') return 'unknown';
 switch(String(code)){
  case '800':return 'expired';
  case '801':return 'waiting';
  case '802':return 'confirm';
  case '803':return 'success';
  case '-460':case '-462':case '8821':return 'risk';
  default:return 'unknown';
 }
}
export function createMusicAPI({request=fetch,getHeaders}={}){
 async function call(path,{query={},body,signal}={}){
  const suffix=new URLSearchParams(query).toString();
  const timeout=AbortSignal.timeout(18000);
  const r=await request('/api/plugins/rainday-music'+path+(suffix?'?'+suffix:''),{
   method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
   headers:body?getHeaders():{Accept:'application/json'},credentials:'same-origin',cache:'no-store',redirect:'error',
   signal:signal?AbortSignal.any([signal,timeout]):timeout,
  });
  if(r.status===404||r.status===503)throw Error('Rainday 音乐服务未就绪，请先确认它已启动。');
  const data=await r.json().catch(()=>null);
  if(path==='/login/check' && qrState(data?.code)==='risk')return {code:data.code};
  if(r.status===401||r.status===403)throw Error('酒馆登录或音乐服务授权无效，请检查后重试。');

  if(!r.ok||!data||data.ok===false)throw Error('网易云音乐服务暂不可用。');
  return data;
 }
 function validId(id){const value=songId(id);if(!value)throw Error('歌曲或歌单编号无效。');return value;}
 return {
  account:signal=>call('/account',{signal}),
  start:signal=>call('/login/qr',{body:{},signal}),
  poll:(key,signal)=>call('/login/check',{body:{key},signal}),
  logout:()=>call('/logout',{body:{}}),
  search:q=>call('/search',{query:{q,type:'song',offset:0,limit:16}}),
  library:()=>call('/playlists',{query:{offset:0,limit:20}}),
  playlist:id=>call('/playlist',{query:{id:validId(id),offset:0,limit:80}}),
  song:id=>call('/song',{query:{id:validId(id)}}),
 };
}
