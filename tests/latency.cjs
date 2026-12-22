'use strict';
const assert=require('node:assert/strict');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {chromium}=require('playwright');
const WebSocket=require('ws');
const R=require('../rules');
const PORT=Number(process.env.LATENCY_TEST_PORT||5185),LAG=150;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=10000){
 const stop=Date.now()+ms;while(Date.now()<stop){const v=fn();if(v)return v;await delay(20);}throw Error('Timed out waiting for '+fn.toString().slice(0,100));
}
(async()=>{
 assert.deepEqual(R.historicalPoint([{at:100,x:10,y:20},{at:200,x:30,y:40}],150),{x:20,y:30});
 assert.equal(R.historicalPoint([{at:100,x:10,y:20}],99),null);
 const server=spawn(process.execPath,['server.js'],{cwd:join(__dirname,'..'),env:{...process.env,PORT,SHOT_BOT_COUNT:'0',SHOT_BOSS_ENABLED:'0'},stdio:'inherit'});
 const sockets=new Set(),timers=new Set();
 function later(fn){const timer=setTimeout(()=>{timers.delete(timer);fn();},LAG);timers.add(timer);}
 // A real TCP relay delays both directions, including WebSocket ping/pong.
 const proxy=net.createServer({allowHalfOpen:true},client=>{
   const upstream=net.connect(PORT,'127.0.0.1');sockets.add(client);sockets.add(upstream);
   for(const [a,b] of [[client,upstream],[upstream,client]]){
     a.on('data',buf=>later(()=>{if(!b.destroyed)b.write(buf);}));
     a.on('end',()=>later(()=>{if(!b.destroyed)b.end();}));
     a.on('error',()=>b.destroy());
     a.on('close',()=>sockets.delete(a));
   }
 });
 let browser,observer;
 try{
  for(let i=0;i<80;i++){try{if((await fetch('http://127.0.0.1:'+PORT+'/healthz')).ok)break;}catch{}await delay(100);}
  await new Promise(r=>proxy.listen(0,'127.0.0.1',r));
  const messages=[];observer=new WebSocket('ws://127.0.0.1:'+PORT);
  observer.on('message',data=>messages.push(JSON.parse(data)));
  await new Promise((r,j)=>{observer.once('open',r);observer.once('error',j);});
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+proxy.address().port);
  await page.waitForFunction(()=>!document.getElementById('startBtn').disabled);
  await page.fill('#playerIdInput','exLatency');await page.click('#startBtn');
  await page.waitForFunction(()=>game.player&&game.netRtt>=230&&game.serverRewind>=100);
  const id=await page.evaluate(()=>game.playerNetId);
  const start=await page.evaluate(()=>({x:game.player.x,y:game.player.y}));
  // Pick a clear direction, including sufficient space for the delayed test.
  const direction=await page.evaluate(()=>{const p=game.player;return [['d',1,0],['a',-1,0],['w',0,-1],['s',0,1]].filter(([,x,y])=>!ShotRules.playerBlocked(p.x+x*80,p.y+y*80))[0]});
  assert(direction,'unobstructed test movement');
  await page.keyboard.down(direction[0]);
  await page.waitForFunction(s=>Math.hypot(game.player.x-s.x,game.player.y-s.y)>5,start);
  const first=messages.filter(m=>m.type==='playerUpdate'&&m.player.id===id).at(-1)?.player||start;
  assert(Math.hypot(first.x-start.x,first.y-start.y)<3,'local movement starts before server sees it');
  await delay(220);await page.keyboard.up(direction[0]);
  const local=await page.evaluate(()=>({x:game.player.x,y:game.player.y}));
  assert(Math.hypot(local.x-start.x,local.y-start.y)>20,'responsive movement under lag');
  await until(()=>{const p=messages.filter(m=>m.type==='playerUpdate'&&m.player.id===id).at(-1)?.player;return p&&Math.hypot(p.x-local.x,p.y-local.y)<3;});
  await page.waitForFunction(()=>game.lastAck>=game.seq-14);
  // The authoritative acknowledgement must not rewind the player to an old
  // location simply because the response arrived 300ms later.
  await delay(400);
  const settled=await page.evaluate(()=>({x:game.player.x,y:game.player.y}));
  assert(Math.hypot(settled.x-local.x,settled.y-local.y)<5,'no delayed rubber-banding');
  await page.evaluate((d)=>{game.player.directionX=d[1];game.player.directionY=d[2];},direction);
  await page.keyboard.press('Space');
  const provisional=await page.evaluate(()=>[...game.projectiles.values()].filter(p=>p.pending&&p.playerId===game.playerNetId).map(p=>p.pellet));
  assert.deepEqual(provisional.sort(),[0,1,2,3],'all four local pellets visible before acknowledgement');
  assert.equal(messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===id).length,0,'server has not yet received shot');
  const confirmed=await until(()=>{const shots=messages.filter(m=>m.type==='projectileCreated'&&m.projectile.playerId===id);return shots.length===4?shots.map(m=>m.projectile.id):null;});
  await page.waitForFunction(ids=>ids.every(id=>game.projectiles.has(id))&&![...game.projectiles.values()].some(p=>p.pending),confirmed);
  assert.equal(await page.evaluate(()=>[...game.projectiles.values()].filter(p=>p.playerId===game.playerNetId).length),4,'no duplicate pellets');
  assert.deepEqual(errors,[]);
  console.log('PASS 300ms RTT: local movement before server arrival, no rubber-banding, immediate four-pellet prediction, authoritative deduplication, measured bounded rewind');
 }finally{
  if(browser)await browser.close();if(observer)observer.close();
  for(const sock of sockets)sock.destroy();for(const t of timers)clearTimeout(t);proxy.close();server.kill();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
