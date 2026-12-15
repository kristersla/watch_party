// Only parse a video ID; never fetch arbitrary user-supplied URLs on the server.
export function youtubeId(value){
  if(typeof value!=='string'||value.length>2048)return null;
  let u;try{u=new URL(value.trim());}catch{return null;}
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port)return null;
  const host=u.hostname.toLowerCase(),parts=u.pathname.split('/').filter(Boolean);
  let id;
  if(host==='youtu.be'&&parts.length===1)id=parts[0];
  else if(['youtube.com','www.youtube.com','m.youtube.com'].includes(host)){
    if(u.pathname==='/watch')id=u.searchParams.get('v');
    else if(parts.length===2&&['embed','shorts'].includes(parts[0]))id=parts[1];
  }
  return typeof id==='string'&&/^[A-Za-z0-9_-]{11}$/.test(id)?id:null;
}
export function validYoutubeDuration(value){return typeof value==='number'&&Number.isFinite(value)&&value>0&&value<=10800;}
