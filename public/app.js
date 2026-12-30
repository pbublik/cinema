import {Player} from './player.js';
import {wallpapers} from './wallpapers.js';
const $=id=>document.getElementById(id);
let roomId=/^\/room\/([\w-]{32})$/.exec(location.pathname)?.[1]||null;
let self,host,state,socket,reconnectTimer,retry=0,stopped=false,connected=false,serverOffset=0,pendingControl=null,inflight=false,controlTimer,toastTimer;
let videoKey=null,manualSync=false,joined=false,historyPending=false,oldest=null,messageIds=new Set();
let playbackLocked=false;
let draftQuote=null, chatPending=null, mentionPattern;
let mentionChime;
const nickColors=new Map();
const nickPalette=[2,4,3,6,7,10,12,5,13,9,11,8];
const chatTime=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit'});
const playbackLock=$('playback-lock');
const storage={get(key){try{return localStorage.getItem(key);}catch{return null;}},set(key,value){try{localStorage.setItem(key,value);}catch{}}};
function applyTheme(night){
  document.documentElement.dataset.theme=night?'night':'light';
  $('theme').setAttribute('aria-pressed',String(night));
  $('theme').textContent=night?'Light theme':'Night theme';
  document.querySelector('meta[name="theme-color"]').content=night?'#191c2d':'#23595a';
}
applyTheme(storage.get('theme')==='night');
$('theme').onclick=()=>{
  const night=document.documentElement.dataset.theme!=='night';
  applyTheme(night);
  storage.set('theme',night?'night':'light');
};
const chatFont=$('chat-font');
chatFont.value=storage.get('chatFont')==='arial'?'arial':'fixedsys';
document.documentElement.dataset.chatFont=chatFont.value;
chatFont.onchange=()=>{
  document.documentElement.dataset.chatFont=chatFont.value;
  storage.set('chatFont',chatFont.value);
};
const backgroundMode=$('background-mode');
for(const {id,label} of wallpapers)backgroundMode.add(new Option(label,id));
backgroundMode.value=storage.get('background')||'color';
if(!backgroundMode.value)backgroundMode.value='color';
function applyBackground(){
  const root=document.documentElement;
  const wallpaper=wallpapers.find(({id})=>id===backgroundMode.value);
  root.dataset.background=backgroundMode.value;
  root.toggleAttribute('data-tiled-wallpaper',Boolean(wallpaper?.tile));
  if(wallpaper)root.style.setProperty('--wallpaper',`url('/${wallpaper.file}')`);
  else root.style.removeProperty('--wallpaper');
}
applyBackground();
backgroundMode.addEventListener('change',()=>{
  applyBackground();
  storage.set('background',backgroundMode.value);
});
const player=new Player({mount:$('player-mount'),onControl:controlFromPlayer,onNotice:notice,onReady:()=>reconcile(true),onAd:ad=>$('sync-status').textContent=ad?'◷ Ad break':'⟳ Syncing',onVideoRejected:()=>{clearTimeout(controlTimer);pendingControl=null;toast('Only the video selected for this room can play here.');}});
function notice(text){$('player-notice').replaceChildren();$('player-notice').hidden=!text;if(!text)return;$('player-notice').append(document.createTextNode(text));if(state?.video){const link=document.createElement('a');link.href=state.video.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Open in VK';$('player-notice').append(link);}}
function toast(text){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,3500);}
function error(text){$(joined?'room-error':'entry-error').textContent=text;}
async function request(path,data){const response=await fetch(path,{method:data?'POST':'GET',credentials:'same-origin',headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});const result=await response.json();if(!response.ok)throw new Error(result.error||'Server unavailable.');return result;}
const screeningRequest=request('/api/screening').then(data=>{
  if(data.announcement){
    $('announcement').textContent=data.announcement;
    $('announcement-track').classList.add('has-announcement');
  }
  return data;
}).catch(error=>({error}));
if(!roomId){
  const form=$('screening-form');
  const feedback=$('screening-feedback');
  const saveButton=form.querySelector('button');
  const dateFormat=new Intl.DateTimeFormat('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
  function showScreening(screening){
    $('screening-status').hidden=Boolean(screening);
    $('screening-details').hidden=!screening;
    if(!screening)return;
    $('screening-title').textContent=screening.title;
    $('screening-date').dateTime=screening.date;
    $('screening-date').textContent=dateFormat.format(new Date(screening.date));
    $('screening-time').textContent=screening.time||'';
    $('screening-time').hidden=!screening.time;
    const poster=$('screening-image');
    poster.hidden=!screening.image;
    if(screening.image){
      poster.alt=`Poster for ${screening.title}`;
      poster.src=screening.image;
    }
    else poster.removeAttribute('src');
    const link=$('screening-link');
    link.hidden=!screening.url;
    if(screening.url)link.href=screening.url;
    else link.removeAttribute('href');
    for(const field of ['title','date','url'])form.elements.namedItem(field).value=screening[field]??'';
  }
  $('screening-board').hidden=false;
  screeningRequest.then(({screening,watchedFilms=[],lastWatched=false,editingEnabled,error})=>{
    if(error)throw error;
    $('screening-heading').textContent=lastWatched?'Last watched':'Next screening';
    showScreening(screening);
    $('screening-editor').hidden=!editingEnabled;
    for(const entry of watchedFilms){
      const [,date='',film=entry]=entry.match(/^(.+?)\s+[—–]\s+([\s\S]+)$/)??[];
      const [title,director]=film.split(/,\s*dir\.\s*/i,2);
      const row=$('watched-rows').insertRow();
      for(const value of [date,title,director??''])row.insertCell().textContent=value;
    }
    $('watched-films').hidden=!watchedFilms.length;
  }).catch(error=>{$('screening-status').textContent=error.message;});
  $('screening-image').onerror=()=>{$('screening-image').hidden=true;};
  form.onsubmit=async event=>{
    event.preventDefault();
    feedback.textContent='';
    saveButton.disabled=true;
    try{
      const {screening}=await request('/api/screening',Object.fromEntries(new FormData(form)));
      showScreening(screening);
      form.elements.namedItem('key').value='';
      $('screening-editor').open=false;
    }catch(error){feedback.textContent=error.message;}
    finally{saveButton.disabled=false;}
  };
}
function send(data){if(socket?.readyState===WebSocket.OPEN){socket.send(JSON.stringify(data));return true;}error('Connection lost. Please wait while we reconnect.');return false;}
function updateChatButtons(){
  $('send-message').disabled=!connected||!!chatPending;
  $('danmaku-send').disabled=!connected||!!chatPending;
}
function setConnected(value,label){
  connected=value;
  $('connection').textContent=label;
  $('connection').classList.toggle('online',value);
  $('message').disabled=!value;
  updateChatButtons();
  if(value)updatePermissions();
  else renderPeople([]);
}
function updatePermissions(){
  const isHost=!!self&&host===self;
  $('messages').toggleAttribute('data-can-moderate',isHost);
  $('messages').toggleAttribute('data-connected',connected);
  if(!isHost&&playbackLocked)setPlaybackLock(false);
  const canControl=connected&&isHost&&!playbackLocked;
  for(const id of ['video-url','open-video','play','pause','seek'])$(id).disabled=!canControl;
  $('seek-form').querySelector('button').disabled=!canControl;
  $('sync').disabled=!connected||playbackLocked;
  $('playback-controls').hidden=!state?.video||!isHost;
  playbackLock.hidden=!isHost||!state?.video;
  $('role-note').textContent=isHost?'You are the host':'Host controls playback';
  $('empty-hint').textContent=isHost?'Paste a VK Video link above.':'Waiting for the host to open a video.';
}
function setPlaybackLock(locked){
  playbackLocked=locked;
  // Keep the embedded player visible and synced, but remove it from pointer and keyboard input.
  player.mount.toggleAttribute('inert',locked);
  playbackLock.setAttribute('aria-checked',String(locked));
}
playbackLock.addEventListener('click',event=>{
  if(playbackLock.hidden)return;
  if(!playbackLocked&&player.mount.contains(document.activeElement))playbackLock.focus({preventScroll:true});
  setPlaybackLock(!playbackLocked);
  updatePermissions();
  // After a mouse or touch activation, Space must not immediately toggle the switch back.
  if(playbackLocked&&event.detail>0)playbackLock.blur();
});
function paintNick(element,userId){
  if(!nickColors.has(userId))nickColors.set(userId,nickPalette[nickColors.size%nickPalette.length]);
  element.dataset.nickColor=nickColors.get(userId);
  element.classList.add('nick');
}
function insertMention(nickname){
  const input=$('message');
  if(input.disabled)return;
  const {selectionStart:start,selectionEnd:end}=input;
  const prefix=start>0&&!/\s/.test(input.value[start-1])?' ':'';
  const mention=prefix+'@'+nickname+' ';
  if(input.value.length-end+start+mention.length>input.maxLength)return;
  input.setRangeText(mention,start,end,'end');
  input.focus();
}
function chatNick(userId,nickname){
  const name=document.createElement(userId===self?'span':'button');
  name.textContent=nickname;
  paintNick(name,userId);
  if(userId!==self){
    name.type='button';
    name.title='Mention '+nickname;
    name.setAttribute('aria-label',name.title);
    name.onclick=()=>insertMention(nickname);
  }
  return name;
}
function renderPeople(members){
  const onlineMembers=members.filter(member=>member.online);
  const ownName=onlineMembers.find(member=>member.id===self)?.nickname;
  if(ownName){
    const escaped=ownName.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
    mentionPattern=new RegExp('(^|[^\\p{L}\\p{N}_@])@'+escaped+'(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])','iu');
  }
  const list=$('people');
  const rows=document.createDocumentFragment();
  $('online-count').textContent=onlineMembers.length;
  for(const member of onlineMembers){
    const el=document.createElement('div');
    el.className='person';
    const name=chatNick(member.id,member.nickname);
    if(member.host)name.setAttribute('data-host','');
    el.append(name);
    if(host===self&&member.id!==self){
      const transfer=document.createElement('button');
      transfer.type='button';
      transfer.className='transfer';
      transfer.textContent='♔';
      transfer.title='Make '+member.nickname+' the host';
      transfer.setAttribute('aria-label',transfer.title);
      transfer.onclick=()=>send({type:'transfer',version:state.version,userId:member.id});
      el.append(transfer);
    }
    rows.append(el);
  }
  list.replaceChildren(rows);
  updatePermissions();
}
function nearBottom(){
  const el=$('messages');
  const threshold=watch.classList.contains('floating-chat')?16:65;
  return el.scrollHeight-el.scrollTop-el.clientHeight<threshold;
}
function scrollBottom(){$('messages').scrollTop=$('messages').scrollHeight;$('new-messages').hidden=true;}
$('toggle-users').onclick=()=>{
  const atBottom=nearBottom();
  const showing=$('chat-layout').classList.toggle('show-users');
  $('nick-list').hidden=!showing;
  $('toggle-users').setAttribute('aria-expanded',String(showing));
  if(atBottom)scrollBottom();
};
function quoteExcerpt(message){
  const text=messageSummary(message.text);
  return message.nickname+' › '+(text.length>180?text.slice(0,177)+'…':text);
}
function setQuote(message){
  draftQuote=message;
  $('quote-draft').hidden=!message;
  $('quote-draft-text').textContent=message?quoteExcerpt(message):'';
  $('chat-error').textContent='';
}
$('cancel-quote').onclick=()=>{setQuote(null);$('message').focus();};

function externalLink(url){
  const link=document.createElement('a');
  link.href=url.href;
  link.target='_blank';
  link.rel='noopener noreferrer';
  return link;
}

const chatLinkPattern=/https?:\/\/[^\s<>"']+/gi;
function parseChatLink(value){
  const address=value.replace(/[.,;:!?)}\]]+$/,'');
  try{
    const url=new URL(address);
    if(!url.username&&!url.password)return {address,url};
  }catch{}
}
function imageLabel(url){
  if(!/\.(?:avif|gif|jpe?g|png|webp|bmp)$/i.test(url.pathname))return '';
  return /\.gif$/i.test(url.pathname)?'GIF':'image';
}
function messageSummary(text){
  return text.replace(chatLinkPattern,match=>{
    const link=parseChatLink(match);
    const label=link&&imageLabel(link.url);
    return label?`[${label}]${match.slice(link.address.length)}`:match;
  }).replace(/\s+/g,' ');
}

function renderMessageText(body,text){
  const previews=document.createDocumentFragment();
  let end=0;
  let mentioned=false;
  let previewCount=0;
  function appendText(fragment){
    body.append(fragment);
    mentioned ||= !!mentionPattern?.test(fragment);
  }
  for(const match of text.matchAll(chatLinkPattern)){
    const parsed=parseChatLink(match[0]);
    if(!parsed)continue;
    const {address,url}=parsed;
    appendText(text.slice(end,match.index));
    const link=externalLink(url);
    end=match.index+address.length;

    const label=imageLabel(url);
    if(!label||previewCount>=3||url.protocol!=='https:'){
      link.textContent=label?`Open ${label}`:address;
      body.append(link);
      continue;
    }
    link.className='media-preview';
    const image=document.createElement('img');
    image.loading='lazy';
    image.decoding='async';
    image.referrerPolicy='no-referrer';
    image.alt=`Open ${label}`;
    image.addEventListener('error',()=>{
      link.className='media-link';
      link.textContent=image.alt;
    },{once:true});
    link.append(image);
    image.src=url.href;
    previews.append(link);
    previewCount++;
  }
  appendText(text.slice(end));
  body.hidden=!body.textContent.trim();
  return {previews,mentioned};
}

function messageNode(message){
  const el=document.createElement('div');
  el.dataset.id=message.id;
  if(!message.nickname){
    el.className='system-message';
    el.textContent=message.text;
    return el;
  }
  el.className='message';
  el.toggleAttribute('data-own-message',message.userId===self);
  const header=document.createElement('header');
  const name=chatNick(message.userId,message.nickname);
  const time=document.createElement('time');
  const body=document.createElement('p');
  const date=new Date(message.time);
  time.dateTime=date.toISOString();
  time.textContent='['+chatTime.format(date)+']';
  const cite=document.createElement('button');
  cite.type='button';
  cite.className='cite';
  cite.textContent='❞';
  cite.title='Quote';
  cite.setAttribute('aria-label','Quote message from '+message.nickname);
  cite.onclick=()=>{
    if(!connected)return;
    setQuote(message);
    $('message').focus();
  };
  const remove=document.createElement('button');
  remove.type='button';
  remove.className='message-delete';
  remove.textContent='×';
  remove.title='Delete message';
  remove.setAttribute('aria-label','Delete message from '+message.nickname);
  remove.onclick=()=>{if(connected)send({type:'deleteMessage',id:message.id});};
  header.append(time,name,cite,remove);
  el.append(header);
  if(message.quote){
    const quote=document.createElement('blockquote');
    quote.dataset.quoteId=message.quote.id;
    quote.textContent=quoteExcerpt(message.quote);
    el.append(quote);
  }
  const {previews,mentioned}=renderMessageText(body,message.text);
  if(message.userId!==self&&(mentioned||message.quote?.userId===self)){
    el.classList.add('mention');
    el.classList.toggle('direct-mention',mentioned);
    const alert=document.createElement('span');
    alert.className='mention-label';
    alert.textContent='For you';
    header.insertBefore(alert,cite);
  }
  el.append(body,previews);
  return el;
}
function removeMessage(id){
  if(!Number.isSafeInteger(id))return;
  const list=$('messages');
  list.querySelector(`[data-id="${id}"]`)?.remove();
  messageIds.delete(id);
  for(const quote of list.querySelectorAll(`[data-quote-id="${id}"]`)){
    const message=quote.parentElement;
    quote.remove();
    if(!message.classList.contains('direct-mention')){
      message.classList.remove('mention');
      message.querySelector('.mention-label')?.remove();
    }
  }
  if(draftQuote?.id===id)setQuote(null);
  $('danmaku-overlay').querySelector(`[data-message-id="${id}"]`)?.remove();
}
function playMentionChime(){
  if(!mentionChime){
    mentionChime=new Audio('/LockChime.wav');
    mentionChime.volume=.45;
  }
  if(mentionChime.paused)mentionChime.play().catch(()=>{});
}
function messages(items,{reset=false,prepend=false}={}){
  const list=$('messages');
  const atBottom=nearBottom(),height=list.scrollHeight,top=list.scrollTop;
  if(reset){
    list.replaceChildren();
    for(const lane of danmakuLanes)lane.replaceChildren();
    messageIds.clear();
    oldest=null;
  }
  const fragment=document.createDocumentFragment();
  for(const message of items){
    if(messageIds.has(message.id))continue;
    messageIds.add(message.id);
    fragment.append(messageNode(message));
  }
  const added=fragment.childElementCount>0;
  if(!reset&&!prepend&&fragment.querySelector('.direct-mention'))playMentionChime();
  if(!reset&&!prepend&&fragment.querySelector('.mention')&&$('toggle-chat').getAttribute('aria-pressed')==='false'&&watch.classList.contains('expanded')){
    $('toggle-chat').textContent='Chat · @';
    $('toggle-chat').classList.add('has-mention');
  }
  if(prepend)list.prepend(fragment);
  else list.append(fragment);
  let removedHeight=0;
  while(list.children.length>200){
    const el=list.firstElementChild;
    removedHeight+=el.getBoundingClientRect().height;
    messageIds.delete(Number(el.dataset.id));
    el.remove();
  }
  oldest=list.firstElementChild?Number(list.firstElementChild.dataset.id):null;
  if(prepend)list.scrollTop=top+list.scrollHeight-height;
  else if(reset||atBottom)scrollBottom();
  else if(added){list.scrollTop=Math.max(0,top-removedHeight);$('new-messages').hidden=false;}
}
function currentPosition(){return Math.max(0,(state?.position||0)+(state?.playing?Math.max(0,Date.now()+serverOffset-state.updatedAt)/1000:0));}
function formatTime(seconds){const s=Math.max(0,Math.floor(seconds));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function reconcile(force=false){
  if(!state?.video||!connected)return;
  if(player.ad){$('sync-status').textContent='◷ Syncing after the ad';return;}
  if(inflight&&!force)return;
  const position=currentPosition();
  const delta=player.apply(state,position,force);
  const duration=player.ready?player.api.getDuration():0;
  $('timeline').max=duration>0?duration:1;
  $('timeline').value=duration>0?Math.min(position,duration):0;
  $('position').textContent=formatTime(position);
  $('sync-status').textContent=delta===undefined?'○ Waiting for VK Player':delta>1.5?'⟳ Syncing playback':'● '+(state.playing?'Playing':'Paused');
}
function applyState(next,force=false){
  if(state&&next.version<state.version)return;
  state=next;
  const key=next.video?.embed||null;
  updatePermissions();
  if(key!==videoKey){
    videoKey=key;
    pendingControl=null;
    inflight=false;
    $('empty-screen').hidden=!!key;
    if(key){
      $('video-url').value=next.video.url;
      notice('Loading VK Player…');
      player.open(next.video);
    }else{
      player.destroy();
      notice('');
    }
  }else reconcile(force);
}
function queueControl(data){pendingControl=data;clearTimeout(controlTimer);controlTimer=setTimeout(flushControl,120);}
function flushControl(){if(!pendingControl||inflight||!connected||host!==self||!state)return;const command=pendingControl;pendingControl=null;inflight=send({type:'control',...command,version:state.version});}
function controlFromPlayer(data){if(!connected)return;if(host===self)queueControl(data);else reconcile(true);}
function connect(){
  if(stopped||!roomId)return;
  clearTimeout(reconnectTimer);setConnected(false,retry?'Reconnecting…':'Connecting…');
  const old=socket;
  socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
  const active=socket;old?.close();
  socket.onopen=()=>{if(socket!==active)return;socket.send(JSON.stringify({type:'join',roomId}));};
  socket.onmessage=event=>{
    if(socket!==active)return;
    let data;try{data=JSON.parse(event.data);}catch{return;}
    if(data.type==='snapshot'){
      retry=0;joined=true;inflight=false;pendingControl=null;self=data.self;host=data.host;serverOffset=data.serverTime-Date.now();
      $('welcome').hidden=true;$('room').hidden=false;$('room-code').textContent='#'+roomId.slice(0,6).toUpperCase();setConnected(true,'In room');renderPeople(data.members);messages(data.messages,{reset:true});$('older').hidden=!data.hasOlder;applyState(data.state,true);send({type:'ping',clientTime:Date.now()});
    }else if(data.type==='presence'){host=data.host;renderPeople(data.members);if(host!==self){pendingControl=null;inflight=false;}}
    else if(data.type==='state'){const wasInflight=inflight;inflight=false;const queued=pendingControl;applyState(data.state,!!data.manual||manualSync);manualSync=false;if(wasInflight&&queued){pendingControl=queued;flushControl();}}
    else if(data.type==='message'){
      if(joined&&!messageIds.has(data.message.id)){
        messages([data.message]);
        showDanmaku(data.message);
      }
    }
    else if(data.type==='messageDeleted')removeMessage(data.id);
    else if(data.type==='chatDeleteError')toast(data.message);
    else if(data.type==='chatAccepted'){
      if(chatPending){
        const {input, text, quote}=chatPending;
        if(input.value===text&&(input!==$('message')||draftQuote===quote)){
          input.value='';
          if(input===$('message'))setQuote(null);
          else closeDanmakuForm();
        }
      }
      chatPending=null;
      updateChatButtons();
    }
    else if(data.type==='chatError'){
      if(chatPending)chatPending.error.textContent=data.message;
      chatPending=null;
      updateChatButtons();
    }
    else if(data.type==='history'){historyPending=false;messages(data.messages,{prepend:true});$('older').disabled=false;$('older').hidden=!data.hasOlder;}
    else if(data.type==='pong'){const rtt=Date.now()-data.clientTime;if(rtt>=0&&rtt<5000)serverOffset=data.serverTime+rtt/2-Date.now();}
    else if(data.type==='error'){inflight=false;pendingControl=null;error(data.message);if(data.join){stopped=true;socket.close();$('welcome').hidden=false;$('entry-error').textContent=data.message;$('enter').disabled=false;setConnected(false,'Offline');}}
  };
  socket.onclose=()=>{if(socket!==active)return;inflight=false;pendingControl=null;chatPending=null;historyPending=false;$('older').disabled=false;setConnected(false,stopped?'Offline':'Connection lost');if(!stopped){const delay=Math.min(30000,1000*2**Math.min(retry++,5))+Math.random()*500;reconnectTimer=setTimeout(connect,delay);}};
  socket.onerror=()=>{};
}
$('entry-form').addEventListener('submit',async event=>{event.preventDefault();$('entry-error').textContent='';$('enter').disabled=true;try{const session=await request('/api/session',{nickname:$('nickname').value});self=session.id;storage.set('nickname',session.nickname);if(!roomId){const room=await request('/api/rooms',{});roomId=room.id;history.pushState(null,'','/room/'+roomId+(location.search.includes('legacy=1')?'?legacy=1':''));}stopped=false;connect();}catch(e){error(e.message);$('enter').disabled=false;}});
$('video-form').addEventListener('submit',event=>{event.preventDefault();$('room-error').textContent='';if(inflight){toast('Wait for the previous command to finish.');return;}if(state?.video && $('video-url').value.trim()===state.video.url){player.open(state.video);return;}send({type:'video',version:state.version,url:$('video-url').value});});
function submitChat(input,errorOutput,quote=null){
  const text=input.value;
  if(!text.trim()||chatPending||!connected)return;
  errorOutput.textContent='';
  if(send({type:'chat',text,quoteId:quote?.id})){
    chatPending={input,text,quote,error:errorOutput};
    updateChatButtons();
  }
}
$('chat-form').addEventListener('submit',event=>{
  event.preventDefault();
  submitChat($('message'),$('chat-error'),draftQuote);
});
$('danmaku-form').addEventListener('submit',event=>{
  event.preventDefault();
  submitChat($('danmaku-input'),$('danmaku-error'));
});
$('message').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();$('chat-form').requestSubmit();}});
$('messages').addEventListener('scroll',()=>{if(nearBottom())$('new-messages').hidden=true;});
$('new-messages').onclick=scrollBottom;
$('older').onclick=()=>{if(historyPending||oldest===null)return;historyPending=send({type:'history',before:oldest});$('older').disabled=historyPending;};
$('sync').onclick=()=>{manualSync=true;send({type:'sync'});};
$('play').onclick=()=>queueControl({position:currentPosition(),playing:true});
$('pause').onclick=()=>queueControl({position:currentPosition(),playing:false});
$('seek-form').onsubmit=event=>{event.preventDefault();const value=$('seek').value.trim();if(!/^\d+(?::[0-5]\d){0,2}$/.test(value)){error('Enter seconds or a time like 12:30.');return;}const position=value.split(':').reduce((n,p)=>n*60+Number(p),0);queueControl({position,playing:state.playing});};
$('invite').onclick=async()=>{const link=location.origin+'/room/'+roomId;try{if(!navigator.clipboard?.writeText)throw new Error();await navigator.clipboard.writeText(link);toast('Invite copied.');}catch{$('invite-fallback').hidden=false;$('invite-link').value=link;$('invite-link').focus();$('invite-link').select();}};
const watch=$('watch-area');
const danmakuLanes=[...$('danmaku-overlay').children];
let danmakuEnabled=false;
let nextDanmakuLane=0;
let normalChatScroll=0;
const fullscreenControlsToggle=$('toggle-fullscreen-controls');
function setFullscreenControls(visible){
  watch.classList.toggle('controls-hidden',!visible);
  fullscreenControlsToggle.setAttribute('aria-expanded',String(visible));
  fullscreenControlsToggle.textContent=visible?'Hide controls':'Show controls';
}
fullscreenControlsToggle.onclick=()=>setFullscreenControls(watch.classList.contains('controls-hidden'));
function showDanmaku(message){
  if(!danmakuEnabled||!message.nickname)return;
  const line=document.createElement('div');
  line.className='danmaku-line';
  line.dataset.messageId=message.id;
  const author=document.createElement('strong');
  author.className='danmaku-author';
  author.textContent=message.nickname+': ';
  line.append(author,messageSummary(message.text));
  line.addEventListener('animationend',()=>line.remove(),{once:true});
  const lane=danmakuLanes.find(lane=>!lane.firstElementChild)||danmakuLanes[nextDanmakuLane];
  lane.replaceChildren(line);
  nextDanmakuLane=(danmakuLanes.indexOf(lane)+1)%danmakuLanes.length;
}
function closeDanmakuForm(){
  const form=$('danmaku-form');
  if(form.hidden)return;
  const hadFocus=form.contains(document.activeElement);
  form.hidden=true;
  if(hadFocus)watch.focus({preventScroll:true});
}
function openDanmakuForm(){
  $('danmaku-form').hidden=false;
  $('danmaku-input').focus({preventScroll:true});
}
function setDanmaku(enabled){
  danmakuEnabled=enabled;
  watch.classList.toggle('danmaku-active',enabled);
  $('toggle-danmaku').setAttribute('aria-pressed',String(enabled));
  $('open-danmaku').hidden=!enabled;
  if(enabled){
    watch.classList.remove('show-chat');
    $('toggle-chat').setAttribute('aria-pressed','false');
    watch.focus({preventScroll:true});
  }else{
    closeDanmakuForm();
    for(const lane of danmakuLanes)lane.replaceChildren();
  }
}
$('toggle-danmaku').onclick=()=>{
  if(watch.classList.contains('expanded'))setDanmaku(!danmakuEnabled);
  else enterFullscreen(true);
};
$('open-danmaku').onclick=openDanmakuForm;
function chatMode(floating){
  watch.classList.toggle('floating-chat',floating);
  $('chat-mode').textContent=floating?'Full chat':'Mini chat';
  if(floating)scrollBottom();
}
function expanded(value){
  if(value&&!watch.classList.contains('expanded'))normalChatScroll=$('messages').scrollTop;
  watch.classList.toggle('expanded',value);document.body.classList.toggle('fullscreen',value);
  watch.classList.toggle('show-chat',value);chatMode(value);
  $('toggle-chat').setAttribute('aria-pressed',String(value));
  clearChatAlert();
  $('fullscreen').querySelector('span').textContent=value?'Exit fullscreen':'Fullscreen';
  if(value){
    watch.focus({preventScroll:true});
  }else{
    setFullscreenControls(true);
    setDanmaku(false);
    $('messages').scrollTop=normalChatScroll;
  }
}
async function enterFullscreen(danmaku=false){
  expanded(true);
  if(danmaku)setDanmaku(true);
  if(watch.requestFullscreen)await watch.requestFullscreen().catch(()=>toast('Player expanded within this browser window.'));
}
$('fullscreen').onclick=async()=>{
  if(watch.classList.contains('expanded')){
    if(document.fullscreenElement&&document.exitFullscreen)await document.exitFullscreen().catch(()=>{});
    expanded(false);
  }else await enterFullscreen();
};
document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement)expanded(false);});
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing)return;
  if(event.key==='Escape'){
    if(!$('danmaku-form').hidden){event.preventDefault();closeDanmakuForm();}
    else if(!document.fullscreenElement)expanded(false);
  }
  if(event.key==='Enter'&&danmakuEnabled&&!event.repeat&&$('danmaku-form').hidden){
    if(event.target.isContentEditable||event.target.closest('button, input, textarea, select, a, [contenteditable]'))return;
    event.preventDefault();
    openDanmakuForm();
  }
});
function clearChatAlert(){
  $('toggle-chat').textContent='Chat';
  $('toggle-chat').classList.remove('has-mention');
}
function setFullscreenChat(shown){
  watch.classList.toggle('show-chat',shown);
  $('toggle-chat').setAttribute('aria-pressed',String(shown));
  if(shown){clearChatAlert();scrollBottom();}
}
$('toggle-chat').onclick=()=>{
  if(danmakuEnabled)setDanmaku(false);
  setFullscreenChat(!watch.classList.contains('show-chat'));
};
$('hide-mini-chat').onclick=()=>{
  setFullscreenChat(false);
  watch.focus({preventScroll:true});
};
$('chat-mode').onclick=()=>chatMode(!watch.classList.contains('floating-chat'));
window.addEventListener('online',()=>{if(!connected&&roomId&&!stopped){socket?.close();clearTimeout(reconnectTimer);reconnectTimer=setTimeout(connect,100);}});
window.addEventListener('pagehide',()=>{stopped=true;clearTimeout(reconnectTimer);socket?.close();player.destroy();});
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
window.addEventListener('popstate',()=>location.reload());
// The server checks transport liveness with WebSocket ping frames. These pings only synchronize playback time.
function syncClock(){
  if(!connected)return;
  send({type:'ping',clientTime:Date.now()});
  reconcile();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncClock();});
setInterval(syncClock,5000);
if(roomId){$('entry-title').textContent='Join a room';$('entry-description').textContent='Choose a nickname to join the watch party.';$('enter').textContent='Join room';}
$('nickname').value=storage.get('nickname')||'';
request('/api/session').then(session=>{if(session.id){self=session.id;$('nickname').value=session.nickname;if(roomId)connect();}}).catch(()=>error('Could not reach the server. Check your connection and reload the page.'));
