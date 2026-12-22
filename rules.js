/* Shared arena geometry and deterministic ricochet rules. */
(function (root, factory) {
  const rules = factory();
  if (typeof module === 'object' && module.exports) module.exports = rules;
  else root.ShotRules = rules;
})(typeof window === 'undefined' ? globalThis : window, function () {
  const MAP_WIDTH = 1800, MAP_HEIGHT = 1800, PLAYER_RADIUS = 20;
  // Keep the original arena at the center and add an outer ring of cover.
  const CORE_OFFSET=300;
  const walls = [
    ...[{x:150,y:150,w:200,h:50},{x:850,y:150,w:200,h:50},{x:150,y:1000,w:200,h:50},{x:850,y:1000,w:200,h:50},{x:550,y:400,w:100,h:400},{x:250,y:500,w:50,h:200},{x:900,y:500,w:50,h:200}].map(w=>({...w,x:w.x+CORE_OFFSET,y:w.y+CORE_OFFSET})),
    {x:220,y:220,w:210,h:60},{x:790,y:250,w:220,h:60},{x:1400,y:170,w:60,h:220},
    {x:200,y:660,w:60,h:240},{x:1540,y:630,w:60,h:220},
    {x:180,y:1210,w:220,h:60},{x:790,y:1510,w:220,h:60},{x:1410,y:1360,w:220,h:60}
  ];
  // Movement and projectile speeds are world units per 60 Hz frame.
  const PACE = Object.freeze({move:3.2,bullet:7,spreadBullet:4.2,fireCooldown:450});
  const UPGRADE_CAP=5;
  const UPGRADES=Object.freeze([
    {key:'health',name:'裝甲耐久',description:'生命上限 +2',step:2},
    {key:'attack',name:'火力輸出',description:'每發傷害 +1',step:1},
    {key:'move',name:'機械腿推進',description:'移動速度 +5%',step:.05},
    {key:'bullet',name:'彈道加速',description:'彈速 +8%',step:.08},
    {key:'reload',name:'快速裝填',description:'射擊間隔 -5%',step:.05}
  ]);
  const BRANCH_LEVEL=5;
  const BRANCHES=Object.freeze([
    Object.freeze({key:'bulwark',name:'重裝堡壘',short:'重裝',accent:'#76c9ed',bonus:'生命上限 +6',tradeoff:'彈速 −10%',hp:6,move:1,damage:0,speed:.90,cooldown:1}),
    Object.freeze({key:'assault',name:'重砲突擊',short:'重砲',accent:'#ffa477',bonus:'每發傷害 +3',tradeoff:'射擊間隔 +10%',hp:0,move:1,damage:3,speed:1,cooldown:1.10}),
    Object.freeze({key:'scout',name:'疾風獵手',short:'疾風',accent:'#74e7b9',bonus:'移速 +15%・彈速 +12%',tradeoff:'生命上限 −2',hp:-2,move:1.15,damage:0,speed:1.12,cooldown:1})
  ]);
  const branchFor=key=>BRANCHES.find(b=>b.key===key)||null;
  const XP_REWARDS=Object.freeze({bot:50,player:80,boss:250});
  function newProgress(){return {level:1,xp:0,points:0,branch:null,upgradeOrder:[],upgrades:Object.fromEntries(UPGRADES.map(u=>[u.key,0]))};}
  const xpNeeded=level=>100+50*(level-1);
  const xpAtLevel=level=>25*(level-1)*(level+2);
  const totalXP=progress=>xpAtLevel(progress.level)+progress.xp;
  const activeBranchKey=progress=>progress?.level>=BRANCH_LEVEL?progress.branch:null;
  function awardXP(progress,amount){
    progress.xp+=amount;let gained=0;
    while(progress.xp>=xpNeeded(progress.level)){
      progress.xp-=xpNeeded(progress.level);progress.level++;progress.points++;gained++;
    }
    return gained;
  }
  function spendPoint(progress,key){
    if(!UPGRADES.some(u=>u.key===key)||progress.points<1||progress.upgrades[key]>=UPGRADE_CAP)return false;
    progress.upgrades[key]++;progress.points--;progress.upgradeOrder.push(key);return true;
  }
  function loseXPOnDeath(progress){
    const beforeXP=totalXP(progress),oldLevel=progress.level,xpLost=Math.floor(beforeXP/2),remaining=beforeXP-xpLost;
    const wasActive=activeBranchKey(progress);
    while(progress.level>1&&xpAtLevel(progress.level)>remaining)progress.level--;
    progress.xp=remaining-xpAtLevel(progress.level);
    // One point per surviving level; take unspent points first, then revoke
    // the most recently purchased ranks until the remaining budget balances.
    const budget=progress.level-1,revokedUpgrades=[];
    let spent=UPGRADES.reduce((n,u)=>n+progress.upgrades[u.key],0);
    while(spent>budget){
      const key=progress.upgradeOrder.pop()||UPGRADES.findLast(u=>progress.upgrades[u.key]>0)?.key;
      if(!key||!progress.upgrades[key])continue;
      progress.upgrades[key]--;spent--;revokedUpgrades.push(key);
    }
    progress.points=budget-spent;
    return {beforeXP,xpLost,remainingXP:remaining,oldLevel,levelsLost:oldLevel-progress.level,revokedUpgrades,branchDormant:!!wasActive&&!activeBranchKey(progress)};
  }
  function chooseBranch(progress,key){
    if(progress.level<BRANCH_LEVEL||progress.branch||!branchFor(key))return false;
    progress.branch=key;return true;
  }
  function statsFor(name,progress){
    const a=abilities(name),u=progress?.upgrades||{};
    const rank=k=>clamp(Number(u[k])||0,0,UPGRADE_CAP);
    const b=branchFor(activeBranchKey(progress));
    return {...a,maxHp:10+2*rank('health')+(b?.hp||0),damage:a.damage+rank('attack')+(b?.damage||0),move:PACE.move*(1+.05*rank('move'))*(b?.move||1),speed:a.speed*(1+.08*rank('bullet'))*(b?.speed||1),fireCooldown:Math.round(PACE.fireCooldown*(1-.05*rank('reload'))*(b?.cooldown||1))};
  }
  const colors = ['#3498db','#e74c3c','#2ecc71','#f1c40f','#9b59b6'];
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  function direction(dx,dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    const length = Math.hypot(dx,dy);
    return length > 0.0001 ? {x:dx/length,y:dy/length} : null;
  }
  function playerBlocked(x,y,radius=PLAYER_RADIUS) {
    return x < radius || y < radius || x > MAP_WIDTH-radius || y > MAP_HEIGHT-radius ||
      walls.some(w=>x+radius>w.x && x-radius<w.x+w.w && y+radius>w.y && y-radius<w.y+w.h);
  }
  function movePlayer(p,dx,dy) {
    // Substeps keep large deltas (e.g. a slow frame) from tunnelling through a wall.
    const count = Math.max(1,Math.ceil(Math.hypot(dx,dy)/8)),radius=Math.max(PLAYER_RADIUS,p.radius||0);
    for(let i=0;i<count;i++){
      const x=clamp(p.x+dx/count,radius,MAP_WIDTH-radius);
      if(!playerBlocked(x,p.y,radius))p.x=x;
      const y=clamp(p.y+dy/count,radius,MAP_HEIGHT-radius);
      if(!playerBlocked(p.x,y,radius))p.y=y;
    }
    return p;
  }
  function bulletBlocked(x,y) {
    return x<0 || y<0 || x>MAP_WIDTH || y>MAP_HEIGHT || walls.some(w=>x>w.x&&x<w.x+w.w&&y>w.y&&y<w.y+w.h);
  }
  function stepProjectile(p,frames=1) {
    p.bounces ||= 0;
    p.x += p.directionX * p.speed * frames;
    if(bulletBlocked(p.x,p.y)){
      p.directionX *= -1; p.x += p.directionX*p.speed*frames*2; p.bounces++;
    }
    p.y += p.directionY * p.speed * frames;
    if(bulletBlocked(p.x,p.y)){
      p.directionY *= -1; p.y += p.directionY*p.speed*frames*2; p.bounces++;
    }
    return p.bounces<=2;
  }
  function shotDirections(dx,dy,count=1,spreadDegrees=35){
    const d=direction(dx,dy);if(!d)return [];
    const a=Math.atan2(d.y,d.x),spread=spreadDegrees*Math.PI/180;
    return Array.from({length:count},(_,i)=>{const theta=count===1?a:a-spread/2+spread*i/(count-1);return {x:Math.cos(theta),y:Math.sin(theta)};});
  }
  // Interpolate the server's recent trajectory for the victim's estimated time.
  function historicalPoint(history,time){
    if(!history.length||time<history[0].at)return null;
    for(let i=1;i<history.length;i++){
      const b=history[i],a=history[i-1];
      if(time<=b.at){const f=clamp((time-a.at)/Math.max(1,b.at-a.at),0,1);return {x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f};}
    }
    return history.at(-1);
  }
  function hiddenName(name){return String(name||'').replace(/def/gi,'').trim()||'玩家';}
  function spaced(name){return name.startsWith('    ')&&name.endsWith('    ');}
  function ex(name){return /^ex/i.test(name);}
  function abilities(name){return {damage:spaced(name)?18:ex(name)?7:10,radius:spaced(name)?10:5,speed:ex(name)?PACE.spreadBullet:PACE.bullet,spread:ex(name)?4:1,defense:/def/i.test(name)};}
  return {MAP_WIDTH,MAP_HEIGHT,PLAYER_RADIUS,PACE,UPGRADES,UPGRADE_CAP,BRANCH_LEVEL,BRANCHES,branchFor,chooseBranch,activeBranchKey,XP_REWARDS,newProgress,xpNeeded,xpAtLevel,totalXP,awardXP,loseXPOnDeath,spendPoint,statsFor,walls,colors,clamp,direction,playerBlocked,movePlayer,stepProjectile,shotDirections,historicalPoint,hiddenName,abilities};
});
