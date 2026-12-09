import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Rooms,nickname} from '../server/rooms.js';
import {parseVideo} from '../server/video.js';
function fixture(){let now=100000;const rooms=new Rooms({now:()=>now});const a={id:'a',nickname:'Аня'},b={id:'b',nickname:'Борис'},c={id:'c',nickname:'Саша'};const room=rooms.create(a);const sockets=[];const join=s=>{const sock={readyState:1,bufferedAmount:0,events:[],send(raw){this.events.push(JSON.parse(raw));}};sockets.push(sock);return rooms.join(room,s,sock);};return{rooms,room,a,b,c,join,sockets,advance:ms=>now+=ms};}
test('nickname accepts Cyrillic and Latin; rejects short and HTML',()=>{assert.equal(nickname(' Аня '),'Аня');assert.equal(nickname('Alex_2'),'Alex_2');for(const n of ['a','x'.repeat(25),'<img src=x>','\n'])assert.throws(()=>nickname(n));});
test('public URLs and official embed are parsed without executing supplied HTML',()=>{assert.equal(parseVideo('https://vkvideo.ru/video-121898133_456247731').id,'-121898133_456247731');assert.equal(parseVideo('https://vk.com/videos-1?z=video-12_34%2Fpl_1').id,'-12_34');const video=parseVideo('<iframe src="https://vk.ru/video_ext.php?oid=-121898133&id=456247731&hash=01643e57e4a2f464" width="640" onload="alert(1)"></iframe>');assert.ok(video.embed.includes('hash=01643e57e4a2f464'));assert.ok(!video.embed.includes('alert'));for(const s of ['https://vk.com.evil.com/video-1_2','javascript:alert(1)','https://user@vk.com/video-1_2','http://vk.com/video-1_2','https://vk.com:444/video-1_2','<script>alert(1)</script>','https://vkvideo.ru/video0_2'])assert.throws(()=>parseVideo(s));});
test('three participants; duplicate nickname and forged host controls rejected',()=>{const f=fixture(),a=f.join(f.a),b=f.join(f.b);f.join(f.c);assert.equal(f.rooms.people(f.room).filter(m=>m.online).length,3);assert.throws(()=>f.join({id:'d',nickname:'аня'}),/already taken/);assert.throws(()=>f.rooms.command(f.room,b,{type:'video',version:0,url:'https://vk.com/video-1_2'}),/Only the host/);f.rooms.command(f.room,a,{type:'video',version:0,url:'https://vk.com/video-1_2'});assert.equal(f.room.state.version,1);assert.throws(()=>f.rooms.command(f.room,a,{type:'control',version:0,position:10,playing:true}),/Playback changed/);});
test('host grace period, reconnect and longest connected successor',()=>{const f=fixture(),a=f.join(f.a);f.advance(10);const b=f.join(f.b);f.advance(10);f.join(f.c);f.rooms.leave(f.room,a,f.sockets[0]);f.advance(59999);f.rooms.tick();assert.equal(f.room.host,'a');const again=f.join(f.a);assert.equal(again,a);f.rooms.leave(f.room,again,f.sockets[3]);f.advance(60001);f.rooms.tick();assert.equal(f.room.host,'b');f.rooms.command(f.room,b,{type:'transfer',version:f.room.state.version,userId:'c'});assert.equal(f.room.host,'c');});
test('brief reconnects keep chat quiet and a sustained departure is announced once',()=>{
  const f=fixture();
  f.join(f.a);
  const guest=f.join(f.b);
  for(let i=0;i<3;i++){
    f.rooms.leave(f.room,guest,f.sockets.at(-1));
    assert.equal(f.rooms.people(f.room).find(m=>m.id===guest.id).online,false);
    f.advance(10000);
    f.rooms.tick();
    f.join(f.b);
  }
  const notices=()=>f.room.messages.map(message=>message.text).filter(text=>text.startsWith(f.b.nickname));
  assert.deepEqual(notices(),['Борис joined the room.']);
  f.rooms.leave(f.room,guest,f.sockets.at(-1));
  f.advance(15000);
  f.rooms.tick();
  f.rooms.tick();
  f.join(f.b);
  assert.deepEqual(notices(),['Борис joined the room.','Борис disconnected.','Борис joined the room.']);
});
test('chat limits, retention, pagination, and server timestamps',()=>{const f=fixture(),a=f.join(f.a);assert.throws(()=>f.rooms.message(f.room,'  ',a));assert.throws(()=>f.rooms.message(f.room,'x'.repeat(2001),a));for(let i=0;i<5;i++)f.rooms.message(f.room,'hello',a);assert.throws(()=>f.rooms.message(f.room,'spam',a),/Too many messages/);for(let i=0;i<210;i++){f.advance(5100);f.rooms.message(f.room,String(i),a);}assert.equal(f.room.messages.length,200);assert.equal(f.rooms.snapshot(f.room).messages.length,50);assert.equal(f.rooms.snapshot(f.room).hasOlder,true);assert.equal(typeof f.room.messages[0].time,'number');});
test('persistence restores identity, state, history with disconnected sockets',()=>{const f=fixture(),a=f.join(f.a);f.rooms.command(f.room,a,{type:'video',version:0,url:'https://vk.com/video-1_2'});f.rooms.command(f.room,a,{type:'control',version:1,position:123,playing:true});const next=new Rooms();next.restore(JSON.parse(JSON.stringify(f.rooms.serialize())));const restored=next.get(f.room.id);assert.equal(restored.host,'a');assert.equal(restored.state.position,123);assert.equal(restored.members.get('a').sockets.size,0);});
