'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const WebSocket=require('ws');
const R=require('../rules'),{POLICY:P,chooseSpawn}=require('../spawn-policy');
const PORT=Number(process.env.SPAWN_TEST_PORT||5189),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=6000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const v=fn();if(v)return v;await delay(20);}
 throw Error('Timed out: '+String(fn).slice(0,160));
}
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function check(p,humans,bots=[],shots=[]){
 assert(p,'a safe spawn exists');assert(!R.playerBlocked(p.x,p.y,R.PLAYER_RADIUS+10),'wall clearance');
 assert(humans.every(h=>dist(p,h)>=P.minPlayer),'hard player distance');
 assert(bots.every(b=>dist(p,b)>=(b.boss?P.minBoss:P.minBot)),'bot clearance');
 assert(shots.filter(s=>!s.endedAt).every(s=>dist(p,s)>=P.bulletClearance),'projectile clearance');
}
(async()=>{
 // Repeat the same deterministic random scenarios to check preferred spacing.
 for(let seed=1;seed<=12;seed++){
  let state=seed,random=()=>((state=(1664525*state+1013904223)>>>0)/4294967296);
  const humans=[];
  for(let i=0;i<5;i++){
   const p=chooseSpawn(humans,[],[],random);check(p,humans);
   assert(humans.every(h=>dist(p,h)>=P.preferredPlayer),'preferred distance when map has room');
   humans.push(p);
  }
  const bots=[{x:300,y:300},{x:1400,y:1400,boss:true}],shots=[{x:900,y:900}];
  check(chooseSpawn(humans,bots,shots,random),humans,bots,shots);
 }
 const crowded=[];for(const y of [300,900,1500])for(const x of [300,900,1500])crowded.push({x,y});
 const fallback=chooseSpawn(crowded,[]);check(fallback,crowded);
 assert(Math.min(...crowded.map(h=>dist(fallback,h)))<P.preferredPlayer,'crowded but legal fallback');
 const packed=[];for(let y=80;y<1800;y+=150)for(let x=80;x<1800;x+=150)packed.push({x,y});
 assert.equal(chooseSpawn(packed,[]),null,'never spawn inside the minimum player distance');
 // Actual WebSocket joins ignore client-supplied coordinates. Ordinary leave
 // and rejoin must use the very same server-side spawn policy.
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 const clients=[];
 try{
  for(let i=0;i<80;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  const enter=async c=>{
   const mark=c.messages.length;
   c.ws.send(JSON.stringify({type:'playerJoin',displayName:'SpawnTest',x:900,y:900}));
   const ack=await until(()=>c.messages.slice(mark).find(m=>m.type==='joinAck'||m.type==='joinRejected'));
   assert.equal(ack.type,'joinAck');return ack.player;
  };
  const positions=[];
  for(let i=0;i<5;i++){
   const ws=new WebSocket(BASE.replace('http','ws')),messages=[],c={ws,messages};clients.push(c);
   ws.on('message',d=>messages.push(JSON.parse(d)));
   await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
   const p=await enter(c);check(p,positions);
   assert(positions.every(h=>dist(p,h)>=P.preferredPlayer));
   positions.push(p);
  }
  const c=clients[4],old=positions.pop(),mark=clients[0].messages.length;
  c.ws.send(JSON.stringify({type:'playerLeave'}));
  await until(()=>clients[0].messages.slice(mark).find(m=>m.type==='playerLeft'&&m.playerId===old.id));
  const again=await enter(c);assert.notEqual(again.id,old.id);check(again,positions);
  assert(positions.every(h=>dist(again,h)>=P.preferredPlayer));
  console.log('PASS safe spawn: deterministic spacing, wall/bot/projectile clearance, crowded fallback, refusal when packed, five live players and rejoin');
 }finally{for(const c of clients)c.ws.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
