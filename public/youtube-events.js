// IFrame state events do not identify their cause. Infer native host intent only
// when a matching programmatic command, readiness action or layout transition is absent.
export function nativeGroupAction(event){
  const {code,previous,host,phase,wantPlay,duration,processing,connected,visible,priming,pending,settling,started,playCommand,pauseCommand,seekCommand}=event;
  if(!host||!duration||processing||!connected||!visible||priming||pending||settling||seekCommand)return null;
  if(code===1&&previous!==1&&phase==='paused'&&!wantPlay&&!playCommand)return 'play';
  if(code===2&&previous===1&&phase==='playing'&&wantPlay&&started&&!pauseCommand)return 'pause';
  return null;
}

// Use a dead band and a sustained-error timer in the client. YouTube's
// coarse playback-rate steps can cause additional buffering and audible jumps.
export function youtubeCorrection({delta,playing,code}){
  if(!Number.isFinite(delta)||code===3)return {seek:false,rate:1};
  return {seek:Math.abs(delta)>(playing?1.35:.6),rate:1};
}
