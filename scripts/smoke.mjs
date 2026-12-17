import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
const root=fileURLToPath(new URL('../',import.meta.url));
const dir=await mkdtemp(path.join(tmpdir(),'watchparty-youtube-smoke-'));
const key='isolated-smoke-test-key-only',base='http://127.0.0.1:3101';
let server,exited,logs='';
async function request(route,{token,data,method='POST',bytes}={},expected=200){
  const res=await fetch(base+route,{method,headers:{...(token?{'X-Room-Token':token}:{}),...(data?{'Content-Type':'application/json'}:{})},body:bytes??(data?JSON.stringify(data):undefined),signal:AbortSignal.timeout(5000)});
  const result=res.headers.get('content-type')?.includes('application/json')?await res.json():await res.text();
  assert.equal(res.status,expected,route+': '+JSON.stringify(result).slice(0,200));
  return result;
}
try{
  const stale=path.join(dir,'rooms','ABCDEF0123');
  await mkdir(stale,{recursive:true});await writeFile(path.join(stale,'old-video'),'test');
  server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:'3101',BIND_HOST:'127.0.0.1',DATA_DIR:dir,WATCHPARTY_HOST_KEY:key},stdio:['ignore','pipe','pipe']});
  exited=once(server,'close');server.stdout.on('data',x=>logs+=x);server.stderr.on('data',x=>logs+=x);
  let html;
  for(let i=0;i<50;i++){try{html=await request('/',{method:'GET'});break;}catch{await sleep(100);}}
  assert.ok(html);for(const id of ['uploadBtn','qualityControl','youtubeMode','file','uploadProgress'])assert.ok(!html.includes('id="'+id+'"'),id);
  await assert.rejects(stat(stale),{code:'ENOENT'});
  console.log('PASS: YouTube-only UI and legacy storage cleanup');
  await request('/api/create',{data:{hostKey:'wrong'}},403);
  const host=await request('/api/create',{data:{name:'Host',hostKey:key,rememberHost:true}});
  assert.ok(host.hostSession);
  const prefix='/api/'+host.code+'/';
  const guest=await request(prefix+'join',{data:{name:'Guest'}});
  await request(prefix+'upload',{token:host.token,bytes:Buffer.from('test')},410);
  await request(prefix+'upload',{token:guest.token,bytes:Buffer.from('test')},410);
  await request('/media/'+host.code+'/deadbeef/init.mp4',{method:'GET',token:host.token},404);
  console.log('PASS: upload and media endpoints disabled');
  const url='https://www.youtube.com/watch?v=M7lc1UVf-VE';
  await request(prefix+'youtube',{token:guest.token,data:{url}},403);
  await request(prefix+'youtube',{token:host.token,data:{url:'https://example.com/video'}},400);
  const added=await request(prefix+'youtube',{token:host.token,data:{url}});
  assert.equal(added.video.kind,'youtube');assert.equal(added.video.youtubeId,'M7lc1UVf-VE');
  const source=added.video.id;
  await request(prefix+'youtube-meta',{token:guest.token,data:{source,duration:120}},403);
  await request(prefix+'youtube-meta',{token:host.token,data:{source,duration:120}});
  await request(prefix+'control',{token:guest.token,data:{action:'play'}},403);
  const playing=await request(prefix+'control',{token:host.token,data:{action:'play'}});
  assert.equal(playing.wantPlay,true);assert.equal(playing.phase,'buffering');
  const paused=await request(prefix+'control',{token:host.token,data:{action:'pause'}});
  assert.equal(paused.wantPlay,false);
  await request(prefix+'delete-video',{token:guest.token,data:{}},403);
  const removed=await request(prefix+'delete-video',{token:host.token,data:{}});
  assert.equal(removed.video,null);
  console.log('PASS: YouTube source, host authorization, group controls and removal');
  console.log('All isolated smoke checks passed.');
}finally{
  if(server&&server.exitCode===null){server.kill();await exited;}
  await rm(dir,{recursive:true,force:true});
  if(logs)console.log(logs.trim());
}
