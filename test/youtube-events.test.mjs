import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeGroupAction,youtubeCorrection} from '../public/youtube-events.js';
const base={host:true,duration:120,connected:true,visible:true,phase:'paused',wantPlay:false,started:true,code:1,previous:2};
test('native host play and pause change group intent',()=>{
  assert.equal(nativeGroupAction(base),'play');
  assert.equal(nativeGroupAction({...base,code:2,previous:1,phase:'playing',wantPlay:true}),'pause');
});
test('native guest events never send group controls',()=>{
  assert.equal(nativeGroupAction({...base,host:false}),null);
  assert.equal(nativeGroupAction({...base,host:false,code:2,previous:1,phase:'playing',wantPlay:true}),null);
});
test('readiness, API commands and fullscreen transitions are not native host intent',()=>{
  for(const flag of ['priming','pending','settling','playCommand','processing'])assert.equal(nativeGroupAction({...base,[flag]:true}),null);
  assert.equal(nativeGroupAction({...base,code:2,previous:1,phase:'playing',wantPlay:true,pauseCommand:true}),null);
  assert.equal(nativeGroupAction({...base,code:2,previous:1,phase:'buffering',wantPlay:true}),null);
  assert.equal(nativeGroupAction({...base,code:2,previous:1,phase:'playing',wantPlay:true,started:false}),null);
});
test('buffering, repeat state and invisible playback do not send controls',()=>{
  for(const change of [{code:3},{previous:1},{phase:'buffering',wantPlay:true},{visible:false},{connected:false},{duration:0}])assert.equal(nativeGroupAction({...base,...change}),null);
});

test('correction seeks major drift and gently corrects minor drift',()=>{
  const base={playing:true,code:1,rates:[.75,1,1.25],rate:1};
  assert.deepEqual(youtubeCorrection({...base,delta:.4}),{seek:false,rate:1.25});
  assert.deepEqual(youtubeCorrection({...base,delta:-.4}),{seek:false,rate:.75});
  assert.deepEqual(youtubeCorrection({...base,delta:.1,rate:1.25}),{seek:false,rate:1});
  assert.deepEqual(youtubeCorrection({...base,delta:1.2}),{seek:true,rate:1});
  assert.deepEqual(youtubeCorrection({...base,delta:.6,rates:[1]}),{seek:true,rate:1});
  assert.deepEqual(youtubeCorrection({...base,playing:false,delta:.4}),{seek:true,rate:1});
});
test('programmatic seek events never trigger native host controls',()=>{
  assert.equal(nativeGroupAction({...base,seekCommand:true}),null);
  assert.equal(nativeGroupAction({...base,code:2,previous:1,phase:'playing',wantPlay:true,seekCommand:true}),null);
});
