const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const WebSocket=require('ws');
const {chromium}=require('playwright');
const AI=require('../bot-ai');
const R=require('../rules');
const PORT=Number(process.env.BOT_TEST_PORT||5181),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(pred,timeout=12000){
 const end=Date.now()+timeout;
 while(Date.now()<end){const result=pred();if(result)return result;await delay(20);}
 throw Error('Timed out waiting for '+pred.toString().slice(0,150));
}
(async()=>{
 // The route must lead around the long central wall, not through it.
 const start={x:800,y:900},goal={x:1000,y:900},route=AI.plan(start,goal);
 assert(route.length>2,'wall bypass route');
 let prev=start;for(const point of route){assert(AI.clear(prev,point,true),'blocked route');prev=point;}
 assert(AI.clear(prev,goal,true),'goal reachable');
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'1',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 let ws,browser;
 try{
  for(let i=0;i<60;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  ws=new WebSocket(BASE.replace('http','ws'));
  const messages=[];let bots=[];
  ws.on('message',data=>{const m=JSON.parse(data);messages.push(m);if(m.type==='botsUpdate')bots=m.bots;});
  await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
  ws.send(JSON.stringify({type:'playerJoin',displayName:'defSolo',color:'#3498db'}));
  const player=(await until(()=>messages.find(m=>m.type==='joinAck'))).player;
  const first={...(await until(()=>bots[0]))};assert.equal(first.kind,'bot');assert.equal(first.hp,AI.CONFIG.hp);
  await until(()=>bots[0]&&Math.hypot(bots[0].x-first.x,bots[0].y-first.y)>15);
  await until(()=>bots[0]?.charging);
  const shot=await until(()=>messages.find(m=>m.type==='projectileCreated'&&m.projectile.source==='bot'));
  assert.equal(shot.projectile.damage,AI.CONFIG.damage);assert.equal(shot.projectile.speed,AI.CONFIG.bulletSpeed);
  // Independently forged NPC destruction must be ignored.
  ws.send(JSON.stringify({type:'botDestroyed',botId:first.id,killerId:player.id}));
  await delay(90);assert(bots.some(b=>b.id===first.id));
  // All four profiles have a 5 HP pool. A single ordinary 5-damage shot
  // through a clear firing lane must kill the full-health hunter.
  assert(AI.PROFILES.every(c=>c.hp===5));assert.equal(R.statsFor('Normal',R.newProgress()).damage,5);
  assert.equal(AI.BOSS.hp,64);
  const stationary=await until(()=>{const b=bots.find(b=>b.id===first.id);return b&&b.behavior==='hold'&&AI.clear(player,b)?b:null;});
  assert.equal(stationary.hp,5);
  const aim=R.direction(stationary.x-player.x,stationary.y-player.y);
  ws.send(JSON.stringify({type:'shoot',directionX:aim.x,directionY:aim.y}));
  const single=await until(()=>messages.find(m=>m.type==='projectileCreated'&&m.projectile.playerId===player.id));
  assert.equal(single.projectile.damage,5);
  await until(()=>messages.some(m=>m.type==='botDestroyed'&&m.botId===first.id));
  assert.equal(messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===player.id).length,1);
  const killed=messages.find(m=>m.type==='botDestroyed');assert(killed,'player can destroy an AI bot');
  assert.equal(killed.killerId,player.id);assert.equal(killed.botsDefeated,1);
  const earned=await until(()=>messages.find(m=>m.type==='progressUpdate'));assert.equal(earned.xpGained,R.XP_REWARDS.bot);assert.equal(earned.progress.xp,50);
  assert.equal(messages.filter(m=>m.type==='playerHit'&&m.killerId===player.id).length,0,'NPC reward is separate from PvP');
  await until(()=>bots.some(b=>b.id!==first.id),AI.CONFIG.respawn+3500);
  assert.equal(bots.length,1,'replacement uses the same population cap');
  ws.send(JSON.stringify({type:'playerLeave'}));await until(()=>bots.length===0);
  // A real NPC kill transfers half the victim's accumulated XP to its bounty;
  // the bounty survives an empty arena and is claimable on the next defeat.
  let mark=messages.length;
  ws.send(JSON.stringify({type:'playerJoin',displayName:'Solo'}));
  const vulnerable=(await until(()=>messages.slice(mark).find(m=>m.type==='joinAck'))).player;
  const death=await until(()=>messages.slice(mark).find(m=>m.type==='deathProgress'&&m.playerId===vulnerable.id),60000);
  assert.deepEqual([death.beforeXP,death.xpLost,death.remainingXP,death.progress.totalXP],[50,25,25,25]);
  const killedBy=await until(()=>messages.slice(mark).find(m=>m.type==='playerHit'&&m.playerId===vulnerable.id));
  assert.equal(killedBy.killerType,'bot');assert.equal(killedBy.xpLost,25);
  await until(()=>bots.length===0);
  mark=messages.length;
  ws.send(JSON.stringify({type:'playerJoin',displayName:'    def    '}));
  const avenger=(await until(()=>messages.slice(mark).find(m=>m.type==='joinAck'))).player;
  const bounty=await until(()=>bots.find(b=>b.bountyXP===25));
  const claimDeadline=Date.now()+15000;
  while(!messages.slice(mark).some(m=>m.type==='botDestroyed')&&Date.now()<claimDeadline){
    const b=bots.find(b=>b.id===bounty.id);
    if(b&&AI.clear(avenger,b)){const d=R.direction(b.x-avenger.x,b.y-avenger.y);if(d)ws.send(JSON.stringify({type:'shoot',directionX:d.x,directionY:d.y}));}
    await delay(180);
  }
  const claim=await until(()=>messages.slice(mark).find(m=>m.type==='progressUpdate'&&m.transferredXP===25));
  assert.deepEqual([claim.xpGained,claim.baseXP,claim.progress.totalXP,claim.progress.level],[75,50,100,2]);
  ws.send(JSON.stringify({type:'playerLeave'}));await until(()=>bots.length===0);
  ws.close();ws=null;
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(BASE);await page.waitForFunction(()=>!document.getElementById('startBtn').disabled);
  await page.fill('#playerIdInput','defTester');await page.click('#startBtn');
  await page.waitForFunction(()=>game.player&&game.bots.size===1&&game.poses.size>=2);
  await page.waitForFunction(()=>document.getElementById('botCount').textContent==='1'&&document.getElementById('onlineCount').textContent==='1');
  await page.waitForFunction(()=>[...game.bots.values()].some(b=>Math.hypot(b.x-game.player.x,b.y-game.player.y)<250),{},{timeout:15000});
  await page.screenshot({path:join(tmpdir(),'shot-spider-bot-mobile.png')});
  await page.setViewportSize({width:844,height:390});await delay(120);
  await page.screenshot({path:join(tmpdir(),'shot-spider-bot-landscape.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS AI route, spawn, approach, telegraph, fire, ordinary 5-damage one-shot destruction, separate count, respawn, clear on empty arena, death bounty claim, responsive bot HUD');
 }finally{if(ws)ws.close();if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
