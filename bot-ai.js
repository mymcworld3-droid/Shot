'use strict';
const R=require('./rules');
const {randomUUID}=require('crypto');

// Default four slots each use a different decision policy. Stats remain close
// to the original patrol pacing and every attack has a visible telegraph.
const CONFIG=Object.freeze({count:4,key:'hunter',name:'追擊巡防機',color:'#ffac55',hp:5,radius:14,speed:1.4,range:390,preferredDistance:175,damage:2,bulletSpeed:4.5,fireInterval:2600,windup:750,respawn:6500,spread:1,spreadDegrees:35,spawnDistance:330});
const PROFILES=Object.freeze([
  CONFIG,
  Object.freeze({...CONFIG,key:'skirmisher',name:'游擊巡防機',color:'#65d8bf',hp:5,speed:1.55,range:400,preferredDistance:225,fireInterval:2900,windup:850,spawnDistance:320}),
  Object.freeze({...CONFIG,key:'sniper',name:'遠程巡防機',color:'#e8d47b',hp:5,speed:1.15,range:540,preferredDistance:385,damage:3,bulletSpeed:5,fireInterval:3900,windup:1300,spawnDistance:420}),
  Object.freeze({...CONFIG,key:'flanker',name:'包抄巡防機',color:'#b99bff',speed:1.35,range:410,preferredDistance:215,damage:1,fireInterval:3200,windup:1000,spread:2,spreadDegrees:22,spawnDistance:350})
]);
const BOSS=Object.freeze({hp:64,radius:32,speed:1.1,range:470,preferredDistance:230,damage:3,bulletSpeed:4.7,fireInterval:3200,windup:1100,respawn:30000,spread:3,spawnDistance:330});
const profile=b=>b.boss?BOSS:PROFILES.find(c=>c.key===b.archetype)||CONFIG;
const isEnraged=b=>Boolean(b.boss&&b.hp<=b.maxHp/2);
const CELL=40,COLS=Math.ceil(R.MAP_WIDTH/CELL),ROWS=Math.ceil(R.MAP_HEIGHT/CELL);
const nodes=[];
const at=(c,r)=>r*COLS+c;
for(let r=0;r<ROWS;r++)for(let c=0;c<COLS;c++)nodes[at(c,r)]={x:c*CELL+CELL/2,y:r*CELL+CELL/2,c,r};
function clear(a,b,forPlayer=false,radius=R.PLAYER_RADIUS){
  const dist=Math.hypot(b.x-a.x,b.y-a.y),n=Math.max(1,Math.ceil(dist/8));
  for(let i=1;i<=n;i++){
    const t=i/n,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
    if(forPlayer?R.playerBlocked(x,y,radius):R.walls.some(w=>x>=w.x-3&&x<=w.x+w.w+3&&y>=w.y-3&&y<=w.y+w.h+3))return false;
  }
  return true;
}
// Cache passability and legal neighbors once per radius, rather than
// recomputing wall intersection for every node whenever an AI replans.
const graphs=new Map();
function graph(radius){
  if(graphs.has(radius))return graphs.get(radius);
  const clearance=radius+2; // prevent precision stalls at exactly tangential wall edges
  const open=nodes.map(n=>!R.playerBlocked(n.x,n.y,clearance)),neighbors=nodes.map(()=>[]);
  for(let i=0;i<nodes.length;i++){
    if(!open[i])continue;
    const n=nodes[i];
    for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const c=n.c+dc,r=n.r+dr;
      if(c<0||r<0||c>=COLS||r>=ROWS)continue;
      const id=at(c,r);
      if(open[id]&&clear(n,nodes[id],true,clearance))neighbors[i].push(id);
    }
  }
  const g={open,neighbors};graphs.set(radius,g);return g;
}
function nearest(point,radius,g,goal=false){
  let best=-1,min=Infinity;
  const canReach=n=>goal?clear(n,point):clear(point,n,true,radius);
  const c=R.clamp(Math.floor(point.x/CELL),0,COLS-1),r=R.clamp(Math.floor(point.y/CELL),0,ROWS-1);
  const inspect=i=>{
    if(!g.open[i])return;
    const n=nodes[i],d=(n.x-point.x)**2+(n.y-point.y)**2;
    if(d<min&&canReach(n)){best=i;min=d;}
  };
  // Usually the nearest valid cell is in this small neighborhood.
  for(let y=Math.max(0,r-2);y<=Math.min(ROWS-1,r+2);y++)for(let x=Math.max(0,c-2);x<=Math.min(COLS-1,c+2);x++)inspect(at(x,y));
  if(best>=0&&min<=CELL*CELL*4)return best;
  for(let i=0;i<nodes.length;i++)inspect(i);
  return best;
}
function plan(from,to,radius=R.PLAYER_RADIUS){
  if(clear(from,to,true,radius+2))return [{x:to.x,y:to.y}];
  const g=graph(radius),start=nearest(from,radius,g),goal=nearest(to,radius,g,true);
  if(start<0||goal<0)return [];
  const parent=new Int32Array(nodes.length).fill(-1);parent[start]=start;
  const queue=[start];
  for(let i=0;i<queue.length&&parent[goal]===-1;i++){
    const idx=queue[i];
    for(const id of g.neighbors[idx])if(parent[id]===-1){parent[id]=idx;queue.push(id);}
  }
  if(parent[goal]<0)return [];
  const path=[];for(let cur=goal;cur!==start;cur=parent[cur])path.push(nodes[cur]);path.push(nodes[start]);path.reverse();
  const result=path.map(n=>({x:n.x,y:n.y}));
  if(clear(result[result.length-1],to,true,radius))result.push({x:to.x,y:to.y});
  return result;
}
// Distribute spawn candidates across the whole enlarged arena. Prefer a safe
// point near an active player, with plenty of room to approach the fight.
const spawnPoints=[];
for(let y=100;y<R.MAP_HEIGHT-70;y+=120)for(let x=100;x<R.MAP_WIDTH-70;x+=120)spawnPoints.push({x,y});
function spawnBot(slot,players,bots,now=Date.now(),boss=false){
  if(!players.size)return null;
  const c=boss?BOSS:PROFILES[slot%PROFILES.length],radius=Math.max(R.PLAYER_RADIUS,c.radius);
  const humans=[...players.values()],all=[...humans,...bots.values()];
  const free=spawnPoints.filter(p=>!R.playerBlocked(p.x,p.y,radius)&&all.every(e=>Math.hypot(p.x-e.x,p.y-e.y)>(boss?220:120)));
  const candidates=free.length?free:spawnPoints.filter(p=>!R.playerBlocked(p.x,p.y,radius)&&all.every(e=>Math.hypot(p.x-e.x,p.y-e.y)>(boss?150:65)));
  if(!candidates.length)return null;
  const ranked=candidates.map(p=>{
    let nearest=null,d=Infinity;
    for(const h of humans){const dist=Math.hypot(p.x-h.x,p.y-h.y);if(dist<d){nearest=h;d=dist;}}
    // Favor a nearby open firing lane over an equally close point behind
    // a long wall, while still allowing flanking units to use cover.
    const hidden=d<c.spawnDistance+150&&!clear(p,nearest);
    return {p,score:Math.abs(d-c.spawnDistance)+(hidden?(c.key==='flanker'?20:80):0)};
  }).sort((a,b)=>a.score-b.score);
  const p=ranked[(boss?0:slot)%Math.min(ranked.length,3)].p;
  return {...p,id:(boss?'boss-':'bot-')+randomUUID(),slot,archetype:boss?'boss':c.key,name:boss?'裂核蛛王':c.name+(slot>=PROFILES.length?' '+(slot+1):''),kind:'bot',boss,color:boss?'#ed6cff':c.color,directionX:1,directionY:0,hp:c.hp,maxHp:c.hp,radius:c.radius,streak:0,lastShoot:now,nextFire:now+(boss?2800:1800+slot*245),chargeUntil:0,targetId:null,path:[],nextPlan:0,spawnAt:now,behavior:'approach',moveMode:null,flankSince:now,flankTarget:null};
}
function radialAngle(bot,target){return Math.atan2(bot.y-target.y,bot.x-target.x);}
function facingAngle(target){return Math.atan2(Number.isFinite(target.directionY)?target.directionY:0,Number.isFinite(target.directionX)?target.directionX:1);}
function orbitSide(bot,now){return ((Math.floor((now-bot.spawnAt)/3500)+(Number(bot.slot)||0))%2)?1:-1;}
function tacticalPoint(bot,target,distance,angles,radius,requireSight=true){
  // Prefer a legal, visible destination that can be reached directly. Otherwise
  // pathfind to the first legal alternative; no teleporting or wall crossing.
  let fallback=null;
  for(const angle of angles){
    const p={x:target.x+Math.cos(angle)*distance,y:target.y+Math.sin(angle)*distance};
    if(R.playerBlocked(p.x,p.y,radius+2)||(requireSight&&!clear(p,target)))continue;
    if(clear(bot,p,true,radius))return p;
    fallback??=p;
  }
  return fallback;
}
function intent(bot,target,c,visible,dist,now){
  const type=bot.archetype;
  if(bot.boss||type==='hunter'||!type)return {mode:visible&&dist<=c.preferredDistance?'hold':'approach',attack:visible};
  if(type==='skirmisher'){
    return {mode:!visible||dist>c.preferredDistance+55?'approach':dist<c.preferredDistance-50?'retreat':'orbit',attack:visible};
  }
  if(type==='sniper'){
    const close=dist<c.preferredDistance-90;
    return {mode:!visible||dist>c.range-35?'vantage':close?'retreat':'hold',attack:visible&&(!close||dist>=230||(bot.moveMode==='retreat'&&!bot.path.length&&now>=bot.nextPlan))};
  }
  // Flankers seek the side/back of the target's current turret direction.
  // A timeout permits a frontal shot if a moving player denies the flank.
  if(bot.flankTarget!==target.id){bot.flankTarget=target.id;bot.flankSince=now;const side=Math.sin(radialAngle(bot,target)-facingAngle(target));bot.flankSide=Math.abs(side)>.2?Math.sign(side):orbitSide(bot,now);}
  const facing=Math.cos(radialAngle(bot,target)-facingAngle(target));
  const flankReady=facing<=.25,attack=visible&&(flankReady||dist<100||now-bot.flankSince>=5000);
  return {mode:visible&&flankReady&&dist<=c.preferredDistance+40?'hold':'flank',attack};
}
function goalFor(bot,target,c,mode,now){
  const radius=Math.max(R.PLAYER_RADIUS,c.radius),a=radialAngle(bot,target),side=mode==='flank'?(bot.flankSide||1):orbitSide(bot,now);
  if(mode==='hold')return null;
  if(mode==='approach')return {x:target.x,y:target.y};
  if(mode==='orbit'){
    return tacticalPoint(bot,target,c.preferredDistance,[a+side*.55,a+side*.9,a-side*.55],radius)||
      tacticalPoint(bot,target,c.preferredDistance,[a+side*.55,a-side*.55],radius,false);
  }
  if(mode==='retreat'){
    return tacticalPoint(bot,target,c.preferredDistance,[a,a+side*.4,a-side*.4,a+side*.85,a-side*.85],radius,false);
  }
  if(mode==='vantage'){
    return tacticalPoint(bot,target,c.preferredDistance,[a,a+side*.55,a-side*.55,a+side*1.1,a-side*1.1,a+Math.PI],radius)||{x:target.x,y:target.y};
  }
  const flank=facingAngle(target)+side*(Math.PI/2+.3),other=facingAngle(target)-side*(Math.PI/2+.3);
  return tacticalPoint(bot,target,c.preferredDistance,[flank,flank+side*.35,flank-side*.35,other],radius)||{x:target.x,y:target.y};
}
function updateBot(bot,players,now,fire){
  const c=profile(bot),rage=isEnraged(bot);
  let target=null,best=Infinity;
  // A charging bot commits to its current target until sight is lost or it fires.
  if(bot.chargeUntil&&players.has(bot.targetId)){target=players.get(bot.targetId);best=Math.hypot(target.x-bot.x,target.y-bot.y);}
  else for(const p of players.values()){
    const d=Math.hypot(p.x-bot.x,p.y-bot.y);
    if(d<best){best=d;target=p;}
  }
  if(!target){bot.chargeUntil=0;bot.behavior='idle';return;}
  const visible=best<=c.range&&clear(bot,target);
  if(visible){const d=R.direction(target.x-bot.x,target.y-bot.y);if(d){bot.directionX=d.x;bot.directionY=d.y;}}
  if(bot.chargeUntil){
    if(!visible||target.id!==bot.targetId){bot.chargeUntil=0;bot.nextFire=now+400;}
    else if(now>=bot.chargeUntil){const d=R.direction(target.x-bot.x,target.y-bot.y);if(d)fire(bot,d.x,d.y);bot.chargeUntil=0;bot.nextFire=now+c.fireInterval*(rage?.76:1);}
    else {bot.behavior='charging';return;}
  }
  const decision=intent(bot,target,c,visible,best,now);
  if(decision.attack&&now>=bot.nextFire){
    bot.chargeUntil=now+c.windup;bot.targetId=target.id;bot.behavior='charging';return;
  }
  bot.behavior=decision.mode;
  if(bot.moveMode!==decision.mode){bot.moveMode=decision.mode;bot.path=[];}
  if(decision.mode==='hold')return;
  // Replan at most once per 450ms per bot even when there is no route.
  if(now>=bot.nextPlan){
    const goal=goalFor(bot,target,c,decision.mode,now);bot.nextPlan=now+450;
    bot.path=goal?plan(bot,goal,Math.max(R.PLAYER_RADIUS,c.radius)):[];
  }
  while(bot.path.length&&Math.hypot(bot.path[0].x-bot.x,bot.path[0].y-bot.y)<7)bot.path.shift();
  const point=bot.path[0];
  if(point){
    const dist=Math.hypot(point.x-bot.x,point.y-bot.y),d=R.direction(point.x-bot.x,point.y-bot.y);
    if(d){
      if(!visible){bot.directionX=d.x;bot.directionY=d.y;}
      const speed=Math.min(c.speed*(rage?1.2:1),dist);
      R.movePlayer(bot,d.x*speed,d.y*speed);
    }
  }
}
function publicBot(b,now=Date.now()){return {id:b.id,displayName:b.name,kind:'bot',boss:!!b.boss,archetype:b.archetype,behavior:b.behavior,bountyXP:b.bountyXP||0,enraged:isEnraged(b),x:b.x,y:b.y,directionX:b.directionX,directionY:b.directionY,hp:b.hp,maxHp:b.maxHp,color:b.color,charging:b.chargeUntil>now,chargeProgress:b.chargeUntil>now?1-(b.chargeUntil-now)/profile(b).windup:0};}
module.exports={CONFIG,PROFILES,BOSS,profile,isEnraged,clear,plan,spawnBot,updateBot,publicBot};
