import test from 'node:test';
import assert from 'node:assert/strict';
import {youtubeId,validYoutubeDuration} from '../youtube.mjs';
import {status,reconcile,transition,youtubeOffset} from '../sync.mjs';
const id='M7lc1UVf-VE';
test('parses only recognized YouTube video URLs',()=>{
  for(const url of ['https://www.youtube.com/watch?v='+id+'&t=30','https://youtu.be/'+id+'?si=abc','https://m.youtube.com/shorts/'+id,'https://youtube.com/embed/'+id])assert.equal(youtubeId(url),id);
  for(const url of ['https://youtube.com.evil.example/watch?v='+id,'https://evil.example/?v='+id,'https://youtube.com/playlist?list='+id,'https://youtube.com/watch?v=bad','https://youtube.com:444/watch?v='+id,'file:///etc/passwd','https://user@youtube.com/watch?v='+id])assert.equal(youtubeId(url),null);
});
test('YouTube duration bounds',()=>{
  assert.equal(validYoutubeDuration(5400),true);
  for(const value of [0,-1,Infinity,NaN,'5400',10801])assert.equal(validYoutubeDuration(value),false);
});
function room(now){
  const r={video:{id:'source',kind:'youtube',duration:90},position:0,phase:'buffering',rev:1,startAt:0,wantPlay:true,host:'host',members:new Map()};
  for(const id of ['host','guest'])r.members.set(id,{last:now,report:{rev:1,source:'source',enabled:true,time:0,ahead:0,stalled:false,error:false}});
  return r;
}
test('YouTube uses actual readiness rather than invented buffered seconds',()=>{
  const now=10000,r=room(now),guest=r.members.get('guest');
  assert.equal(status(r,guest,now),'Ready');
  guest.report.stalled=true;reconcile(r,now);assert.equal(r.phase,'buffering');
  guest.report.stalled=false;reconcile(r,now);assert.equal(r.phase,'playing');
});
test('YouTube group freezes when a viewer buffers after startup grace',()=>{
  const now=10000,r=room(now);reconcile(r,now);const t=r.startAt+2600;
  for(const p of r.members.values()){p.last=t;p.report={...p.report,rev:r.rev,time:2.6};}
  r.members.get('guest').report.stalled=true;reconcile(r,t);
  assert.equal(r.phase,'buffering');assert.ok(Math.abs(r.position-2.6)<.01);
});
test('YouTube stale revisions and unready viewers cannot start room',()=>{
  const now=10000,r=room(now),guest=r.members.get('guest');
  guest.report.rev=0;reconcile(r,now);assert.equal(r.phase,'buffering');
  guest.report.rev=1;guest.report.enabled=false;reconcile(r,now);assert.equal(r.phase,'buffering');
});

test('YouTube reports a hidden player and waits until visible again',()=>{
  const now=10000,r=room(now),guest=r.members.get('guest');
  guest.report.viewHidden=true;
  assert.equal(status(r,guest,now),'Player not visible');
  reconcile(r,now);assert.equal(r.phase,'buffering');
  guest.report.viewHidden=false;reconcile(r,now);assert.equal(r.phase,'playing');
});

test('YouTube readiness rejects viewers half a second out of position',()=>{
  const now=10000,r=room(now),guest=r.members.get('guest');
  guest.report.time=.65;assert.equal(status(r,guest,now),'Synchronizing');
  reconcile(r,now);assert.equal(r.phase,'buffering');
  guest.report.time=.25;reconcile(r,now);assert.equal(r.phase,'playing');
});
test('YouTube offsets compare timestamps at sample time, not heartbeat age',()=>{
  const now=10000,r=room(now);reconcile(r,now);
  const t=r.startAt+4000,p=r.members.get('guest');
  p.last=t-500;p.report={...p.report,rev:r.rev,sampledAt:t-600,time:3.4};
  assert.ok(Math.abs(youtubeOffset(r,p,t))<.001);
  assert.equal(status(r,p,t),'Ready');
  p.report.time=1.8;assert.equal(status(r,p,t),'Synchronizing');
});
