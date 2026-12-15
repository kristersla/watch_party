import http from 'node:http';
import {randomBytes,timingSafeEqual,createHash,createHmac} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdir,readFile,stat,rm,readdir} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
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
const limit=10*1024**3;
const QUALITY_PRESETS = new Map([
  ['720p', {width:1280,height:720,maxrate:'3M',bufsize:'6M'}],
  ['1080p', {width:1920,height:1080,maxrate:'5M',bufsize:'10M'}],
  ['1440p', {width:2560,height:1440,maxrate:'10M',bufsize:'20M'}],
]);
const execFileAsync=promisify(execFile);
const MAX_ROOMS=4;
const MAX_DURATION=3*60*60;
const ROOM_IDLE=60*60*1000;
let uploadInProgress=false;
const json=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
const fail=(code,message)=>Object.assign(new Error(message),{code});
async function body(req){let s='';for await(const chunk of req){s+=chunk;if(s.length>16384)throw fail(413,'Request too large');}try{return JSON.parse(s||'{}');}catch{throw fail(400,'Invalid JSON');}}
function member(name,id){return {id,name:String(name||'Viewer').trim().slice(0,36)||'Viewer',last:Date.now(),report:null};}
function snapshot(r,id){const now=Date.now();return {code:r.code,host:id===r.host,phase:r.phase,position:r.position,startAt:r.startAt,rev:r.rev,wantPlay:r.wantPlay,video:r.video,processing:r.processing,progress:r.progress??null,error:r.error,now,bufferTarget:r.video?.kind==='youtube'?null:START_BUFFER,lowBuffer:r.video?.kind==='youtube'?null:LOW_BUFFER,members:[...r.members.values()].map(p=>({name:p.name,host:p.id===r.host,you:p.id===id,status:r.video?status(r,p,now):'Connected',ahead:p.report?.ahead||0,offset:r.video?.kind==='youtube'?youtubeOffset(r,p,now):null}))};}
async function probeInput(input){
  const common=['-v','error','-protocol_whitelist','file,pipe'];
  try{
    const {stdout}=await execFileAsync('ffprobe',[...common,'-show_streams','-show_format','-of','json',input],{timeout:30000,maxBuffer:1024*1024});
    return JSON.parse(stdout);
  }catch(e){
    console.warn('Detailed FFprobe inspection failed:',String(e.stderr||e.message).slice(0,1000));
    try{
      const {stdout}=await execFileAsync('ffprobe',[...common,'-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',input],{timeout:30000,maxBuffer:16384});
      return {format:{duration:stdout.trim()}};
    }catch(error){
      console.warn('FFprobe duration inspection failed:',String(error.stderr||error.message).slice(0,1000));
      return null;
    }
  }
}
async function progressiveSource(video,input){
  if(video.field_order==='progressive')return true;
  if(video.field_order&&!['unknown','unspecified'].includes(video.field_order))return false;
  // FFprobe 4.2 can omit stream field order for progressive MP4 files.
  // Inspect a bounded sample of decoded frames rather than assuming it is progressive.
  try{
    const {stdout}=await execFileAsync('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-threads','1','-select_streams','v:0','-read_intervals','%+#48','-show_frames','-show_entries','frame=interlaced_frame','-of','json',input],{timeout:30000,maxBuffer:65536});
    const frames=JSON.parse(stdout).frames;
    const progressive=Array.isArray(frames)&&frames.length>0&&frames.every(frame=>frame.interlaced_frame===0||frame.interlaced_frame==='0');
    console.log('Fast preparation field-order sample:',progressive?'progressive ('+frames.length+' frames)':'unknown or interlaced');
    return progressive;
  }catch(e){
    console.warn('Field-order sample failed:',String(e.stderr||e.message).slice(0,1000));
    return false;
  }
}
async function canCopy(probe,preset,total,input){
  const reject=reason=>{console.log('Fast preparation unavailable:',reason);return false;};
  if(!probe||!total||!probe.format?.format_name?.split(',').includes('mp4'))return reject('Not a recognized MP4 with known duration');
  const video=probe.streams?.find(s=>s.codec_type==='video'),audio=probe.streams?.find(s=>s.codec_type==='audio');
  const rate=Number(probe.format.bit_rate),maxrate=Number.parseFloat(preset.maxrate)*1000000;
  if(!video)return reject('No video stream');
  if(video.codec_name!=='h264'||video.codec_tag_string!=='avc1'||!['Baseline','Constrained Baseline','Main','High'].includes(video.profile)||video.pix_fmt!=='yuv420p')return reject('Video codec/profile/pixel format: '+[video.codec_name,video.codec_tag_string,video.profile,video.pix_fmt].join(', '));
  if(video.level>51||video.width>preset.width||video.height>preset.height||video.width%2||video.height%2||video.sample_aspect_ratio!=='1:1'||video.tags?.rotate||video.side_data_list?.some(s=>s.rotation))return reject('Video geometry: '+JSON.stringify({width:video.width,height:video.height,fieldOrder:video.field_order,level:video.level,sar:video.sample_aspect_ratio,rotation:video.tags?.rotate}));
  const [num,den]=String(video.avg_frame_rate||'0/0').split('/').map(Number);
  if(!den||num/den<=0||num/den>60||!Number.isFinite(rate)||rate<=0||rate>maxrate+128000)return reject('Frame rate or bitrate: '+video.avg_frame_rate+', '+rate);
  if(!Number.isFinite(Number(video.start_time))||Math.abs(Number(video.start_time))>.1)return reject('Video start time: '+video.start_time);
  if(audio&&(audio.codec_name!=='aac'||audio.profile!=='LC'||audio.channels!==2||!Number.isFinite(Number(audio.bit_rate))||Number(audio.bit_rate)>160000||!Number.isFinite(Number(audio.start_time))||Math.abs(Number(audio.start_time))>.1))return reject('Audio format: '+JSON.stringify({codec:audio.codec_name,profile:audio.profile,channels:audio.channels,bitrate:audio.bit_rate,start:audio.start_time}));
  if(!await progressiveSource(video,input))return reject('Source field order is interlaced or could not be verified');
  return true;
}
async function readSegments(dir){
  const playlist=await readFile(path.join(dir,'index.m3u8'),'utf8');
  let duration=0;const segments=[];
  for(const m of playlist.matchAll(/#EXTINF:([\d.]+),[^\n]*\n([^\n#]+)/g)){
    const d=Number(m[1]),file=m[2].trim();
    if(!Number.isFinite(d)||d<=0||!/^seg\d{5,}\.m4s$/.test(file))throw Error('Invalid segment');
    segments.push({start:duration,duration:d,file});duration+=d;
  }
  if(!segments.length||!playlist.includes('#EXT-X-ENDLIST'))throw Error('Incomplete video');
  return {duration,segments};
}
async function validateCopy(dir,result,total,preset){
  if(Math.abs(result.duration-total)>1||result.segments.some(s=>s.duration>8.1))throw Error('Source keyframes or timing unsuitable for fast preparation');
  const rate=Number.parseFloat(preset.maxrate)*1000000+160000;
  for(const segment of result.segments){
    const info=await stat(path.join(dir,segment.file));
    if(info.size*8>rate*segment.duration*1.25)throw Error('Source segment bitrate too high');
  }
  codecs(await readFile(path.join(dir,'init.mp4')));
}
async function clearSegments(dir){
  for(const entry of await readdir(dir)){
    if(/^(?:index\.m3u8(?:\.tmp)?|init\.mp4|seg\d{5,}\.m4s(?:\.tmp)?)$/.test(entry))await rm(path.join(dir,entry),{force:true});
  }
}
function ffmpeg(args,onProgress){
  return new Promise((resolve,reject)=>{
    const p=spawn('ffmpeg',['-nostdin','-nostats','-progress','pipe:1',...args],{stdio:['ignore','pipe','pipe'],timeout:4*60*60*1000});
    let err='',pending='',fields={};
    p.stdout.setEncoding('utf8');
    p.stdout.on('data',chunk=>{
      pending+=chunk;
      let newline;
      while((newline=pending.indexOf('\n'))!==-1){
        const line=pending.slice(0,newline).trim();pending=pending.slice(newline+1);
        const eq=line.indexOf('=');if(eq<0)continue;
        fields[line.slice(0,eq)]=line.slice(eq+1);
        if(line.startsWith('progress=')){
          // FFmpeg 4.2 reports out_time_ms in microseconds, despite the name.
          const seconds=Number(fields.out_time_us??fields.out_time_ms)/1000000;
          const speed=Number.parseFloat(fields.speed);
          onProgress({seconds:Number.isFinite(seconds)?Math.max(0,seconds):null,speed:Number.isFinite(speed)&&speed>0?speed:null});
          fields={};
        }
      }
    });
    p.stderr.on('data',d=>{err=(err+d).slice(-2000);});
    p.on('error',reject);p.on('close',code=>code===0?resolve():reject(new Error(err||'FFmpeg conversion failed')));
  });
}
function codecs(b){const i=b.indexOf(Buffer.from('avcC'));if(i<0)throw Error('Missing H.264 configuration');const video='avc1.'+b.subarray(i+5,i+8).toString('hex');return video+(b.includes(Buffer.from('mp4a'))?', mp4a.40.2':'');}
async function upload(req,r){const quality=req.headers['x-video-quality']??'720p';const preset=QUALITY_PRESETS.get(quality);if(!preset)throw fail(400,'Unsupported video quality');const factor=`min(1,min(${preset.width}/iw,${preset.height}/ih))`;const scale=`scale=w='max(2,trunc(iw*${factor}/2)*2)':h='max(2,trunc(ih*${factor}/2)*2)'`;if(r.processing||r.deleting||uploadInProgress)throw fail(409,'Another video is being processed. Try again later.');if(Number(req.headers['content-length'])>limit)throw fail(413,'Maximum upload is 10 GiB');uploadInProgress=true;r.processing=true;r.error=null;const totalBytes=Number(req.headers['content-length']);r.progress={stage:'uploading',percent:0,etaSeconds:null};const id=token().slice(0,16),dir=path.join(data,r.code,id),input=path.join(dir,'source');try{await mkdir(dir,{recursive:true});let bytes=0;const uploadStarted=Date.now();await pipeline(req,new Transform({transform(chunk,_,cb){bytes+=chunk.length;if(totalBytes>0){const elapsed=(Date.now()-uploadStarted)/1000;r.progress={stage:'uploading',percent:Math.min(100,Math.floor(bytes/totalBytes*100)),etaSeconds:elapsed>2&&bytes>0?Math.max(0,Math.ceil((totalBytes-bytes)*elapsed/bytes)):null};}cb(bytes>limit?fail(413,'Maximum upload is 10 GiB'):null,chunk);}}),createWriteStream(input));if(!bytes)throw Error('Empty video');r.progress={stage:'probing',percent:null,etaSeconds:null};const probe=await probeInput(input);const inputDuration=Number(probe?.format?.duration);const total=Number.isFinite(inputDuration)&&inputDuration>0?inputDuration:null;if(total!==null&&total>MAX_DURATION+.1)throw Error('Video exceeds the three-hour limit');
const inputArgs=['-hide_banner','-loglevel','error','-y','-protocol_whitelist','file,pipe','-threads','1','-filter_threads','1','-i',input,'-map','0:v:0','-map','0:a:0?','-t',String(MAX_DURATION+1)];
const hlsArgs=['-f','hls','-hls_time','4','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_flags','independent_segments','-hls_fmp4_init_filename','init.mp4','-hls_segment_filename',path.join(dir,'seg%05d.m4s'),path.join(dir,'index.m3u8')];
const progress=(stage)=>{
  r.progress={stage,percent:total?0:null,etaSeconds:null,processedSeconds:0,totalSeconds:total,speed:null};
  return ({seconds,speed})=>{
    const done=seconds??r.progress.processedSeconds;
    r.progress={stage,percent:total?Math.min(99,Math.max(0,Math.floor(done/total*100))):null,etaSeconds:total&&speed?Math.ceil(Math.max(0,total-done)/speed):null,processedSeconds:done,totalSeconds:total,speed};
  };
};
let prepared,preparation='encoded';
if(await canCopy(probe,preset,total,input)){
  try{
    await ffmpeg([...inputArgs,'-c','copy',...hlsArgs],progress('packaging'));
    prepared=await readSegments(dir);
    await validateCopy(dir,prepared,total,preset);
    preparation='copied';
  }catch(e){
    console.log('Fast preparation fallback:',e.message);
    await clearSegments(dir);
    prepared=null;
  }
}
if(!prepared){
  await ffmpeg([...inputArgs,'-vf',scale,'-c:v','libx264','-threads','1','-preset','superfast','-crf','23','-maxrate',preset.maxrate,'-bufsize',preset.bufsize,'-pix_fmt','yuv420p','-sc_threshold','0','-force_key_frames','expr:gte(t,n_forced*4)','-c:a','aac','-b:a','128k','-ac','2',...hlsArgs],progress('encoding'));
  prepared=await readSegments(dir);
}
r.progress={stage:'finalizing',percent:99,etaSeconds:null};const {duration,segments}=prepared;if(duration>MAX_DURATION+.1)throw Error('Video exceeds the three-hour limit');const old=r.video?.id;r.video={id,quality,preparation,name:decodeURIComponent(String(req.headers['x-filename']||'Video')).slice(0,180),duration,segments,codecs:codecs(await readFile(path.join(dir,'init.mp4')))};r.wantPlay=false;transition(r,'paused',0);if(old)await rm(path.join(data,r.code,old),{recursive:true,force:true});}catch(e){r.error=e.code===413?'Maximum upload is 10 GiB':e.message==='Video exceeds the three-hour limit'?e.message:'Could not prepare this video. Check the file format and FFmpeg installation.';await rm(dir,{recursive:true,force:true});console.error(e.message);throw fail(Number.isInteger(e.code)?e.code:422,r.error);}finally{try{await rm(input,{force:true});}finally{r.processing=false;r.progress=null;uploadInProgress=false;r.lastActive=Date.now();}}}
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.mp4':'video/mp4','.m4s':'video/iso.segment'};
async function sendFile(res,file){let s;try{s=await stat(file);}catch{throw fail(404,'File not found');}res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':s.size,'Cache-Control':file.startsWith(data+path.sep)?'private, no-store':'no-cache'});await pipeline(createReadStream(file),res);}
const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');const parts=url.pathname.split('/').filter(Boolean);if(req.method==='GET'&&parts[0]!=='api'&&parts[0]!=='media'){const file=parts[0]==='app.js'?'app.js':parts[0]==='youtube-events.js'?'youtube-events.js':parts[0]==='style.css'?'style.css':'index.html';return await sendFile(res,path.join(root,'public',file));}
if(req.method==='GET'&&parts[0]==='media'&&parts.length===4){const [,code,id,file]=parts;const r=rooms.get(code);if(!r||!r.members.has(req.headers['x-room-token'])||r.video?.kind==='youtube'||r.video?.id!==id||!/^init\.mp4$|^seg\d{5,}\.m4s$/.test(file))throw fail(404,'Video not found');return await sendFile(res,path.join(data,code,id,file));}
if(req.method!=='POST'||parts[0]!=='api')throw fail(404,'Not found');
if(parts[1]==='create'){const b=await body(req);const keyAuthorized=validKey(b.hostKey);if(!keyAuthorized&&!validHostSession(b.hostSession))throw fail(403,'Invalid or expired host access. Enter your host key.');if(rooms.size>=MAX_ROOMS)throw fail(409,'Room limit reached');let code;do{code=randomBytes(5).toString('hex').toUpperCase();}while(rooms.has(code));const id=token(),r={code,host:id,members:new Map([[id,member(b.name,id)]]),video:null,phase:'idle',position:0,startAt:0,rev:0,wantPlay:false,processing:false,deleting:false,lastActive:Date.now(),error:null};rooms.set(code,r);return json(res,200,{code,token:id,state:snapshot(r,id),...(keyAuthorized&&b.rememberHost===true?{hostSession:issueHostSession()}: {})});}
const r=rooms.get(parts[1]?.toUpperCase());if(!r)throw fail(404,'Room not found');const action=parts[2];if(action==='join'){const b=await body(req);if(r.members.size>=30)throw fail(409,'Room is full');const id=token();r.lastActive=Date.now();r.members.set(id,member(b.name,id));if(r.wantPlay&&r.phase==='playing')freeze(r);return json(res,200,{code:r.code,token:id,state:snapshot(r,id)});}
const id=req.headers['x-room-token'];let p=r.members.get(id);if(!p&&id===r.host){p=member('Host',id);r.members.set(id,p);}if(!p)throw fail(401,'Session expired. Rejoin the room.');p.last=Date.now();r.lastActive=p.last;if(action==='upload'){if(id!==r.host)throw fail(403,'Host only');await upload(req,r);return json(res,200,{state:snapshot(r,id)});}
const b=await body(req);
if(action==='youtube'){
  if(id!==r.host)throw fail(403,'Host only');
  if(r.processing||r.deleting)throw fail(409,'Video is being processed');
  const videoId=youtubeId(b.url);
  if(!videoId)throw fail(400,'Enter a valid YouTube video link');
  r.deleting=true;
  try{
    if(r.video&&r.video.kind!=='youtube')await rm(path.join(data,r.code,r.video.id),{recursive:true,force:true});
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
  const old=r.video.id;
  r.wantPlay=false;
  transition(r,'paused',position(r));
  try{
    if(r.video.kind!=='youtube')await rm(path.join(data,r.code,old),{recursive:true,force:true});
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
