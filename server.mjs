import http from 'node:http';
import {randomBytes,timingSafeEqual,createHash,createHmac} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir,stat,rm,readdir} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {youtubeId,validYoutubeDuration} from './youtube.mjs';
import {position,transition,freeze,status,reconcile,START_BUFFER,LOW_BUFFER,youtubeOffset} from './sync.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const data=path.join(path.resolve(process.env.DATA_DIR||path.join(root,'data')),'rooms');
const hostKey=process.env.WATCHPARTY_HOST_KEY;
if(!hostKey || hostKey.length<16) throw Error('Set WATCHPARTY_HOST_KEY to a secret of at least 16 characters');
const keyHash=value=>createHash('sha256').update(value).digest();
const validKey=value=>typeof value==='string' && timingSafeEqual(keyHash(value),keyHash(hostKey));
const HOST_SESSION_TTL=7*24*60*60*1000;
const signHostSession=payload=>createHmac('sha256',hostKey).update('watchparty-host-session-v1:'+payload).digest('hex');
function issueHostSession(){
  const payload=(Date.now()+HOST_SESSION_TTL)+'.'+randomBytes(16).toString('hex');
  return payload+'.'+signHostSession(payload);
}
function validHostSession(value){
  if(typeof value!=='string'||!/^\d{13}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(value))return false;
  const [expires,nonce,signature]=value.split('.');
  const now=Date.now(),until=Number(expires);
  if(until<=now||until>now+HOST_SESSION_TTL)return false;
  return timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signHostSession(expires+'.'+nonce),'hex'));
}
await mkdir(data,{recursive:true,mode:0o700});
// Rooms are held in memory; directories from earlier runs cannot be resumed.
// Use a dedicated DATA_DIR for each running instance.
for(const entry of await readdir(data,{withFileTypes:true})){
  if(entry.isDirectory() && /^[A-F0-9]{10}$/.test(entry.name))
    await rm(path.join(data,entry.name),{recursive:true,force:true});
}
const rooms=new Map();
const token=()=>randomBytes(24).toString('hex');
const MAX_ROOMS=4;
const ROOM_IDLE=60*60*1000;
const json=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
const fail=(code,message)=>Object.assign(new Error(message),{code});
async function body(req){let s='';for await(const chunk of req){s+=chunk;if(s.length>16384)throw fail(413,'Request too large');}try{return JSON.parse(s||'{}');}catch{throw fail(400,'Invalid JSON');}}
function member(name,id){return {id,name:String(name||'Viewer').trim().slice(0,36)||'Viewer',last:Date.now(),report:null};}
function snapshot(r,id){const now=Date.now();return {code:r.code,host:id===r.host,phase:r.phase,position:r.position,startAt:r.startAt,rev:r.rev,wantPlay:r.wantPlay,video:r.video,processing:r.processing,progress:r.progress??null,error:r.error,now,bufferTarget:r.video?.kind==='youtube'?null:START_BUFFER,lowBuffer:r.video?.kind==='youtube'?null:LOW_BUFFER,members:[...r.members.values()].map(p=>({name:p.name,host:p.id===r.host,you:p.id===id,status:r.video?status(r,p,now):'Connected',ahead:p.report?.ahead||0,offset:r.video?.kind==='youtube'?youtubeOffset(r,p,now):null}))};}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.mp4':'video/mp4','.m4s':'video/iso.segment'};
async function sendFile(res,file){let s;try{s=await stat(file);}catch{throw fail(404,'File not found');}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':s.size,'Cache-Control':file.startsWith(data+path.sep)?'private, no-store':'no-cache'});await pipeline(createReadStream(file),res);}
const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');const parts=url.pathname.split('/').filter(Boolean);if(req.method==='GET'&&parts[0]!=='api'&&parts[0]!=='media'){const file=parts[0]==='app.js'?'app.js':parts[0]==='youtube-events.js'?'youtube-events.js':parts[0]==='style.css'?'style.css':'index.html';return await sendFile(res,path.join(root,'public',file));}
if(req.method!=='POST'||parts[0]!=='api')throw fail(404,'Not found');
if(parts[1]==='create'){const b=await body(req);const keyAuthorized=validKey(b.hostKey);if(!keyAuthorized&&!validHostSession(b.hostSession))throw fail(403,'Invalid or expired host access. Enter your host key.');if(rooms.size>=MAX_ROOMS)throw fail(409,'Room limit reached');let code;do{code=randomBytes(5).toString('hex').toUpperCase();}while(rooms.has(code));const id=token(),r={code,host:id,members:new Map([[id,member(b.name,id)]]),video:null,phase:'idle',position:0,startAt:0,rev:0,wantPlay:false,processing:false,deleting:false,lastActive:Date.now(),error:null};rooms.set(code,r);return json(res,200,{code,token:id,state:snapshot(r,id),...(keyAuthorized&&b.rememberHost===true?{hostSession:issueHostSession()}: {})});}
const r=rooms.get(parts[1]?.toUpperCase());if(!r)throw fail(404,'Room not found');const action=parts[2];if(action==='join'){const b=await body(req);if(r.members.size>=30)throw fail(409,'Room is full');const id=token();r.lastActive=Date.now();r.members.set(id,member(b.name,id));if(r.wantPlay&&r.phase==='playing')freeze(r);return json(res,200,{code:r.code,token:id,state:snapshot(r,id)});}
const id=req.headers['x-room-token'];let p=r.members.get(id);if(!p&&id===r.host){p=member('Host',id);r.members.set(id,p);}if(!p)throw fail(401,'Session expired. Rejoin the room.');p.last=Date.now();r.lastActive=p.last;if(action==='upload')throw fail(410,'Direct video uploads are no longer supported. Add a YouTube link.');
const b=await body(req);
if(action==='youtube'){
  if(id!==r.host)throw fail(403,'Host only');
  if(r.processing||r.deleting)throw fail(409,'Video is being processed');
  const videoId=youtubeId(b.url);
  if(!videoId)throw fail(400,'Enter a valid YouTube video link');
  r.deleting=true;
  try{
    r.video={id:token().slice(0,16),kind:'youtube',youtubeId:videoId,name:'YouTube video',duration:0};
    r.wantPlay=false;r.error=null;
    transition(r,'paused',0);
  }finally{r.deleting=false;}
  return json(res,200,snapshot(r,id));
}
if(action==='youtube-meta'){
  if(id!==r.host)throw fail(403,'Host only');
  if(r.video?.kind!=='youtube'||b.source!==r.video.id)throw fail(409,'Video changed');
  if(!validYoutubeDuration(b.duration))throw fail(400,'Use a prerecorded video up to three hours long');
  if(!r.video.duration){r.video.duration=b.duration;transition(r,'paused',0);}
  return json(res,200,snapshot(r,id));
}
if(action==='delete-video'){
  if(id!==r.host)throw fail(403,'Host only');
  if(r.processing||r.deleting)throw fail(409,'Video is being processed');
  if(!r.video)return json(res,200,snapshot(r,id));
  r.deleting=true;
  r.wantPlay=false;
  transition(r,'paused',position(r));
  try{
    r.video=null;r.error=null;
    transition(r,'idle',0);
  }finally{r.deleting=false;}
  return json(res,200,snapshot(r,id));
}
if(action==='heartbeat'){if(b.report&&typeof b.report==='object'){const s=b.report;p.report={rev:s.rev,source:s.source,enabled:s.enabled===true,stalled:s.stalled===true,viewHidden:s.viewHidden===true,error:s.error===true,sampledAt:Number.isFinite(s.sampledAt)?s.sampledAt:p.last,time:Number.isFinite(s.time)?s.time:0,ahead:Number.isFinite(s.ahead)?Math.max(0,Math.min(120,s.ahead)):0};}reconcile(r);return json(res,200,snapshot(r,id));}
if(action==='leave'){r.members.delete(id);reconcile(r);return json(res,200,{});}
if(action==='control'){if(id!==r.host)throw fail(403,'Host only');if(r.processing||r.deleting)throw fail(409,'Video is being processed');if(!r.video)throw fail(409,'Add a video first');if(!r.video.duration)throw fail(409,'Wait for video metadata');if(b.source!==undefined&&b.source!==r.video.id)throw fail(409,'Video changed');if(b.action==='play'){r.wantPlay=true;transition(r,'buffering',position(r)>=r.video.duration-.04?0:position(r));}else if(b.action==='pause'){r.wantPlay=false;transition(r,'paused',position(r));}else if(b.action==='seek'&&Number.isFinite(b.time)){transition(r,r.wantPlay?'buffering':'paused',Math.max(0,Math.min(r.video.duration,b.time)));}else throw fail(400,'Invalid control');return json(res,200,snapshot(r,id));}throw fail(404,'Not found');}catch(e){if(!res.headersSent)json(res,Number.isInteger(e.code)?e.code:500,{error:e.code?e.message:'Server error'});else res.end();if(!e.code)console.error(e);}});
setInterval(()=>{for(const r of rooms.values())reconcile(r);},200).unref();setInterval(()=>{
  const now=Date.now();
  for(const [code,r] of rooms){
    if(r.processing||r.deleting||now-r.lastActive<ROOM_IDLE)continue;
    r.deleting=true;
    rm(path.join(data,code),{recursive:true,force:true}).then(()=>rooms.delete(code)).catch(e=>{r.deleting=false;console.error('Room cleanup failed:',e.message);});
  }
},60000).unref();
server.requestTimeout=2*60*60*1000;const bindHost=process.env.BIND_HOST||'127.0.0.1';
server.listen(Number(process.env.PORT||3000),bindHost,()=>console.log('Watchparty running at http://'+bindHost+':'+(process.env.PORT||3000)));
