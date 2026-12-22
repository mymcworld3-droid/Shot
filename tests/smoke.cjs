const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const WebSocket=require('ws');
const R=require('../rules');
const PORT=Number(process.env.TEST_PORT||5178),BASE='http://127.0.0.1:'+PORT;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0'},stdio:'inherit'});
 let browser;const sockets=[];
 try{
  for(let i=0;i<60;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  assert.equal((await fetch(BASE+'/server.js')).status,404);
  assert.equal((await fetch(BASE+'/assets/arena-cover.webp')).headers.get('content-type'),'image/webp');
  assert.equal(R.abilities('exA').spread,4);assert.equal(R.abilities('    a    ').damage,18);assert.equal(R.abilities('defA').defense,true);
  const p={x:500,y:550};R.movePlayer(p,300,0);assert(p.x<550);
  const proj={x:1198,y:600,directionX:1,directionY:0,speed:10,bounces:0};R.stepProjectile(proj);assert.equal(proj.directionX,-1);
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
  const errors=[];
  const desktop=await browser.newPage({viewport:{width:1440,height:900}});
  const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  for(const page of [desktop,mobile]){
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(BASE);await page.waitForFunction(()=>!document.getElementById('startBtn').disabled);
    assert(await page.locator('#startBtn').isVisible());
  }
  for(const size of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:768,height:1024}]){
    await mobile.setViewportSize(size);await mobile.locator('#startBtn').scrollIntoViewIfNeeded();
    assert(await mobile.evaluate(()=>document.querySelector('.menu-shell').getBoundingClientRect().width<=innerWidth+1),'menu overflow '+JSON.stringify(size));
    assert(await mobile.locator('#startBtn').isVisible());
  }
  await mobile.setViewportSize({width:390,height:844});await mobile.locator('#mainMenu').evaluate(el=>el.scrollTop=0);
  await desktop.screenshot({path:join(tmpdir(),'shot-menu-desktop.png')});
  await mobile.screenshot({path:join(tmpdir(),'shot-menu-mobile.png')});
  // Real emulated touch input, with visual viewport checked after double taps.
  const touchSession=await mobile.context().newCDPSession(mobile);
  async function doubleTap(x,y){
    for(let i=0;i<2;i++){
      await touchSession.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
      await touchSession.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await delay(85);
    }
    await delay(400);
    assert.equal(await mobile.evaluate(()=>visualViewport.scale),1,'double tap must not zoom');
  }
  assert.equal(await mobile.evaluate(()=>getComputedStyle(document.documentElement).touchAction),'manipulation');
  const hero=await mobile.locator('.hero').boundingBox();await doubleTap(hero.x+hero.width/2,Math.min(hero.y+hero.height/2,320));
  await desktop.fill('#playerIdInput','defAlpha');await mobile.fill('#playerIdInput','defBeta');
  await mobile.locator('[data-color="#e74c3c"]').click();
  await Promise.all([desktop.click('#startBtn'),mobile.click('#startBtn')]);
  await Promise.all([desktop.waitForSelector('#gameScreen:not(.hidden)'),mobile.waitForSelector('#gameScreen:not(.hidden)')]);
  await desktop.waitForFunction(()=>game.otherPlayers.size===1);
  await mobile.waitForFunction(()=>game.otherPlayers.size===1);
  assert.equal(await mobile.evaluate(()=>game.player.color),'#e74c3c');
  // Isolate forged hits from all legitimate combat.
  const aid=await desktop.evaluate(()=>game.playerNetId);
  const bid=await mobile.evaluate(()=>game.playerNetId);
  const rogue=new WebSocket(BASE.replace('http','ws'));sockets.push(rogue);await new Promise(r=>rogue.once('open',r));
  rogue.send(JSON.stringify({type:'playerHit',playerId:aid,killerId:bid}));
  rogue.send(JSON.stringify({type:'playerDamaged',victimId:aid,shooterId:bid}));
  await delay(200);
  assert.deepEqual(await desktop.evaluate(()=>[game.playerNetId,game.player.hp]),[aid,10],'spoofed hit ignored');
  assert.deepEqual(await mobile.evaluate(()=>[game.playerNetId,game.player.hp]),[bid,10],'spoofed damage ignored');

  for(const size of [{width:390,height:844},{width:844,height:390},{width:320,height:568}]){
    await mobile.setViewportSize(size);
    await mobile.waitForFunction(()=>Math.abs(game.size.w-innerWidth)<1);
    assert.equal(await mobile.locator('.joystick').count(),1,'one movement stick only');
    for(const id of ['joystick','leaveBtn']){
      const r=await mobile.locator('#'+id).boundingBox();assert(r&&r.x>=0&&r.y>=0&&r.x+r.width<=size.width+1&&r.y+r.height<=size.height+1,id+' clipped');
    }
  }
  await mobile.setViewportSize({width:390,height:844});
  const start=await desktop.evaluate(()=>({x:game.player.x,y:game.player.y}));
  // Pick a direction with an unobstructed 30-pixel path.
  const key=await desktop.evaluate(()=>{const p=game.player;return [['d',30,0],['a',-30,0],['w',0,-30],['s',0,30]].find(k=>!ShotRules.playerBlocked(p.x+k[1],p.y+k[2]))[0]});
  await desktop.keyboard.down(key);await delay(180);await desktop.keyboard.up(key);
  await desktop.waitForFunction(s=>Math.hypot(game.player.x-s.x,game.player.y-s.y)>10,start);
  assert(await desktop.evaluate(()=>game.poses.get(game.playerNetId).cycle>0),'distance-based spider gait');
  await mobile.waitForFunction(({aid,start})=>Math.hypot(game.otherPlayers.get(aid).x-start.x,game.otherPlayers.get(aid).y-start.y)>5,{aid,start});
  await desktop.mouse.click(850,450);
  await mobile.waitForFunction(id=>[...game.projectiles.values()].some(p=>p.playerId===id),aid);
  const before=await mobile.evaluate(()=>({x:game.player.x,y:game.player.y}));
  const move=await mobile.locator('#joystick').boundingBox();
  const session=await mobile.context().newCDPSession(mobile);
  const direction=await mobile.evaluate(()=>{const p=game.player;return [[1,0],[-1,0],[0,1],[0,-1]].find(([x,y])=>!ShotRules.playerBlocked(p.x+x*35,p.y+y*35))});
  // Capture the actual server-approved direction, before any projectile ricochets.
  await desktop.evaluate(()=>{window.mobileShots=[];game.socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.type==='projectileCreated')mobileShots.push(m.projectile);});});
  const left={x:move.x+move.width/2+direction[0]*27,y:move.y+move.height/2+direction[1]*27,id:1};
  const target={x:315,y:370,id:2};
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[left]});
  await delay(100);
  assert(await mobile.evaluate(()=>game.move.active),'single stick active');
  assert.equal(await desktop.evaluate(id=>mobileShots.filter(p=>p.playerId===id).length,bid),0,'movement alone must not fire');
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[left,target]});
  await desktop.waitForFunction(id=>mobileShots.some(p=>p.playerId===id),bid);
  const shot=await desktop.evaluate(id=>mobileShots.find(p=>p.playerId===id),bid);
  const expected=R.direction(target.x-390/2,target.y-844/2);
  assert(Math.hypot(shot.directionX-expected.x,shot.directionY-expected.y)<.01,'tap aims at the touched point');
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[target]});
  assert(await mobile.evaluate(()=>game.move.active),'releasing shooting finger does not stop movement');
  await delay(100);
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert(await mobile.evaluate(b=>Math.hypot(game.player.x-b.x,game.player.y-b.y)>4,before),'joystick movement');
  assert(await mobile.evaluate(()=>!game.move.active&&game.movePointer===null),'joystick release');
  // Also verify cancellation and recapture, so interruptions cannot leave a stuck control.
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[left]});
  assert(await mobile.evaluate(()=>game.move.active),'stick can be captured again');
  await session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  assert(await mobile.evaluate(()=>!game.move.active&&game.movePointer===null),'touch cancellation releases movement');
  await desktop.screenshot({path:join(tmpdir(),'shot-battle-desktop.png')});
  await mobile.screenshot({path:join(tmpdir(),'shot-battle-mobile.png')});
  await mobile.setViewportSize({width:844,height:390});await delay(100);
  await mobile.screenshot({path:join(tmpdir(),'shot-battle-landscape.png')});
  await mobile.click('#leaveBtn');await mobile.waitForSelector('#mainMenu:not(.hidden)');await desktop.waitForFunction(()=>game.otherPlayers.size===0);
  await mobile.click('#startBtn');await mobile.waitForSelector('#gameScreen:not(.hidden)');await desktop.waitForFunction(()=>game.otherPlayers.size===1);
  await mobile.setViewportSize({width:390,height:844});
  assert.equal(await mobile.evaluate(()=>getComputedStyle(document.body).touchAction),'none');
  assert.equal(await mobile.evaluate(()=>document.getElementById('gameCanvas').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}))),false);
  await doubleTap(195,410);
  assert.deepEqual(errors,[]);console.log('PASS layout 5 sizes, desktop movement/fire, single joystick, touch-to-fire while moving, cancellation, multiplayer sync, leave/rejoin, spoof rejection, shared rules, double-tap zoom prevention');
 }finally{for(const s of sockets)s.close();if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
