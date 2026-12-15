export const START_BUFFER = 20;
export const LOW_BUFFER = 3;
export const STALE = 3000;
export const EXPIRE = 10000;
export const START_DELAY = 1200;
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
    if(Math.abs(s.time-target)>(r.phase==='playing'?3:1.5))return 'Synchronizing';
    return 'Ready';
  }
  const needed = Math.min(r.phase === 'playing' ? LOW_BUFFER : START_BUFFER, Math.max(0, r.video.duration - target));
  if (s.stalled || s.ahead + 0.18 < needed || (r.phase !== 'playing' && Math.abs(s.time-target)>0.25)) return 'Buffering';
  return 'Ready';
}
export function reconcile(r, now = Date.now()) {
  for (const [id,p] of r.members) if (now-p.last>EXPIRE) r.members.delete(id);
  if (!r.video || !r.wantPlay) return;
  if (!r.members.has(r.host)) { r.wantPlay=false; transition(r,'paused',position(r,now),now); return; }
  if (position(r, now) >= r.video.duration - 0.04) { r.wantPlay=false; transition(r,'paused',r.video.duration,now); return; }
  if (r.phase === 'buffering' && [...r.members.values()].every(p=>status(r,p,now)==='Ready')) transition(r,'playing',r.position,now);
  else if (r.phase === 'playing' && now > r.startAt + (r.video.kind==='youtube'?2500:450) && [...r.members.values()].some(p=>status(r,p,now)!=='Ready')) freeze(r,now);
}
