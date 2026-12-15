import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(path.join(tmpdir(), 'watchparty-smoke-'));
const port = '3101';
const base = 'http://127.0.0.1:' + port;
const key = 'isolated-smoke-test-key-only';
const quality = process.env.SMOKE_QUALITY || '720p';
assert.ok(['720p','1080p','1440p'].includes(quality));
const highRes = quality !== '720p';
const copyMode=process.env.SMOKE_MODE==='copy';
const dimensions = quality === '1440p' ? '2560x1440' : quality === '1080p' ? '1920x1080' : '320x180';
const fixtureDuration = highRes ? 5 : 24;
let server, exited, logs = '';
const check = (name) => console.log('PASS: ' + name);
const absent = async file => {
  await assert.rejects(stat(file), { code: 'ENOENT' });
};
async function request(route, { method = 'POST', token, data, bytes, uploadQuality } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(token ? { 'X-Room-Token': token } : {}),
      ...(bytes ? { 'X-Filename': 'smoke.mp4', 'X-Video-Quality': uploadQuality || quality } : data !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: bytes ?? (data === undefined ? undefined : JSON.stringify(data)),
    signal: AbortSignal.timeout(180000),
  });
  const result = response.headers.get('content-type')?.includes('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { status: response.status, result };
}
async function expect(route, options, status) {
  const response = await request(route, options);
  assert.equal(response.status, status, route + ': ' + JSON.stringify(Buffer.isBuffer(response.result) ? '<bytes>' : response.result));
  return response.result;
}
try {
  const storage = path.join(dir, 'storage');
  const stale = path.join(storage, 'rooms', 'ABCDEF0123');
  await mkdir(stale, { recursive: true });
  await writeFile(path.join(stale, 'old-video'), 'test');
  const fixture = path.join(dir, 'fixture.mp4');
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size='+dimensions+':rate='+(highRes?24:10),
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', String(fixtureDuration), '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-g',String(highRes?48:20),'-c:a','aac','-ac',copyMode?'2':'1','-b:a','128k', fixture], { timeout: 60000 });
  check('synthetic video and audio generated');
  server = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: port, DATA_DIR: storage, WATCHPARTY_HOST_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(server, 'close');
  server.stdout.on('data', chunk => { logs = (logs + chunk).slice(-8000); });
  server.stderr.on('data', chunk => { logs = (logs + chunk).slice(-8000); });
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (server.exitCode !== null) break;
    try {
      const r = await request('/', { method: 'GET' });
      if (r.status === 200) { ready = true; break; }
    } catch {}
    await sleep(100);
  }
  assert.ok(ready, 'server did not start');
  check('HTTP website responds');
  await absent(stale);
  check('previous-run movie cleanup');
  await expect('/api/create', { data: { name: 'Stranger', hostKey: 'wrong' } }, 403);
  check('incorrect host key rejected');
  const host = await expect('/api/create', { data: { name: 'Host', hostKey: key, rememberHost: true } }, 200);
  assert.ok(host.hostSession);
  const tampered=host.hostSession.slice(0,-1)+(host.hostSession.endsWith('0')?'1':'0');
  await expect('/api/create', {data:{name:'Tampered',hostSession:tampered}},403);
  const expiredPayload=(Date.now()-1000)+'.'+'a'.repeat(32);
  const expired=expiredPayload+'.'+createHmac('sha256',key).update('watchparty-host-session-v1:'+expiredPayload).digest('hex');
  await expect('/api/create', {data:{name:'Expired',hostSession:expired}},403);
  const remembered=await expect('/api/create', {data:{name:'Remembered host',hostSession:host.hostSession}},200);
  assert.equal(remembered.state.host,true);
  assert.equal(remembered.hostSession,undefined);
  check('remembered host access works, tampered and expired credentials rejected');
  const api = '/api/' + host.code + '/';
  const bytes = await readFile(fixture);
  await expect(api + 'upload', { token: host.token, bytes, uploadQuality: 'invalid' }, 400);
  check('invalid upload quality rejected');
  let uploadDone=false;
  const uploadTask=expect(api+'upload',{token:host.token,bytes},200).finally(()=>{uploadDone=true;});
  uploadTask.catch(()=>{});
  let sawEncoding=false;
  while(!uploadDone){
    const snapshot=await expect(api+'heartbeat',{token:host.token,data:{}},200);
    if(snapshot.progress?.stage==='encoding'||snapshot.progress?.stage==='packaging'){
      sawEncoding=true;
      assert.ok(snapshot.progress.totalSeconds>=fixtureDuration-1);
      assert.ok(snapshot.progress.percent>=0&&snapshot.progress.percent<=99);
      assert.ok(snapshot.progress.etaSeconds===null||snapshot.progress.etaSeconds>=0);
    }
    await sleep(50);
  }
  const upload=await uploadTask;
  assert.equal(upload.state.progress,null);
  if(highRes&&!copyMode)assert.ok(sawEncoding,'encoding progress was not reported');
  check('upload progress clears after completion'+(sawEncoding?' and encoding progress was observed':''));
  assert.ok(upload.state.video);
  assert.ok(upload.state.video.duration >= fixtureDuration-1);
  assert.ok(upload.state.video.segments.length >= (highRes?1:5));
  assert.equal(upload.state.video.quality, quality);
  assert.equal(upload.state.video.preparation,copyMode?'copied':'encoded');
  check('preparation method verified: '+upload.state.video.preparation);
  const video = upload.state.video;
  const videoDir = path.join(storage, 'rooms', host.code, video.id);
  await absent(path.join(videoDir, 'source'));
  check('video uploaded, encoded into chunks, original removed');
  await expect(api + 'heartbeat', { token: host.token, data: {} }, 200);
  const guest = await expect(api + 'join', { data: { name: 'Guest' } }, 200);
  await expect(api + 'upload', { token: guest.token, bytes }, 403);
  await expect(api + 'control', { token: guest.token, data: { action: 'play' } }, 403);
  await expect(api + 'delete-video', { token: guest.token, data: {} }, 403);
  check('guest cannot upload, control or delete');
  const media = '/media/' + host.code + '/' + video.id + '/';
  await expect(media + 'init.mp4', { method: 'GET' }, 404);
  const init = await expect(media + 'init.mp4', { method: 'GET', token: guest.token }, 200);
  assert.ok(init.length > 0);
  const segment = await expect(media + video.segments[0].file, { method: 'GET', token: guest.token }, 200);
  assert.ok(segment.length > 0);
  check('media requires room token and delivers actual chunks');
  const probeFile=path.join(dir,'probe.mp4');
  await writeFile(probeFile,Buffer.concat([init,segment]));
  const {stdout}=await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0:s=x',probeFile],{timeout:30000});
  assert.equal(stdout.trim(),dimensions);
  check('actual encoded dimensions verified: '+dimensions);
  const deleted = await expect(api + 'delete-video', { token: host.token, data: {} }, 200);
  assert.equal(deleted.video, null);
  await absent(videoDir);
  await expect(media + 'init.mp4', { method: 'GET', token: guest.token }, 404);
  assert.deepEqual(await readdir(path.dirname(videoDir)), []);
  check('host deletion removes chunks and blocks further access');
  console.log('All isolated smoke checks passed.');
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  if (server) {
    server.kill();
    await exited;
  }
  await rm(dir, { recursive: true, force: true });
}
