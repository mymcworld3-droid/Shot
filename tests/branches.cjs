'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');
const WebSocket=require('ws');
const R=require('../rules'),AI=require('../bot-ai');
const PORT=Number(process.env.BRANCH_TEST_PORT||5187),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=6000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){const value=fn();if(value)return value;await delay(20);}
 throw Error('Timed out: '+String(fn).slice(0,150));
}
function firingRoute(start,shooter){
 if(AI.clear(shooter,start))return [];
 const step=22,queue=[{x:start.x,y:start.y,parent:null,i:0,j:0}],seen=new Set(['0,0']);
 for(let k=0;k<queue.length;k++){
  const point=queue[k],dist=Math.hypot(point.x-shooter.x,point.y-shooter.y);
  if(dist>75&&AI.clear(shooter,point)){
   const route=[];for(let n=point;n.parent;n=n.parent)route.push(n);
   return route.reverse();
  }
  for(const [di,dj] of [[1,0],[-1,0],[0,1],[0,-1]]){
   const i=point.i+di,j=point.j+dj,id=i+','+j,next={i,j,x:start.x+i*step,y:start.y+j*step,parent:point};
   if(seen.has(id)||R.playerBlocked(next.x,next.y)||!AI.clear(point,next,true))continue;
   seen.add(id);queue.push(next);
  }
 }
 throw Error('No clear firing lane');
}
(async()=>{
 const near=(a,b)=>assert(Math.abs(a-b)<1e-8);
 for(const b of R.BRANCHES){
  const progress=R.newProgress();
  assert(!R.chooseBranch(progress,b.key));
  R.awardXP(progress,699);assert.equal(progress.level,4);assert(!R.chooseBranch(progress,b.key));
  R.awardXP(progress,1);assert.equal(progress.level,5);assert.equal(progress.points,4);
  assert(!R.chooseBranch(progress,'constructor'));assert(R.chooseBranch(progress,b.key));
  assert.equal(progress.points,4);assert(!R.chooseBranch(progress,R.BRANCHES.find(x=>x.key!==b.key).key));
  const base=R.statsFor('Normal',progress);
  if(b.key==='bulwark'){assert.equal(base.maxHp,16);near(base.move,R.PACE.move);near(base.speed,R.PACE.bullet*.9);}
  if(b.key==='assault'){assert.equal(base.damage,13);assert.equal(base.fireCooldown,495);}
  if(b.key==='scout'){assert.equal(base.maxHp,8);near(base.move,3.68);near(base.speed,7.84);}
  for(const key of ['health','move','bullet','reload'])assert(R.spendPoint(progress,key));
  const upgraded=R.statsFor('Normal',progress);
  assert.equal(upgraded.maxHp,base.maxHp+2);near(upgraded.move,base.move*1.05);near(upgraded.speed,base.speed*1.08);
  assert.equal(upgraded.fireCooldown,Math.round(R.PACE.fireCooldown*.95*b.cooldown));
 }
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 let browser,target;
 try{
  for(let i=0;i<80;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(BASE);await page.waitForFunction(()=>!document.getElementById('startBtn').disabled);
  await page.fill('#playerIdInput','    def    ');await page.click('#startBtn');await page.waitForFunction(()=>game.player);
  assert(!(await page.locator('#branchPanel').isVisible()));
  await page.evaluate(()=>{window.branchEvents=[];game.socket.addEventListener('message',e=>branchEvents.push(JSON.parse(e.data)));game.send({type:'chooseBranch',branch:'assault',requestId:++game.branchSeq,level:5});});
  await page.waitForFunction(()=>branchEvents.some(e=>e.type==='branchResult'&&!e.accepted));
  assert.equal(await page.evaluate(()=>game.progress.branch),null);
  const shooter=await page.evaluate(()=>({id:game.player.id,x:game.player.x,y:game.player.y}));
  target=new WebSocket(BASE.replace('http','ws'));const messages=[];
  target.on('message',d=>messages.push(JSON.parse(d)));
  await new Promise((resolve,reject)=>{target.once('open',resolve);target.once('error',reject);});
  const send=d=>target.send(JSON.stringify(d));
  async function joinTarget(){
    const start=messages.length;
    send({type:'playerJoin',displayName:'Target'});
    return (await until(()=>messages.slice(start).find(m=>m.type==='joinAck'))).player;
  }
  // Nine actual kills (720 XP), with legal movement to clear firing lanes.
  // No test hooks, server state mutation, or fabricated XP.
  for(let k=1;k<=9;k++){
    const victim=await joinTarget();
    let seq=0,point=victim;
    for(const next of firingRoute(victim,shooter)){
      const id=++seq,start=messages.length;send({type:'playerUpdate',x:next.x,y:next.y,directionX:1,directionY:0,seq:id});
      const ack=await until(()=>messages.slice(start).find(m=>m.type==='positionAck'&&m.seq===id));
      assert(Math.hypot(ack.x-next.x,ack.y-next.y)<1,'target movement should be accepted');
      point=next;await delay(125);
    }
    await page.waitForFunction(()=>performance.now()-game.lastShoot>game.shotProfile.fireCooldown+20);
    const direction=R.direction(point.x-shooter.x,point.y-shooter.y);
    await page.evaluate(d=>{game.player.directionX=d.x;game.player.directionY=d.y;game.shoot();},direction);
    await until(()=>messages.find(m=>m.type==='playerHit'&&m.playerId===victim.id&&m.killerId===shooter.id));
    await page.waitForFunction(k=>branchEvents.filter(e=>e.type==='progressUpdate'&&e.xpGained===80).length===k,k);
    if(k<9)assert(!(await page.locator('#branchPanel').isVisible()),'specialization must stay hidden below level 5');
  }
  assert.deepEqual(await page.evaluate(()=>[game.progress.level,game.progress.xp,game.progress.points,game.progress.branch]),[5,20,4,null]);
  assert(await page.locator('#branchToggle').isVisible());assert(!(await page.locator('#branchOptions').isVisible()));
  const shots=await page.evaluate(()=>game.shotSeq);
  await page.locator('#branchToggle').tap();
  assert(await page.locator('#branchOptions').isVisible());
  assert.equal(await page.locator('.branch-choice').count(),3);
  for(const size of [{width:390,height:844},{width:320,height:568},{width:844,height:390},{width:568,height:320},{width:1440,height:900}]){
    await page.setViewportSize(size);
    const box=await page.locator('#branchPanel').boundingBox(),other=await page.locator('#upgradePanel').boundingBox(),hud=await page.locator('.health-panel').boundingBox();
    assert(box.x>=0&&box.y>=0&&box.x+box.width<=size.width&&box.y+box.height<=size.height,'branch clipped '+JSON.stringify({size,box}));
    assert(box.x+box.width<=other.x,'branch/upgrade overlap');
    assert(hud.y+hud.height<=box.y,'branch/health overlap '+JSON.stringify({size,box,hud}));
  }
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:join(tmpdir(),'shot-branch-mobile.png')});
  await page.setViewportSize({width:844,height:390});
  await page.screenshot({path:join(tmpdir(),'shot-branch-landscape.png')});
  assert((await page.locator('[data-branch="bulwark"]').textContent()).includes('彈速 −10%'));
  await page.locator('[data-branch="bulwark"]').tap();
  await page.waitForFunction(()=>game.progress.branch==='bulwark');
  assert.deepEqual(await page.evaluate(()=>[game.progress.points,game.shotProfile.damage,game.shotProfile.fireCooldown,game.shotSeq]),[4,18,450,shots]);
  assert.equal(await page.evaluate(()=>game.player.maxHp),16);
  near(await page.evaluate(()=>game.shotProfile.move),R.PACE.move);
  near(await page.evaluate(()=>game.shotProfile.speed),R.PACE.bullet*.9);
  assert(await page.locator('#branchChosen').isVisible());assert(!(await page.locator('#branchOptions').isVisible()));assert.equal(await page.locator('#branchName').textContent(),'重裝堡壘');
  await until(()=>messages.find(m=>m.type==='playerUpdate'&&m.player.id===shooter.id&&m.player.branch==='bulwark'));
  // Server rejects a second branch even with a fresh request ID.
  await page.evaluate(()=>game.send({type:'chooseBranch',branch:'scout',requestId:++game.branchSeq}));
  await page.waitForFunction(()=>branchEvents.filter(e=>e.type==='branchResult'&&!e.accepted).length===2);
  assert.equal(await page.evaluate(()=>game.progress.branch),'bulwark');
  await page.waitForFunction(()=>performance.now()-game.lastShoot>game.shotProfile.fireCooldown+20);
  await page.evaluate(()=>game.shoot());
  const projectile=await until(()=>messages.find(m=>m.type==='projectileCreated'&&m.projectile.playerId===shooter.id&&Math.abs(m.projectile.speed-R.PACE.bullet*.9)<1e-8));
  near(projectile.projectile.speed,R.PACE.bullet*.9);assert.equal(projectile.projectile.damage,18);
  await page.locator('[data-stat="bullet"]').tap();await page.waitForFunction(()=>game.progress.points===3&&Math.abs(game.shotProfile.speed-ShotRules.PACE.bullet*.9*1.08)<1e-8);
  await page.locator('#leaveBtn').click();await page.waitForSelector('#mainMenu:not(.hidden)');
  await page.locator('#startBtn').click();await page.waitForFunction(()=>game.player&&game.progress?.branch==='bulwark');
  near(await page.evaluate(()=>game.shotProfile.speed),R.PACE.bullet*.9*1.08);near(await page.evaluate(()=>game.shotProfile.move),R.PACE.move);
  assert(await page.locator('#branchChosen').isVisible());assert.deepEqual(errors,[]);
  console.log('PASS real PvP XP to Lv.5, three branches & tradeoffs, no early/repeat choice, non-modal mobile/landscape UI, authoritative shot, points and rejoin');
 }finally{if(target)target.close();if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
