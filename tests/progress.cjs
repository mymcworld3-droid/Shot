'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {chromium}=require('playwright');
const R=require('../rules'),AI=require('../bot-ai');
const PORT=Number(process.env.PROGRESS_TEST_PORT||5186),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const test=R.newProgress();assert.equal(R.awardXP(test,250),2);assert.deepEqual([test.level,test.xp,test.points],[3,0,2]);
 assert.equal(R.spendPoint(test,'constructor'),false);assert.equal(R.spendPoint(test,'health'),true);
 assert.equal(R.statsFor('Normal',test).maxHp,12);
 test.points=100;
 for(const u of R.UPGRADES){while(R.spendPoint(test,u.key)){}assert.equal(test.upgrades[u.key],R.UPGRADE_CAP);}
 const capped=R.statsFor('Normal',test);assert.equal(capped.maxHp,20);assert.equal(capped.damage,15);assert.equal(capped.move,4);assert(Math.abs(capped.speed-9.8)<1e-9);assert.equal(capped.fireCooldown,338);assert.equal(R.spendPoint(test,'health'),false);
 assert.equal(AI.isEnraged({boss:true,hp:32,maxHp:64}),true);assert.equal(AI.isEnraged({boss:true,hp:33,maxHp:64}),false);
 // Large boss collision and route still avoid walls.
 const path=AI.plan({x:500,y:600},{x:700,y:600},AI.BOSS.radius);assert(path.length>2);
 let prev={x:500,y:600};for(const p of path){assert(AI.clear(prev,p,true,AI.BOSS.radius));prev=p;}
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'1'},stdio:'inherit'});
 let browser;
 try{
   for(let i=0;i<80;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
   browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(BASE);await page.waitForFunction(()=>!document.getElementById('startBtn').disabled);
   await page.fill('#playerIdInput','    def    ');await page.click('#startBtn');
   await page.waitForFunction(()=>game.player&&[...game.bots.values()].filter(b=>b.boss).length===1);
   await page.evaluate(()=>{window.events=[];game.socket.addEventListener('message',e=>events.push(JSON.parse(e.data)));});
   assert.equal(await page.evaluate(()=>game.shotProfile.damage),18);
   await page.waitForFunction(()=>document.getElementById('bossPanel').hidden===false);
   await page.screenshot({path:join(tmpdir(),'shot-boss-mobile.png')});
   // Fire actual player shots on receiving a clear aim, and observe the server's
   // boss half-life transition. Do not inject XP or health values.
   let phase2=false,firstFire=false;const deadline=Date.now()+25000;
   while(Date.now()<deadline){
     const s=await page.evaluate(()=>{
       const p=game.player,b=[...game.bots.values()].find(b=>b.boss);if(!p)return {dead:true};
       if(!b)return {defeated:true};
       const dx=b.targetX-p.x,dy=b.targetY-p.y,n=Math.ceil(Math.hypot(dx,dy)/8);
       const clear=Array.from({length:n},(_,i)=>{const t=(i+1)/n,x=p.x+dx*t,y=p.y+dy*t;return !ShotRules.walls.some(w=>x>=w.x-3&&x<=w.x+w.w+3&&y>=w.y-3&&y<=w.y+w.h+3);}).every(Boolean);
       return {dx,dy,clear,enraged:b.enraged,volley:events.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===b.id).length};
     });
     assert(!s.dead,'boss should be defeatable solo with evasive time');
     if(s.defeated)break;
     if(s.enraged)phase2=true;if(s.volley>=3)firstFire=true;
     if(s.clear&&firstFire){await page.evaluate(({dx,dy})=>{const d=ShotRules.direction(dx,dy);if(d){game.player.directionX=d.x;game.player.directionY=d.y;game.shoot();}},{dx:s.dx,dy:s.dy});}
     await delay(180);
   }
   await page.waitForFunction(()=>game.player&&game.progress?.level>=3,{},{timeout:5000});
   assert(firstFire,'boss actually fires 3-pellet volley');assert(phase2,'boss enters phase 2');
   const earned=await page.evaluate(()=>events.find(m=>m.type==='progressUpdate'));
   assert.equal(earned.xpGained,R.XP_REWARDS.boss);assert.equal(earned.levelsGained,2);
   assert.equal(await page.locator('#pointBadge').textContent(),'2 點');
   await page.locator('#upgradeBtn').click();
   await page.waitForFunction(()=>!document.getElementById('upgradeOverlay').hidden);
   assert.equal(await page.locator('[data-stat]').count(),5);
   await page.screenshot({path:join(tmpdir(),'shot-upgrades-mobile.png')});
   await page.locator('[data-stat="health"]').click();
   await page.waitForFunction(()=>game.progress?.points===1&&game.player.maxHp===12);
   await page.setViewportSize({width:844,height:390});
   await page.screenshot({path:join(tmpdir(),'shot-upgrades-landscape.png')});
   await page.locator('[data-stat="move"]').click();
   await page.waitForFunction(()=>game.progress?.points===0&&game.shotProfile.move>3.2);
   assert(Math.abs((await page.evaluate(()=>game.shotProfile.move))-3.36)<1e-9);
   assert(await page.locator('[data-stat="attack"]').isDisabled());
   // Directly attempt to forge XP or buy without points; server must reject.
   await page.evaluate(()=>{game.send({type:'progressUpdate',xp:9999,points:100});game.send({type:'upgrade',stat:'attack',requestId:99,points:100});});
   await page.waitForFunction(()=>events.some(m=>m.type==='upgradeResult'&&m.requestId===99&&!m.accepted));
   assert.equal(await page.evaluate(()=>game.progress.points),0);
   await page.locator('#closeUpgrade').click();
   await page.locator('#leaveBtn').click();await page.waitForSelector('#mainMenu:not(.hidden)');
   await page.locator('#startBtn').click();await page.waitForFunction(()=>game.player&&game.progress?.level===3);
   assert.equal(await page.evaluate(()=>game.player.maxHp),12);
   assert.equal(await page.evaluate(()=>game.progress.upgrades.move),1);
   assert.equal(await page.evaluate(()=>[...game.bots.values()].filter(b=>b.boss).length),0,'boss cooldown persists while arena empty');
   assert.deepEqual(errors,[]);
   console.log('PASS boss spawn, volley, phase 2, legitimate defeat, XP, levels, upgrade UI, point authorization, five cap limits, session rejoin');
 }finally{if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
