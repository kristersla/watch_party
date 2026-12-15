// IFrame state events do not identify their cause. Infer native host intent only
// when a matching programmatic command, readiness action or layout transition is absent.
export function nativeGroupAction(event){
  const {code,previous,host,phase,wantPlay,duration,processing,connected,visible,priming,pending,settling,started,playCommand,pauseCommand,seekCommand}=event;
  if(!host||!duration||processing||!connected||!visible||priming||pending||settling||seekCommand)return null;
  if(code===1&&previous!==1&&phase==='paused'&&!wantPlay&&!playCommand)return 'play';
  if(code===2&&previous===1&&phase==='playing'&&wantPlay&&started&&!pauseCommand)return 'pause';
  return null;
}

// Gentle rate correction where the official player exposes a suitable rate.
export function youtubeCorrection({delta,playing,code,rates=[1],rate=1}){
  const gap=Math.abs(delta);
  if(!playing)return {seek:gap>.3,rate:1};
  if(code!==1)return {seek:gap>.45,rate:1};
  if(gap>.85)return {seek:true,rate:1};
  if(gap<.15)return {seek:false,rate:1};
  const options=rates.filter(r=>Number.isFinite(r)&&Math.abs(r-1)<=.25&&(delta>0?r>1:r<1));
  const next=options.sort((a,b)=>Math.abs(a-1)-Math.abs(b-1))[0];
  if(next&&(gap>=.3||rate===next))return {seek:false,rate:next};
  return {seek:!next&&gap>.45,rate:1};
}
