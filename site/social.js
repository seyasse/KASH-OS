'use strict';
/* KASH OS v0.9 — comptes, amis, chat (façon Steam) et comptes liés.
   Utilise $, $$, state, toast, escapeHtml, setPage, askConfirm définis dans index.html. */

const store={
  get(k,d=null){try{const v=localStorage.getItem(k);return v===null?d:JSON.parse(v);}catch{return d;}},
  set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch{}},
  del(k){try{localStorage.removeItem(k);}catch{}}
};
const social={av:store.get('kashos-avatars',{}),avBusy:false,me:null,friends:[],requests:[],blocked:[],tabs:[],active:null,msgs:{},seen:{},lastIn:null,
  dock:false,idle:false,lastInput:Date.now(),lastTyped:0,busy:false,again:false,timer:null,error:'',filter:'',
  prefs:{sound:true,notify:false,share:false,game:'',...store.get('kashos-social-prefs',{})}};
const PRESENCE={online:'En ligne',away:'Absent',busy:'Occupé',invisible:'Invisible',offline:'Hors ligne'};
const EMOJIS=['😀','😂','😅','😍','😎','🤔','😭','😡','👍','👎','👏','🙏','🔥','💀','🎮','🏆','❤️','💜','🌸','✨','🎉','👀','GG','EZ'];
const savePrefs=()=>store.set('kashos-social-prefs',social.prefs);

/* ---------- Supabase ---------- */
const configured=()=>/^https:\/\/[^/]+\.supabase\.co$/i.test(state.settings.supabaseUrl||'')&&!!state.settings.supabaseKey;
let refreshing=null;
async function sbRaw(path,{method='GET',body,token}={}){
  if(!configured())throw Error('Le service en ligne n’est pas encore configuré.');
  const headers={apikey:state.settings.supabaseKey,'Content-Type':'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  let r;try{r=await fetch(state.settings.supabaseUrl+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store'});}
  catch{throw Error('Connexion au serveur impossible. Vérifie ton réseau et l’URL Supabase.');}
  const text=await r.text();let data=null;try{data=text?JSON.parse(text):null;}catch{}
  if(!r.ok){const raw=data?.msg||data?.message||data?.error_description||data?.error||('Erreur serveur ('+r.status+')');const e=Error(frenchError(raw,data?.code));e.status=r.status;throw e;}
  return data;
}
function frenchError(m,code){
  if(code==='PGRST202'||/could not find the function/i.test(m))return 'Base non installée : exécute supabase.sql dans Supabase.';
  if(/invalid api key/i.test(m))return 'Clé Supabase refusée : vérifie la Publishable key dans config.js.';
  if(/invalid login credentials/i.test(m))return 'E-mail ou mot de passe incorrect.';
  if(/email not confirmed/i.test(m))return 'Confirme d’abord ton adresse e-mail (regarde tes spams).';
  if(/already registered/i.test(m))return 'Un compte existe déjà avec cet e-mail.';
  if(/rate limit/i.test(m))return 'Trop d’essais. Patiente quelques minutes.';
  return m;
}
function saveSession(s){
  if(!s.expires_at)s.expires_at=Math.floor(Date.now()/1000)+(Number(s.expires_in)||3600);
  state.session=s;store.set('kashos-session-v2',{...s,project:state.settings.supabaseUrl});
}
async function refreshAuth(){
  if(refreshing)return refreshing;
  refreshing=(async()=>{
    // Un autre onglet a peut-être déjà renouvelé la session.
    const other=store.get('kashos-session-v2');
    if(other&&other.refresh_token!==state.session?.refresh_token&&other.user?.id===state.session?.user?.id){state.session=other;if(other.expires_at-60>Date.now()/1000)return;}
    try{saveSession(await sbRaw('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:state.session.refresh_token}}));}
    catch(e){if(e.status===400||e.status===401){endSession();toast('Session expirée : reconnecte-toi.',true);}throw e;}
  })().finally(()=>refreshing=null);
  return refreshing;
}
async function rpc(name,args={}){
  if(!state.session)throw Error('Connecte-toi d’abord.');
  if(state.session.expires_at-60<Date.now()/1000)await refreshAuth();
  const call=()=>sbRaw('/rest/v1/rpc/'+name,{method:'POST',body:args,token:state.session?.access_token});
  try{return await call();}catch(e){if(e.status!==401||!state.session)throw e;await refreshAuth();return call();}
}

/* ---------- Session ---------- */
function endSession(){
  clearTimeout(social.timer);state.session=null;store.del('kashos-session-v2');
  Object.assign(social,{me:null,friends:[],requests:[],blocked:[],tabs:[],active:null,msgs:{},seen:{},lastIn:null,error:''});
  $('#chat-input').value='';renderSocial();
}
async function logout(){try{await rpc('kos_offline');await sbRaw('/auth/v1/logout?scope=local',{method:'POST',token:state.session?.access_token});}catch{}endSession();toast('Déconnexion effectuée.');}
async function startSession(){await rpc('kos_ensure_profile',{p_nickname:state.session.user?.user_metadata?.nickname||null});await sync();}

/* ---------- Synchronisation (présence + amis + messages) ---------- */
const chatVisible=()=>!document.hidden&&!!social.active&&(state.page==='friends'||social.dock);
function currentActivity(){
  const a={};
  if(social.prefs.game)a.game=social.prefs.game.slice(0,60);
  const s=state.spotify;
  if(social.prefs.share&&s?.connected&&s.playing&&s.title)a.music=(s.title+(s.artist?' — '+s.artist:'')).slice(0,140);
  return a;
}
function schedule(){clearTimeout(social.timer);if(state.session&&configured())social.timer=setTimeout(sync,document.hidden?20000:chatVisible()?2500:6000);}
async function sync(){
  if(!state.session||!configured())return;
  if(social.busy){social.again=true;return;}
  social.busy=true;clearTimeout(social.timer);
  const chat=social.active,list=social.msgs[chat]||[],last=list.length?list[list.length-1].id:0,uid=state.session.user.id;
  try{
    const data=await rpc('kos_sync',{p_status:social.pendingStatus||social.me?.status||null,p_away:social.idle,p_activity:currentActivity(),
      p_typing:Date.now()-social.lastTyped<5000?chat:null,p_chat:chat,p_after:Math.max(0,last-30),p_read:chatVisible()});
    if(state.session?.user?.id!==uid)return;
    if(social.pendingStatus&&data.me.status===social.pendingStatus)social.pendingStatus=null;
    notifyNew(data);
    setTimeout(()=>fetchAvatars(data),0);
    Object.assign(social,{me:data.me,friends:data.friends,requests:data.requests,blocked:data.blocked,error:''});
    for(const id of [...social.tabs])if(!social.friends.some(f=>f.id===id))closeTab(id,false);
    if(data.chat&&social.tabs.includes(data.chat)){
      const known=new Map((social.msgs[data.chat]||[]).map(m=>[m.id,m]));data.messages.forEach(m=>known.set(m.id,m));
      social.msgs[data.chat]=[...known.values()].sort((a,b)=>a.id-b.id).slice(-300);social.seen[data.chat]=data.seen;
      const f=social.friends.find(x=>x.id===data.chat);if(f&&chatVisible()&&data.chat===social.active)f.unread=0;
    }
  }catch(e){social.error=e.message;}
  finally{social.busy=false;renderSocial();if(social.again){social.again=false;sync();}else schedule();}
}
function notifyNew(data){
  const next={};let from=null;
  for(const f of data.friends){next[f.id]=Math.max(f.last_in,social.lastIn?.[f.id]||0);
    if(social.lastIn&&f.last_in>(social.lastIn[f.id]||0)&&!(f.id===social.active&&chatVisible()))from=f;}
  const incoming=data.requests.filter(r=>r.incoming);
  const newRequest=social.lastIn&&incoming.find(r=>!social.requests.some(o=>o.id===r.id));
  social.lastIn=next;
  if(!from&&!newRequest)return;
  const text=from?`Nouveau message de ${from.nickname}`:`${newRequest.nickname} veut t’ajouter en ami`;
  if(data.me.status==='busy')return;
  toast(text);if(social.prefs.sound)beep();
  if(social.prefs.notify&&document.hidden&&window.Notification?.permission==='granted'){try{new Notification('KASH OS',{body:text,tag:'kashos'});}catch{}}
}
let audio=null;
function beep(){try{audio=audio||new AudioContext();const o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime;o.frequency.setValueAtTime(660,t);o.frequency.setValueAtTime(990,t+.09);g.gain.setValueAtTime(.08,t);g.gain.exponentialRampToValueAtTime(.001,t+.28);o.connect(g).connect(audio.destination);o.start(t);o.stop(t+.3);}catch{}}

/* ---------- Affichage ---------- */
const hue=s=>{let h=0;for(const c of s)h=(h*31+c.charCodeAt(0))%360;return h;};
const avatar=(name,presence,id)=>{const p=id&&social.av[id]?.d;return `<span class="st-avatar ${presence?'is-'+presence:''} ${p?'has-photo':''}" style="--h:${hue(name)}">${p?`<img src="${escapeHtml(p)}" alt="">`:escapeHtml(name.slice(0,2).toUpperCase())}<i></i></span>`;};
const activityText=f=>f.activity?.game?'Joue à '+f.activity.game:f.activity?.music?'♫ '+f.activity.music:PRESENCE[f.presence];
// Ne remplace le HTML que s'il a changé : évite les clignotements à chaque synchronisation.
function paint(el,html){if(el&&el._html!==html){el._html=html;el.innerHTML=html;return true;}return false;}
function friendRow(f){return `<button type="button" class="st-friend ${f.id===social.active?'selected':''} ${f.activity?.game?'playing':f.presence}" data-chat="${f.id}">${avatar(f.nickname,f.presence,f.id)}<span class="st-friend-text"><b>${escapeHtml(f.nickname)}</b><small>${f.typing?'écrit…':escapeHtml(activityText(f))}</small></span>${f.unread?`<em class="st-unread">${f.unread>99?'99+':f.unread}</em>`:''}</button>`;}
function groupsHtml(){
  const q=social.filter.toLowerCase(),all=social.friends.filter(f=>f.nickname.toLowerCase().includes(q));
  const playing=all.filter(f=>f.presence!=='offline'&&f.activity?.game);
  const groups=[['EN JEU',playing],['EN LIGNE',all.filter(f=>f.presence!=='offline'&&!playing.includes(f))],['HORS LIGNE',all.filter(f=>f.presence==='offline')]];
  if(!social.friends.length)return '<p class="nothing-here">Aucun ami pour le moment. Envoie ton code ami à tes potes !</p>';
  return groups.filter(g=>g[1].length).map(([n,l])=>`<div class="st-group">${n} <span>${l.length}</span></div>${l.map(friendRow).join('')}`).join('')||'<p class="nothing-here">Aucun ami trouvé.</p>';
}
async function fetchAvatars(data){
  const cand=[[data.me.id,data.me.av],...data.friends.map(f=>[f.id,f.av])],want=[];let dirty=false;
  for(const [id,v] of cand){const c=social.av[id];if(v>0&&(!c||c.v<v))want.push(id);else if(!v&&c){delete social.av[id];dirty=true;}}
  if(dirty)store.set('kashos-avatars',social.av);
  if(!want.length||social.avBusy)return;social.avBusy=true;
  try{const got=await rpc('kos_get_avatars',{p_ids:want.slice(0,100)}),ver=Object.fromEntries(cand);
    for(const id of want)social.av[id]={v:got[id]?.v??ver[id],d:got[id]?.d||null};
    store.set('kashos-avatars',social.av);renderSocial();}catch{}finally{social.avBusy=false;}
}
function sidebarAvatar(){const p=state.session&&social.me&&social.av[social.me.id]?.d,el=$('#profile-button .avatar');if(el)paint(el,p?`<img src="${escapeHtml(p)}" alt="">`:'<span>✦</span>');}
function renderSocial(){
  const ready=configured(),on=!!state.session;
  $('#auth-setup').classList.toggle('hidden',ready);$('#auth-panel').classList.toggle('hidden',on);$('#social-panel').classList.toggle('hidden',!on);
  $('#dock').classList.toggle('hidden',!on||state.page==='friends');
  const me=social.me,status=social.pendingStatus||me?.status||'online',shown=social.idle&&status==='online'?'away':status;
  const unread=social.friends.reduce((n,f)=>n+f.unread,0),incoming=social.requests.filter(r=>r.incoming),total=unread+incoming.length;
  $('#profile-name').textContent=me?.nickname||'Joueur Kash OS';$('#profile-status').textContent=on?PRESENCE[shown]:'Mode local';
  $('#stat-friends').textContent=social.friends.length;
  for(const el of [$('#friends-badge'),$('#dock-badge')]){el.textContent=total;el.classList.toggle('hidden',!total);}
  document.title=(unread?`(${unread}) `:'')+'KASH OS — Game Hub';
  sidebarAvatar();
  if(!on)return;
  paint($('#me-avatar'),avatar(me?.nickname||'??',shown==='invisible'?'offline':shown,me?.id));
  $('#social-username').textContent=me?.nickname||'Chargement…';
  $('#social-email').textContent=state.session.user?.email||'';
  $('#friend-code').textContent=me?'#'+me.friend_code:'—';
  if(document.activeElement!==$('#my-status'))$('#my-status').value=status;
  $('#social-error').textContent=social.error;$('#social-error').classList.toggle('hidden',!social.error);
  paint($('#friend-requests'),social.requests.map(r=>`<div class="st-request"><span><b>${escapeHtml(r.nickname)}</b><small>${r.incoming?'veut être ton ami':'demande envoyée'}</small></span>${r.incoming?`<button type="button" data-accept="${r.id}" title="Accepter">✓</button>`:''}<button type="button" class="reject" data-reject="${r.id}" title="${r.incoming?'Refuser':'Annuler'}">×</button></div>`).join(''));
  const html=groupsHtml();paint($('#friends-list'),html);paint($('#dock-list'),html);
  $('#friend-count').textContent=social.friends.length;
  paint($('#blocked-list'),social.blocked.length?`<details><summary>Joueurs bloqués (${social.blocked.length})</summary>${social.blocked.map(b=>`<div class="st-request"><span><b>${escapeHtml(b.nickname)}</b></span><button type="button" data-unblock="${b.id}">Débloquer</button></div>`).join('')}</details>`:'');
  renderChat();
}
function linkify(text){return escapeHtml(text).replace(/https?:\/\/[^\s<]+/g,u=>`<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);}
function messagesHtml(list,f){
  const me=state.session.user.id;let day='',prev=null,out='';
  for(const m of list){
    const d=new Date(m.created_at),label=d.toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long'});
    if(label!==day){out+=`<div class="st-day"><span>${label}</span></div>`;day=label;prev=null;}
    const mine=m.sender===me,name=mine?social.me.nickname:f.nickname;
    if(!prev||prev.sender!==m.sender||d-new Date(prev.created_at)>300000)
      out+=`<div class="st-author ${mine?'mine':''}">${avatar(name,null,mine?me:f.id)}<b>${escapeHtml(name)}</b><time>${d.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</time></div>`;
    out+=`<div class="st-line">${linkify(m.body)}</div>`;prev=m;
  }
  const last=list[list.length-1];
  if(last&&last.sender===me&&social.seen[f.id]>=last.id)out+='<div class="st-seen">Vu ✓</div>';
  return out||'<div class="empty-chat"><span>✉</span><b>À vous de jouer !</b><p>Envoie le premier message.</p></div>';
}
function renderChat(){
  const f=social.friends.find(x=>x.id===social.active),box=$('#chat-messages');
  paint($('#chat-tabs'),social.tabs.map(id=>{const t=social.friends.find(x=>x.id===id);return t?`<div class="st-tab ${id===social.active?'active':''}"><button type="button" data-chat="${id}"><i class="dot is-${t.presence}"></i>${escapeHtml(t.nickname)}${t.unread?` <em class="st-unread">${t.unread}</em>`:''}</button><button type="button" data-close="${id}" aria-label="Fermer la discussion">×</button></div>`:'';}).join(''));
  $('#chat-title').textContent=f?.nickname||'Choisis un ami';
  $('#chat-sub').textContent=f?activityText(f):'Messagerie Kash OS';
  paint($('#chat-head-avatar'),f?avatar(f.nickname,f.presence,f.id):'<span class="chat-head-avatar">✦</span>');
  $('#chat-actions').classList.toggle('hidden',!f);
  const input=$('#chat-input');input.disabled=$('#chat-send').disabled=$('#emoji-toggle').disabled=!f;
  $('#typing-line').textContent=f?.typing?f.nickname+' est en train d’écrire…':'';
  const stick=box.scrollHeight-box.scrollTop-box.clientHeight<60||box.dataset.chat!==(f?.id||'');
  const html=!f?'<div class="empty-chat"><span>✉</span><b>Les meilleurs jeux se partagent.</b><p>Choisis un ami pour discuter.</p></div>':!social.msgs[f.id]?'<p class="nothing-here">Chargement…</p>':messagesHtml(social.msgs[f.id],f);
  if(paint(box,html)&&stick&&social.msgs[f?.id]){box.scrollTop=box.scrollHeight;box.dataset.chat=f.id;}
}
const drafts={};
function openChat(id){
  if(social.active)drafts[social.active]=$('#chat-input').value;
  if(!social.tabs.includes(id))social.tabs.push(id);
  social.active=id;social.lastTyped=0;$('#chat-input').value=drafts[id]||'';
  social.dock=false;$('#dock-panel').classList.add('hidden');
  if(state.page!=='friends')setPage('friends');
  const box=$('#chat-messages');box.dataset.chat='';box._html=null;
  renderSocial();sync();$('#chat-input').focus();
}
function closeTab(id,redraw=true){
  social.tabs=social.tabs.filter(x=>x!==id);delete drafts[id];
  if(social.active===id){social.active=social.tabs[social.tabs.length-1]||null;$('#chat-input').value=drafts[social.active]||'';}
  if(redraw){renderSocial();sync();}
}
async function act(fn,ok){try{const r=await fn();if(ok||r)toast(ok||r);await sync();return true;}catch(e){toast(e.message,true);return false;}}
async function addFriend(){
  const q=$('#find-user-input').value.trim();if(!q){toast('Indique un pseudo ou un code ami.');return;}
  try{const msg=await rpc('kos_add_friend',{p_query:q});$('#friend-feedback').textContent=msg;$('#find-user-input').value='';await sync();}
  catch(e){$('#friend-feedback').textContent=e.message;}
}
async function sendMessage(){
  const input=$('#chat-input'),body=input.value.trim(),to=social.active;if(!body||!to||social.sending)return;
  social.sending=true;input.value='';social.lastTyped=0;
  try{await rpc('kos_send',{p_to:to,p_body:body});await sync();$('#chat-messages').scrollTop=1e9;}
  catch(e){if(social.active===to&&!input.value)input.value=body;else drafts[to]=body;toast('Message non envoyé : '+e.message,true);}
  finally{social.sending=false;}
}
function showProfile(p){
  $('#card-body').innerHTML=`<div class="st-card-head">${avatar(p.nickname,p.presence,p.id)}<div><h3>${escapeHtml(p.nickname)}</h3><small>${escapeHtml(activityText(p))}</small></div></div>${p.bio?`<p>${escapeHtml(p.bio)}</p>`:''}<div class="st-links">${linkChips(p.links)}</div>`;
  $('#card-overlay').classList.remove('hidden');
}

/* ---------- Comptes liés ---------- */
const SERVICES={
  spotify:{name:'Spotify',icon:'♫',color:'#1ed760',open:'https://open.spotify.com/',help:'Ouvre Spotify > ton profil > ⋯ > Partager > Copier le lien.',hint:'Lien de ton profil (https://open.spotify.com/user/…)',re:/^https:\/\/open\.spotify\.com\/(intl-[a-z]+\/)?user\/[^\s<>"']+$/},
  discord:{name:'Discord',icon:'◉',color:'#7b83ff',open:'https://discord.com/channels/@me',help:'Ton nom d’utilisateur est sous ton avatar, en bas à gauche.',hint:'Ton nom d’utilisateur Discord',re:/^[A-Za-z0-9_.]{2,32}(#\d{4})?$/},
  steam:{name:'Steam',icon:'♨',color:'#66c0f4',open:'https://steamcommunity.com/my/profile',help:'Connecte-toi : la page de ton profil s’ouvre, copie son adresse.',hint:'https://steamcommunity.com/id/ton-pseudo',re:/^https:\/\/steamcommunity\.com\/(id|profiles)\/[A-Za-z0-9_-]+\/?$/},
  epic:{name:'Epic Games',icon:'✦',color:'#d5d9e8',open:'https://www.epicgames.com/account/personal',help:'Ton nom d’affichage est dans « Informations personnelles ».',hint:'Ton pseudo Epic',re:/^[^<>]{3,32}$/},
  riot:{name:'Riot Games',icon:'⬡',color:'#ff5667',open:'https://account.riotgames.com/',help:'Ton Riot ID (Pseudo#TAG) est affiché sur la page de ton compte.',hint:'Pseudo#TAG',re:/^[^<>#]{3,16}#[^<>#\s]{3,5}$/},
  roblox:{name:'Roblox',icon:'◇',color:'#ffb35c',open:'https://www.roblox.com/my/account',help:'Ton nom d’utilisateur est dans « Infos du compte ».',hint:'Ton nom d’utilisateur Roblox',re:/^[A-Za-z0-9_]{3,20}$/},
  twitch:{name:'Twitch',icon:'▣',color:'#b58cff',open:'https://www.twitch.tv/settings/profile',help:'Le nom de ta chaîne est dans les paramètres de ton profil.',hint:'Nom de ta chaîne',re:/^[A-Za-z0-9_]{3,25}$/,url:v=>'https://www.twitch.tv/'+v},
  tiktok:{name:'TikTok',icon:'♪',color:'#ff4f8b',open:'https://www.tiktok.com/setting',help:'Ton @pseudo apparaît sur ton profil TikTok.',hint:'@ton-pseudo',re:/^@[A-Za-z0-9._]{2,24}$/,url:v=>'https://www.tiktok.com/'+v},
  youtube:{name:'YouTube',icon:'▶',color:'#ff6b6b',open:'https://www.youtube.com/account',help:'Ton @handle est sur la page de ta chaîne.',hint:'@ta-chaine',re:/^@[^\s<>/?#]{3,30}$/,url:v=>'https://www.youtube.com/'+encodeURI(v)}
};
// Les liens des amis viennent du serveur : on les revalide avant de les afficher.
function linkChips(links){
  const chips=Object.entries(SERVICES).filter(([k,s])=>typeof links?.[k]==='string'&&s.re.test(links[k])).map(([k,s])=>{
    const v=links[k],href=s.url?s.url(v):/^https:/.test(v)?v:'';
    const inner=`<i style="color:${s.color}">${s.icon}</i><span><small>${s.name}</small>${escapeHtml(href&&!s.url?'Voir le profil ↗':v)}</span>`;
    return href?`<a class="st-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`:`<button type="button" class="st-chip" data-copy="${escapeHtml(v)}" title="Copier">${inner}</button>`;});
  return chips.join('')||'<p class="nothing-here">Aucun compte lié.</p>';
}
const localLinks=()=>social.me?.links||{};
async function saveLink(key,value){
  if(!state.session||!social.me){toast('Connecte-toi à ton compte Kash OS pour lier un compte.',true);setPage('friends');return false;}
  const links={...localLinks()};if(value)links[key]=value;else delete links[key];
  return act(()=>rpc('kos_update_profile',{p_nickname:social.me.nickname,p_bio:social.me.bio,p_links:links}).then(()=>{social.me.links=links;}),value?SERVICES[key].name+' lié ✓':SERVICES[key].name+' retiré.');
}
function renderLinks(){
  const grid=$('#link-grid');
  if(!grid.children.length)grid.innerHTML=Object.entries(SERVICES).map(([k,s])=>`<form class="link-card" data-service="${k}" style="--c:${s.color}"><div><i>${s.icon}</i><b>${s.name}</b><span></span></div><small class="link-help">${s.help} <a href="${s.open}" target="_blank" rel="noopener noreferrer">Ouvrir ${s.name} ↗</a></small><input name="v" maxlength="200" placeholder="${s.hint}" aria-label="${s.name}" autocomplete="off" spellcheck="false"><div><button class="btn-primary" type="submit">Lier</button><button class="outline-button" type="button" data-unlink="${k}">Retirer</button>${k==='twitch'&&!api&&twitchId()?'<button class="outline-button" type="button" data-twitch-login>Connexion Twitch ↗</button>':''}</div></form>`).join('');
  for(const card of grid.children){
    const k=card.dataset.service,v=localLinks()[k]||'',input=card.querySelector('input');
    if(document.activeElement!==input&&input.dataset.saved!==v){input.value=v;input.dataset.saved=v;}
    card.classList.toggle('linked',!!v);card.querySelector('span').textContent=v?'LIÉ':'';card.querySelector('[data-unlink]').hidden=!v;
  }
}

/* ---------- OAuth Spotify (PKCE) et Discord (implicite) : aucun secret ---------- */
// Dans l'app Windows (fichier local), les liens e-mail renvoient vers le site public.
const redirectUri=()=>api?'https://kash-os.pages.dev/':location.origin+'/';
const randomString=n=>{const c='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';return [...crypto.getRandomValues(new Uint8Array(n))].map(x=>c[x%c.length]).join('');};
const spotifyId=()=>String(state.settings.spotifyClientId||'').trim(),discordId=()=>String(state.settings.discordClientId||'').trim(),twitchId=()=>String(state.settings.twitchClientId||'').trim();
function noSpotify(){toast('Spotify n’est pas encore activé sur ce site. Lie ton profil Spotify dans « Mes comptes liés ».',true);$('#link-grid').scrollIntoView({behavior:'smooth'});}
async function spotifyLogin(){
  if(!/^[a-f0-9]{32}$/i.test(spotifyId())){noSpotify();return;}
  const verifier=randomString(64),st='sp_'+randomString(20);
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
  const challenge=btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  sessionStorage.setItem('kashos-oauth',JSON.stringify({state:st,verifier}));
  location.assign('https://accounts.spotify.com/authorize?'+new URLSearchParams({response_type:'code',client_id:spotifyId(),scope:'user-read-currently-playing',redirect_uri:redirectUri(),state:st,code_challenge_method:'S256',code_challenge:challenge}));
}
async function spotifyToken(params){
  const r=await fetch('https://accounts.spotify.com/api/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:spotifyId(),...params})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){if(d.error==='invalid_grant'){store.del('kashos-spotify');}throw Error('Spotify : '+(d.error_description||d.error||r.status));}
  const old=store.get('kashos-spotify',{});
  store.set('kashos-spotify',{access:d.access_token,refresh:d.refresh_token||old.refresh,expires:Date.now()+d.expires_in*1000});
}
async function webSpotifyCurrent(){
  let t=store.get('kashos-spotify');if(!t)return {connected:false};
  if(t.expires-60000<Date.now()){await spotifyToken({grant_type:'refresh_token',refresh_token:t.refresh});t=store.get('kashos-spotify');}
  const r=await fetch('https://api.spotify.com/v1/me/player/currently-playing',{headers:{Authorization:'Bearer '+t.access}});
  if(r.status===204)return {connected:true};
  if(r.status===403)return {connected:true,error:'Accès refusé : ajoute ce compte dans « User Management » de ton app Spotify (Premium requis pour le propriétaire).'};
  if(!r.ok)return {connected:true,error:'Spotify indisponible ('+r.status+')'};
  const d=await r.json();
  return {connected:true,playing:d.is_playing,title:d.item?.name,artist:d.item?.artists?.map(a=>a.name).join(', ')||d.item?.show?.name,image:d.item?.album?.images?.at(-1)?.url};
}
async function refreshSpotify(){
  try{state.spotify=api?await api.spotifyCurrent():await webSpotifyCurrent();}
  catch(e){state.spotify={connected:!!store.get('kashos-spotify'),error:e.message};}
  renderSpotify();
}
function renderSpotify(){
  const d=state.spotify||{connected:false};
  $('#spotify-connect-status').textContent=d.connected?'CONNECTÉ':'NON CONNECTÉ';
  $('#spotify-connect').textContent=d.connected?'Déconnecter Spotify':'Connecter Spotify ↗';
  paint($('#now-playing'),`<div class="album-placeholder">${d.image?`<img src="${escapeHtml(d.image)}" alt="">`:'♫'}</div><div class="track-text"><b>${escapeHtml(d.title||(d.error?'Lecture indisponible':'Aucun titre en cours'))}</b><small>${escapeHtml(d.error||(d.title?(d.artist||'Spotify')+(d.playing?' · En cours':' · En pause'):d.connected?'Lance un morceau sur Spotify':'Connecte Spotify pour commencer'))}</small></div><div class="sound-bars">${d.playing?'<i></i><i></i><i></i><i></i>':'♪'}</div>`);
}
function twitchLogin(){
  if(!/^[a-z0-9]{20,40}$/i.test(twitchId())){toast('Twitch n’est pas activé : saisis ton nom de chaîne.',true);return;}
  if(!state.session){toast('Connecte-toi d’abord à ton compte Kash OS.',true);setPage('friends');return;}
  const st='tw_'+randomString(20);sessionStorage.setItem('kashos-oauth',JSON.stringify({state:st}));
  location.assign('https://id.twitch.tv/oauth2/authorize?'+new URLSearchParams({client_id:twitchId(),redirect_uri:redirectUri(),response_type:'token',state:st}));
}
function discordLogin(){
  if(api){toast('Dans l’application, saisis ton pseudo Discord dans « Mes comptes liés ».');$('#link-grid').scrollIntoView({behavior:'smooth'});return;}
  if(!/^\d{17,20}$/.test(discordId())){toast('Ajoute ton Discord Client ID dans Paramètres, ou saisis ton pseudo ci-dessous.',true);setPage('settings');return;}
  if(!state.session){toast('Connecte-toi d’abord à ton compte Kash OS.',true);setPage('friends');return;}
  const st='dc_'+randomString(20);sessionStorage.setItem('kashos-oauth',JSON.stringify({state:st}));
  location.assign('https://discord.com/oauth2/authorize?'+new URLSearchParams({response_type:'token',client_id:discordId(),scope:'identify',redirect_uri:redirectUri(),state:st}));
}
// Retour de redirection : Spotify (?code), Discord (#access_token + state) ou e-mail Supabase (#access_token).
async function receiveCallbacks(){
  const query=new URLSearchParams(location.search),hash=new URLSearchParams(location.hash.slice(1));
  const st=query.get('state')||hash.get('state')||'';
  const isOauth=/^(sp|dc|tw)_/.test(st),isMail=!isOauth&&(hash.has('access_token')||hash.has('error_description'));
  if(!isOauth&&!isMail)return null;
  history.replaceState({},'',location.pathname);
  if(isMail){
    if(hash.get('error_description'))throw Error(hash.get('error_description'));
    const token=hash.get('access_token'),user=await sbRaw('/auth/v1/user',{token});
    saveSession({access_token:token,refresh_token:hash.get('refresh_token'),expires_in:hash.get('expires_in'),user});toast('Adresse e-mail confirmée !');return {page:'friends'};
  }
  let saved=null;try{saved=JSON.parse(sessionStorage.getItem('kashos-oauth'));}catch{}sessionStorage.removeItem('kashos-oauth');
  if(saved?.state!==st)throw Error('Connexion expirée, recommence.');
  if(query.get('error')||hash.get('error'))throw Error('Autorisation refusée.');
  if(st.startsWith('sp_')){await spotifyToken({grant_type:'authorization_code',code:query.get('code'),redirect_uri:redirectUri(),code_verifier:saved.verifier});toast('Spotify connecté ✓');return {page:'integrations'};}
  if(st.startsWith('tw_')){
    const tr=await fetch('https://api.twitch.tv/helix/users',{headers:{Authorization:'Bearer '+hash.get('access_token'),'Client-Id':twitchId()}});
    const tu=tr.ok?(await tr.json()).data?.[0]:null;if(!tu)throw Error('Twitch n’a pas confirmé ton compte.');
    return {page:'integrations',twitch:tu.login};
  }
  const r=await fetch('https://discord.com/api/users/@me',{headers:{Authorization:'Bearer '+hash.get('access_token')}});
  if(!r.ok)throw Error('Discord n’a pas confirmé ton compte.');
  const u=await r.json();return {page:'integrations',discord:u.username};
}

/* ---------- Événements ---------- */
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-chat],[data-close],[data-accept],[data-reject],[data-unblock],[data-copy],[data-unlink],[data-twitch-login]');if(!t)return;
  const d=t.dataset;
  if(t.matches('#chat-messages'))return;
  if(d.chat)openChat(d.chat);
  else if(d.close)closeTab(d.close);
  else if(d.accept)act(()=>rpc('kos_answer',{p_id:Number(d.accept),p_accept:true}),'Demande acceptée !');
  else if(d.reject)act(()=>rpc('kos_answer',{p_id:Number(d.reject),p_accept:false}),'Demande supprimée.');
  else if(d.unblock)act(()=>rpc('kos_unblock',{p_user:d.unblock}),'Joueur débloqué.');
  else if(d.copy)navigator.clipboard?.writeText(d.copy).then(()=>toast('Copié : '+d.copy)).catch(()=>toast('Copie impossible.',true));
  else if(t.hasAttribute('data-twitch-login'))twitchLogin();
  else if(d.unlink){$(`.link-card[data-service="${d.unlink}"] input`).dataset.saved=null;saveLink(d.unlink,'').then(renderLinks);}
});
$('#link-grid').addEventListener('submit',async e=>{
  e.preventDefault();const k=e.target.dataset.service,v=e.target.elements.v.value.trim();
  if(!SERVICES[k].re.test(v)){toast('Format attendu : '+SERVICES[k].hint,true);return;}
  if(await saveLink(k,v))renderLinks();
});
let isRegister=false;
function setAuthTab(value){isRegister=value;$('#login-tab').classList.toggle('active',!value);$('#register-tab').classList.toggle('active',value);$('#nickname-field').classList.toggle('hidden',!value);$('#account-nickname').required=value;$('#account-password').autocomplete=value?'new-password':'current-password';$('#account-submit').innerHTML=value?'Créer mon compte <span>↗</span>':'Se connecter <span>↗</span>';$('#auth-message').textContent='';}
$('#login-tab').onclick=()=>setAuthTab(false);$('#register-tab').onclick=()=>setAuthTab(true);
$('#account-form').onsubmit=async e=>{
  e.preventDefault();if(!configured()){toast('Configure d’abord Supabase.',true);setPage('settings');return;}
  const email=$('#account-email').value.trim(),password=$('#account-password').value,nickname=$('#account-nickname').value.trim();
  $('#account-submit').disabled=true;$('#auth-message').textContent='Connexion…';
  try{
    let result;
    if(isRegister){
      if(!/^[A-Za-z0-9_-]{3,24}$/.test(nickname))throw Error('Pseudo : 3 à 24 lettres, chiffres, _ ou -.');
      result=await sbRaw('/auth/v1/signup?redirect_to='+encodeURIComponent(redirectUri()),{method:'POST',body:{email,password,data:{nickname}}});
      if(!result.access_token){setAuthTab(false);$('#auth-message').textContent='Compte créé ! Confirme ton adresse e-mail, puis connecte-toi ici.';return;}
    }else result=await sbRaw('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}});
    saveSession(result);await startSession();$('#account-password').value='';$('#auth-message').textContent='';toast('Bienvenue sur Kash OS !');
  }catch(err){$('#auth-message').textContent=err.message;}finally{$('#account-submit').disabled=false;}
};
$('#logout-button').onclick=logout;
$('#find-user-button').onclick=addFriend;
$('#find-user-input').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();addFriend();}};
$('#friend-filter').oninput=e=>{social.filter=e.target.value;renderSocial();};
$('#copy-code').onclick=()=>social.me&&navigator.clipboard?.writeText(social.me.friend_code).then(()=>toast('Code ami copié !')).catch(()=>toast('Copie impossible.',true));
$('#my-status').onchange=e=>{social.pendingStatus=e.target.value;renderSocial();sync();};
$('#my-game').value=social.prefs.game;$('#my-game').onchange=e=>{social.prefs.game=e.target.value.trim();savePrefs();sync();};
$('#pref-sound').checked=social.prefs.sound;$('#pref-sound').onchange=e=>{social.prefs.sound=e.target.checked;savePrefs();if(e.target.checked)beep();};
$('#pref-notify').checked=social.prefs.notify&&window.Notification?.permission==='granted';
$('#pref-notify').onchange=async e=>{let ok=e.target.checked;if(ok)ok=!!window.Notification&&(await Notification.requestPermission())==='granted';if(e.target.checked&&!ok)toast('Notifications refusées par le navigateur.',true);e.target.checked=social.prefs.notify=ok;savePrefs();};
$('#share-music').checked=social.prefs.share;$('#share-music').onchange=e=>{social.prefs.share=e.target.checked;savePrefs();refreshSpotify().then(sync);};
let pendingAvatar;
function paintPhotoPreview(){const src=pendingAvatar===undefined?social.av[social.me?.id]?.d:pendingAvatar;$('#edit-photo-preview').innerHTML=src?`<img src="${escapeHtml(src)}" alt="">`:escapeHtml((social.me?.nickname||'?').slice(0,2).toUpperCase());}
async function resizeImage(file){
  if(!/^image\//.test(file.type))throw Error('Choisis un fichier image.');
  if(file.size>8e6)throw Error('Image trop lourde (8 Mo maximum).');
  let bmp;try{bmp=await createImageBitmap(file);}catch{throw Error('Image illisible.');}
  const S=128,c=document.createElement('canvas');c.width=c.height=S;const m=Math.min(bmp.width,bmp.height);
  c.getContext('2d').drawImage(bmp,(bmp.width-m)/2,(bmp.height-m)/2,m,m,0,0,S,S);
  for(const mime of ['image/webp','image/jpeg'])for(const q of [.85,.7,.55,.4]){const d=c.toDataURL(mime,q);if(d.startsWith('data:'+mime)&&d.length<35000)return d;}
  throw Error('Image trop complexe, essaie-en une autre.');
}
$('#edit-photo-pick').onclick=()=>$('#edit-photo').click();
$('#edit-photo').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;try{pendingAvatar=await resizeImage(f);paintPhotoPreview();}catch(err){toast(err.message,true);}};
$('#edit-photo-remove').onclick=()=>{pendingAvatar=null;paintPhotoPreview();};
$('#edit-profile').onclick=()=>{if(!social.me)return;pendingAvatar=undefined;paintPhotoPreview();$('#edit-nickname').value=social.me.nickname;$('#edit-bio').value=social.me.bio;$('#edit-overlay').classList.remove('hidden');};
$('#edit-form').onsubmit=async e=>{e.preventDefault();
  const ok=await act(async()=>{
    if(pendingAvatar!==undefined){const v=await rpc('kos_set_avatar',{p_data:pendingAvatar});social.av[social.me.id]={v,d:pendingAvatar};store.set('kashos-avatars',social.av);pendingAvatar=undefined;}
    await rpc('kos_update_profile',{p_nickname:$('#edit-nickname').value.trim(),p_bio:$('#edit-bio').value.trim(),p_links:localLinks()});
  },'Profil mis à jour ✓');
  if(ok)$('#edit-overlay').classList.add('hidden');};
$$('[data-dismiss]').forEach(b=>b.onclick=()=>b.closest('.modal-overlay').classList.add('hidden'));
const activeFriend=()=>social.friends.find(f=>f.id===social.active);
$('#view-profile').onclick=()=>activeFriend()&&showProfile(activeFriend());
for(const [id,block] of [['remove-friend',false],['block-friend',true]])$('#'+id).onclick=()=>{const f=activeFriend();if(f)askConfirm(block?'Bloquer ce joueur ?':'Retirer cet ami ?',block?`${f.nickname} ne pourra plus t’écrire ni t’envoyer de demande.`:`${f.nickname} disparaîtra de ta liste d’amis.`,()=>act(()=>rpc('kos_remove_friend',{p_friend:f.id,p_block:block}),block?'Joueur bloqué.':'Ami retiré.'));};
$('#chat-form').onsubmit=e=>{e.preventDefault();sendMessage();};
$('#chat-input').oninput=()=>{const was=Date.now()-social.lastTyped<5000;social.lastTyped=$('#chat-input').value?Date.now():0;if(!was)sync();};
$('#emoji-panel').innerHTML=EMOJIS.map(x=>`<button type="button">${x}</button>`).join('');
$('#emoji-toggle').onclick=()=>$('#emoji-panel').classList.toggle('hidden');
$('#emoji-panel').onclick=e=>{const b=e.target.closest('button');if(!b)return;const i=$('#chat-input');i.setRangeText(b.textContent,i.selectionStart,i.selectionEnd,'end');$('#emoji-panel').classList.add('hidden');i.focus();};
$('#dock-button').onclick=()=>{$('#dock-panel').classList.toggle('hidden');};
$('#dock-open').onclick=()=>{$('#dock-panel').classList.add('hidden');setPage('friends');};
document.addEventListener('keydown',e=>{if(e.key==='Escape')$$('#card-overlay,#edit-overlay,#emoji-panel,#dock-panel').forEach(x=>x.classList.add('hidden'));});
for(const type of ['pointermove','keydown','pointerdown'])document.addEventListener(type,()=>{social.lastInput=Date.now();if(social.idle){social.idle=false;sync();}},{passive:true});
setInterval(()=>{if(!social.idle&&Date.now()-social.lastInput>300000){social.idle=true;sync();}},15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync();else schedule();});
document.addEventListener('kashos:page',()=>{if(!state.session)$('#dock').classList.add('hidden');renderSocial();if(state.page==='integrations'){renderLinks();refreshSpotify();}sync();});
window.addEventListener('storage',e=>{if(e.key!=='kashos-session-v2')return;const s=store.get(e.key);if(!s&&state.session)endSession();else if(s&&s.user?.id===state.session?.user?.id)state.session=s;});
$('#spotify-connect').onclick=async()=>{
  try{
    if(api){if(state.spotify?.connected)await api.spotifyDisconnect();else{if(!/^[a-f0-9]{32}$/i.test(spotifyId())){noSpotify();return;}await api.spotifyConnect(spotifyId());}await refreshSpotify();return;}
    if(store.get('kashos-spotify')){store.del('kashos-spotify');await refreshSpotify();toast('Spotify déconnecté.');}else await spotifyLogin();
  }catch(e){toast('Connexion impossible : '+e.message,true);}
};
$('#discord-link').onclick=discordLogin;
api?.onSpotifyChanged(()=>refreshSpotify());
setInterval(()=>{if(state.page==='integrations'&&!document.hidden||social.prefs.share&&(api||store.get('kashos-spotify')))refreshSpotify();},12000);

/* ---------- Démarrage ---------- */
async function bootSocial(){
  const saved=store.get('kashos-session-v2');
  if(saved?.access_token&&saved.user?.id&&saved.project===state.settings.supabaseUrl)state.session=saved;
  let back=null;
  try{back=await receiveCallbacks();}catch(e){toast(e.message,true);}
  renderSocial();renderLinks();refreshSpotify();
  if(back)setPage(back.page);
  if(state.session&&configured()){
    try{await startSession();if(back?.discord){await saveLink('discord',back.discord);}if(back?.twitch){await saveLink('twitch',back.twitch);}renderLinks();}
    catch(e){social.error=e.message;renderSocial();schedule();}
  }
}
