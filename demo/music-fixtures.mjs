// Only imported by the isolated demo entry. All music and responses are local.
function melody(notes, beat){
 const hz=16000, samples=hz*36
 const wav=new ArrayBuffer(44+samples*2), v=new DataView(wav)
 function tag(i,s){for(const c of s)v.setUint8(i++,c.charCodeAt(0))}
 tag(0,'RIFF');v.setUint32(4,wav.byteLength-8,true);tag(8,'WAVEfmt ')
 v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true)
 v.setUint32(24,hz,true);v.setUint32(28,hz*2,true);v.setUint16(32,2,true)
 v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,samples*2,true)
 for(let i=0;i<samples;i++){
  const t=i/hz, n=Math.floor(t/beat), u=t-n*beat
  const phase=2*Math.PI*notes[n%notes.length]*u
  const env=Math.min(1,u*60,(beat-u)*25)*Math.exp(-2*u)
  v.setInt16(44+i*2,Math.round(2900*env*(Math.sin(phase)+0.18*Math.sin(phase*2))),true)
 }
 return URL.createObjectURL(new Blob([wav],{type:'audio/wav'}))
}
export function createMusicDemo({missing=false,delay=850}={}){
 const tracks=['晴天站台','试听片段','夜航'].map((title,i)=>({title,id:String(i+1),artist:'本地合成'}))
 const characters=[{name:'甲 · 小舟',description:'今天只想听慢歌，明确不喜欢晴天站台。'},{name:'乙 · 夏禾',description:'喜欢晴天站台的轻快感。'}]
 let characterId=0,loggedIn=false,active=false
 const urls=new Map()
 const ctx=()=>({characters,characterId,chatId:'fixture-'+characterId,chat:[{mes:'想听《晴天站台》这首歌。'}]})
 const profiles=()=>[{id:'local-only',name:'模拟连接'}]
 function picker(parent){
  const sel=document.createElement('select')
  sel.append(new Option('模拟连接 · 无网络','local-only'))
  sel.value='local-only';parent.append(sel);return sel
 }
 const api={
  async account(){if(missing)throw Error('模拟服务缺失，其他页面仍可使用。');return {loggedIn,profile:{nickname:'虚构听众'}}},
  async start(){active=true;return {key:'fake',qrImage:'data:image/png;base64,iVBORw0KGgo='}},
  async poll(key){if(!active||key!=='fake')return {code:800};active=false;loggedIn=true;return {code:803}},
  async logout(){loggedIn=false;active=false},
  async search(q){return {items:tracks.filter(t=>(t.title+' '+t.artist).includes(q))}},
  async library(){return {items:[{id:'12',title:'模拟歌单'}]}},
  async playlist(){return {items:tracks}},
  async song(id){
   if(!['1','3'].includes(id))return {playable:false,trial:true}
   if(!urls.has(id))urls.set(id,id==='1'?melody([392,494,587,659,587,494,440,523],.3):melody([262,330,392,294,220,262,330,247],.75))
   return {playable:true,url:urls.get(id)}
  }
 }
 for(const method of Object.keys(api))if(missing)api[method]=async()=>{throw Error('模拟服务缺失，其他页面仍可使用。')}
 return {ctx,key:()=>ctx().chatId,profiles,picker,api,tracks,swap(){characterId=1-characterId},
  resolve:url=>[...urls.values()].includes(url)?url:'',
  async ask(id,messages,max){
   if(id!=='local-only')throw Error('仅限模拟连接')
   const {character,title}=JSON.parse(messages[1].content)
   await new Promise(resolve=>setTimeout(resolve,delay))
   if(max===100)return JSON.stringify(tracks[2])
   const skip=character.description.includes('明确不喜欢'+title)
   return JSON.stringify(skip?{decision:'skip',taste:'dislike',reaction:'今天想听点慢的'}:{decision:'keep',taste:'like',reaction:'这首很合我心意。'})
  },
  destroy(){for(const url of urls.values())URL.revokeObjectURL(url);urls.clear()}
 }
}
