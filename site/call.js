'use strict';
/* KASH OS v0.11 — appels vocaux entre amis (WebRTC, audio pair à pair).
   Le serveur ne fait passer que la « poignée de main » (kos_sig_*) ; la voix va directement d'un PC à l'autre.
   Utilise rpc, social, state, toast, escapeHtml définis dans social.js / index.html. */
const CALL_ICE={iceServers:[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302','stun:stun.cloudflare.com:3478']}],bundlePolicy:'max-bundle'};
const call={phase:'idle',peer:null,id:'',pc:null,local:null,after:0,pendingIce:[],muted:false,ringTimer:0,statTimer:0,poll:0,busyPoll:false,audio:null,ring:null,startedAt:0,rtt:null,offer:null};
// Serveurs relais (TURN) optionnels : config.js › turnServers: [{urls:'turn:…', username:'…', credential:'…'}]
(function(){try{const t=window.KASH_OS_CONFIG?.turnServers;if(Array.isArray(t))for(const x of t.slice(0,6))if(x&&/^turns?:/i.test([].concat(x.urls||'')[0]||'')&&typeof x.username==='string'&&typeof x.credential==='string')CALL_ICE.iceServers.push({urls:x.urls,username:x.username,credential:x.credential});}catch{}})();
function callFriend(id){return social.friends.find(f=>f.id===id);}
function callUi(){
  let bar=$('#call-bar');
  if(call.phase==='idle'){bar?.remove();return;}
  if(!bar){bar=document.createElement('div');bar.id='call-bar';bar.className='call-bar';bar.setAttribute('role','alertdialog');document.body.appendChild(bar);
    bar.onclick=e=>{const b=e.target.closest('[data-call]');if(!b)return;const a=b.dataset.call;if(a==='accept')callAccept();else if(a==='hangup')callHangup(true);else if(a==='mute')callMute();};}
  const f=callFriend(call.peer),name=escapeHtml(f?.nickname||'Ami');
  const label={calling:'Appel en cours…',ringing:'Appel entrant',connecting:'Connexion…',connected:'En ligne'}[call.phase]||'';
  const ping=call.phase==='connected'&&call.rtt!=null?` · ping ${call.rtt} ms`:'';
  bar.innerHTML=`<div class="call-who"><b>${name}</b><small>${label}${ping}</small></div><div class="call-btns">${call.phase==='ringing'?'<button class="call-accept" data-call="accept" aria-label="Décrocher">📞 Décrocher</button>':''}${call.phase==='connected'?`<button data-call="mute" aria-label="Micro">${call.muted?'🔇':'🎙️'}</button>`:''}<button class="call-end" data-call="hangup" aria-label="Raccrocher">${call.phase==='ringing'?'Refuser':'Raccrocher'}</button></div>`;
}
function callRing(on){
  clearInterval(call.ring);call.ring=0;if(!on)return;
  const beep=()=>{try{const c=(window.__callAudioCtx=window.__callAudioCtx||new AudioContext()),o=c.createOscillator(),g=c.createGain(),t=c.currentTime;o.frequency.value=660;g.gain.setValueAtTime(.08,t);g.gain.exponentialRampToValueAtTime(.001,t+.5);o.connect(g).connect(c.destination);o.start(t);o.stop(t+.55);}catch{}};
  beep();call.ring=setInterval(beep,1600);
}
async function callSend(kind,payload){try{await rpc('kos_sig_send',{p_to:call.peer,p_kind:kind,p_payload:{id:call.id,...payload}});}catch(e){if(kind!=='ice')console.warn('signal',e.message);}}
function callReset(){
  callRing(false);clearTimeout(call.ringTimer);clearInterval(call.statTimer);
  try{call.pc?.close();}catch{}call.local?.getTracks().forEach(t=>t.stop());
  if(call.audio){call.audio.srcObject=null;call.audio.remove();}
  Object.assign(call,{phase:'idle',peer:null,id:'',pc:null,local:null,pendingIce:[],muted:false,audio:null,rtt:null,offer:null});callUi();callPollKick();
}
async function callMic(){
  try{return await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1},video:false});}
  catch(e){throw Error(e.name==='NotFoundError'?'Aucun micro détecté.':'Micro refusé : autorise-le dans Windows (Paramètres › Confidentialité › Micro).');}
}
function callPc(){
  const pc=new RTCPeerConnection(CALL_ICE);call.pc=pc;
  pc.onicecandidate=e=>{if(e.candidate)callSend('ice',{c:e.candidate.toJSON()});};
  pc.ontrack=e=>{if(!call.audio){call.audio=document.createElement('audio');call.audio.autoplay=true;document.body.appendChild(call.audio);}call.audio.srcObject=e.streams[0]||new MediaStream([e.track]);call.audio.play?.().catch(()=>{});};
  pc.onconnectionstatechange=()=>{
    if(pc!==call.pc)return;
    if(pc.connectionState==='connected'&&call.phase!=='connected'){call.phase='connected';call.startedAt=Date.now();clearTimeout(call.ringTimer);callRing(false);callUi();callPollKick();
      call.statTimer=setInterval(async()=>{try{const st=await pc.getStats();st.forEach(r=>{if(r.type==='candidate-pair'&&r.state==='succeeded'&&r.nominated&&typeof r.currentRoundTripTime==='number')call.rtt=Math.round(r.currentRoundTripTime*1000);});callUi();}catch{}},2000);}
    else if(pc.connectionState==='failed'){if(call.phase!=='idle'){toast('Impossible de relier vos PC (réseau trop fermé).',true);callHangup(true);}}
    else if(pc.connectionState==='disconnected'&&call.phase==='connected'){setTimeout(()=>{if(pc===call.pc&&pc.connectionState==='disconnected')callHangup(true,'Connexion perdue.');},6000);}
  };
  call.local.getTracks().forEach(t=>pc.addTrack(t,call.local));
  return pc;
}
async function callStart(id){
  if(call.phase!=='idle'){toast('Tu es déjà en appel.',true);return;}
  const f=callFriend(id);if(!f){return;}if(!window.RTCPeerConnection){toast('Appels indisponibles ici.',true);return;}
  call.phase='calling';call.peer=id;call.id=Math.random().toString(36).slice(2,10)+Date.now().toString(36);callUi();
  try{call.local=await callMic();const pc=callPc(),offer=await pc.createOffer();await pc.setLocalDescription(offer);
    await callSend('offer',{sdp:offer.sdp,ts:Date.now()});
    call.ringTimer=setTimeout(()=>{if(call.phase==='calling'){toast('Pas de réponse.');callHangup(true);}},40000);callPollKick();}
  catch(e){toast(e.message,true);callHangup(true);}
}
async function callAccept(){
  if(call.phase!=='ringing'||!call.offer)return;call.phase='connecting';callRing(false);callUi();
  try{call.local=await callMic();const pc=callPc();await pc.setRemoteDescription({type:'offer',sdp:call.offer});
    for(const c of call.pendingIce.splice(0))await pc.addIceCandidate(c).catch(()=>{});
    const ans=await pc.createAnswer();await pc.setLocalDescription(ans);await callSend('answer',{sdp:ans.sdp});}
  catch(e){toast(e.message,true);callHangup(true);}
}
function callHangup(notify,msg){if(call.phase==='idle')return;if(notify&&call.peer)callSend('hangup',{});if(msg)toast(msg);callReset();}
function callMute(){call.muted=!call.muted;call.local?.getAudioTracks().forEach(t=>t.enabled=!call.muted);callUi();}
async function callHandle(sig){
  const p=sig.payload||{},from=sig.from;
  if(sig.kind==='offer'){
    if(!callFriend(from)||(p.ts&&Math.abs(Date.now()-p.ts)>60000))return;
    if(call.phase!=='idle'){if(call.peer!==from||call.id!==p.id){await rpc('kos_sig_send',{p_to:from,p_kind:'busy',p_payload:{id:p.id}}).catch(()=>{});}return;}
    Object.assign(call,{phase:'ringing',peer:from,id:p.id,offer:p.sdp,pendingIce:[]});callRing(true);callUi();
    call.ringTimer=setTimeout(()=>{if(call.phase==='ringing')callHangup(true);},40000);
    try{if(document.hidden&&Notification?.permission==='granted')new Notification('KASH OS',{body:(callFriend(from)?.nickname||'Un ami')+' t’appelle'});}catch{}
    return;}
  if(from!==call.peer||p.id!==call.id)return;
  if(sig.kind==='answer'&&call.pc&&call.phase==='calling'){call.phase='connecting';callUi();await call.pc.setRemoteDescription({type:'answer',sdp:p.sdp}).catch(e=>toast(e.message,true));
    for(const c of call.pendingIce.splice(0))await call.pc.addIceCandidate(c).catch(()=>{});}
  else if(sig.kind==='ice'&&p.c){if(call.pc?.remoteDescription)await call.pc.addIceCandidate(p.c).catch(()=>{});else call.pendingIce.push(p.c);}
  else if(sig.kind==='hangup'){toast((callFriend(from)?.nickname||'Ton ami')+' a raccroché.');callReset();}
  else if(sig.kind==='busy'){toast((callFriend(from)?.nickname||'Ton ami')+' est déjà en appel.',true);callReset();}
}
async function callPollOnce(){
  if(call.busyPoll||!state.session||typeof configured==='function'&&!configured())return;call.busyPoll=true;
  try{const list=await rpc('kos_sig_poll',{p_after:call.after});if(Array.isArray(list))for(const s of list){call.after=Math.max(call.after,Number(s.id)||0);await callHandle(s);}}
  catch{}finally{call.busyPoll=false;}
}
function callPollKick(){
  clearTimeout(call.poll);
  const delay=call.phase==='idle'?(document.hidden?8000:2500):(call.phase==='connected'?2500:700);
  call.poll=setTimeout(async()=>{await callPollOnce();callPollKick();},delay);
}
// Bouton « Appeler » dans l'en-tête du chat.
function callButton(){const f=callFriend(social.active),b=$('#call-friend');if(!b)return;b.disabled=!f||f.presence==='offline'||call.phase!=='idle';b.title=!f?'':f.presence==='offline'?'Ton ami est hors ligne':'Appel vocal';}
document.addEventListener('click',e=>{if(e.target.closest('#call-friend')&&social.active)callStart(social.active);});
document.addEventListener('visibilitychange',callPollKick);
setInterval(callButton,1000);callPollKick();
window.__call={start:callStart,accept:callAccept,hangup:()=>callHangup(true),info:()=>({phase:call.phase,rtt:call.rtt,peer:call.peer})};
