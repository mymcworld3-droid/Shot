'use strict';
const R=require('./rules');
const {randomUUID}=require('crypto');

// Small autonomous training units. All decisions are server-side and bounded.
const CONFIG=Object.freeze({count:4,hp:6,radius:14,speed:1.4,range:390,preferredDistance:175,damage:2,bulletSpeed:4.5,fireInterval:2600,windup:750,respawn:6500});
const BOSS=Object.freeze({hp:64,radius:32,speed:1.1,range:470,preferredDistance:230,damage:3,bulletSpeed:4.7,fireInterval:3200,windup:1100,respawn:30000,spread:3});
const profile=b=>b.boss?BOSS:CONFIG;
const isEnraged=b=>Boolean(b.boss&&b.hp<=b.maxHp/2);
const CELL=40, COLS=R.MAP_WIDTH/CELL,ROWS=R.MAP_HEIGHT/CELL;
const nodes=[];
const at=(c,r)=>r*COLS+c;
for(let r=0;r<ROWS;r++)for(let c=0;c<COLS;c++){
  const x=c*CELL+CELL/2,y=r*CELL+CELL/2;
  nodes[at(c,r)]={x,y,open:!R.playerBlocked(x,y),c,r};
}
function clear(a,b,forPlayer=false,radius=R.PLAYER_RADIUS){
  const dist=Math.hypot(b.x-a.x,b.y-a.y),n=Math.max(1,Math.ceil(dist/8));
  for(let i=1;i<=n;i++){
    const t=i/n,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
    if(forPlayer?R.playerBlocked(x,y,radius):R.walls.some(w=>x>=w.x-3&&x<=w.x+w.w+3&&y>=w.y-3&&y<=w.y+w.h+3))return false;
  }
  return true;
}
function nearest(point,radius=R.PLAYER_RADIUS,goal=false){
  let best=-1,min=Infinity;
  for(let i=0;i<nodes.length;i++){
    const n=nodes[i];if(!n.open||R.playerBlocked(n.x,n.y,radius))continue;
    const d=(n.x-point.x)**2+(n.y-point.y)**2;
    if(d<min&&(goal?clear(n,point):clear(point,n,true,radius))){best=i;min=d;}
  }
  return best;
}
function plan(from,to,radius=R.PLAYER_RADIUS){
  if(clear(from,to,true,radius))return [{x:to.x,y:to.y}];
  const start=nearest(from,radius),goal=nearest(to,radius,true);
  if(start<0||goal<0)return [];
  const parent=new Int32Array(nodes.length).fill(-1);parent[start]=start;
  const queue=[start];
  for(let i=0;i<queue.length&&parent[goal]===-1;i++){
    const idx=queue[i],n=nodes[idx];
    for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const c=n.c+dc,r=n.r+dr;
      if(c<0||r<0||c>=COLS||r>=ROWS)continue;
      const id=at(c,r),p=nodes[id];
      if(parent[id]!==-1||!p.open||R.playerBlocked(p.x,p.y,radius)||!clear(n,p,true,radius))continue;
      parent[id]=idx;queue.push(id);
    }
  }
  if(parent[goal]<0)return [];
  const path=[];for(let cur=goal;cur!==start;cur=parent[cur])path.push(nodes[cur]);path.push(nodes[start]);path.reverse();
  return path.map(n=>({x:n.x,y:n.y}));
}
const spawnPoints=[
  {x:100,y:100},{x:600,y:110},{x:1100,y:100},
  {x:100,y:600},{x:1100,y:600},{x:100,y:1100},{x:600,y:1090},{x:1100,y:1100},
  {x:400,y:320},{x:800,y:320},{x:400,y:880},{x:800,y:880}
];
function spawnBot(slot,players,bots,now=Date.now(),boss=false){
  const c=boss?BOSS:CONFIG,radius=Math.max(R.PLAYER_RADIUS,c.radius);
  const all=[...players.values(),...bots.values()];
  const free=spawnPoints.filter(p=>!R.playerBlocked(p.x,p.y,radius)&&all.every(e=>Math.hypot(p.x-e.x,p.y-e.y)>(boss?220:120)));
  const candidates=free.length?free:spawnPoints.filter(p=>!R.playerBlocked(p.x,p.y,radius)&&all.every(e=>Math.hypot(p.x-e.x,p.y-e.y)>(boss?150:65)));
  if(!candidates.length)return null;
  // Prefer a safe but reasonably close point so solo players meet enemies quickly.
  const distance=p=>Math.min(...[...players.values()].map(e=>Math.hypot(p.x-e.x,p.y-e.y)));
  candidates.sort((a,b)=>Math.abs(distance(a)-330)-Math.abs(distance(b)-330));
  const p=candidates[(boss?0:slot)%Math.min(candidates.length,3)];
  return {...p,id:(boss?'boss-':'bot-')+randomUUID(),slot,name:boss?'裂核蛛王':'巡防機 '+(slot+1),kind:'bot',boss,color:boss?'#ed6cff':'#ffac55',directionX:1,directionY:0,hp:c.hp,maxHp:c.hp,radius:c.radius,streak:0,lastShoot:now,nextFire:now+(boss?2800:1800+slot*320),chargeUntil:0,targetId:null,path:[],nextPlan:0,spawnAt:now};
}
function updateBot(bot,players,now,fire){
  const c=profile(bot),rage=isEnraged(bot);
  let target=null,best=Infinity;
  for(const p of players.values()){
    const d=Math.hypot(p.x-bot.x,p.y-bot.y);
    if(d<best){best=d;target=p;}
  }
  if(!target){bot.chargeUntil=0;return;}
  const visible=best<=c.range&&clear(bot,target);
  if(bot.chargeUntil){
    // A visible telegraph precedes each attack; cancel if the target switches or hides.
    if(!visible||target.id!==bot.targetId){bot.chargeUntil=0;bot.nextFire=now+400;}
    else if(now>=bot.chargeUntil){
      const d=R.direction(target.x-bot.x,target.y-bot.y);
      if(d){bot.directionX=d.x;bot.directionY=d.y;fire(bot,d.x,d.y);}
      bot.chargeUntil=0;bot.nextFire=now+c.fireInterval*(rage?.76:1);
    }
  }
  if(visible){
    const d=R.direction(target.x-bot.x,target.y-bot.y);
    if(d){bot.directionX=d.x;bot.directionY=d.y;}
    if(!bot.chargeUntil&&now>=bot.nextFire){bot.chargeUntil=now+c.windup;bot.targetId=target.id;}
    // Stop while charging to keep the enemy predictable. Otherwise close distance.
    if(bot.chargeUntil||best<=c.preferredDistance)return;
  }
  if(now>=bot.nextPlan||!bot.path.length){
    // Replan at most every 450ms even when a route cannot be found.
    if(now>=bot.nextPlan){bot.path=plan(bot,target,Math.max(R.PLAYER_RADIUS,c.radius));bot.nextPlan=now+450;}
  }
  const point=bot.path[0];
  if(point){
    const dist=Math.hypot(point.x-bot.x,point.y-bot.y);
    if(dist<7){bot.path.shift();return;}
    const d=R.direction(point.x-bot.x,point.y-bot.y);
    if(d){
      if(!visible){bot.directionX=d.x;bot.directionY=d.y;}
      R.movePlayer(bot,d.x*Math.min(c.speed*(rage?1.2:1),dist),d.y*Math.min(c.speed*(rage?1.2:1),dist));
    }
  }
}
function publicBot(b,now=Date.now()){return {id:b.id,displayName:b.name,kind:'bot',boss:!!b.boss,enraged:isEnraged(b),x:b.x,y:b.y,directionX:b.directionX,directionY:b.directionY,hp:b.hp,maxHp:b.maxHp,color:b.color,charging:b.chargeUntil>now,chargeProgress:b.chargeUntil>now?1-(b.chargeUntil-now)/profile(b).windup:0};}
module.exports={CONFIG,BOSS,profile,isEnraged,clear,plan,spawnBot,updateBot,publicBot};
