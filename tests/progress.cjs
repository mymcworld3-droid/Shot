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
 const capped=R.statsFor('Normal',test);assert.equal(capped.maxHp,20);assert.equal(capped.damage,10);assert.equal(capped.move,4);assert(Math.abs(capped.speed-9.8)<1e-9);assert.equal(capped.fireCooldown,338);assert.equal(R.spendPoint(test,'health'),false);
 assert.equal(AI.isEnraged({boss:true,hp:32,maxHp:64}),true);assert.equal(AI.isEnraged({boss:true,hp:33,maxHp:64}),false);
 // Large boss collision and route still avoid walls.
 const path=AI.plan({x:800,y:900},{x:1000,y:900},AI.BOSS.radius);assert(path.length>2);
 let prev={x:800,y:900};for(const p of path){assert(AI.clear(prev,p,true,AI.BOSS.radius));prev=p;}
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
   // The upgrade HUD is visible at all times and must not cover the boss,
   // radar, leave button, or movement hint across common viewport sizes.
   for(const size of [{width:390,height:844},{width:320,height:568},{width:844,height:390},{width:667,height:375},{width:568,height:320},{width:1440,height:900}]){
     await page.setViewportSize(size);
     const layout=await page.evaluate(()=>{
       const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
       const panel=document.querySelector('#upgradePanel'),p=rect(panel);
       const other=[...document.querySelectorAll('#bossPanel,.minimap-panel,#leaveBtn,.battle-hint')].filter(el=>el.getBoundingClientRect().width>0).map(rect);
       const rows=[...panel.querySelectorAll('.upgrade-row')].map(row=>({meter:rect(row.querySelector('.upgrade-meter')),label:rect(row.querySelector('.upgrade-label')),end:rect(row.querySelector('.upgrade-meter-end')),button:rect(row.querySelector('button'))}));
       const boss=rect(document.querySelector('#bossPanel')),upper=[...document.querySelectorAll('.health-panel,.minimap-panel,#leaveBtn')].map(rect);
       return {p,other,rows,boss,upper,w:innerWidth,h:innerHeight};
     });
     const {p:box,w,h,other,rows,boss,upper}=layout;
     assert(boss.y>=0&&boss.y<45&&boss.right<=w,'boss must be at top '+JSON.stringify({size,boss}));
     assert(upper.every(r=>boss.right<=r.x||boss.x>=r.right||boss.bottom<=r.y||boss.y>=r.bottom),'boss overlaps top HUD '+JSON.stringify({size,boss,upper}));
     assert(box.x>=0&&box.y>=0&&box.right<=w&&box.bottom<=h&&w-box.right<40&&h-box.bottom<40,'compact lower-right bounds '+JSON.stringify(size));
     assert(other.every(r=>box.right<=r.x||box.x>=r.right||box.bottom<=r.y||box.y>=r.bottom),'HUD overlap '+JSON.stringify({size,box,other}));
     for(const row of rows){assert(row.label.right<=row.end.x+1&&row.end.right<=row.meter.right,'upgrade text fits '+JSON.stringify(size));assert(row.button.width>=24&&row.button.height>=24,'upgrade target too small');}
     assert.equal(await page.locator('.upgrade-segment.filled').count(),0);
     assert(await page.locator('[data-stat="health"]').isDisabled());
   }
   await page.setViewportSize({width:390,height:844});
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
       // Sidestep a nearby incoming projectile using legal keyboard movement.
       const threats=[...game.projectiles.values()].filter(t=>{
         if(t.playerId!==b.id)return false;
         const x=p.x-t.x,y=p.y-t.y,a=x*t.directionX+y*t.directionY,c=Math.abs(x*t.directionY-y*t.directionX);
         return a>=0&&a<135&&c<38;
       });
       let dodge=null;
       if(threats.length){
         let best=-Infinity;
         for(const [key,x,y] of [['d',1,0],['a',-1,0],['s',0,1],['w',0,-1]]){
           const nx=p.x+x*38,ny=p.y+y*38;
           if([.25,.5,.75,1].some(t=>ShotRules.playerBlocked(p.x+x*38*t,p.y+y*38*t)))continue;
           const score=Math.min(...threats.map(t=>Math.abs((nx-t.x)*t.directionY-(ny-t.y)*t.directionX)));
           if(score>best){best=score;dodge=key;}
         }
       }
       return {dx,dy,clear,dodge,enraged:b.enraged,volley:events.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===b.id).length};
     });
     assert(!s.dead,'boss should be defeatable solo with evasive time');
     if(s.defeated)break;
     if(s.enraged)phase2=true;if(s.volley>=3)firstFire=true;
     if(s.clear&&firstFire){await page.evaluate(({dx,dy})=>{const d=ShotRules.direction(dx,dy);if(d){game.player.directionX=d.x;game.player.directionY=d.y;game.shoot();}},{dx:s.dx,dy:s.dy});}
     if(s.dodge)await page.keyboard.down(s.dodge);
     await delay(140);
     if(s.dodge)await page.keyboard.up(s.dodge);
   }
   await page.waitForFunction(()=>game.player&&game.progress?.level>=3,{},{timeout:5000});
   assert(firstFire,'boss actually fires 3-pellet volley');assert(phase2,'boss enters phase 2');
   const earned=await page.evaluate(()=>events.find(m=>m.type==='progressUpdate'));
   assert.equal(earned.xpGained,R.XP_REWARDS.boss);assert.equal(earned.levelsGained,2);
   assert.equal(await page.locator('#pointBadge').textContent(),'2 點');
   assert(await page.locator('#upgradePanel').isVisible());
   assert.equal(await page.locator('.upgrade-segment').count(),25);
   assert.equal(await page.locator('[data-stat]').count(),5);
   await page.screenshot({path:join(tmpdir(),'shot-upgrades-mobile.png')});
   const shotsBefore=await page.evaluate(()=>game.shotSeq);
   await page.locator('[data-stat="health"]').tap();
   await page.waitForFunction(()=>game.progress?.points===1&&game.player.maxHp===12);
   assert.equal(await page.locator('[data-upgrade="health"] .upgrade-segment.filled').count(),1);
   assert.equal(await page.locator('[data-upgrade="health"] .upgrade-rank').textContent(),'1/5');
   assert.equal(await page.locator('[data-upgrade="health"] [role="progressbar"]').getAttribute('aria-valuenow'),'1');
   assert.deepEqual(await page.evaluate(()=>[game.shotSeq,game.move.active]),[shotsBefore,false],'upgrade touch neither shoots nor activates joystick');
   await page.setViewportSize({width:844,height:390});
   await page.screenshot({path:join(tmpdir(),'shot-upgrades-landscape.png')});
   await page.keyboard.down('d');
   await page.keyboard.press('3');
   await page.waitForFunction(()=>game.progress?.points===0&&game.shotProfile.move>3.2);
   assert(await page.evaluate(()=>game.keys.d),'shortcut does not reset movement');
   await page.keyboard.up('d');
   assert.equal(await page.locator('[data-upgrade="move"] .upgrade-segment.filled').count(),1);
   assert(Math.abs((await page.evaluate(()=>game.shotProfile.move))-3.36)<1e-9);
   assert(await page.locator('[data-stat="attack"]').isDisabled());
   // Directly attempt to forge XP or buy without points; server must reject.
   await page.evaluate(()=>{game.send({type:'progressUpdate',xp:9999,points:100});game.send({type:'upgrade',stat:'attack',requestId:99,points:100});});
   await page.waitForFunction(()=>events.some(m=>m.type==='upgradeResult'&&m.requestId===99&&!m.accepted));
   assert.equal(await page.evaluate(()=>game.progress.points),0);
   await page.locator('#leaveBtn').click();await page.waitForSelector('#mainMenu:not(.hidden)');
   await page.locator('#startBtn').click();await page.waitForFunction(()=>game.player&&game.progress?.level===3);
   assert.equal(await page.evaluate(()=>game.player.maxHp),12);
   assert.equal(await page.evaluate(()=>game.progress.upgrades.move),1);
   assert.equal(await page.evaluate(()=>[...game.bots.values()].filter(b=>b.boss).length),0,'boss cooldown persists while arena empty');
   assert.deepEqual(errors,[]);
   console.log('PASS boss spawn, volley, phase 2, legitimate defeat, XP, levels, upgrade UI, point authorization, five cap limits, session rejoin');
 }finally{if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
