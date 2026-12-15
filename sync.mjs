export const START_BUFFER = 20;
export const LOW_BUFFER = 3;
export const STALE = 3000;
export const EXPIRE = 10000;
export const START_DELAY = 1200;
export const YOUTUBE_READY_TOLERANCE = .8;
export const YOUTUBE_PLAY_TOLERANCE = 2.5;
export const YOUTUBE_BAD_FOR = 1800;
export const YOUTUBE_START_GRACE = 3500;
// Compare a reported position against the room clock at the time it was sampled,
// rather than treating an old heartbeat as a current playback position.
export function youtubeOffset(r,p,now=Date.now()){
  const s=p.report;
  if(!s||s.rev!==r.rev||s.source!==r.video?.id||!Number.isFinite(s.time))return null;
  if(now-p.last>STALE)return null;
  const sampled=Number.isFinite(s.sampledAt)?Math.max(p.last-1000,Math.min(p.last,s.sampledAt)):p.last;
  return s.time-position(r,sampled);
}
export function position(r, now = Date.now()) {
  return Math.min(r.video?.duration ?? 0, r.position + (r.phase === 'playing' ? Math.max(0, now-r.startAt)/1000 : 0));
}
export function transition(r, phase, pos, now = Date.now()) {
  r.position = pos; r.phase = phase; r.startAt = phase === 'playing' ? now + START_DELAY : 0; r.rev++;
}
export function freeze(r, now = Date.now()) {
  transition(r, 'buffering', position(r, now), now);
}
export function status(r, p, now = Date.now()) {
  const s = p.report;
  if (now-p.last > STALE) return 'Connection lost';
  if (!s || s.rev !== r.rev || s.source !== r.video?.id) return 'Synchronizing';
  if (s.error) return 'Playback error';
  if (r.video?.kind==='youtube' && s.viewHidden) return 'Player not visible';
  if (!s.enabled) return 'Enable playback';
  const target = position(r, now);
  if(r.video.kind==='youtube'){
    if(!r.video.duration||s.stalled)return 'Buffering';
    const offset=youtubeOffset(r,p,now);
    if(offset===null||Math.abs(offset)>(r.phase==='playing'?YOUTUBE_PLAY_TOLERANCE:YOUTUBE_READY_TOLERANCE))return 'Synchronizing';
    return 'Ready';
  }
  const needed = Math.min(r.phase === 'playing' ? LOW_BUFFER : START_BUFFER, Math.max(0, r.video.duration - target));
  if (s.stalled || s.ahead + 0.18 < needed || (r.phase !== 'playing' && Math.abs(s.time-target)>0.25)) return 'Buffering';
  return 'Ready';
}
// A seek, resolution change or brief iframe resize can transiently produce a
// buffering state. Require a sustained playback problem before freezing the room.
function youtubeMustFreeze(r,now){
  let freeze=false;
  for(const p of r.members.values()){
    const current=status(r,p,now);
    if(current==='Ready'){
      p.youtubeBad=null;
      continue;
    }
    if(['Connection lost','Playback error','Player not visible','Enable playback'].includes(current)){
      freeze=true;
      continue;
    }
    if(!p.youtubeBad||p.youtubeBad.rev!==r.rev)p.youtubeBad={rev:r.rev,since:now};
    if(now-p.youtubeBad.since>=YOUTUBE_BAD_FOR)freeze=true;
  }
  return freeze;
}
export function reconcile(r, now = Date.now()) {
  for (const [id,p] of r.members) if (now-p.last>EXPIRE) r.members.delete(id);
  if (!r.video || !r.wantPlay) return;
  if (!r.members.has(r.host)) { r.wantPlay=false; transition(r,'paused',position(r,now),now); return; }
  if (position(r, now) >= r.video.duration - 0.04) { r.wantPlay=false; transition(r,'paused',r.video.duration,now); return; }
  if (r.phase === 'buffering' && [...r.members.values()].every(p=>status(r,p,now)==='Ready')) transition(r,'playing',r.position,now);
  else if(r.phase==='playing'){
    if(r.video.kind==='youtube'){
      if(now>r.startAt+YOUTUBE_START_GRACE&&youtubeMustFreeze(r,now))freeze(r,now);
    }else if(now>r.startAt+450&&[...r.members.values()].some(p=>status(r,p,now)!=='Ready'))freeze(r,now);
  }
}
