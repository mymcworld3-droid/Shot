const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const WebSocket=require('ws');
const R=require('../rules');
const PORT=Number(process.env.SERVER_TEST_PORT||5179),URL='ws://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(predicate,timeout=6000){
 const stop=Date.now()+timeout;
 while(Date.now()<stop){const value=predicate();if(value)return value;await delay(20);}
 throw Error('Timed out waiting for server message');
}
function route(start,target){
 const unit=20,q=[{x:start.x,y:start.y,prev:null}],seen=new Set(['0,0']);let i=0;
 while(i<q.length){
  const p=q[i++];
  if(Math.hypot(p.x-target.x,p.y-target.y)<=unit){
   const list=[target];let c=p;while(c.prev){list.push({x:c.x,y:c.y});c=c.prev;}return list.reverse();
  }
  for(const [dx,dy] of [[0,unit],[unit,0],[0,-unit],[-unit,0]]){
   const x=p.x+dx,y=p.y+dy,id=Math.round((x-start.x)/unit)+','+Math.round((y-start.y)/unit);
   if(seen.has(id)||R.playerBlocked(x,y)||R.playerBlocked(p.x+dx/2,p.y+dy/2))continue;
   seen.add(id);q.push({x,y,prev:p});
  }
 }
 throw Error('No path to test point');
}
(async()=>{
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 const clients=[];
 try{
  for(let i=0;i<80;i++){try{if((await fetch(URL.replace('ws','http')+'/healthz')).ok)break;}catch{}await delay(100); }
  const make=async name=>{
   const ws=new WebSocket(URL),messages=[];clients.push(ws);
   ws.on('message',data=>messages.push(JSON.parse(data)));
   await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
   const send=data=>ws.send(JSON.stringify(data));
   send({type:'playerJoin',displayName:name,color:'#3498db'});
   const join=await until(()=>messages.find(m=>m.type==='joinAck'));return {ws,messages,send,player:join.player};
  };
  const a=await make('Alpha'),b=await make('defBeta');
  const go=async(client,target)=>{
   let seq=0;let prev=client.player;await delay(40);
   for(const p of route(client.player,target)){
    const steps=Math.ceil(Math.hypot(p.x-prev.x,p.y-prev.y)/5);
    for(let i=1;i<=steps;i++){
     const x=prev.x+(p.x-prev.x)*i/steps,y=prev.y+(p.y-prev.y)*i/steps,id=++seq;
     client.send({type:'playerUpdate',x,y,directionX:1,directionY:0,seq:id});
     const ack=await until(()=>client.messages.find(m=>m.type==='positionAck'&&m.seq===id));
     assert(Math.hypot(x-ack.x,y-ack.y)<1,'route position not accepted');await delay(25);
    }
    prev=p;
   }
  };
  await Promise.all([go(a,{x:700,y:620}),go(b,{x:800,y:620})]);
  a.send({type:'shoot',directionX:1,directionY:0});
  a.send({type:'shoot',directionX:1,directionY:0});
  const firstShot=await until(()=>a.messages.find(m=>m.type==='projectileCreated'&&m.projectile.playerId===a.player.id));
  assert.equal(firstShot.projectile.speed,R.PACE.bullet);assert.equal(firstShot.projectile.damage,5);
  await delay(80);
  assert.equal(a.messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===a.player.id).length,1,'server shot cooldown');
  // Defense halves incoming 5 damage (rounded up to 3): four shots.
  for(const hp of [7,4,1]){
    await until(()=>b.messages.find(m=>m.type==='hpUpdate'&&m.playerId===b.player.id&&m.hp===hp));
    await delay(R.PACE.fireCooldown+30);a.send({type:'shoot',directionX:1,directionY:0});
  }
  const hit=await until(()=>a.messages.find(m=>m.type==='playerHit'&&m.playerId===b.player.id));
  assert.equal(hit.killerId,a.player.id);assert.equal(hit.streak,1);assert.equal(hit.victimName,'Beta');
  const earned=await until(()=>a.messages.find(m=>m.type==='progressUpdate'));assert.equal(earned.xpGained,R.XP_REWARDS.player);assert.equal(earned.progress.xp,80);
  // Defeated socket can join again without opening a new connection.
  b.send({type:'playerJoin',displayName:'exBeta',color:'#e74c3c'});
  const rejoin=await until(()=>b.messages.filter(m=>m.type==='joinAck')[1]);assert.notEqual(rejoin.id,b.player.id);
  b.send({type:'shoot',directionX:0,directionY:1});
  await until(()=>b.messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===rejoin.id).length===4);
  const pellets=b.messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===rejoin.id);
  assert(pellets.every(m=>m.projectile.damage===7&&m.projectile.speed===R.PACE.spreadBullet));
  console.log('PASS server authority: defense hit, death, streak, respawn, ex fan shots, slower shot cooldown');
 }finally{for(const ws of clients)ws.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
