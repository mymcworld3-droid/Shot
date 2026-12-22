'use strict';
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const R = require('./rules');
const AI = require('./bot-ai');
const configuredBots=Number(process.env.SHOT_BOT_COUNT??AI.CONFIG.count);
const BOT_COUNT=Number.isFinite(configuredBots)?Math.max(0,Math.min(12,Math.floor(configuredBots))):AI.CONFIG.count;

// Serve only public game assets; repository files and traversal paths are not exposed.
const publicFiles = new Map([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/index.html',['index.html','text/html; charset=utf-8']],
  ['/style.css',['style.css','text/css; charset=utf-8']],
  ['/rules.js',['rules.js','text/javascript; charset=utf-8']],
  ['/script.js',['script.js','text/javascript; charset=utf-8']],
  ['/assets/arena-cover.webp',['assets/arena-cover.webp','image/webp']]
]);
const server = http.createServer((req,res)=>{
  if(req.method !== 'GET' && req.method !== 'HEAD'){res.writeHead(405);return res.end();}
  let pathname;try{pathname=new URL(req.url,'http://localhost').pathname;}catch{res.writeHead(400);return res.end();}
  if(pathname==='/healthz'){res.writeHead(200,{'Content-Type':'text/plain'});return res.end('ok');}
  const file=publicFiles.get(pathname);
  if(!file){res.writeHead(404);return res.end('Not found');}
  fs.readFile(path.join(__dirname,file[0]),(err,content)=>{
    if(err){res.writeHead(500);return res.end('Unable to load game');}
    res.writeHead(200,{'Content-Type':file[1],'X-Content-Type-Options':'nosniff','Cache-Control':'no-cache'});
    res.end(req.method==='HEAD'?undefined:content);
  });
});
const wss=new WebSocket.Server({server,maxPayload:8192});
const players=new Map(),bots=new Map(),projectiles=new Map(),botRespawn=new Map();
const send=(ws,data)=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data));};
function broadcast(data,exclude=null){for(const ws of wss.clients){if(ws!==exclude&&ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<512*1024)send(ws,data);}}
function publicPlayer(p){return {id:p.id,displayName:R.hiddenName(p.name),x:p.x,y:p.y,directionX:p.directionX,directionY:p.directionY,hp:p.hp,color:p.color,streak:p.streak,botsDefeated:p.botsDefeated||0};}
function botSnapshot(){return {type:'botsUpdate',bots:[...bots.values()].map(b=>AI.publicBot(b))};}
function snapshot(ws){send(ws,{type:'currentPlayers',players:[...players.values()].map(publicPlayer)});send(ws,botSnapshot());send(ws,{type:'projectilesUpdate',projectiles:[...projectiles.values()]});}
function spawn(){
  for(let i=0;i<150;i++){
    const x=300+Math.random()*600,y=300+Math.random()*600;
    if(!R.playerBlocked(x,y)&&[...players.values(),...bots.values()].every(p=>Math.hypot(p.x-x,p.y-y)>65)) return {x,y};
  }
  for(let y=40;y<R.MAP_HEIGHT-40;y+=40)for(let x=40;x<R.MAP_WIDTH-40;x+=40)
    if(!R.playerBlocked(x,y)&&[...players.values(),...bots.values()].every(p=>Math.hypot(p.x-x,p.y-y)>40))return {x,y};
  return null;
}
function destroyProjectile(id){if(projectiles.delete(id))broadcast({type:'projectileDestroyed',projectileId:id});}
function leave(ws,notify=true){
  const p=players.get(ws.playerId);
  if(p&&p.ws===ws){players.delete(p.id);for(const [id,proj] of projectiles)if(proj.playerId===p.id)destroyProjectile(id);if(notify)broadcast({type:'playerLeft',playerId:p.id});}
  ws.playerId=null;
  if(!players.size){for(const [id,proj] of projectiles)if(proj.source==='bot')destroyProjectile(id);bots.clear();botRespawn.clear();broadcast(botSnapshot());}
}
function hit(victim,proj){
  const shooter=players.get(proj.playerId)||bots.get(proj.playerId);
  if(!shooter||shooter.id===victim.id||victim.kind==='bot'&&shooter.kind==='bot')return;
  const damage=victim.kind!=='bot'&&R.abilities(victim.name).defense?Math.ceil(proj.damage/2):proj.damage;
  victim.hp=Math.max(0,victim.hp-damage);victim.lastHitAt=Date.now();
  destroyProjectile(proj.id);
  if(victim.kind==='bot'){
    if(!victim.hp){
      bots.delete(victim.id);botRespawn.set(victim.slot,Date.now()+AI.CONFIG.respawn);
      for(const [id,p] of projectiles)if(p.playerId===victim.id)destroyProjectile(id);
      shooter.botsDefeated=(shooter.botsDefeated||0)+1;
      broadcast({type:'botDestroyed',botId:victim.id,x:victim.x,y:victim.y,displayName:victim.name,killerId:shooter.id,killerName:R.hiddenName(shooter.name),botsDefeated:shooter.botsDefeated});
      broadcast(botSnapshot());
    }
    return;
  }
  broadcast({type:'hpUpdate',playerId:victim.id,hp:victim.hp});
  if(!victim.hp){
    if(shooter.kind!=='bot')shooter.streak++;
    broadcast({type:'playerHit',playerId:victim.id,killerId:shooter.id,killerType:shooter.kind==='bot'?'bot':'player',victimName:R.hiddenName(victim.name),killerName:R.hiddenName(shooter.name),streak:shooter.streak});
    leave(victim.ws,false);
  }
}
function shoot(p,dx,dy){
  const now=Date.now(),d=R.direction(dx,dy),isBot=p.kind==='bot';
  if(!d||now-p.lastShoot<(isBot?100:R.PACE.fireCooldown))return;
  p.lastShoot=now;p.directionX=d.x;p.directionY=d.y;
  const a=isBot?{damage:AI.CONFIG.damage,radius:4,speed:AI.CONFIG.bulletSpeed,spread:1}:R.abilities(p.name),angle=Math.atan2(d.y,d.x),spread=35*Math.PI/180;
  for(let i=0;i<a.spread;i++){
    const theta=a.spread===1?angle:angle-spread/2+spread*i/(a.spread-1);
    const proj={id:randomUUID(),x:p.x,y:p.y,directionX:Math.cos(theta),directionY:Math.sin(theta),playerId:p.id,radius:a.radius,speed:a.speed,damage:a.damage,bounces:0,color:p.color,createdAt:now,source:isBot?'bot':'player'};
    projectiles.set(proj.id,proj);broadcast({type:'projectileCreated',projectile:proj});
  }
}
function updateBots(now){
  if(!players.size||!BOT_COUNT)return;
  const activeSlots=new Set([...bots.values()].map(b=>b.slot));
  for(let slot=0;slot<BOT_COUNT;slot++){
    if(activeSlots.has(slot)||now<(botRespawn.get(slot)||0))continue;
    const b=AI.spawnBot(slot,players,bots,now);
    if(b){bots.set(b.id,b);botRespawn.delete(slot);}else botRespawn.set(slot,now+1000);
  }
  for(const bot of bots.values())AI.updateBot(bot,players,now,shoot);
}
wss.on('connection',ws=>{
  ws.isAlive=true;ws.on('pong',()=>ws.isAlive=true);
  ws.on('error',()=>{});
  snapshot(ws);
  ws.on('message',raw=>{
    let data;try{data=JSON.parse(raw);}catch{return;}
    if(!data||typeof data!=='object')return;
    if(data.type==='spectateHello'){snapshot(ws);return;}
    if(data.type==='playerJoin'){
      if(players.has(ws.playerId))return send(ws,{type:'joinRejected',message:'你已在戰場中'});
      const point=spawn();if(!point)return send(ws,{type:'joinRejected',message:'戰場已滿，請稍後再試'});
      const name=typeof data.displayName==='string'?data.displayName.slice(0,32):'';
      const p={...point,id:randomUUID(),name:name.trim()?name:'訪客'+Math.floor(1000+Math.random()*9000),color:R.colors.includes(data.color)?data.color:R.colors[0],directionX:1,directionY:0,hp:10,streak:0,botsDefeated:0,lastHitAt:Date.now(),lastUpdate:Date.now(),lastShoot:0,ws};
      ws.playerId=p.id;players.set(p.id,p);
      send(ws,{type:'joinAck',id:p.id,player:publicPlayer(p)});snapshot(ws);
      broadcast({type:'playerJoined',player:publicPlayer(p)},ws);return;
    }
    const p=players.get(ws.playerId);
    if(!p||p.ws!==ws)return;
    if(data.type==='playerLeave'){leave(ws);snapshot(ws);return;}
    // Trust only the player belonging to this WebSocket. Clients cannot report damage or delete players.
    if(data.type==='playerUpdate'){
      if(!Number.isFinite(data.x)||!Number.isFinite(data.y))return;
      const now=Date.now(),elapsed=now-p.lastUpdate;
      if(elapsed<12)return;
      p.lastUpdate=now;
      const dx=data.x-p.x,dy=data.y-p.y,dist=Math.hypot(dx,dy);
      // Match the shared movement pace, leaving a small allowance for packet timing.
      const allowed=Math.min(80,R.PACE.move*(elapsed/(1000/60)+1.5)),factor=dist>allowed?allowed/dist:1;
      R.movePlayer(p,dx*factor,dy*factor);
      const d=R.direction(data.directionX,data.directionY);
      if(d){p.directionX=d.x;p.directionY=d.y;}
      broadcast({type:'playerUpdate',player:publicPlayer(p)},ws);
      send(ws,{type:'positionAck',x:p.x,y:p.y,seq:data.seq});return;
    }
    if(data.type==='shoot')shoot(p,data.directionX,data.directionY);
  });
  ws.on('close',()=>leave(ws));
});
const interval=1000/60;
let nextSnapshot=0;
setInterval(()=>{
  const now=Date.now();
  updateBots(now);
  for(const [id,p] of projectiles){
    if(!R.stepProjectile(p)||now-p.createdAt>15000){destroyProjectile(id);continue;}
    const targets=p.source==='bot'?players.values():[...players.values(),...bots.values()];
    for(const victim of targets){
      if(victim.id!==p.playerId&&Math.hypot(p.x-victim.x,p.y-victim.y)<(victim.radius||R.PLAYER_RADIUS)+p.radius){
        hit(victim,p);break;
      }
    }
  }
  if(now>=nextSnapshot){nextSnapshot=now+50;broadcast({type:'projectilesUpdate',projectiles:[...projectiles.values()]});if(BOT_COUNT&&players.size)broadcast(botSnapshot());}
},interval);
setInterval(()=>{
  const now=Date.now();for(const p of players.values()){
    if(p.hp<10&&now-p.lastHitAt>=3000){p.hp++;broadcast({type:'hpUpdate',playerId:p.id,hp:p.hp});}
  }
},500);
setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue;}ws.isAlive=false;ws.ping();}},30000);
const PORT=process.env.PORT||5000;
server.listen(PORT,'0.0.0.0',()=>console.log('Shot server listening on port '+PORT));
