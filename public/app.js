import {nativeGroupAction,youtubeCorrection} from './youtube-events.js';
const $=id=>document.getElementById(id), v=$('video');
// The public URL must end with a slash; reverse proxies strip the prefix upstream.
const appBase=new URL('./',location.href);
const appUrl=relative=>new URL(relative,appBase).href;
let session=null,state=null,clockOffset=0,clockRtt=Infinity,enabled=false,media=null,mediaError=false,playingPromise=false,polling=false,stopped=false,scrubbing=false,lastPlayAttempt=0,connected=true,activating=false;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const fmt=s=>{s=Math.max(0,Math.floor(s||0));const h=Math.floor(s/3600),m=Math.floor(s/60)%60;return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(s%60).padStart(2,'0');};
function etaText(s){if(!Number.isFinite(s))return 'Estimating time remaining';if(s<60)return Math.ceil(s)+' sec left';if(s<3600)return Math.ceil(s/60)+' min left';return Math.floor(s/3600)+' hr '+Math.ceil((s%3600)/60)+' min left';}
let localUpload=null,uploading=false;
let yt=null,ytApiPromise=null;
let youtubeCinema=true;
let fullscreenSettlingUntil=0;
function markFullscreenTransition(){fullscreenSettlingUntil=Date.now()+1500;if(yt)yt.pauseUntil=Math.max(yt.pauseUntil,fullscreenSettlingUntil);}
try{youtubeCinema=localStorage.getItem('insync-youtube-mode')!=='standard';}catch{}
const isYoutube=()=>state?.video?.kind==='youtube';
function renderProgress(){
  const p=localUpload??state?.progress;
  $('uploadProgress').hidden=!p;
  if(!p)return;
  const title={uploading:'Uploading video',probing:'Checking video',encoding:'Encoding video',packaging:'Splitting video (fast mode)',finalizing:'Finishing up'}[p.stage]||'Preparing video';
  const known=Number.isFinite(p.percent);
  $('progressLabel').textContent=title;
  $('progressPercent').textContent=known?p.percent+'%':'';
  if(known)$('progressBar').value=p.percent;else $('progressBar').removeAttribute('value');
  $('progressDetails').textContent=((p.stage==='encoding'||p.stage==='packaging')&&Number.isFinite(p.totalSeconds)?fmt(p.processedSeconds)+' / '+fmt(p.totalSeconds)+' · ':'')+((p.stage==='encoding'||p.stage==='packaging')&&Number.isFinite(p.speed)?p.speed.toFixed(2)+'× · ':'')+(p.stage==='uploading'||(p.stage==='encoding'||p.stage==='packaging')?etaText(p.etaSeconds):'');
  if(!state?.video)$('emptyText').textContent=title+(known?' · '+p.percent+'%':'');
}
let storedVolume=1;
try{const value=localStorage.getItem('insync-volume');if(value!==null&&Number.isFinite(Number(value)))storedVolume=Math.max(0,Math.min(1,Number(value)));}catch{}
v.volume=storedVolume;
$('volume').value=String(Math.round(storedVolume*100));
$('volume').oninput=()=>{
  v.volume=Number($('volume').value)/100;
  if(isYoutube()&&yt?.ready){yt.player.setVolume(Math.round(v.volume*100));if(v.volume>0)yt.player.unMute();}
  if(v.volume>0)v.muted=false;
  storedVolume=v.volume;try{localStorage.setItem('insync-volume',String(v.volume));}catch{}
  renderAudio();
};
function renderAudio(){
  const volume=isYoutube()&&yt?.ready?yt.player.getVolume():Math.round(v.volume*100);
  const muted=isYoutube()&&yt?.ready?yt.player.isMuted():v.muted;
  $('volume').value=String(volume);
  $('volumeValue').textContent=volume+'%';
  $('volume').setAttribute('aria-valuetext',volume+' percent');
  $('sound').textContent=mediaError?'Retry playback':!enabled?'Ready to watch':muted?'Unmute':'Mute';
}
v.addEventListener('volumechange',renderAudio);
renderAudio();
const playerFrame=$('playerFrame'),playerControls=playerFrame.querySelector('.controls');
let keyboardControls=false,wasPlaying=false,fillVideo=true;
const CONTROL_IDLE_MS=3000,CONTROL_LEAVE_MS=450;
let hideControlsAt=0;
try{fillVideo=localStorage.getItem('insync-fill')!=='fit';}catch{}
const fullscreenActive=()=>document.fullscreenElement===playerFrame||document.webkitFullscreenElement===playerFrame||playerFrame.classList.contains('expanded');
// Keep the iframe geometry stable through automatic group buffering. Only an
// explicit group pause (or playback error) should force controls to reopen.
const moviePlaying=()=>!!state?.video&&enabled&&!mediaError&&(isYoutube()?state.wantPlay&&yt?.ready:state.phase==='playing'&&!v.paused&&!v.ended);
function setFill(){
  playerFrame.classList.toggle('fill-video',fillVideo);
  $('fitMode').textContent=fillVideo?'Fit video':'Fill screen';
  $('fitMode').setAttribute('aria-label',fillVideo?'Fit video without cropping':'Fill screen, may crop video');
}
setFill();
$('fitMode').onclick=()=>{fillVideo=!fillVideo;setFill();try{localStorage.setItem('insync-fill',fillVideo?'fill':'fit');}catch{}};
function setControlsHidden(hidden){
  if(playerFrame.classList.contains('controls-hidden')===hidden)return;
  if(isYoutube())markFullscreenTransition();
  playerFrame.classList.toggle('controls-hidden',hidden);
}
function showControls(delay=CONTROL_IDLE_MS){
  setControlsHidden(false);
  hideControlsAt=Date.now()+delay;
}
function updateControlsVisibility(){
  if(!fullscreenActive()||!moviePlaying()){
    setControlsHidden(false);
    hideControlsAt=0;
    return;
  }
  if(keyboardControls||scrubbing){
    showControls();
    return;
  }
  if(!hideControlsAt)hideControlsAt=Date.now()+CONTROL_IDLE_MS;
  if(Date.now()>=hideControlsAt)setControlsHidden(true);
}
function updateFullscreen(){
  if(isYoutube())markFullscreenTransition();
  const active=fullscreenActive();
  playerFrame.classList.toggle('is-fullscreen',active);
  $('fullscreen').textContent=active?'Exit fullscreen':'Fullscreen';
  $('fullscreen').setAttribute('aria-pressed',String(active));
  $('fitMode').hidden=!active||isYoutube();
  keyboardControls=false;showControls();
}
async function toggleFullscreen(){
  if(isYoutube())markFullscreenTransition();
  try{
    if(document.fullscreenElement||document.webkitFullscreenElement){
      const exit=document.exitFullscreen||document.webkitExitFullscreen;await exit.call(document);
    }else if(playerFrame.classList.contains('expanded')){
      playerFrame.classList.remove('expanded');
    }else{
      const enter=playerFrame.requestFullscreen||playerFrame.webkitRequestFullscreen;
      if(enter){try{await enter.call(playerFrame);}catch{playerFrame.classList.add('expanded');}}
      else playerFrame.classList.add('expanded');
    }
  }finally{updateFullscreen();}
}
$('fullscreen').onclick=()=>{keyboardControls=false;$('fullscreen').blur();toggleFullscreen();};
const reveal=$('revealControls');
reveal.addEventListener('pointerenter',()=>showControls());
reveal.addEventListener('pointermove',()=>showControls());
reveal.addEventListener('pointerdown',()=>showControls());
reveal.addEventListener('focus',()=>{keyboardControls=true;showControls();});
reveal.onclick=()=>{showControls();$('fullscreen').focus();};
playerFrame.querySelector('.player').addEventListener('dblclick',toggleFullscreen);
playerFrame.addEventListener('pointermove',e=>{
  keyboardControls=false;
  // Actual movement over the parent page reveals controls. Events inside the
  // cross-origin YouTube document cannot be observed by this page.
  if(!isYoutube()||!playerFrame.classList.contains('controls-hidden')||reveal.contains(e.target))showControls();
});
playerFrame.addEventListener('pointerdown',()=>{keyboardControls=false;showControls();});
playerControls.addEventListener('pointerleave',()=>{
  if(fullscreenActive()&&!scrubbing&&!keyboardControls&&!playerFrame.classList.contains('controls-hidden'))
    hideControlsAt=Date.now()+CONTROL_LEAVE_MS;
});
playerControls.addEventListener('focusout',e=>{if(!playerControls.contains(e.relatedTarget)){keyboardControls=false;hideControlsAt=Date.now()+CONTROL_LEAVE_MS;}});
window.addEventListener('pointerup',()=>{if(scrubbing){scrubbing=false;showControls();}});
window.addEventListener('blur',()=>{scrubbing=false;keyboardControls=false;if(fullscreenActive()&&!playerFrame.classList.contains('controls-hidden'))hideControlsAt=Date.now()+CONTROL_LEAVE_MS;});
document.addEventListener('fullscreenchange',updateFullscreen);
document.addEventListener('webkitfullscreenchange',updateFullscreen);
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&playerFrame.classList.contains('expanded')){playerFrame.classList.remove('expanded');updateFullscreen();}
  if(fullscreenActive()){keyboardControls=e.key==='Tab'||playerControls.contains(document.activeElement);showControls();}
  const editing=['INPUT','SELECT','TEXTAREA','BUTTON','A','IFRAME'].includes(document.activeElement?.tagName)||document.activeElement?.isContentEditable;
  if(e.key.toLowerCase()==='f'&&state?.video&&!editing){e.preventDefault();toggleFullscreen();}
  if(e.code==='Space'&&!e.repeat&&!editing&&state?.host&&state.video?.duration&&!state.processing&&!yt?.nativePending){e.preventDefault();control(state.wantPlay?'pause':'play');}
});
function updateCinemaPlayback(){
  const playing=!!moviePlaying();
  if(playing!==wasPlaying){wasPlaying=playing;showControls();}
  updateControlsVisibility();
}
v.addEventListener('playing',updateCinemaPlayback);
v.addEventListener('pause',updateCinemaPlayback);
v.addEventListener('ended',updateCinemaPlayback);
v.addEventListener('waiting',()=>{wasPlaying=false;showControls();});
const urlCode=new URLSearchParams(location.search).get('room');if(urlCode)$('roomCode').value=urlCode;
$('name').value=localStorage.getItem('insync-name')||'';
const hostStorageKey='insync-host-session-v1';
let savedHostSession=null;
try{savedHostSession=localStorage.getItem(hostStorageKey);}catch{}
function renderHostAccess(){
  const remembered=!!savedHostSession;
  $('hostKeyFields').hidden=remembered;
  $('rememberedHost').hidden=!remembered;
}
function forgetHost(){
  savedHostSession=null;
  try{localStorage.removeItem(hostStorageKey);}catch{}
  renderHostAccess();
}
$('forgetHost').onclick=forgetHost;
renderHostAccess();
async function api(action,data={},code=session?.code,auth=session?.token){const res=await fetch(appUrl('api/'+(code?code+'/':'')+action),{method:'POST',headers:{'Content-Type':'application/json',...(auth?{'X-Room-Token':auth}:{})},body:JSON.stringify(data)});const out=await res.json();if(!res.ok)throw Object.assign(Error(out.error||'Request failed'),{status:res.status});return out;}
function showError(message){$('roomError').textContent=message||'';}
async function enter(create){try{$('entryError').textContent='';const name=$('name').value.trim()||'Viewer';localStorage.setItem('insync-name',name);const code=$('roomCode').value.trim().toUpperCase();if(!create&&!code)throw Error('Enter a room code');const result=await api(create?'create':'join',{name,...(create?(savedHostSession?{hostSession:savedHostSession}:{hostKey:$('hostKey').value,rememberHost:$('rememberHost').checked}):{})},create?null:code,null);if(create){$('hostKey').value='';if(result.hostSession){savedHostSession=result.hostSession;try{localStorage.setItem(hostStorageKey,savedHostSession);}catch{}renderHostAccess();}}session={code:result.code,token:result.token};sessionStorage.setItem('insync-session',JSON.stringify(session));history.replaceState(null,'','?room='+session.code);openRoom(result.state);}catch(e){if(create&&savedHostSession&&e.status===403){forgetHost();$('hostKey').focus();}$('entryError').textContent=e.message;}}
function openRoom(s){stopped=false;$('welcome').hidden=true;$('room').hidden=false;clockOffset=s.now-Date.now();accept(s);if(!polling)poll();}
$('create').onclick=()=>enter(true);$('join').onclick=()=>enter(false);
$('copy').onclick=async()=>{const link=appUrl('?room='+session.code);try{await navigator.clipboard.writeText(link);$('copy').textContent='Link copied';setTimeout(()=>$('copy').textContent='Copy invite link',1500);}catch{prompt('Copy this invite link:',link);}};
$('leave').onclick=async()=>{stopped=true;try{await api('leave');}catch{}sessionStorage.removeItem('insync-session');location.href=appBase.href;};
$('youtubeAdd').onclick=async()=>{
  if(!state?.host||uploading||state.processing)return;
  $('youtubeAdd').disabled=true;
  try{
    const url=$('youtubeLink').value.trim();
    if(!url)throw Error('Paste a YouTube video link first');
    accept(await api('youtube',{url}));
    $('youtubeLink').value='';
    $('uploadStatus').textContent='YouTube link added. Each viewer needs to load the player and get ready.';
  }catch(e){$('uploadStatus').textContent=e.message;}
  finally{render();}
};
$('uploadBtn').onclick=()=>$('file').click();
$('file').onchange=async()=>{
  const file=$('file').files[0];if(!file||uploading)return;
  uploading=true;localUpload={stage:'uploading',percent:0,etaSeconds:null};
  $('uploadStatus').textContent='';$('uploadBtn').disabled=true;$('quality').disabled=true;renderProgress();
  const started=Date.now();
  try{
    await new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('POST',appUrl('api/'+session.code+'/upload'));
      xhr.setRequestHeader('X-Room-Token',session.token);
      xhr.setRequestHeader('X-Filename',encodeURIComponent(file.name));
      xhr.setRequestHeader('X-Video-Quality',$('quality').value);
      xhr.upload.onprogress=e=>{
        if(!e.lengthComputable)return;
        const elapsed=(Date.now()-started)/1000;
        localUpload={stage:'uploading',percent:Math.floor(100*e.loaded/e.total),etaSeconds:elapsed>2&&e.loaded>0?Math.max(0,Math.ceil((e.total-e.loaded)*elapsed/e.loaded)):null};
        renderProgress();
      };
      xhr.upload.onload=()=>{localUpload=null;renderProgress();};
      xhr.onload=()=>{try{const out=JSON.parse(xhr.responseText);if(xhr.status>=400)throw Error(out.error||'Upload failed');accept(out.state);resolve();}catch(e){reject(e);}};
      xhr.onerror=()=>reject(Error('Upload connection lost'));
      xhr.onabort=()=>reject(Error('Upload cancelled'));
      xhr.send(file);
    });
    $('uploadStatus').textContent=state?.video?.preparation==='copied'?'Video ready · Fast preparation, original video quality.':'Video ready. Everyone can click Ready to watch.';
  }catch(e){$('uploadStatus').textContent=e.message;}
  finally{uploading=false;localUpload=null;$('file').value='';render();renderProgress();}
};
async function control(action,time){try{accept(await api('control',{action,time}));}catch(e){showError(e.message);}}
$('play').onclick=()=>{if(!state?.host||!state.video||yt?.nativePending)return;control(state.wantPlay?'pause':'play');};
$('seek').onpointerdown=()=>scrubbing=true;$('seek').oninput=()=>{$('current').textContent=fmt(Number($('seek').value));};$('seek').onchange=()=>{scrubbing=false;if(state?.host)control('seek',Number($('seek').value));};$('seek').onpointercancel=()=>{scrubbing=false;showControls();};
$('sound').onclick=async()=>{if(!state?.video)return;if(isYoutube()){youtubeSound();return;}if(mediaError){enabled=false;loadMedia(state.video,target());return;}if(!enabled){if(activating)return;if(v.readyState<2){showError('Video is still loading. Try again in a moment.');return;}activating=true;try{await v.play();v.pause();enabled=true;}catch{v.muted=true;try{await v.play();v.pause();enabled=true;}catch{showError('Playback is not ready yet. Try again after the video loads.');}}finally{activating=false;sync();}}else v.muted=!v.muted;render();};
function target(s=state){if(!s?.video)return 0;return Math.min(s.video.duration,s.position+(s.phase==='playing'?Math.max(0,Date.now()+clockOffset-s.startAt)/1000:0));}
function ahead(t){for(let i=0;i<v.buffered.length;i++){if(v.buffered.start(i)<=t+.18&&v.buffered.end(i)>=t-.05)return Math.max(0,v.buffered.end(i)-t);}return 0;}
function covers(t){return ahead(t)>.08||!!(state?.video&&t>=state.video.duration-.08&&ahead(t-.15)>.04);}
function report(){if(!state?.video)return null;if(isYoutube())return youtubeReport();return {rev:state.rev,source:state.video.id,time:v.currentTime,ahead:ahead(v.currentTime),enabled,stalled:!v.paused&&!v.ended&&v.readyState<3,error:mediaError};}
async function poll(){polling=true;while(!stopped&&session){const start=Date.now();try{const s=await api('heartbeat',{report:report()});const rtt=Date.now()-start;if(rtt<clockRtt*1.25||clockRtt===Infinity){clockRtt=Math.min(clockRtt,rtt);clockOffset=s.now-(start+rtt/2);}connected=true;accept(s);showError('');}catch(e){connected=false;if(isYoutube())pauseYoutube();else v.pause();if(e.status===401||e.status===404){stopped=true;sessionStorage.removeItem('insync-session');showError(e.message+' Use Leave to return to the lobby.');break;}showError('Connection interrupted. Reconnecting…');}await sleep(Math.max(80,250-(Date.now()-start)));}polling=false;}
$('deleteVideo').onclick=async()=>{if(!state?.host||!state.video||!confirm(isYoutube()?'Remove this YouTube video from the room?':'Delete this movie from the server?'))return;try{accept(await api('delete-video'));$('uploadStatus').textContent='Video removed from the room.';}catch(e){showError(e.message);}};
function clearFileMedia(){
  if(media){media.abort.abort();if(media.url)URL.revokeObjectURL(media.url);}
  media=null;v.pause();v.removeAttribute('src');v.load();
}
function accept(s){
  if(!s||state&&s.rev<state.rev)return;
  const changed=s.video?.id!==state?.video?.id;
  state=s;
  if(changed){
    enabled=false;mediaError=false;
    destroyYoutube();clearFileMedia();
    $('playerError').hidden=true;$('youtubeNotice').hidden=true;
    if(s.video?.kind==='youtube'){
      playerFrame.classList.add('youtube-mode');
      v.hidden=true;$('youtubeBox').hidden=false;$('youtubeConsent').hidden=false;
      $('youtubeNotice').hidden=false;
      $('youtubeNotice').textContent='Load the YouTube player, then click Ready to watch.';
    }else{
      playerFrame.classList.remove('youtube-mode');v.hidden=false;
      $('youtubeBox').hidden=true;$('youtubeConsent').hidden=true;
      if(s.video)loadMedia(s.video,target());
    }
  }
  sync();render();
}
function youtubeApi(){
  if(window.YT?.Player)return Promise.resolve(window.YT);
  if(ytApiPromise)return ytApiPromise;
  ytApiPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const timer=setTimeout(()=>{script.remove();reject(Error('YouTube API did not load'));},15000);
    window.onYouTubeIframeAPIReady=()=>{clearTimeout(timer);resolve(window.YT);};
    script.src='https://www.youtube.com/iframe_api';
    script.onerror=()=>{clearTimeout(timer);script.remove();reject(Error('YouTube API blocked or unavailable'));};
    document.head.append(script);
  }).catch(e=>{ytApiPromise=null;throw e;});
  return ytApiPromise;
}
function destroyYoutube(){
  const old=yt;yt=null;
  if(old){clearTimeout(old.primeTimer);try{old.player?.destroy();}catch{}}
  $('youtubeMount').replaceChildren();
}
function youtubeError(message){
  enabled=false;mediaError=true;
  if(yt){yt.priming=false;clearTimeout(yt.primeTimer);}
  $('youtubeNotice').hidden=false;$('youtubeNotice').textContent=message;
  render();
}
function youtubeVisible(){
  if(document.visibilityState==='hidden')return false;
  const iframe=$('youtubeMount').querySelector('iframe');
  if(!iframe)return false;
  const fs=document.fullscreenElement||document.webkitFullscreenElement;
  const r=iframe.getBoundingClientRect();
  const width=document.documentElement.clientWidth||innerWidth;
  const height=document.documentElement.clientHeight||innerHeight;
  const w=Math.max(0,Math.min(width,r.right)-Math.max(0,r.left));
  const h=Math.max(0,Math.min(height,r.bottom)-Math.max(0,r.top));
  if(fs===iframe&&r.width>=200&&r.height>=200)return true;
  return r.width>=200&&r.height>=200&&w*h>r.width*r.height/2;
}
// Do not treat a short geometry change while entering/exiting fullscreen as a hidden tab.
// A genuinely backgrounded document is never exempt, and new playback still requires visibility.
function youtubeGeometrySettling(){return document.visibilityState==='visible'&&Date.now()<fullscreenSettlingUntil;}
$('youtubeLoad').onclick=()=>loadYoutube();
function renderYoutubeMode(){
  const button=$('youtubeMode');
  button.hidden=!isYoutube();
  button.textContent=youtubeCinema?'Cinema: On':'Cinema: Off';
  button.setAttribute('aria-pressed',String(youtubeCinema));
  button.title=youtubeCinema?'Cinema mode is on. Click for YouTube quality, captions and settings.':'Standard mode is on. Click to hide native playback controls.';
}
$('youtubeMode').onclick=()=>{
  if(!isYoutube())return;
  youtubeCinema=!youtubeCinema;
  try{localStorage.setItem('insync-youtube-mode',youtubeCinema?'cinema':'standard');}catch{}
  renderYoutubeMode();
  // This is a per-viewer preference. Never change the shared timeline or source.
  if(yt){
    let volume=storedVolume*100,muted=false;
    if(yt.ready&&!mediaError){try{volume=yt.player.getVolume();muted=yt.player.isMuted();}catch{}}
    loadYoutube({volume,muted});
  }
};
async function loadYoutube(audio={}){
  if(!isYoutube())return;
  destroyYoutube();mediaError=false;enabled=false;
  const start=Math.max(0,Math.floor(target()));
  $('youtubeConsent').hidden=true;
  const c={source:state.video.id,videoId:state.video.youtubeId,player:null,ready:false,priming:false,primeTimer:null,lastCommand:0,lastSeek:0,seekUntil:0,pauseUntil:0,playUntil:0,rate:1,rateRequestedAt:0,driftSince:0,driftSign:0,syncRev:null,nativePending:null,metaPending:false,lastMeta:0,blocked:false,lastPlayerState:-1};
  yt=c;
  $('youtubeNotice').textContent='Loading YouTube…';
  try{
    const YT=await youtubeApi();
    if(yt!==c)return;
    const frame=document.createElement('iframe');
    frame.title='YouTube video';frame.allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen';
    frame.allowFullscreen=true;frame.referrerPolicy='strict-origin-when-cross-origin';
    const u=new URL('https://www.youtube.com/embed/'+c.videoId);
    u.search=new URLSearchParams({enablejsapi:'1',origin:location.origin,playsinline:'1',controls:youtubeCinema?'0':'1',rel:'0',autoplay:'0',start:String(start)}).toString();
    frame.src=u.href;$('youtubeMount').replaceChildren(frame);
    c.player=new YT.Player(frame,{events:{
      onReady:e=>{
        if(yt!==c)return;
        c.ready=true;c.player=e.target;
        c.player.setVolume(Number.isFinite(audio.volume)?Math.max(0,Math.min(100,Math.round(audio.volume))):Math.round(storedVolume*100));
        if(audio.muted)c.player.mute();
        $('youtubeNotice').textContent=youtubeCinema?'Cinema mode. Click Ready to watch. Use Standard mode for quality and captions.':'Standard mode. Click Ready to watch.';
        sendYoutubeMetadata(c);render();
      },
      onStateChange:e=>{if(yt===c)youtubeState(c,e.data);},
      onError:e=>{if(yt===c)youtubeError([101,150].includes(e.data)?'This video does not allow embedding. Try another link.':e.data===153?'YouTube rejected the embed identity. Check the browser referrer settings.':'YouTube playback error ('+e.data+'). Try another link or retry.');},
      onAutoplayBlocked:()=>{if(yt===c){enabled=false;c.blocked=true;c.priming=false;clearTimeout(c.primeTimer);$('youtubeNotice').textContent='Playback was blocked. Click Ready to watch again or use Standard mode and play inside the YouTube player.';render();}}
    }});
  }catch(e){if(yt===c)youtubeError(e.message);}
}
async function sendYoutubeMetadata(c){
  if(yt!==c||!c.ready||!state?.host||state.video?.duration||c.metaPending||Date.now()-c.lastMeta<1000)return;
  const duration=c.player.getDuration();
  if(!Number.isFinite(duration)||duration<=0)return;
  c.lastMeta=Date.now();c.metaPending=true;
  try{const response=await api('youtube-meta',{source:c.source,duration});if(yt===c)accept(response);}
  catch(e){if(yt===c)youtubeError(e.message);}
  finally{c.metaPending=false;}
}
function pauseYoutube(){
  if(!yt?.ready)return;
  const c=yt;
  setYoutubeRate(c,1);
  if([1,3].includes(c.player.getPlayerState())){
    c.pauseUntil=Date.now()+2000;c.player.pauseVideo();
  }
}
async function nativeYoutubeControl(c,action){
  if(yt!==c||c.nativePending)return;
  c.nativePending=action;
  try{
    const response=await api('control',{action,source:c.source});
    if(yt===c){accept(response);$('youtubeNotice').textContent=action==='pause'?'Group paused.':'Waiting for everyone to be ready.';}
  }catch(e){if(yt===c){$('youtubeNotice').textContent=e.message;showError(e.message);}}
  finally{
    c.nativePending=null;
    if(yt===c){sync();render();}
  }
}
function youtubeState(c,code){
  const previous=c.lastPlayerState;c.lastPlayerState=code;
  const now=Date.now(),wasPriming=c.priming;
  const action=nativeGroupAction({
    code,previous,host:state?.host,phase:state?.phase,wantPlay:state?.wantPlay,
    duration:state?.video?.duration,processing:state?.processing,connected,
    visible:youtubeVisible(),priming:wasPriming,pending:c.nativePending,
    settling:youtubeGeometrySettling(),
    started:now+clockOffset>=state?.startAt,
    playCommand:now<c.playUntil,
    pauseCommand:now<c.pauseUntil,
    seekCommand:now<c.seekUntil
  });
  if(code===1){
    c.priming=false;clearTimeout(c.primeTimer);
    enabled=true;c.blocked=false;sendYoutubeMetadata(c);
    if(action==='play'){
      // Start through the server, not directly on the guest players.
      nativeYoutubeControl(c,'play');
      pauseYoutube();
    }else if(!connected||(!youtubeVisible()&&!youtubeGeometrySettling())||state.phase!=='playing'||Date.now()+clockOffset<state.startAt)pauseYoutube();
    if(wasPriming)$('youtubeNotice').textContent='Ready. Use the group controls to watch together.';
  }else if(code===2){
    if(action==='pause'){
      // The host's native pause is a room pause, not a local readiness failure.
      nativeYoutubeControl(c,'pause');
    }else if(!state?.host&&previous===1&&now>c.pauseUntil&&now>c.seekUntil&&now>c.playUntil&&!youtubeGeometrySettling()&&state.phase==='playing'&&now+clockOffset>=state.startAt){
      enabled=false;$('youtubeNotice').textContent='You paused locally. Click Ready to watch to rejoin.';
    }
    // Keep the command guard until its deadline; YouTube can emit duplicate
    // or delayed state events during a seek or layout transition.
  }
  render();
}
function youtubeSound(){
  if(mediaError){loadYoutube();return;}
  if(!yt){loadYoutube();return;}
  const c=yt;
  if(!c.ready)return;
  if(!enabled){
    if(c.priming)return;
    if(!youtubeVisible()){$('youtubeNotice').textContent='Make the YouTube player visible before starting.';return;}
    c.priming=true;c.blocked=false;
    $('youtubeNotice').textContent='Preparing playback…';
    c.primeTimer=setTimeout(()=>{if(yt===c&&c.priming){c.priming=false;enabled=false;$('youtubeNotice').textContent='Try Ready to watch again, or switch to Standard mode and use the native player.';render();}},12000);
    c.player.playVideo();
  }else{
    if(c.player.isMuted())c.player.unMute();else c.player.mute();
    renderAudio();
  }
}
function youtubeReport(){
  const c=yt,ready=c?.ready&&!mediaError;
  const code=ready?c.player.getPlayerState():-1;
  const actual=ready?c.player.getCurrentTime():0;
  const sampledAt=Date.now()+clockOffset;
  const playing=state.phase==='playing'&&sampledAt>=state.startAt;
  // Do not invent a contiguous buffer length from YouTube's loaded fraction.
  const hidden=!!(ready&&!youtubeVisible()&&!youtubeGeometrySettling());
  return {rev:state.rev,source:state.video.id,sampledAt,time:Number.isFinite(actual)?actual:0,ahead:0,enabled:!!(ready&&enabled),viewHidden:hidden,stalled:!ready||hidden||c.priming||code===3||(playing?code!==1:![2,5].includes(code)),error:mediaError};
}
function setYoutubeRate(c,rate){
  if(!c?.ready)return;
  // YouTube can reset its rate after a seek. Read the actual rate, not just our last request.
  try{
    if(c.player.getPlaybackRate()===rate){c.rate=rate;return;}
    if(c.rate!==rate||Date.now()-c.rateRequestedAt>1500){c.player.setPlaybackRate(rate);c.rate=rate;c.rateRequestedAt=Date.now();}
  }catch{}
}
function syncYoutube(){
  const c=yt;if(!c?.ready||mediaError)return;
  sendYoutubeMetadata(c);
  if(!connected||!youtubeVisible()){
    if(!c.priming&&(!connected||!youtubeGeometrySettling()))pauseYoutube();
    return;
  }
  if(c.priming||c.nativePending)return;
  const now=Date.now(),code=c.player.getPlayerState(),actual=c.player.getCurrentTime(),t=target();
  const playing=state.phase==='playing'&&now+clockOffset>=state.startAt;
  if(c.syncRev!==state.rev){c.syncRev=state.rev;c.driftSince=0;c.driftSign=0;}
  if(!enabled){if(code===1)pauseYoutube();return;}
  if(!playing&&code===1){pauseYoutube();return;}
  if(!state.video.duration||!Number.isFinite(actual))return;
  // Do not chase changing timestamps while YouTube is already loading.
  if(code===3){c.driftSince=0;c.driftSign=0;return;}
  if(playing&&youtubeGeometrySettling()){c.driftSince=0;c.driftSign=0;return;}
  if(playing&&[2,5,-1].includes(code)&&!c.blocked){
    // After a group start, allow the embedded player to start before correcting
    // drift. Repeated seeks on a paused player can starve the play command.
    if(now-c.lastCommand>1500&&now>=c.seekUntil){
      c.lastCommand=now;c.playUntil=now+3000;c.player.playVideo();
    }
    return;
  }
  if(playing&&code!==1)return;
  const delta=t-actual;
  const correction=youtubeCorrection({delta,playing,code});
  setYoutubeRate(c,1);
  if(!correction.seek){c.driftSince=0;c.driftSign=0;return;}
  const sign=Math.sign(delta);
  if(!c.driftSince||c.driftSign!==sign){c.driftSince=now;c.driftSign=sign;}
  // Small temporary deviations are not worth interrupting playback. While
  // paused, aligning to the fixed room target is safe and necessary.
  if(playing&&(now+clockOffset<state.startAt+2500||now-c.driftSince<1500))return;
  if(now-c.lastSeek<(playing?5000:2000)||now<c.seekUntil)return;
  c.lastSeek=now;c.seekUntil=now+2500;c.driftSince=0;c.driftSign=0;
  c.player.seekTo(t,true);
}
function loadMedia(video,t){if(media){media.abort.abort();if(media.url)URL.revokeObjectURL(media.url);}v.pause();v.removeAttribute('src');v.load();mediaError=false;$('playerError').hidden=true;const c={abort:new AbortController(),video,url:null,next:Math.max(0,video.segments.findLastIndex(s=>s.start<=Math.max(0,t-.2))),initialTarget:t};media=c;runMedia(c).catch(e=>{if(c!==media||c.abort.signal.aborted)return;mediaError=true;$('playerError').textContent='Video loading failed: '+e.message+' · Click Retry playback.';$('playerError').hidden=false;render();});}
async function runMedia(c){const type='video/mp4; codecs="'+c.video.codecs+'"';if(!window.MediaSource||!MediaSource.isTypeSupported(type))throw Error('This browser does not support the video codec. Try desktop Chrome or Edge.');const ms=new MediaSource();c.url=URL.createObjectURL(ms);v.src=c.url;await new Promise((res,rej)=>{ms.addEventListener('sourceopen',res,{once:true});c.abort.signal.addEventListener('abort',()=>rej(Error('Cancelled')),{once:true});});const sb=ms.addSourceBuffer(type);ms.duration=c.video.duration;const base=appUrl('media/'+session.code+'/'+c.video.id+'/');async function download(file){let last;for(let i=0;i<4;i++){try{const response=await fetch(base+file,{signal:c.abort.signal,headers:{'X-Room-Token':session.token}});if(!response.ok)throw Error('HTTP '+response.status);return await response.arrayBuffer();}catch(e){last=e;if(c.abort.signal.aborted)throw e;await sleep(300*(i+1));}}throw last;}
function update(fn){return new Promise((resolve,reject)=>{const done=()=>{cleanup();resolve();},bad=()=>{cleanup();reject(Error('Media buffer rejected a segment'));},cleanup=()=>{sb.removeEventListener('updateend',done);sb.removeEventListener('error',bad);c.abort.signal.removeEventListener('abort',bad);};sb.addEventListener('updateend',done,{once:true});sb.addEventListener('error',bad,{once:true});c.abort.signal.addEventListener('abort',bad,{once:true});try{fn();}catch(e){cleanup();reject(e);}});}
const init=await download('init.mp4');await update(()=>sb.appendBuffer(init));while(c===media&&!c.abort.signal.aborted){const pos=target();if(c.next<c.video.segments.length&&ahead(pos)<32){const seg=c.video.segments[c.next];const bytes=await download(seg.file);if(c!==media)return;await update(()=>sb.appendBuffer(bytes));c.next++;sync();}else{if(sb.buffered.length&&sb.buffered.start(0)<pos-20&&pos>25)await update(()=>sb.remove(0,pos-12));await sleep(200);}}}
function sync(){if(isYoutube()){syncYoutube();return;}if(!connected){v.pause();return;}if(!state?.video||!media||mediaError||activating)return;const t=target();const playing=state.phase==='playing'&&Date.now()+clockOffset>=state.startAt;const delta=t-v.currentTime;const seekNeeded=Math.abs(delta)>(playing?.65:.12);if(seekNeeded&&v.readyState>0){if(covers(t)){v.currentTime=t;}else{const next=media.video.segments[media.next];const pendingNear=next&&t>=next.start-4.3&&t<next.start+4.3;if(!pendingNear&&Math.abs(t-media.initialTarget)>1){loadMedia(state.video,t);return;}if(!playing)v.pause();}}
if(!playing||!enabled){if(!v.paused)v.pause();v.playbackRate=1;return;}if(v.readyState>=2&&v.paused&&!v.ended&&!playingPromise&&Date.now()-lastPlayAttempt>500){lastPlayAttempt=Date.now();playingPromise=true;v.play().catch(()=>{enabled=false;}).finally(()=>playingPromise=false);}if(!v.paused)v.playbackRate=Math.abs(delta)<.07?1:Math.max(.95,Math.min(1.05,1+delta*.14));}
function render(){if(!state)return;const s=state;const has=!!s.video;$('code').textContent=s.code;$('empty').hidden=has;$('emptyText').textContent=s.processing?'Preparing video chunks…':s.host?'Upload a video to begin.':'Your host will upload a video.';$('youtubeSource').hidden=!s.host;$('youtubeAdd').disabled=s.processing||uploading;$('youtubeLink').disabled=s.processing||uploading;renderYoutubeMode();$('fullscreen').hidden=false;$('fitMode').hidden=isYoutube()||!fullscreenActive();$('deleteVideo').textContent=isYoutube()?'Remove video':'Delete movie';$('deleteVideo').hidden=!s.host||!has;$('deleteVideo').disabled=s.processing;$('qualityControl').hidden=!s.host;$('quality').disabled=s.processing||uploading;$('uploadBtn').hidden=!s.host;$('uploadBtn').disabled=s.processing||uploading;$('title').textContent=s.video?.name||'Your video';$('subtitle').textContent=(isYoutube()?'YouTube · Group playback is best-effort. ':s.video?.quality?'Up to '+s.video.quality+' · ':'')+(s.host?'You are the host. You control playback for everyone.':'Only the host can control playback.');$('play').disabled=!has||!s.video?.duration||!s.host||s.processing||!!yt?.nativePending;$('play').textContent=s.wantPlay?'❚❚ Pause':'▶ Play';$('sound').disabled=!has;renderAudio();$('seek').disabled=!has||!s.video?.duration||!s.host;$('seek').max=s.video?.duration||100;if(!scrubbing){$('seek').value=target();$('current').textContent=fmt(target());}$('duration').textContent=fmt(s.video?.duration);const bad=s.members.filter(m=>m.status!=='Ready');const wait=s.phase==='buffering'||s.phase==='playing'&&Date.now()+clockOffset<s.startAt;$('overlay').hidden=isYoutube()||!wait;$('overlayTitle').textContent=s.phase==='playing'?'Starting together…':'Waiting for everyone';$('overlayText').textContent=s.phase==='playing'?'All viewers are ready':bad.length?bad.map(m=>m.name+' · '+m.status.toLowerCase()).join('  |  '):'Synchronizing playback';$('phase').textContent=isYoutube()?(wait?'Group waiting':s.phase==='playing'?'Group playing':'Group paused'):!has?'Waiting for video':wait?'Group buffering':s.phase==='playing'?'Playing in sync':'Paused';$('count').textContent=s.members.length;$('members').replaceChildren();for(const m of s.members){const row=document.createElement('div');row.className='member';const a=document.createElement('div');a.className='avatar';a.textContent=m.name.slice(0,1).toUpperCase();const info=document.createElement('div');info.className='memberinfo';const name=document.createElement('strong');name.textContent=m.name+(m.you?' (you)':'');const role=document.createElement('small');role.textContent=m.host?'Host':'Viewer';info.append(name,role);const st=document.createElement('div');st.className='memberstate'+(m.status==='Ready'?' ready':'');st.textContent=m.status+(has&&!isYoutube()?' · '+Math.floor(m.ahead)+'s':has&&isYoutube()&&Number.isFinite(m.offset)?' · '+(m.offset>=0?'+':'')+m.offset.toFixed(2)+'s':'');if(isYoutube())st.title='Actual playback offset from room clock (negative means behind)';row.append(a,info,st);$('members').append(row);}$('bufferMeter').hidden=isYoutube();const need=has?Math.min(s.bufferTarget,Math.max(0,s.video.duration-target())):s.bufferTarget;const min=s.members.length?Math.min(...s.members.map(m=>m.ahead)):0;$('meter').style.width=(need?Math.min(100,min/need*100):100)+'%';$('bufferCount').textContent=Math.floor(min)+' / '+Math.ceil(need)+' sec';$('syncText').textContent=!has?(s.processing?'Preparing video':'Waiting for video'):s.phase==='playing'&&!wait?isYoutube()?'Group playback active.':'Everyone is watching together.':bad.length?bad.length+' of '+s.members.length+' viewers still preparing.':'Everyone is ready.';renderProgress();updateCinemaPlayback();}
setInterval(()=>{if(state&&session){sync();updateCinemaPlayback();if(!scrubbing){$('current').textContent=fmt(target());$('seek').value=target();}}},100);
// Reconnect a refreshed tab to its existing room, rather than creating duplicate participants.
try{const saved=JSON.parse(sessionStorage.getItem('insync-session')||'null');if(saved&&saved.code===urlCode){session=saved;api('heartbeat').then(openRoom).catch(()=>{session=null;sessionStorage.removeItem('insync-session');});}}catch{}
