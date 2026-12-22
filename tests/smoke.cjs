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
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 let browser;const sockets=[];
 try{
  for(let i=0;i<60;i++){try{if((await fetch(BASE+'/healthz')).ok)break;}catch{}await delay(100);}
  assert.equal((await fetch(BASE+'/server.js')).status,404);
  assert.equal((await fetch(BASE+'/assets/arena-cover.webp')).headers.get('content-type'),'image/webp');
  assert.equal(R.abilities('Normal').damage,5);assert.equal(R.abilities('exA').spread,4);assert.equal(R.abilities('    a    ').damage,18);assert.equal(R.abilities('defA').defense,true);
  const p={x:800,y:850};R.movePlayer(p,300,0);assert(p.x<850);
  const proj={x:R.MAP_WIDTH-2,y:900,directionX:1,directionY:0,speed:10,bounces:0};R.stepProjectile(proj);assert.equal(proj.directionX,-1);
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
  // Render from both clients' viewpoints. Every hostile round has a red core
  // and the firing turret's exact body color, including similarly blue hulls.
  for(const [page,own,enemy] of [[desktop,aid,bid],[mobile,bid,aid]]){
    const result=await page.evaluate(({own,enemy})=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=64;
      const ctx=canvas.getContext('2d');
      // Record the final stroked path while still rendering to the real canvas.
      let pathKind,outlineShape;
      const begin=ctx.beginPath.bind(ctx),arc=ctx.arc.bind(ctx),move=ctx.moveTo.bind(ctx),stroke=ctx.stroke.bind(ctx);
      ctx.beginPath=()=>{pathKind=null;begin();};
      ctx.arc=(...args)=>{pathKind='circle';arc(...args);};
      ctx.moveTo=(...args)=>{pathKind='polygon';move(...args);};
      ctx.stroke=(...args)=>{outlineShape=pathKind;stroke(...args);};
      function draw(playerId,color,pending=false,source='player'){
        ctx.clearRect(0,0,64,64);
        const p={playerId,pending,source,x:32,y:32,directionX:1,directionY:0,speed:7,radius:8,color};
        game.drawProjectile(ctx,p);
        const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
        return {core:pixel(32,32),body:pixel(38,32),outline:pixel(32,42),outlineShape,look:game.projectileLook(p)};
      }
      const enemyColors=ShotRules.colors.map(color=>({color,...draw(enemy,color)}));
      const bots=['#ffac55','#65d8bf','#e8d47b','#b99bff','#ed6cff'].map((color,i)=>({color,...draw('bot-render-'+i,color,false,'bot')}));
      return {own:draw(own,'#e74c3c'),pending:draw(own,'#e74c3c',true),ownOtherColor:draw(own,'#2ecc71'),enemyColors,bots,fallback:draw(enemy,undefined)};
    },{own,enemy});
    assert(result.own.body[2]>result.own.body[0],'own round is cyan');
    assert.deepEqual(result.pending,result.own,'own predicted round looks like confirmed round');
    assert.deepEqual(result.ownOtherColor,result.own,'own appearance is independent of hull color');
    const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
    for(const shot of [...result.enemyColors,...result.bots]){
      assert.deepEqual(shot.core,[255,51,72,255],'hostile core is red');
      assert.deepEqual(shot.body,[...rgb(shot.color),255],'outer body matches turret color');
      assert.equal(shot.look.edge,shot.color,'outline matches turret color');
      assert.equal(shot.look.trail,shot.color,'trail matches turret color');
    }
    assert.equal(result.own.outlineShape,'circle','own projectile is round');
    assert.equal(result.pending.outlineShape,'circle','predicted shot is round');
    for(const shot of result.enemyColors)assert.equal(shot.outlineShape,'circle','rival player projectile is round');
    for(const shot of result.bots){
      assert.equal(shot.outlineShape,'polygon','only NPCs and Boss keep diamond outline');
      assert(shot.outline[3]>result.own.outline[3],'NPC diamond extends beyond round body');
    }
    assert.deepEqual(result.fallback.core,[255,51,72,255],'missing color still has a red core');
    assert.equal(result.fallback.look.body,'#ff6249');
    assert.equal(result.fallback.outlineShape,'circle');
  }
  const rogue=new WebSocket(BASE.replace('http','ws'));sockets.push(rogue);await new Promise(r=>rogue.once('open',r));
  rogue.send(JSON.stringify({type:'playerHit',playerId:aid,killerId:bid}));
  rogue.send(JSON.stringify({type:'playerDamaged',victimId:aid,shooterId:bid}));
  await delay(200);
  assert.deepEqual(await desktop.evaluate(()=>[game.playerNetId,game.player.hp]),[aid,10],'spoofed hit ignored');
  assert.deepEqual(await mobile.evaluate(()=>[game.playerNetId,game.player.hp]),[bid,10],'spoofed damage ignored');

  for(const size of [{width:390,height:844},{width:844,height:390},{width:320,height:568}]){
    await mobile.setViewportSize(size);
    await mobile.waitForFunction(()=>Math.abs(game.size.w-innerWidth)<1);
    assert.equal(await mobile.locator('.joystick').count(),1,'one floating movement stick only');
    assert.equal(await mobile.locator('#joystick').isVisible(),false,'stick hidden when idle');
    const r=await mobile.locator('#leaveBtn').boundingBox();
    assert(r&&r.x>=0&&r.y>=0&&r.x+r.width<=size.width+1&&r.y+r.height<=size.height+1,'leave button clipped');
    const origin={x:Math.round(size.width*.45),y:Math.round(size.height*.65),id:1};
    await touchSession.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[origin]});
    await mobile.waitForFunction(()=>game.move.active);
    const stick=await mobile.locator('#joystick').boundingBox();
    assert(stick&&Math.abs(stick.x+stick.width/2-origin.x)<1&&Math.abs(stick.y+stick.height/2-origin.y)<1,'stick centered on first touch');
    assert(stick.x>=0&&stick.y>=0&&stick.x+stick.width<=size.width+1&&stick.y+stick.height<=size.height+1,'centered joystick clipped unexpectedly');
    await touchSession.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
    await mobile.waitForFunction(()=>!game.move.active&&game.movePointer===null);
    assert.equal(await mobile.locator('#joystick').isVisible(),false,'cancellation hides stick');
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
  const session=touchSession;
  const direction=await mobile.evaluate(()=>{const p=game.player;return [[1,0],[-1,0],[0,1],[0,-1]].find(([x,y])=>!ShotRules.playerBlocked(p.x+x*35,p.y+y*35))});
  await desktop.evaluate(()=>{window.mobileShots=[];game.socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.type==='projectileCreated')mobileShots.push(m.projectile);});});
  const origin={x:170,y:550,id:1};
  const dragged={x:origin.x+direction[0]*78,y:origin.y+direction[1]*78,id:1};
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[origin]});
  assert(await mobile.evaluate(()=>game.move.active&&game.move.x===0&&game.move.y===0),'press only opens floating stick');
  const shortDrag={x:origin.x+direction[0]*6,y:origin.y+direction[1]*6,id:1};
  await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[shortDrag]});
  await mobile.waitForFunction(()=>Math.hypot(game.move.x,game.move.y)>.99);
  await session.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[dragged]});
  await delay(140);
  const state=await mobile.evaluate(()=>({x:game.player.x,y:game.player.y,dx:game.player.directionX,dy:game.player.directionY,power:Math.hypot(game.move.x,game.move.y)}));
  assert(Math.hypot(state.x-before.x,state.y-before.y)>5,'drag moves player');
  assert(Math.hypot(state.dx-direction[0],state.dy-direction[1])<.01,'turret follows drag direction');
  assert(state.power<=1.001&&state.power>.9,'movement respects slower speed cap');
  assert.equal(await desktop.evaluate(id=>mobileShots.filter(p=>p.playerId===id).length,bid),0,'holding does not fire');
  const extra={x:310,y:370,id:2};
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[dragged,extra]});
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[extra]});
  assert(await mobile.evaluate(()=>game.move.active),'second finger does not replace or release stick');
  assert.equal(await desktop.evaluate(id=>mobileShots.filter(p=>p.playerId===id).length,bid),0,'second finger does not fire');
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert(await mobile.evaluate(()=>!game.move.active&&game.movePointer===null),'release stops movement');
  assert.equal(await mobile.locator('#joystick').isVisible(),false,'release hides floating stick');
  await desktop.waitForFunction(id=>mobileShots.some(p=>p.playerId===id),bid);
  const shot=await desktop.evaluate(id=>mobileShots.find(p=>p.playerId===id),bid);
  assert(Math.hypot(shot.directionX-direction[0],shot.directionY-direction[1])<.01,'release shoots along movement direction');
  await delay(500);
  assert.equal(await desktop.evaluate(id=>mobileShots.filter(p=>p.playerId===id).length,bid),1,'one shot per release');
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[origin]});
  assert(await mobile.evaluate(()=>game.move.active),'stick can be captured again');
  await session.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
  assert(await mobile.evaluate(()=>!game.move.active&&game.movePointer===null),'touch cancellation releases movement');
  await delay(100);
  assert.equal(await desktop.evaluate(id=>mobileShots.filter(p=>p.playerId===id).length,bid),1,'cancel does not fire');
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
  assert.deepEqual(errors,[]);console.log('PASS layout 5 sizes, desktop movement/fire, legacy floating joystick, drag-to-aim, release-to-fire, secondary touch and cancellation, multiplayer sync, leave/rejoin, spoof rejection, shared rules, player-relative projectile color and outline, double-tap zoom prevention');
 }finally{for(const s of sockets)s.close();if(browser)await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1});
