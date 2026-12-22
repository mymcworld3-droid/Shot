'use strict';
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const {randomUUID} = require('crypto');
const R = require('./rules');
const AI = require('./bot-ai');
const configuredBots=Number(process.env.SHOT_BOT_COUNT??AI.CONFIG.count);
const BOSS_ENABLED=process.env.SHOT_BOSS_ENABLED!=='0';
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
const players=new Map(),bots=new Map(),projectiles=new Map(),botRespawn=new Map(),botBounty=new Map();
const FRAME=1000/60,MAX_REWIND=180;
const send=(ws,data)=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data));};
function broadcast(data,exclude=null){for(const ws of wss.clients){if(ws!==exclude&&ws.readyState===WebSocket.OPEN&&ws.bufferedAmount<512*1024)send(ws,data);}}
function publicPlayer(p){return {id:p.id,displayName:R.hiddenName(p.name),x:p.x,y:p.y,directionX:p.directionX,directionY:p.directionY,hp:p.hp,maxHp:p.stats.maxHp,level:p.progress.level,branch:R.activeBranchKey(p.progress),color:p.color,streak:p.streak,botsDefeated:p.botsDefeated||0,bossesDefeated:p.bossesDefeated||0};}
function progression(p){return {level:p.progress.level,xp:p.progress.xp,xpNeeded:R.xpNeeded(p.progress.level),points:p.progress.points,totalXP:R.totalXP(p.progress),branch:R.activeBranchKey(p.progress),chosenBranch:p.progress.branch,upgrades:{...p.progress.upgrades},stats:{...p.stats}};}
function reward(p,target,transferredXP=0){
  if(p.kind==='bot')return;
  const baseXP=R.XP_REWARDS[target],amount=baseXP+transferredXP,oldMax=p.stats.maxHp;
  const levels=R.awardXP(p.progress,amount);
  // A suspended specialization becomes active again on reaching Lv.5.
  if(levels){
    p.stats=R.statsFor(p.name,p.progress);
    p.hp=Math.min(p.stats.maxHp,p.hp+Math.max(0,p.stats.maxHp-oldMax));
    p.moveCredit=Math.min(p.moveCredit,p.stats.move*8);
    broadcast({type:'playerUpdate',player:publicPlayer(p)},p.ws);
  }
  send(p.ws,{type:'progressUpdate',progress:progression(p),xpGained:amount,baseXP,transferredXP,levelsGained:levels,hp:p.hp});
}
function upgrade(p,data){
  const requestId=data.requestId;
  if(!Number.isSafeInteger(requestId)||requestId<=p.lastUpgradeId)return;
  p.lastUpgradeId=requestId;
  const oldMax=p.stats.maxHp,accepted=R.spendPoint(p.progress,data.stat);
  if(accepted){
    p.stats=R.statsFor(p.name,p.progress);
    p.hp=Math.min(p.stats.maxHp,p.hp+p.stats.maxHp-oldMax);
    broadcast({type:'playerUpdate',player:publicPlayer(p)},p.ws);
  }
  send(p.ws,{type:'upgradeResult',requestId,accepted,progress:progression(p),hp:p.hp});
}
function chooseBranch(p,data){
  const requestId=data.requestId;
  if(!Number.isSafeInteger(requestId)||requestId<=p.lastBranchId)return;
  p.lastBranchId=requestId;
  const oldMax=p.stats.maxHp,accepted=R.chooseBranch(p.progress,data.branch);
  if(accepted){
    p.stats=R.statsFor(p.name,p.progress);
    // A smaller health pool clamps HP instead of dealing damage; the larger
    // pool grants only its added capacity, not a complete heal.
    p.hp=Math.min(p.stats.maxHp,p.hp+Math.max(0,p.stats.maxHp-oldMax));
    p.moveCredit=Math.min(p.moveCredit,p.stats.move*8);
    broadcast({type:'playerUpdate',player:publicPlayer(p)},p.ws);
  }
  send(p.ws,{type:'branchResult',requestId,accepted,progress:progression(p),hp:p.hp});
}
function botSnapshot(){return {type:'botsUpdate',bots:[...bots.values()].map(b=>AI.publicBot(b))};}
function publicProjectile(p){const {history,endedAt,...data}=p;return data;}
function projectileSnapshot(){return {type:'projectilesUpdate',projectiles:[...projectiles.values()].filter(p=>!p.endedAt).map(publicProjectile)};}
function snapshot(ws){send(ws,{type:'currentPlayers',players:[...players.values()].map(publicPlayer)});send(ws,botSnapshot());send(ws,projectileSnapshot());}
function spawn(){
  for(let i=0;i<150;i++){
    const x=R.MAP_WIDTH*(1/6+Math.random()*2/3),y=R.MAP_HEIGHT*(1/6+Math.random()*2/3);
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
  if(!players.size){for(const [id,proj] of projectiles)if(proj.source==='bot')destroyProjectile(id);bots.clear();broadcast(botSnapshot());}
}
function hit(victim,proj){
  const shooter=players.get(proj.playerId)||bots.get(proj.playerId);
  if(!shooter||shooter.id===victim.id||victim.kind==='bot'&&shooter.kind==='bot')return;
  const damage=victim.kind!=='bot'&&victim.stats.defense?Math.ceil(proj.damage/2):proj.damage;
  victim.hp=Math.max(0,victim.hp-damage);victim.lastHitAt=Date.now();
  destroyProjectile(proj.id);
  if(victim.kind==='bot'){
    if(!victim.hp){
      bots.delete(victim.id);botRespawn.set(victim.slot,Date.now()+AI.profile(victim).respawn);
      for(const [id,p] of projectiles)if(p.playerId===victim.id)destroyProjectile(id);
      if(victim.boss)shooter.bossesDefeated=(shooter.bossesDefeated||0)+1;
      else shooter.botsDefeated=(shooter.botsDefeated||0)+1;
      const transferredXP=botBounty.get(victim.slot)||0;botBounty.delete(victim.slot);
      reward(shooter,victim.boss?'boss':'bot',transferredXP);
      broadcast({type:'botDestroyed',boss:!!victim.boss,botId:victim.id,x:victim.x,y:victim.y,displayName:victim.name,killerId:shooter.id,killerName:R.hiddenName(shooter.name),botsDefeated:shooter.botsDefeated,bossesDefeated:shooter.bossesDefeated,transferredXP});
      broadcast(botSnapshot());
    }
    return;
  }
  broadcast({type:'hpUpdate',playerId:victim.id,hp:victim.hp});
  if(!victim.hp){
    // Calculate the loss once, in the authoritative death transaction, before
    // handing the XP to the killer. The victim keeps the adjusted session.
    const death=R.loseXPOnDeath(victim.progress);
    victim.stats=R.statsFor(victim.name,victim.progress);
    send(victim.ws,{type:'deathProgress',playerId:victim.id,progress:progression(victim),...death});
    if(shooter.kind!=='bot'){shooter.streak++;reward(shooter,'player',death.xpLost);}
    else{
      shooter.bountyXP=(botBounty.get(shooter.slot)||0)+death.xpLost;
      botBounty.set(shooter.slot,shooter.bountyXP);
    }
    const deathEvent={type:'playerHit',playerId:victim.id,killerId:shooter.id,killerType:shooter.kind==='bot'?'bot':'player',victimName:R.hiddenName(victim.name),killerName:R.hiddenName(shooter.name),streak:shooter.streak,xpLost:death.xpLost,victimLevel:victim.progress.level};
    send(victim.ws,deathEvent);broadcast(deathEvent,victim.ws);
    leave(victim.ws,false);
  }
}
function shoot(p,dx,dy,requestId){
  const now=Date.now(),d=R.direction(dx,dy),isBot=p.kind==='bot';
  const shotId=!isBot&&Number.isSafeInteger(requestId)&&requestId>0?requestId:null;
  if(shotId!==null&&shotId<=p.lastShotId)return;
  if(shotId!==null)p.lastShotId=shotId;
  if(!d||now-p.lastShoot<(isBot?100:p.stats.fireCooldown)){
    if(shotId!==null)send(p.ws,{type:'shotRejected',shotId});return;
  }
  p.lastShoot=now;p.directionX=d.x;p.directionY=d.y;
  const c=isBot?AI.profile(p):null;
  const a=isBot?{damage:c.damage,radius:p.boss?5:4,speed:c.bulletSpeed,spread:p.boss?(AI.isEnraged(p)?5:c.spread):c.spread}:p.stats;
  R.shotDirections(d.x,d.y,a.spread,p.boss?(AI.isEnraged(p)?72:48):isBot?c.spreadDegrees:35).forEach((v,pellet)=>{
    const proj={id:randomUUID(),x:p.x,y:p.y,directionX:v.x,directionY:v.y,playerId:p.id,radius:a.radius,speed:a.speed,damage:a.damage,bounces:0,color:p.color,createdAt:now,source:isBot?'bot':'player',shotId,pellet,history:[{at:now,x:p.x,y:p.y}]};
    projectiles.set(proj.id,proj);broadcast({type:'projectileCreated',projectile:publicProjectile(proj)});
  });
}
function updateBots(now){
  if(!players.size)return;
  const activeSlots=new Set([...bots.values()].map(b=>b.slot));
  for(let slot=0;slot<BOT_COUNT;slot++){
    if(activeSlots.has(slot)||now<(botRespawn.get(slot)||0))continue;
    const b=AI.spawnBot(slot,players,bots,now);
    if(b){b.bountyXP=botBounty.get(slot)||0;bots.set(b.id,b);botRespawn.delete(slot);}else botRespawn.set(slot,now+1000);
  }
  if(BOSS_ENABLED&&!activeSlots.has('boss')&&now>=(botRespawn.get('boss')||0)){
    const boss=AI.spawnBot('boss',players,bots,now,true);
    if(boss){boss.bountyXP=botBounty.get('boss')||0;bots.set(boss.id,boss);botRespawn.delete('boss');}
    else botRespawn.set('boss',now+1000);
  }
  for(const bot of bots.values())AI.updateBot(bot,players,now,shoot);
}
wss.on('connection',ws=>{
  ws.progress=R.newProgress();ws.isAlive=true;ws.rtt=0;ws.lastPong=Date.now();
  ws.on('pong',payload=>{
    ws.isAlive=true;ws.lastPong=Date.now();
    if(String(payload)===String(ws.probeAt)){
      const rtt=Date.now()-ws.probeAt;
      if(rtt>=0&&rtt<5000)ws.rtt=ws.rtt?ws.rtt*.75+rtt*.25:rtt;
    }
  });
  ws.probeAt=Date.now();ws.ping(String(ws.probeAt));
  ws.on('error',()=>{});
  snapshot(ws);
  ws.on('message',raw=>{
    let data;try{data=JSON.parse(raw);}catch{return;}
    if(!data||typeof data!=='object')return;
    if(data.type==='spectateHello'){snapshot(ws);return;}
    if(data.type==='netPing'){if(Number.isFinite(data.sent))send(ws,{type:'netPong',sent:data.sent,serverRewind:Math.min(MAX_REWIND,Math.round(ws.rtt/2))});return;}
    if(data.type==='playerJoin'){
      if(players.has(ws.playerId))return send(ws,{type:'joinRejected',message:'你已在戰場中'});
      const point=spawn();if(!point)return send(ws,{type:'joinRejected',message:'戰場已滿，請稍後再試'});
      const name=typeof data.displayName==='string'?data.displayName.slice(0,32):'';
      const displayName=name.trim()?name:'訪客'+Math.floor(1000+Math.random()*9000),stats=R.statsFor(displayName,ws.progress);
      const p={...point,id:randomUUID(),name:displayName,color:R.colors.includes(data.color)?data.color:R.colors[0],directionX:1,directionY:0,hp:stats.maxHp,stats,progress:ws.progress,streak:0,botsDefeated:0,bossesDefeated:0,lastHitAt:Date.now(),lastUpdate:Date.now(),moveCredit:stats.move*8,lastMoveSeq:0,lastShoot:0,lastShotId:0,lastUpgradeId:0,lastBranchId:0,ws};
      ws.playerId=p.id;players.set(p.id,p);
      send(ws,{type:'joinAck',id:p.id,player:publicPlayer(p),shotProfile:p.stats,progress:progression(p)});snapshot(ws);
      broadcast({type:'playerJoined',player:publicPlayer(p)},ws);return;
    }
    const p=players.get(ws.playerId);
    if(!p||p.ws!==ws)return;
    if(data.type==='playerLeave'){leave(ws);snapshot(ws);return;}
    if(data.type==='upgrade'){upgrade(p,data);return;}
    if(data.type==='chooseBranch'){chooseBranch(p,data);return;}
    // Trust only the player belonging to this WebSocket. Clients cannot report damage or delete players.
    if(data.type==='playerUpdate'){
      if(!Number.isFinite(data.x)||!Number.isFinite(data.y))return;
      const now=Date.now(),elapsed=now-p.lastUpdate;
      const seq=Number.isSafeInteger(data.seq)&&data.seq>0?data.seq:null;
      if(seq!==null&&seq<=p.lastMoveSeq)return;
      if(seq!==null)p.lastMoveSeq=seq;
      p.lastUpdate=now;
      const dx=data.x-p.x,dy=data.y-p.y,dist=Math.hypot(dx,dy);
      // A bounded movement budget tolerates short packet bursts without allowing
      // a new speed bonus on every packet. Collision remains authoritative.
      p.moveCredit=Math.min(p.stats.move*8,p.moveCredit+p.stats.move*elapsed/FRAME);
      const allowed=p.moveCredit,factor=dist>allowed?allowed/dist:1;
      const ox=p.x,oy=p.y;R.movePlayer(p,dx*factor,dy*factor);
      p.moveCredit=Math.max(0,p.moveCredit-Math.hypot(p.x-ox,p.y-oy));
      const d=R.direction(data.directionX,data.directionY);
      if(d){p.directionX=d.x;p.directionY=d.y;}
      broadcast({type:'playerUpdate',player:publicPlayer(p)},ws);
      send(ws,{type:'positionAck',x:p.x,y:p.y,seq:data.seq});return;
    }
    if(data.type==='shoot')shoot(p,data.directionX,data.directionY,data.shotId);
  });
  ws.on('close',()=>leave(ws));
});
const interval=1000/60;
let nextSnapshot=0;
setInterval(()=>{
  const now=Date.now();
  updateBots(now);
  for(const [id,p] of projectiles){
    if(!p.endedAt){
      if(!R.stepProjectile(p)||now-p.createdAt>15000)p.endedAt=now;
      else{
        p.history.push({at:now,x:p.x,y:p.y});
        while(p.history.length>2&&p.history[1].at<now-MAX_REWIND-40)p.history.shift();
      }
    }
    const targets=p.source==='bot'?players.values():[...players.values(),...bots.values()];
    for(const victim of targets){
      if(victim.id===p.playerId)continue;
      // Match a human's most recently received, validated position to the
      // corresponding earlier bullet point rather than their stale position
      // against a bullet at the present instant. Never trust client hit claims.
      const rewind=victim.kind==='bot'?0:Math.min(MAX_REWIND,victim.ws.rtt/2+Math.min(35,Math.max(0,now-victim.lastUpdate)));
      const at=now-rewind;
      if(p.endedAt&&at>=p.endedAt)continue;
      const point=victim.kind==='bot'?p:R.historicalPoint(p.history,at);
      if(point&&Math.hypot(point.x-victim.x,point.y-victim.y)<(victim.radius||R.PLAYER_RADIUS)+p.radius){hit(victim,p);break;}
    }
    if(p.endedAt&&now-p.endedAt>MAX_REWIND)destroyProjectile(id);
  }
  if(now>=nextSnapshot){nextSnapshot=now+50;broadcast(projectileSnapshot());if((BOT_COUNT||BOSS_ENABLED)&&players.size)broadcast(botSnapshot());}
},interval);
setInterval(()=>{
  const now=Date.now();for(const p of players.values()){
    if(p.hp<p.stats.maxHp&&now-p.lastHitAt>=3000){p.hp++;broadcast({type:'hpUpdate',playerId:p.id,hp:p.hp});}
  }
},500);
setInterval(()=>{for(const ws of wss.clients){if(Date.now()-ws.lastPong>30000){ws.terminate();continue;}if(ws.readyState===WebSocket.OPEN){ws.probeAt=Date.now();ws.ping(String(ws.probeAt));}}},2000);
const PORT=process.env.PORT||5000;
server.listen(PORT,'0.0.0.0',()=>console.log('Shot server listening on port '+PORT));
