'use strict';
const R=require('./rules');
const AI=require('./bot-ai');

// Distances in world units; the hard limit is never relaxed even if crowded.
const POLICY=Object.freeze({preferredPlayer:600,minPlayer:320,preferredBot:300,minBot:160,minBoss:220,bulletClearance:100,margin:75,step:65});
const clearance=R.PLAYER_RADIUS+10;
const open=p=>!R.playerBlocked(p.x,p.y,clearance);
const grid=[];
for(let y=POLICY.margin;y<=R.MAP_HEIGHT-POLICY.margin;y+=POLICY.step)
  for(let x=POLICY.margin;x<=R.MAP_WIDTH-POLICY.margin;x+=POLICY.step)
    if(open({x,y}))grid.push({x,y});
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function nearest(point,entities){
  let target=null,d=Infinity;
  for(const e of entities){const next=distance(point,e);if(next<d){target=e;d=next;}}
  return {target,d};
}
function chooseSpawn(humans,bots,projectiles=[],random=Math.random){
  // Cover the outer ring too. Random samples keep respawns unpredictable
  // and allow safe spaces between the cached grid points to be considered.
  const candidates=grid.slice();
  for(let i=0;i<160;i++){
    const p={x:POLICY.margin+random()*(R.MAP_WIDTH-2*POLICY.margin),y:POLICY.margin+random()*(R.MAP_HEIGHT-2*POLICY.margin)};
    if(open(p))candidates.push(p);
  }
  const activeShots=projectiles.filter(p=>!p.endedAt),ranked=[];
  for(const p of candidates){
    const human=nearest(p,humans);
    if(human.d<POLICY.minPlayer)continue;
    const bot=nearest(p,bots);
    if(bot.d<POLICY.minBot||bots.some(b=>b.boss&&distance(p,b)<POLICY.minBoss))continue;
    if(activeShots.some(s=>distance(p,s)<POLICY.bulletClearance))continue;
    const tier=(human.d>=POLICY.preferredPlayer?2:0)+(bot.d>=POLICY.preferredBot?1:0);
    // Favor generous spacing without always sending players to opposite corners.
    const score=Math.min(900,human.d)+.65*Math.min(500,bot.d)
      -(Number.isFinite(human.d)?Math.max(0,human.d-1100)*.16:0);
    ranked.push({p,human,bot,tier,score});
  }
  if(!ranked.length)return null;
  ranked.sort((a,b)=>b.tier-a.tier||b.score-a.score);
  const best=ranked[0],shortlist=ranked.filter(v=>v.tier===best.tier&&v.score>=best.score-70);
  // Walls between the spawn and nearby enemies reduce immediate exposure.
  // Only evaluate a small randomized shortlist, not every map cell.
  const considered=[];
  while(shortlist.length&&considered.length<24){
    const i=Math.min(shortlist.length-1,Math.floor(random()*shortlist.length));
    const [v]=shortlist.splice(i,1);
    const cover=[v.human,v.bot].some(e=>e.target&&e.d<850&&!AI.clear(v.p,e.target));
    considered.push({...v,score:v.score+(cover?45:0)});
  }
  considered.sort((a,b)=>b.score-a.score);
  const viable=considered.filter(v=>v.score>=considered[0].score-35);
  return {...viable[Math.min(viable.length-1,Math.floor(random()*viable.length))].p};
}
module.exports={POLICY,chooseSpawn};
