'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const WebSocket=require('ws');
const AI=require('../bot-ai'),R=require('../rules');
const PORT=Number(process.env.ARENA_TEST_PORT||5188),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=12000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const value=fn();if(value)return value;await delay(25);}
 throw Error('Timed out: '+String(fn).slice(0,150));
}
(async()=>{
 assert.deepEqual([R.MAP_WIDTH,R.MAP_HEIGHT,R.walls.length],[1800,1800,15]);
 const edgePlayer={x:1250,y:550};R.movePlayer(edgePlayer,450,0);assert(edgePlayer.x>1600,'new outer area is walkable');
 const cover={x:1460,y:730};R.movePlayer(cover,300,0);assert(cover.x<=1540-R.PLAYER_RADIUS,'new wall has actual collision');
 const projectile={x:R.MAP_WIDTH-2,y:900,directionX:1,directionY:0,speed:7,bounces:0};R.stepProjectile(projectile);assert.equal(projectile.directionX,-1);
 for(const radius of [R.PLAYER_RADIUS,AI.BOSS.radius]){
  const start={x:800,y:900},goal={x:1000,y:900},path=AI.plan(start,goal,radius);
  assert(path.length>2);let last=start;
  for(const p of path){assert(AI.clear(last,p,true,radius));last=p;}
  assert(AI.clear(last,goal,true,radius));
 }
 // Deterministic open-lane scenarios: actual server AI movement, not just
 // different speed numbers or labels. All decisions obey collision and speed.
 const now=10000,target={id:'target',x:950,y:555,directionX:-1,directionY:0},players=new Map([[target.id,target]]);
 const cases=AI.PROFILES.map((profile,slot)=>{
  const b=AI.spawnBot(slot,players,new Map(),now);
  assert.equal(b.archetype,profile.key);
  const x=[620,725,760,650][slot];
  Object.assign(b,{x,y:555,nextFire:now+60000,nextPlan:0});
  const frames=slot===3?300:120;
  for(let i=0;i<frames;i++){
    const before={x:b.x,y:b.y};
    AI.updateBot(b,players,now+i*1000/60,()=>{throw Error('fired during cooldown');});
    assert(!R.playerBlocked(b.x,b.y));
    assert(Math.hypot(b.x-before.x,b.y-before.y)<=profile.speed+1e-6);
  }
  return b;
 });
 const [hunter,skirmisher,sniper,flanker]=cases;
 assert(hunter.x>745&&Math.abs(hunter.y-555)<1,'hunter approaches directly');
 assert(Math.abs(skirmisher.y-555)>70&&Math.abs(Math.hypot(skirmisher.x-target.x,skirmisher.y-target.y)-225)<75,'skirmisher orbits');
 assert(sniper.x<680&&Math.hypot(sniper.x-target.x,sniper.y-target.y)>270,'sniper retreats to range');
 assert(Math.abs(flanker.y-555)>100&&(target.x-flanker.x)/Math.hypot(target.x-flanker.x,target.y-flanker.y)<=.3,'flanker reaches side of aim');
 // A previous random match reproduced getting stuck at an exactly
 // tangential wall edge. Force that route to guard the clearance fix.
 const edgeTarget={id:'edge',x:1091,y:945.6,directionX:1,directionY:0},edgePlayers=new Map([[edgeTarget.id,edgeTarget]]);
 const edgeBot=AI.spawnBot(0,edgePlayers,new Map(),now);
 Object.assign(edgeBot,{x:1420,y:940,nextPlan:0,nextFire:now});
 let edgeShots=0;
 for(let i=0;i<720&&!edgeShots;i++)AI.updateBot(edgeBot,edgePlayers,now+i*1000/60,()=>edgeShots++);
 assert(edgeShots>0,'path around a wall edge must not stall');
 // Every profile commits to a visible charge. No shots during the charge;
 // flanker uses distinct two-pellet configuration after reaching the flank.
 for(let i=0;i<AI.PROFILES.length;i++){
  const c=AI.PROFILES[i],b=AI.spawnBot(i,players,new Map(),now);
  const [x,y]=[[775,555],[725,555],[560,555],[950,340]][i];
  Object.assign(b,{x,y,nextFire:now,nextPlan:0});
  const shots=[];
  const fire=(bot,dx,dy)=>shots.push(...R.shotDirections(dx,dy,AI.profile(bot).spread,AI.profile(bot).spreadDegrees));
  AI.updateBot(b,players,now,fire);assert.equal(b.chargeUntil,now+c.windup,c.key+' charge');
  assert(AI.publicBot(b,now).charging);
  AI.updateBot(b,players,now+c.windup-1,fire);assert.equal(shots.length,0);
  assert.deepEqual([b.x,b.y],[x,y]);
  AI.updateBot(b,players,now+c.windup,fire);assert.equal(shots.length,c.spread);
  assert.equal(b.nextFire,now+c.windup+c.fireInterval);
 }
 // Exercise the actual default four-slot population and public state.
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'4',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 let ws;
 try{
  for(let i=0;i<80;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  ws=new WebSocket(BASE.replace('http','ws'));const messages=[];let bots=[];
  ws.on('message',raw=>{const m=JSON.parse(raw);messages.push(m);if(m.type==='botsUpdate')bots=m.bots;});
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  const send=data=>ws.send(JSON.stringify(data));
  send({type:'playerJoin',displayName:'defArena'});
  const player=(await until(()=>messages.find(m=>m.type==='joinAck'))).player;
  await until(()=>bots.length===4);
  assert.deepEqual(bots.map(b=>b.archetype).sort(),AI.PROFILES.map(c=>c.key).sort());
  assert.equal(new Set(bots.map(b=>b.displayName)).size,4);
  assert.equal(new Set(bots.map(b=>b.color)).size,4);
  for(const b of bots){
    assert(!R.playerBlocked(b.x,b.y));assert(Math.hypot(b.x-player.x,b.y-player.y)>=100);
    assert.equal(b.maxHp,AI.PROFILES.find(c=>c.key===b.archetype).hp);
  }
  const initial=new Map(bots.map(b=>[b.id,b]));
  await until(()=>bots.some(b=>Math.hypot(b.x-initial.get(b.id).x,b.y-initial.get(b.id).y)>15));
  const fired=await until(()=>messages.find(m=>m.type==='projectileCreated'&&m.projectile.source==='bot'));
  const c=AI.PROFILES.find(p=>p.key===initial.get(fired.projectile.playerId).archetype);
  assert.equal(fired.projectile.damage,c.damage);assert.equal(fired.projectile.speed,c.bulletSpeed);
  send({type:'playerLeave'});await until(()=>bots.length===0);
  console.log('PASS expanded map boundaries and outer cover, cached routes, four distinct tactics and timed attacks, default four-bot live server population');
 }finally{if(ws)ws.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
