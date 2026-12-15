// IFrame state events do not identify their cause. Infer native host intent only
// when a matching programmatic command, readiness action or layout transition is absent.
export function nativeGroupAction(event){
  const {code,previous,host,phase,wantPlay,duration,processing,connected,visible,priming,pending,settling,started,playCommand,pauseCommand}=event;
  if(!host||!duration||processing||!connected||!visible||priming||pending||settling)return null;
  if(code===1&&previous!==1&&phase==='paused'&&!wantPlay&&!playCommand)return 'play';
  if(code===2&&previous===1&&phase==='playing'&&wantPlay&&started&&!pauseCommand)return 'pause';
  return null;
}
