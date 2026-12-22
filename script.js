'use strict';
const R=window.ShotRules;
const $=id=>document.getElementById(id);
// Self shots stay cyan; hostile rounds retain the firing hull color with a red core.
const OWN_SHOT={body:'#43d7ff',core:'#edfdff',edge:'#c5f8ff',trail:'#58cfff'};
const HOSTILE_CORE='#ff3348';
const HOSTILE_FALLBACK='#ff6249';
class Game {
  constructor(){
    this.canvas=$('gameCanvas');this.ctx=this.canvas.getContext('2d');
    this.mini=$('minimap');this.miniCtx=this.mini.getContext('2d');
    this.menu=$('mainMenu');this.screen=$('gameScreen');this.start=$('startBtn');
    this.player=null;this.playerNetId=null;this.otherPlayers=new Map();this.bots=new Map();this.poses=new Map();this.projectiles=new Map();
    this.progress=null;this.lastDeath=null;this.branchSeq=0;this.branchPending=null;this.branchOpen=false;this.branchButtons=new Map();this.upgradeSeq=0;this.upgradePending=null;this.upgradeRows=new Map();this.toastUntil=0;this.killFeed=[];this.particles=[];this.keys=Object.create(null);this.selectedColor=R.colors[0];
    this.socket=null;this.joining=false;this.retry=1000;this.lastSend=0;this.lastShoot=0;this.seq=0;this.shotSeq=0;this.lastAck=0;this.sentPositions=new Map();this.correction={x:0,y:0};this.appliedCorrection={x:0,y:0};this.netRtt=0;this.lastPing=0;this.projectileFrames=0;
    this.movePointer=null;this.stickOrigin=null;this.move={x:0,y:0,active:false};this.mouse={x:0,y:0,active:false};
    this.size={w:0,h:0,dpr:1};this.camera={x:R.MAP_WIDTH/2,y:R.MAP_HEIGHT/2,scale:1};this.lastFrame=performance.now();
    this.resize();window.addEventListener('resize',()=>this.resize());
    if(window.visualViewport)window.visualViewport.addEventListener('resize',()=>this.resize());
    this.bind();this.connect();requestAnimationFrame(t=>this.loop(t));
  }
  setConnection(connected,text){
    $('connection-status').classList.toggle('connected',connected);
    $('connection-status').querySelector('span').textContent=text;
    this.start.disabled=!connected||this.joining;
  }
  notice(text){
    $('menuNotice').textContent=text||'';$('menuNotice').hidden=!text;
  }
  send(data){if(this.socket?.readyState===WebSocket.OPEN){this.socket.send(JSON.stringify(data));return true;}return false;}
  connect(){
    const protocol=location.protocol==='https:'?'wss:':'ws:';
    const socket=new WebSocket(protocol+'//'+location.host);this.socket=socket;
    this.setConnection(false,'正在連線…');
    socket.onopen=()=>{this.retry=1000;this.setConnection(true,'已連線 · 可加入戰場');this.send({type:'spectateHello'});};
    socket.onmessage=e=>{try{this.handle(JSON.parse(e.data));}catch(error){console.warn('Unable to read game message',error);}};
    socket.onerror=()=>this.setConnection(false,'連線異常');
    socket.onclose=()=>{
      if(this.socket!==socket)return;
      const wasPlaying=!!this.player||this.joining;
      this.joining=false;this.player=null;this.playerNetId=null;this.otherPlayers.clear();this.bots.clear();this.poses.clear();this.projectiles.clear();
      this.showMenu(wasPlaying?'連線中斷，重新連線後即可再次進場。':null);
      this.setConnection(false,'連線中斷 · 自動重連中');
      setTimeout(()=>{if(this.socket===socket)this.connect();},this.retry);
      this.retry=Math.min(this.retry*2,10000);
    };
  }
  upsertPlayer(p){
    if(p.id===this.playerNetId)return;
    const existing=this.otherPlayers.get(p.id);
    if(existing){existing.targetX=p.x;existing.targetY=p.y;existing.directionX=p.directionX;existing.directionY=p.directionY;existing.hp=p.hp;existing.maxHp=p.maxHp;existing.level=p.level;existing.branch=p.branch;existing.streak=p.streak;existing.botsDefeated=p.botsDefeated;}
    else this.otherPlayers.set(p.id,{...p,targetX:p.x,targetY:p.y});
  }
  handle(data){
    switch(data.type){
      case 'netPong':{
        const rtt=performance.now()-data.sent;if(rtt>=0&&rtt<5000)this.netRtt=this.netRtt?this.netRtt*.75+rtt*.25:rtt;this.serverRewind=R.clamp(Number(data.serverRewind)||0,0,180);break;
      }
      case 'joinAck':
        this.shotProfile=data.shotProfile||R.statsFor('');this.progress=data.progress||null;this.lastDeath=null;this.branchSeq=0;this.branchPending=null;this.branchOpen=false;this.setBranchStatus('');this.upgradeSeq=0;this.upgradePending=null;this.shotSeq=0;this.lastAck=0;this.sentPositions.clear();this.correction={x:0,y:0};this.appliedCorrection={x:0,y:0};
        this.joining=false;this.playerNetId=data.id;this.player={...data.player};
        this.otherPlayers.delete(data.id);this.lastSend=0;this.seq=0;this.lastShoot=0;this.killFeed=[];this.particles=[];
        this.resetInput();this.notice(null);this.menu.classList.add('hidden');this.screen.classList.remove('hidden');document.body.classList.add('in-battle');
        this.setUpgradeStatus('');$('hudName').textContent=this.player.displayName;$('hudColor').style.backgroundColor=this.player.color;
        this.updateHud();break;
      case 'progressUpdate':{
        const unlocked=(this.progress?.level||1)<R.BRANCH_LEVEL&&data.progress.level>=R.BRANCH_LEVEL;
        this.applyProgress(data.progress);if(this.player&&Number.isFinite(data.hp))this.player.hp=data.hp;
        const transfer=data.transferredXP?' · 奪取 '+data.transferredXP+' XP':'';
        if(data.xpGained){this.toastUntil=performance.now()+2700;$('levelToast').textContent=data.levelsGained?'升級！ Lv. '+data.progress.level+'　+'+data.levelsGained+' 改裝點'+transfer:'+'+data.xpGained+' XP'+(data.transferredXP?'（奪取 '+data.transferredXP+'）':'');$('levelToast').hidden=false;}
        if(unlocked){this.setBranchStatus('');this.toastUntil=performance.now()+3500;$('levelToast').textContent='Lv. '+data.progress.level+'！'+(data.progress.branch?'專精已恢復':'已解鎖專精')+transfer;$('levelToast').hidden=false;}
        this.updateHud();break;
      }
      case 'deathProgress':{
        if(data.playerId!==this.playerNetId||!this.player)return;
        this.lastDeath=data;this.applyProgress(data.progress);
        this.updateHud();break;
      }
      case 'branchResult':{
        if(!this.player)return;
        if(this.branchPending===data.requestId)this.branchPending=null;
        this.applyProgress(data.progress);this.player.hp=data.hp;
        if(data.accepted){
          const branch=R.branchFor(data.progress.branch);
          this.branchOpen=false;this.setBranchStatus('');
          this.toastUntil=performance.now()+2500;$('levelToast').textContent='專精完成：'+branch.name;$('levelToast').hidden=false;
          this.burst(this.player.x,this.player.y,branch.accent,26);
        }else this.setBranchStatus('目前無法選擇專精。');
        this.updateHud();break;
      }
      case 'upgradeResult':{
        if(!this.player)return;
        if(this.upgradePending===data.requestId)this.upgradePending=null;
        this.applyProgress(data.progress);this.player.hp=data.hp;
        this.setUpgradeStatus(data.accepted?'':'目前無法提升此屬性。');
        this.updateHud();break;
      }
      case 'joinRejected': this.joining=false;this.setConnection(true,'已連線');this.start.querySelector('span:nth-child(2)').textContent='開始遊戲';this.notice(data.message);break;
      case 'currentPlayers':{
        const ids=new Set(data.players.map(p=>p.id));
        for(const id of this.otherPlayers.keys())if(!ids.has(id)||id===this.playerNetId)this.otherPlayers.delete(id);
        for(const p of data.players)this.upsertPlayer(p);
        this.updateHud();break;
      }
      case 'botsUpdate':{
        const ids=new Set(data.bots.map(b=>b.id));
        for(const id of this.bots.keys())if(!ids.has(id)){this.bots.delete(id);this.poses.delete(id);}
        for(const b of data.bots){
          const p=this.bots.get(b.id);
          if(p){p.targetX=b.x;p.targetY=b.y;p.directionX=b.directionX;p.directionY=b.directionY;p.hp=b.hp;p.maxHp=b.maxHp;p.boss=b.boss;p.archetype=b.archetype;p.behavior=b.behavior;p.bountyXP=b.bountyXP||0;p.enraged=b.enraged;p.charging=b.charging;p.chargeProgress=b.chargeProgress;}
          else this.bots.set(b.id,{...b,targetX:b.x,targetY:b.y});
        }
        break;
      }
      case 'botDestroyed':{
        this.burst(data.x,data.y,data.boss?'#f591ff':'#ffb461',data.boss?64:24);
        this.bots.delete(data.botId);this.poses.delete(data.botId);
        const killer=data.killerId===this.playerNetId?this.player:this.otherPlayers.get(data.killerId);
        if(killer){killer.botsDefeated=data.botsDefeated;killer.bossesDefeated=data.bossesDefeated;}
        this.killFeed.unshift({text:data.killerName+' 摧毀 '+data.displayName,time:Date.now()});
        this.updateHud();break;
      }
      case 'playerJoined':this.upsertPlayer(data.player);this.updateHud();break;
      case 'playerUpdate':this.upsertPlayer(data.player);break;
      case 'positionAck':
        this.reconcilePosition(data);break;
      case 'playerLeft':this.otherPlayers.delete(data.playerId);this.poses.delete(data.playerId);this.updateHud();break;
      case 'projectileCreated':this.syncProjectile(data.projectile);break;
      case 'shotRejected':{
        for(const [id,p] of this.projectiles)if(p.pending&&p.shotId===data.shotId)this.projectiles.delete(id);
        break;
      }
      case 'projectilesUpdate':{
        const ids=new Set(data.projectiles.map(p=>p.id));
        for(const p of data.projectiles)this.syncProjectile(p);
        for(const [id,p] of this.projectiles)if(!p.pending&&!ids.has(id))this.projectiles.delete(id);
        break;
      }
      case 'projectileDestroyed':{
        const p=this.projectiles.get(data.projectileId);
        if(p)this.burst(p.x,p.y,this.projectileLook(p).body,7);this.projectiles.delete(data.projectileId);break;
      }
      case 'hpUpdate':{
        const p=data.playerId===this.playerNetId?this.player:this.otherPlayers.get(data.playerId);
        if(p){if(data.hp<p.hp)this.burst(p.x,p.y,'#ffb461',10);p.hp=data.hp;}
        this.updateHud();break;
      }
      case 'playerHit':{
        const victim=data.playerId===this.playerNetId?this.player:this.otherPlayers.get(data.playerId);
        if(victim)this.burst(victim.x,victim.y,victim.color,20);
        const killer=data.killerId===this.playerNetId?this.player:this.otherPlayers.get(data.killerId);
        if(killer&&data.killerType!=='bot')killer.streak=data.streak;
        this.killFeed.unshift({text:data.killerName+' 擊敗 '+data.victimName+(data.xpLost?' · 奪取 '+data.xpLost+' XP':''),time:Date.now()});
        this.poses.delete(data.playerId);
        if(data.playerId===this.playerNetId){
          const death=this.lastDeath;
          this.player=null;this.playerNetId=null;this.joining=false;
          const loss=death?' · 失去 '+death.xpLost+' XP · 剩餘 '+death.remainingXP+' XP（Lv. '+death.progress.level+'）':'';
          const revoked=death?.revokedUpgrades?.length?' · 收回 '+death.revokedUpgrades.length+' 項改裝等級':'';
          const dormant=death?.branchDormant?' · 專精暫停至 Lv.5':'';
          this.showMenu('被 '+data.killerName+' 擊敗了！'+loss+revoked+dormant);
        }else this.otherPlayers.delete(data.playerId);
        this.updateHud();break;
      }
    }
  }
  showMenu(message){
    this.setUpgradeStatus('');this.setBranchStatus('');this.branchOpen=false;this.branchPending=null;$('levelToast').hidden=true;this.upgradePending=null;
    this.screen.classList.add('hidden');this.menu.classList.remove('hidden');document.body.classList.remove('in-battle');this.resetInput();
    this.sentPositions.clear();this.correction={x:0,y:0};this.appliedCorrection={x:0,y:0};
    for(const [id,p] of this.projectiles)if(p.pending)this.projectiles.delete(id);
    this.notice(message);this.start.disabled=this.socket?.readyState!==WebSocket.OPEN;
    this.start.querySelector('span:nth-child(2)').textContent=message?'再次挑戰':'開始遊戲';
    this.updateHud();
  }
  resetInput(){
    this.keys=Object.create(null);this.mouse.active=false;
    this.releaseStick();
  }
  applyProgress(progress){
    if(!progress||!this.player)return;
    this.progress=progress;this.shotProfile=progress.stats;
    this.player.level=progress.level;this.player.branch=progress.branch;this.player.maxHp=progress.stats.maxHp;
  }
  setBranchStatus(message){
    const status=$('branchStatus');status.textContent=message;status.hidden=!message;
  }
  requestBranch(key){
    if(!this.player||!this.progress||this.progress.level<R.BRANCH_LEVEL||this.progress.branch||this.branchPending!==null||!R.branchFor(key))return;
    const requestId=++this.branchSeq,playerId=this.playerNetId;
    if(this.send({type:'chooseBranch',branch:key,requestId})){
      this.branchPending=requestId;this.setBranchStatus('等待伺服器確認…');this.updateBranchUI();
      setTimeout(()=>{if(this.playerNetId===playerId&&this.branchPending===requestId){this.branchPending=null;this.setBranchStatus('連線延遲，請再試一次。');this.updateBranchUI();}},2500);
    }
  }
  updateBranchUI(){
    const p=this.player&&this.progress,available=!!(p&&p.level>=R.BRANCH_LEVEL),branch=R.branchFor(p?.branch);
    $('branchPanel').hidden=!available;this.screen.classList.toggle('has-branch-ui',available);
    if(!available)return;
    $('branchToggle').hidden=!!branch;
    $('branchChosen').hidden=!branch;
    if(branch){$('branchName').textContent=branch.name;$('branchChosen').style.setProperty('--branch-accent',branch.accent);this.branchOpen=false;}
    $('branchOptions').hidden=!this.branchOpen||!!branch;
    $('branchToggle').setAttribute('aria-expanded',String(this.branchOpen&&!branch));
    $('branchToggle').querySelector('b').textContent=this.branchOpen?'▼':'▲';
    for(const button of this.branchButtons.values())button.disabled=!!branch||this.branchPending!==null;
  }
  setUpgradeStatus(message){
    const status=$('upgradeStatus');
    status.textContent=message;status.hidden=!message;
  }
  requestUpgrade(key){
    if(!this.player||this.upgradePending!==null||!this.progress?.points||this.progress.upgrades[key]>=R.UPGRADE_CAP)return;
    const requestId=++this.upgradeSeq,playerId=this.playerNetId;
    if(this.send({type:'upgrade',stat:key,requestId})){
      this.setUpgradeStatus('');this.upgradePending=requestId;this.upgradePendingStat=key;this.updateUpgradeUI();
      setTimeout(()=>{if(this.playerNetId===playerId&&this.upgradePending===requestId){this.upgradePending=null;this.updateUpgradeUI();this.setUpgradeStatus('連線延遲，請再試一次。');}},2500);
    }
  }
  updateUpgradeUI(){
    const p=this.progress;if(!p)return;
    $('pointBadge').textContent=p.points+' 點';
    $('upgradePanel').classList.toggle('has-points',p.points>0);
    const values={health:p.stats.maxHp+' HP',attack:p.stats.damage+' 傷害',move:p.stats.move.toFixed(2),bullet:p.stats.speed.toFixed(2),reload:p.stats.fireCooldown+' ms'};
    for(const [key,row] of this.upgradeRows){
      const rank=p.upgrades[key]||0,maxed=rank>=R.UPGRADE_CAP;
      row.rank.textContent=rank+'/'+R.UPGRADE_CAP;
      row.meter.setAttribute('aria-valuenow',String(rank));
      row.meter.setAttribute('aria-valuetext',rank+'/'+R.UPGRADE_CAP+'，'+values[key]);
      row.meter.title=row.description+' · 目前 '+values[key];
      for(let i=0;i<row.segments.length;i++)row.segments[i].classList.toggle('filled',i<rank);
      row.button.disabled=!p.points||maxed||this.upgradePending!==null;
      row.button.dataset.maxed=String(maxed);
      row.button.textContent=maxed?'✓':this.upgradePending!==null&&this.upgradePendingStat===key?'…':'+';
      row.button.title=maxed?'已達最高等級':row.description+'（目前 '+values[key]+'）';
    }
  }
  bind(){
    for(const b of R.BRANCHES){
      const button=document.createElement('button'),name=document.createElement('strong'),bonus=document.createElement('span'),tradeoff=document.createElement('span');
      button.type='button';button.className='branch-choice';button.dataset.branch=b.key;button.style.setProperty('--branch-accent',b.accent);
      name.textContent=b.name;bonus.className='branch-bonus';bonus.textContent=b.bonus;tradeoff.className='branch-tradeoff';tradeoff.textContent=b.tradeoff;
      button.append(name,bonus,tradeoff);$('branchList').append(button);this.branchButtons.set(b.key,button);
      button.addEventListener('click',e=>{this.requestBranch(b.key);if(e.detail>0&&document.activeElement===button)button.blur();});
    }
    $('branchToggle').addEventListener('click',e=>{
      if(!this.player||this.progress?.level<R.BRANCH_LEVEL||this.progress?.branch)return;
      this.branchOpen=!this.branchOpen;if(this.branchOpen&&this.branchPending===null)this.setBranchStatus('');this.updateBranchUI();
      if(e.detail>0&&document.activeElement===$('branchToggle'))$('branchToggle').blur();
    });
    // Compact colored, five-segment meters stay in the lower-right HUD.
    for(const [index,u] of R.UPGRADES.entries()){
      const row=document.createElement('div'),meter=document.createElement('div'),segmentTrack=document.createElement('span'),name=document.createElement('strong'),end=document.createElement('span'),rank=document.createElement('span'),shortcut=document.createElement('kbd'),button=document.createElement('button');
      row.className='upgrade-row';row.dataset.upgrade=u.key;
      meter.className='upgrade-meter';meter.setAttribute('role','progressbar');meter.setAttribute('aria-label',u.name);meter.setAttribute('aria-valuemin','0');meter.setAttribute('aria-valuemax',String(R.UPGRADE_CAP));meter.setAttribute('aria-valuenow','0');
      segmentTrack.className='upgrade-segments';segmentTrack.setAttribute('aria-hidden','true');
      const segments=Array.from({length:R.UPGRADE_CAP},()=>{const segment=document.createElement('span');segment.className='upgrade-segment';segmentTrack.append(segment);return segment;});
      name.textContent=u.name;name.className='upgrade-label';end.className='upgrade-meter-end';rank.className='upgrade-rank';rank.textContent='0/'+R.UPGRADE_CAP;
      shortcut.className='upgrade-key';shortcut.textContent=String(index+1);shortcut.setAttribute('aria-hidden','true');
      end.append(rank,shortcut);meter.append(segmentTrack,name,end);
      button.type='button';button.dataset.stat=u.key;button.textContent='+';button.disabled=true;button.setAttribute('aria-label','提升'+u.name);button.setAttribute('aria-keyshortcuts',String(index+1));
      row.append(meter,button);$('upgradeList').append(row);this.upgradeRows.set(u.key,{button,rank,meter,segments,description:u.description});
      button.addEventListener('click',e=>{
        this.requestUpgrade(u.key);
        if(e.detail>0&&document.activeElement===button)button.blur();
      });
    }
    // Disable double-tap enlargement on the play surface without blocking
    // normal input editing or intentional pinch zoom in the lobby.
    document.addEventListener('dblclick',e=>{
      if(!e.target.closest('input,textarea,[contenteditable="true"]'))e.preventDefault();
    });
    let lastTap=null;
    this.canvas.addEventListener('touchend',e=>{
      if(!this.player||e.touches.length||e.changedTouches.length!==1){lastTap=null;return;}
      const t=e.changedTouches[0],now=performance.now();
      if(lastTap&&now-lastTap.time<350&&Math.hypot(t.clientX-lastTap.x,t.clientY-lastTap.y)<32){
        if(e.cancelable)e.preventDefault();
        lastTap=null;
      }else lastTap={x:t.clientX,y:t.clientY,time:now};
    },{passive:false});
    $('joinForm').addEventListener('submit',e=>{
      e.preventDefault();if(this.joining||this.player||this.socket?.readyState!==WebSocket.OPEN)return;
      this.joining=true;this.start.disabled=true;this.start.querySelector('span:nth-child(2)').textContent='加入中…';
      if(!this.send({type:'playerJoin',displayName:$('playerIdInput').value,color:this.selectedColor})){
        this.joining=false;this.start.querySelector('span:nth-child(2)').textContent='開始遊戲';
      }
    });
    for(const button of document.querySelectorAll('.color-option'))button.addEventListener('click',()=>{
      for(const b of document.querySelectorAll('.color-option')){b.classList.toggle('selected',b===button);b.setAttribute('aria-pressed',String(b===button));}
      this.selectedColor=button.dataset.color;
    });
    $('leaveBtn').addEventListener('click',()=>{
      this.send({type:'playerLeave'});this.poses.delete(this.playerNetId);this.player=null;this.playerNetId=null;this.joining=false;this.showMenu(null);
    });
    window.addEventListener('keydown',e=>{
      if(!this.player)return;
      const key=e.key.toLowerCase();
      if(e.target instanceof HTMLElement&&e.target.closest('#upgradePanel button,#branchPanel button')&&(key===' '||key==='enter'))return;
      if(/^[1-5]$/.test(key)&&!e.ctrlKey&&!e.metaKey&&!e.altKey){e.preventDefault();if(!e.repeat)this.requestUpgrade(R.UPGRADES[Number(key)-1].key);return;}
      if(['w','a','s','d','arrowup','arrowleft','arrowdown','arrowright',' '].includes(key)){e.preventDefault();this.keys[key]=true;if(key===' '&&!e.repeat)this.shoot();}
      if(key==='escape')$('leaveBtn').click();
    });
    window.addEventListener('keyup',e=>{this.keys[e.key.toLowerCase()]=false;});
    window.addEventListener('blur',()=>this.resetInput());
    document.addEventListener('visibilitychange',()=>{if(document.hidden)this.resetInput();});
    // The original mobile control is a floating stick: start anywhere,
    // drag to move AND aim, and shoot once when that same finger is released.
    this.canvas.addEventListener('pointerdown',e=>{
      if(!this.player||e.button!==0)return;
      if(e.pointerType==='touch'){
        e.preventDefault();
        if(this.movePointer!==null)return;
        this.mouse.active=false;this.movePointer=e.pointerId;
        this.stickOrigin={x:e.clientX,y:e.clientY};
        this.move={x:0,y:0,active:true};
        const el=$('joystick');
        el.style.left=e.clientX+'px';el.style.top=e.clientY+'px';
        el.classList.add('active');
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }
      if(this.movePointer!==null)return;
      this.aimAt(e.clientX,e.clientY);this.shoot();
    });
    this.canvas.addEventListener('pointermove',e=>{
      if(!this.player)return;
      if(e.pointerId===this.movePointer){
        this.updateStick(e.clientX,e.clientY);return;
      }
      if(e.pointerType==='touch'||this.movePointer!==null)return;
      this.mouse={x:e.clientX,y:e.clientY,active:true};
      this.aimAt(e.clientX,e.clientY);
    });
    this.canvas.addEventListener('pointerup',e=>{
      if(e.pointerId===this.movePointer){e.preventDefault();this.releaseStick(true);}
    });
    const cancel=e=>{if(e.pointerId===this.movePointer)this.releaseStick();};
    this.canvas.addEventListener('pointercancel',cancel);
    this.canvas.addEventListener('lostpointercapture',cancel);
  }
  updateStick(x,y){
    if(!this.player||!this.stickOrigin)return;
    const dx=x-this.stickOrigin.x,dy=y-this.stickOrigin.y,len=Math.hypot(dx,dy);
    const dir=R.direction(dx,dy),radius=$('joystick').getBoundingClientRect().width*.33;
    if(!dir||len<2||radius<=0){this.move={x:0,y:0,active:true};$('joystickKnob').style.transform='translate(-50%,-50%)';return;}
    // Any intentional drag sets full movement speed; distance only changes the visual knob.
    const travel=Math.min(radius,len);
    this.move={x:dir.x,y:dir.y,active:true};
    this.player.directionX=dir.x;this.player.directionY=dir.y;
    $('joystickKnob').style.transform='translate(calc(-50% + '+dir.x*travel+'px),calc(-50% + '+dir.y*travel+'px))';
  }
  releaseStick(fire=false){
    const id=this.movePointer;
    this.movePointer=null;this.stickOrigin=null;this.move={x:0,y:0,active:false};
    $('joystick').classList.remove('active');
    $('joystickKnob').style.transform='translate(-50%,-50%)';
    if(id!==null&&this.canvas.hasPointerCapture(id))this.canvas.releasePointerCapture(id);
    if(fire&&id!==null&&this.player)this.shoot();
  }
  aimAt(x,y){
    if(!this.player)return;
    const d=R.direction(x-this.size.w/2,y-this.size.h/2);
    if(d){this.player.directionX=d.x;this.player.directionY=d.y;}
  }
  shoot(){
    if(!this.player||!this.playerNetId||this.socket?.readyState!==WebSocket.OPEN)return;
    const now=performance.now();
    if(this.lastShoot&&now-this.lastShoot<(this.shotProfile?.fireCooldown||R.PACE.fireCooldown)+15)return;
    const p=this.player,shotId=++this.shotSeq,profile=this.shotProfile||R.abilities('');
    this.lastShoot=now;
    // Predict the entire shot locally on release; the authoritative reply
    // replaces matching pellets by shotId instead of creating duplicates.
    R.shotDirections(p.directionX,p.directionY,profile.spread).forEach((v,pellet)=>{
      const id='pending:'+shotId+':'+pellet;
      this.projectiles.set(id,{id,playerId:this.playerNetId,shotId,pellet,x:p.x,y:p.y,directionX:v.x,directionY:v.y,speed:profile.speed,radius:profile.radius,bounces:0,color:p.color,source:'player',pending:true,pendingUntil:now+1800});
    });
    this.sendPosition(now,true);
    this.send({type:'shoot',shotId,directionX:p.directionX,directionY:p.directionY});
    this.burst(p.x+p.directionX*27,p.y+p.directionY*27,OWN_SHOT.body,5);
  }
  syncProjectile(server){
    if(!server||!server.id)return;
    const key='pending:'+server.shotId+':'+server.pellet;
    const local=this.projectiles.get(server.id)||(server.playerId===this.playerNetId?this.projectiles.get(key):null);
    if(server.playerId===this.playerNetId)this.projectiles.delete(key);
    const next={...server};
    // Advance a received sample by the estimated downlink, at fixed server ticks.
    const ahead=R.clamp(Math.round(this.netRtt/2/(1000/60)),0,9);
    for(let i=0;i<ahead;i++)if(!R.stepProjectile(next))break;
    if(local){
      const dx=local.x+(local.offsetX||0)-next.x,dy=local.y+(local.offsetY||0)-next.y;
      // Small corrections are eased visually; don't draw an old trail across a wall
      // when the server has definitively corrected a bounce or a large divergence.
      if(Math.hypot(dx,dy)<100&&local.bounces===next.bounces){next.offsetX=dx;next.offsetY=dy;}
    }
    this.projectiles.set(server.id,next);
  }
  sendPosition(now,force=false){
    if(!this.player||(!force&&(now-this.lastSend<33||this.socket?.bufferedAmount>32768)))return;
    this.lastSend=now;const p=this.player,seq=++this.seq;
    if(this.send({type:'playerUpdate',x:p.x,y:p.y,directionX:p.directionX,directionY:p.directionY,seq})){
      this.sentPositions.set(seq,{x:p.x,y:p.y,cx:this.appliedCorrection.x,cy:this.appliedCorrection.y});
      while(this.sentPositions.size>180)this.sentPositions.delete(this.sentPositions.keys().next().value);
    }
  }
  reconcilePosition(data){
    const sent=this.sentPositions.get(data.seq);
    if(!this.player||!sent||data.seq<=this.lastAck)return;
    this.lastAck=data.seq;
    // Compare against the position actually sent, not today's predicted position.
    const dx=data.x-sent.x-(this.appliedCorrection.x-sent.cx),dy=data.y-sent.y-(this.appliedCorrection.y-sent.cy);
    this.correction={x:Math.abs(dx)<.5?0:dx,y:Math.abs(dy)<.5?0:dy};
    for(const seq of this.sentPositions.keys())if(seq<=data.seq)this.sentPositions.delete(seq);
  }
  correctPosition(dt){
    const p=this.player,c=this.correction,dist=Math.hypot(c.x,c.y);
    if(dist<.1)return;
    const scale=Math.min(1-Math.pow(.78,dt),8*dt/dist);
    const ox=p.x,oy=p.y;
    R.movePlayer(p,c.x*scale,c.y*scale);
    const dx=p.x-ox,dy=p.y-oy;
    this.appliedCorrection.x+=dx;this.appliedCorrection.y+=dy;
    c.x-=dx;c.y-=dy;
  }
  resize(){
    const rect=this.canvas.getBoundingClientRect(),dpr=Math.min(window.devicePixelRatio||1,2);
    this.size={w:Math.max(1,rect.width),h:Math.max(1,rect.height),dpr};
    this.canvas.width=Math.round(this.size.w*dpr);this.canvas.height=Math.round(this.size.h*dpr);
  }
  loop(now){
    const dt=Math.min(3,Math.max(0,(now-this.lastFrame)/(1000/60)));this.lastFrame=now;
    if(this.player){
      let x=0,y=0;const speed=this.shotProfile?.move||R.PACE.move;
      if(this.move.active){x=this.move.x;y=this.move.y;}
      else{x=(this.keys.d||this.keys.arrowright?1:0)-(this.keys.a||this.keys.arrowleft?1:0);y=(this.keys.s||this.keys.arrowdown?1:0)-(this.keys.w||this.keys.arrowup?1:0);const d=R.direction(x,y);if(d){x=d.x;y=d.y;}}
      R.movePlayer(this.player,x*speed*dt,y*speed*dt);this.correctPosition(dt);this.sendPosition(now);
    }
    for(const p of [...this.otherPlayers.values(),...this.bots.values()]){const alpha=1-Math.pow(.72,dt);if(Math.hypot(p.targetX-p.x,p.targetY-p.y)>160){p.x=p.targetX;p.y=p.targetY;}else{p.x+=(p.targetX-p.x)*alpha;p.y+=(p.targetY-p.y)*alpha;}}
    for(const p of [...this.otherPlayers.values(),...this.bots.values(),...(this.player?[this.player]:[])])this.updatePose(p,dt);
    if(now-this.lastPing>1500&&this.socket?.readyState===WebSocket.OPEN){this.lastPing=now;this.send({type:'netPing',sent:now});}
    this.projectileFrames+=dt;
    const steps=Math.floor(this.projectileFrames);this.projectileFrames-=steps;
    for(const [id,p] of this.projectiles){
      if(p.pending&&now>p.pendingUntil){this.projectiles.delete(id);continue;}
      let alive=true;
      for(let i=0;i<steps;i++)if(!R.stepProjectile(p)){alive=false;break;}
      if(!alive){this.projectiles.delete(id);continue;}
      p.offsetX=(p.offsetX||0)*Math.pow(.84,dt);p.offsetY=(p.offsetY||0)*Math.pow(.84,dt);
    }
    this.particles=this.particles.filter(p=>p.life>0);for(const p of this.particles){p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt;}
    if(!this.lastHud||now-this.lastHud>150){this.lastHud=now;this.updateHud();if(this.player)this.drawMinimap();}
    this.render();requestAnimationFrame(t=>this.loop(t));
  }
  updateHud(){
    const count=this.otherPlayers.size+(this.player?1:0);
    $('menuCount').textContent=count;$('onlineCount').textContent=count;$('botCount').textContent=[...this.bots.values()].filter(b=>!b.boss).length;
    if(this.player){
      const hp=Math.max(0,this.player.hp),max=this.player.maxHp||10;
      $('healthNumber').textContent=hp+' / '+max;$('healthFill').style.width=(hp/max*100)+'%';$('healthFill').parentElement.setAttribute('aria-valuenow',String(hp));$('healthFill').parentElement.setAttribute('aria-valuemax',String(max));
      $('streakCount').textContent=this.player.streak||0;$('botKillCount').textContent=this.player.botsDefeated||0;
      const p=this.progress;
      if(p){$('levelLabel').textContent='Lv. '+p.level;$('xpLabel').textContent=p.xp+' / '+p.xpNeeded+' XP';$('totalXpLabel').textContent='總 '+(p.totalXP??R.totalXP(p));$('totalXpLabel').title='總經驗 '+(p.totalXP??R.totalXP(p))+' XP';$('xpFill').style.width=(p.xp/p.xpNeeded*100)+'%';$('xpFill').parentElement.setAttribute('aria-valuenow',String(p.xp));$('xpFill').parentElement.setAttribute('aria-valuemax',String(p.xpNeeded));this.updateUpgradeUI();}
    }
    this.updateBranchUI();
    const boss=[...this.bots.values()].find(b=>b.boss);
    $('bossPanel').hidden=!boss;this.screen.classList.toggle('boss-active',!!boss);
    if(boss){$('bossHp').textContent=boss.hp+' / '+boss.maxHp;$('bossPhase').textContent=boss.enraged?'暴走':'BOSS';$('bossPanel').classList.toggle('enraged',!!boss.enraged);$('bossFill').style.width=(boss.hp/boss.maxHp*100)+'%';$('bossFill').parentElement.setAttribute('aria-valuenow',String(boss.hp));$('bossFill').parentElement.setAttribute('aria-valuemax',String(boss.maxHp));}
    if(performance.now()>this.toastUntil)$('levelToast').hidden=true;
    const recent=this.killFeed.filter(m=>Date.now()-m.time<6500).slice(0,4);this.killFeed=recent;
    const feed=$('killFeed'),signature=recent.map(m=>m.text).join('|');
    if(signature!==this.feedSignature){this.feedSignature=signature;feed.replaceChildren(...recent.map(m=>{const text=document.createElement('div');text.className='kill-message';text.textContent=m.text;return text;}));}
  }
  burst(x,y,color,count){
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    for(let i=0;i<count;i++){const a=Math.random()*Math.PI*2,speed=1+Math.random()*4;this.particles.push({x,y,vx:Math.cos(a)*speed,vy:Math.sin(a)*speed,life:12+Math.random()*15,color});}
    if(this.particles.length>180)this.particles.splice(0,this.particles.length-180);
  }
  drawMinimap(){
    const ctx=this.miniCtx,s=this.mini.width/R.MAP_WIDTH;
    ctx.fillStyle='#0a1420';ctx.fillRect(0,0,this.mini.width,this.mini.height);
    ctx.fillStyle='#34495e';for(const w of R.walls)ctx.fillRect(w.x*s,w.y*s,w.w*s,w.h*s);
    if(this.player){
      // Mark the currently visible region on the larger radar.
      const scale=Math.min(1.08,Math.max(.6,Math.min(this.size.w,this.size.h)/660));
      const hw=this.size.w/(2*scale),hh=this.size.h/(2*scale);
      const x=R.clamp(this.player.x-hw,0,R.MAP_WIDTH),y=R.clamp(this.player.y-hh,0,R.MAP_HEIGHT);
      const right=R.clamp(this.player.x+hw,0,R.MAP_WIDTH),bottom=R.clamp(this.player.y+hh,0,R.MAP_HEIGHT);
      ctx.strokeStyle='#91becb80';ctx.lineWidth=1;ctx.strokeRect(x*s,y*s,(right-x)*s,(bottom-y)*s);
    }
    for(const p of this.otherPlayers.values()){ctx.fillStyle=p.color;ctx.beginPath();ctx.arc(p.x*s,p.y*s,3,0,Math.PI*2);ctx.fill();}
    for(const b of this.bots.values()){ctx.fillStyle=b.color||'#ffac55';const x=b.x*s,y=b.y*s,r=b.boss?5.8:3.5;ctx.beginPath();ctx.moveTo(x,y-r);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r,y);ctx.closePath();ctx.fill();}
    if(this.player){ctx.fillStyle='#e6fbff';ctx.beginPath();ctx.arc(this.player.x*s,this.player.y*s,4,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#65e7ef';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(this.player.x*s,this.player.y*s,6,0,Math.PI*2);ctx.stroke();}
  }
  render(){
    const ctx=this.ctx,{w,h,dpr}=this.size,focus=this.player||this.otherPlayers.values().next().value||{x:R.MAP_WIDTH/2,y:R.MAP_HEIGHT/2};
    const scale=Math.min(1.08,Math.max(.6,Math.min(w,h)/660));this.camera={x:focus.x,y:focus.y,scale};
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#07111b';ctx.fillRect(0,0,w,h);ctx.save();
    ctx.translate(w/2,h/2);ctx.scale(scale,scale);ctx.translate(-focus.x,-focus.y);
    const terrain=ctx.createLinearGradient(0,0,R.MAP_WIDTH,R.MAP_HEIGHT);terrain.addColorStop(0,'#23394b');terrain.addColorStop(.5,'#182e3e');terrain.addColorStop(1,'#203245');
    ctx.fillStyle=terrain;ctx.fillRect(0,0,R.MAP_WIDTH,R.MAP_HEIGHT);
    ctx.lineWidth=1;ctx.strokeStyle='#8dc6da18';ctx.beginPath();
    for(let x=0;x<=R.MAP_WIDTH;x+=50){ctx.moveTo(x,0);ctx.lineTo(x,R.MAP_HEIGHT);}
    for(let y=0;y<=R.MAP_HEIGHT;y+=50){ctx.moveTo(0,y);ctx.lineTo(R.MAP_WIDTH,y);}ctx.stroke();
    ctx.strokeStyle='#6ab6cb';ctx.lineWidth=4;ctx.strokeRect(0,0,R.MAP_WIDTH,R.MAP_HEIGHT);
    for(const wall of R.walls)this.drawWall(ctx,wall);
    for(const b of this.bots.values())this.drawPlayer(ctx,b,false);
    for(const p of this.otherPlayers.values())this.drawPlayer(ctx,p,false);
    if(this.player)this.drawPlayer(ctx,this.player,true);
    // Draw hostile rounds last so an overlapping own shot cannot hide a threat.
    for(const p of this.projectiles.values())if(this.isOwnProjectile(p))this.drawProjectile(ctx,p);
    for(const p of this.projectiles.values())if(!this.isOwnProjectile(p))this.drawProjectile(ctx,p);
    for(const p of this.particles){ctx.globalAlpha=Math.min(1,p.life/15);ctx.fillStyle=p.color;ctx.fillRect(p.x,p.y,3,3);}ctx.globalAlpha=1;
    ctx.restore();
    const vignette=ctx.createRadialGradient(w/2,h/2,Math.min(w,h)*.27,w/2,h/2,Math.max(w,h)*.7);vignette.addColorStop(0,'#0000');vignette.addColorStop(1,'#0109129c');ctx.fillStyle=vignette;ctx.fillRect(0,0,w,h);
    if(this.player&&this.mouse.active){
      ctx.strokeStyle='#b9f6ffb3';ctx.lineWidth=1.3;const x=this.mouse.x,y=this.mouse.y;ctx.beginPath();ctx.arc(x,y,9,0,Math.PI*2);ctx.moveTo(x-15,y);ctx.lineTo(x-7,y);ctx.moveTo(x+7,y);ctx.lineTo(x+15,y);ctx.moveTo(x,y-15);ctx.lineTo(x,y-7);ctx.moveTo(x,y+7);ctx.lineTo(x,y+15);ctx.stroke();
    }
  }
  drawWall(ctx,w){
    ctx.fillStyle='#091522a8';ctx.fillRect(w.x+5,w.y+7,w.w,w.h);
    const g=ctx.createLinearGradient(w.x,w.y,w.x,w.y+w.h);g.addColorStop(0,'#526879');g.addColorStop(.15,'#354b5e');g.addColorStop(1,'#253a4c');ctx.fillStyle=g;ctx.fillRect(w.x,w.y,w.w,w.h);
    ctx.strokeStyle='#0d1b2a';ctx.lineWidth=3;ctx.strokeRect(w.x,w.y,w.w,w.h);ctx.strokeStyle='#738b9b';ctx.lineWidth=2;ctx.strokeRect(w.x+3,w.y+3,w.w-6,w.h-6);
    ctx.fillStyle='#ffb65b';for(const x of [w.x+6,w.x+w.w-9])for(const y of [w.y+6,w.y+w.h-9])ctx.fillRect(x,y,3,3);
    ctx.strokeStyle='#16253688';ctx.lineWidth=1;for(let y=w.y+32;y<w.y+w.h-15;y+=32){ctx.beginPath();ctx.moveTo(w.x+5,y);ctx.lineTo(w.x+w.w-5,y);ctx.stroke();}
  }
  updatePose(p,dt){
    let pose=this.poses.get(p.id);
    if(!pose){pose={x:p.x,y:p.y,yaw:Math.atan2(p.directionY,p.directionX),cycle:0,motion:0};this.poses.set(p.id,pose);return;}
    const dx=p.x-pose.x,dy=p.y-pose.y,dist=Math.hypot(dx,dy);
    pose.x=p.x;pose.y=p.y;
    if(dist>100){pose.motion=0;pose.cycle=0;return;}
    const moving=dist>.07;
    const target=moving?Math.atan2(dy,dx):pose.yaw;
    const angle=Math.atan2(Math.sin(target-pose.yaw),Math.cos(target-pose.yaw));
    pose.yaw+=angle*(1-Math.pow(.72,dt));
    pose.motion+=(Number(moving)-pose.motion)*(1-Math.pow(.68,dt));
    // A full gait cycle is determined by actual distance travelled, not aiming or FPS.
    if(moving)pose.cycle=(pose.cycle+dist/(p.kind==='bot'?30:40))%1;
  }
  drawSpiderLegs(ctx,pose,color){
    ctx.save();ctx.rotate(pose.yaw);
    for(const front of [-1,1])for(const side of [-1,1]){
      // Diagonal pairs alternate between a planted stance and an elevated swing.
      const cycle=(pose.cycle+(front===side?0:.5))%1;
      const swing=cycle>.62,progress=swing?(cycle-.62)/.38:cycle/.62;
      const stride=(swing?-12+24*progress:12-24*progress)*pose.motion;
      const lift=swing?Math.sin(progress*Math.PI)*7*pose.motion:0;
      const hx=front*10,hy=side*11,kx=front*19+stride*.45,ky=side*(22+lift*.25);
      const fx=front*27+stride,fy=side*(29-lift*.25);
      ctx.lineCap='round';ctx.lineJoin='round';
      ctx.strokeStyle='#061019a0';ctx.lineWidth=8;ctx.beginPath();ctx.moveTo(hx+2,hy+3);ctx.lineTo(kx+2,ky+3);ctx.lineTo(fx+2,fy+3);ctx.stroke();
      // Raised metallic femur and narrow articulated tibia.
      ctx.strokeStyle='#101d2c';ctx.lineWidth=9;ctx.beginPath();ctx.moveTo(hx,hy);ctx.lineTo(kx,ky);ctx.stroke();
      ctx.strokeStyle='#758c9d';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(hx,hy);ctx.lineTo(kx,ky);ctx.stroke();
      ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(hx,hy);ctx.lineTo(kx,ky);ctx.stroke();
      ctx.strokeStyle='#06101c';ctx.lineWidth=7;ctx.beginPath();ctx.moveTo(kx,ky);ctx.lineTo(fx,fy);ctx.stroke();
      ctx.strokeStyle='#4a6478';ctx.lineWidth=3.4;ctx.beginPath();ctx.moveTo(kx,ky);ctx.lineTo(fx,fy);ctx.stroke();
      ctx.fillStyle='#101e2d';ctx.beginPath();ctx.arc(kx,ky,4.5,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#a0b5c3';ctx.lineWidth=1.3;ctx.stroke();ctx.fillStyle=color;ctx.beginPath();ctx.arc(kx,ky,1.8,0,Math.PI*2);ctx.fill();
      // Two-pronged pointed toe, with a bright tip on the lifted foot.
      ctx.fillStyle=lift>2?'#b5e5ee':'#516b7c';ctx.strokeStyle='#0a1623';ctx.lineWidth=1.4;
      ctx.beginPath();ctx.moveTo(fx-front*3,fy-side*2);ctx.lineTo(fx+front*6,fy+side*4);ctx.lineTo(fx-front*2,fy+side*2);ctx.lineTo(fx-front*6,fy+side*5);ctx.closePath();ctx.fill();ctx.stroke();
    }
    ctx.restore();
  }
  drawPlayer(ctx,p,self){
    const isBot=p.kind==='bot',boss=!!p.boss,scale=boss?1.75:isBot?.72:1,branch=isBot?null:R.branchFor(p.branch);
    const pose=this.poses.get(p.id)||{yaw:Math.atan2(p.directionY,p.directionX),cycle:0,motion:0};
    ctx.save();ctx.translate(p.x,p.y);ctx.scale(scale,scale);
    if(boss){
      ctx.save();ctx.strokeStyle=p.enraged?'#ff659baa':'#d77bff99';ctx.lineWidth=1.8;ctx.setLineDash([5,5]);ctx.beginPath();ctx.arc(0,0,37,0,Math.PI*2);ctx.stroke();ctx.setLineDash([]);ctx.restore();
      if(p.charging){
        const angle=Math.atan2(p.directionY,p.directionX),half=(p.enraged?36:24)*Math.PI/180;
        ctx.fillStyle='rgba(230,97,255,.16)';ctx.strokeStyle='rgba(255,130,202,.6)';ctx.lineWidth=1.2;
        ctx.beginPath();ctx.moveTo(0,0);ctx.arc(0,0,103,angle-half,angle+half);ctx.closePath();ctx.fill();ctx.stroke();
      }
    }
    if(isBot&&p.charging){
      ctx.save();ctx.rotate(Math.atan2(p.directionY,p.directionX));
      ctx.strokeStyle='rgba(255,169,78,.45)';ctx.setLineDash([5,6]);ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(20,0);ctx.lineTo(65,0);ctx.stroke();ctx.setLineDash([]);
      ctx.restore();
      ctx.strokeStyle='#ffc278';ctx.lineWidth=2.5;ctx.beginPath();ctx.arc(0,0,35,-Math.PI/2,-Math.PI/2+Math.PI*2*R.clamp(p.chargeProgress||0,.05,1));ctx.stroke();
    }
    ctx.fillStyle='#06121c66';ctx.beginPath();ctx.ellipse(2,4,29,22,0,0,Math.PI*2);ctx.fill();
    if(self){ctx.strokeStyle='#9cf5fb70';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(0,0,20,0,Math.PI*2);ctx.stroke();}
    this.drawSpiderLegs(ctx,pose,p.color);
    // Chassis follows locomotion; turret itself can rotate independently to aim.
    ctx.save();ctx.rotate(pose.yaw);ctx.fillStyle='#101e2c';ctx.strokeStyle='#657e92';ctx.lineWidth=2;
    ctx.beginPath();ctx.moveTo(18,0);ctx.lineTo(12,13);ctx.lineTo(-12,15);ctx.lineTo(-18,0);ctx.lineTo(-12,-15);ctx.lineTo(12,-13);ctx.closePath();ctx.fill();ctx.stroke();
    ctx.fillStyle=p.color;for(const y of [-10,10]){ctx.fillRect(-12,y-2,6,4);ctx.fillRect(7,y-2,6,4);}
    // Specialization silhouettes are cosmetic only; collision radius stays identical.
    if(branch?.key==='bulwark'){
      ctx.fillStyle='#30465a';ctx.strokeStyle=branch.accent;ctx.lineWidth=1.7;
      for(const side of [-1,1]){ctx.beginPath();ctx.moveTo(-13,side*11);ctx.lineTo(10,side*11);ctx.lineTo(6,side*20);ctx.lineTo(-15,side*18);ctx.closePath();ctx.fill();ctx.stroke();}
    }else if(branch?.key==='scout'||p.archetype==='skirmisher'){
      ctx.fillStyle='#173c3a';ctx.strokeStyle=branch?.accent||p.color;ctx.lineWidth=1.5;
      for(const side of [-1,1]){ctx.beginPath();ctx.moveTo(4,side*10);ctx.lineTo(-24,side*19);ctx.lineTo(-15,side*6);ctx.closePath();ctx.fill();ctx.stroke();}
    }
    ctx.restore();ctx.rotate(Math.atan2(p.directionY,p.directionX));
    if(boss){ctx.fillStyle='#1c2036';ctx.strokeStyle='#c392d3';ctx.lineWidth=2;for(const y of [-13,7]){ctx.fillRect(7,y,22,6);ctx.strokeRect(7,y,22,6);ctx.fillStyle=p.enraged?'#ff668b':'#d77bff';ctx.fillRect(25,y+1,4,4);ctx.fillStyle='#1c2036';}}
    if(branch?.key==='assault'){ctx.fillStyle='#372921';ctx.strokeStyle=branch.accent;ctx.lineWidth=2;ctx.fillRect(7,-8,26,16);ctx.strokeRect(7,-8,26,16);}
    // Distinct silhouettes: a long narrow sniper barrel and a twin-barrel flanker.
    ctx.fillStyle='#0b1925';ctx.strokeStyle='#879dab';ctx.lineWidth=2;
    if(p.archetype==='flanker'){
      for(const y of [-8,2]){ctx.fillStyle='#101e2c';ctx.fillRect(5,y,23,6);ctx.strokeRect(5,y,23,6);ctx.fillStyle=p.color;ctx.fillRect(23,y+1,5,4);}
    }else{
      const length=p.archetype==='sniper'?36:25,half=p.archetype==='sniper'?3.5:5;
      ctx.fillRect(5,-half,length,half*2);ctx.strokeRect(5,-half,length,half*2);
      ctx.fillStyle=p.color;ctx.fillRect(length,-3,5,6);
    }
    const g=ctx.createRadialGradient(-6,-7,2,0,0,15);g.addColorStop(0,'#e9f9ff');g.addColorStop(.24,p.color);g.addColorStop(.78,p.color);g.addColorStop(1,'#172a3a');
    ctx.fillStyle=g;ctx.beginPath();ctx.arc(0,0,15,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#d4e7f0b0';ctx.lineWidth=1.6;ctx.stroke();
    ctx.fillStyle='#102330';ctx.beginPath();ctx.arc(0,0,7.5,0,Math.PI*2);ctx.fill();ctx.strokeStyle=branch?.accent||p.color;ctx.lineWidth=1.5;ctx.stroke();
    ctx.fillStyle=isBot&&p.charging?'#fff4bc':'#dff9ff';ctx.fillRect(2,-2,16,4);ctx.restore();
    const y=p.y-36*scale,barW=boss?86:isBot?28:44;
    ctx.textAlign='center';ctx.font=(isBot?'600 10px':'600 12px')+' sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#07131c';const title=isBot?p.displayName+(p.bountyXP?' · +'+p.bountyXP+' XP':''):'Lv.'+(p.level||1)+' '+p.displayName+(branch?' · '+branch.short:'');ctx.strokeText(title,p.x,y-5);ctx.fillStyle=boss?'#f3b4ff':isBot?p.color:'#f2f8ff';ctx.fillText(title,p.x,y-5);
    ctx.fillStyle='#091721';ctx.fillRect(p.x-barW/2,y,barW,4);ctx.fillStyle=boss?'#e77dff':isBot?p.color:p.hp>(p.maxHp||10)*.4?'#6befac':'#ff896f';ctx.fillRect(p.x-barW/2,y,barW*Math.max(0,p.hp)/(p.maxHp||10),4);
  }
  isOwnProjectile(p){return !!this.playerNetId&&p.playerId===this.playerNetId;}
  projectileLook(p){
    if(this.isOwnProjectile(p))return OWN_SHOT;
    // The server includes the firing turret's hull color even if its owner
    // is temporarily off-screen. Never use the viewer's selected color.
    const color=typeof p.color==='string'&&/^#[0-9a-f]{6}$/i.test(p.color)?p.color:HOSTILE_FALLBACK;
    return {body:color,core:HOSTILE_CORE,edge:color,trail:color};
  }
  drawProjectile(ctx,p){
    const own=this.isOwnProjectile(p),look=this.projectileLook(p),r=p.radius;
    const length=14+p.speed*1.8;
    ctx.save();ctx.translate(p.x+(p.offsetX||0),p.y+(p.offsetY||0));ctx.rotate(Math.atan2(p.directionY,p.directionX));
    // Cyan for self; hostile trails, bodies and warning outlines match their turret.
    ctx.lineCap='round';ctx.strokeStyle=look.trail;ctx.globalAlpha=own?.48:.65;ctx.lineWidth=r*(own?1.25:1.5);
    ctx.beginPath();ctx.moveTo(-length,0);ctx.lineTo(0,0);ctx.stroke();
    ctx.globalAlpha=1;
    // The solid round core corresponds to the projectile's actual collision radius.
    ctx.fillStyle=look.body;ctx.shadowColor=look.body;ctx.shadowBlur=own?7:9;
    ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
    ctx.fillStyle=look.core;ctx.beginPath();ctx.arc(0,0,Math.max(1.6,r*(own?.42:.59)),0,Math.PI*2);ctx.fill();
    ctx.strokeStyle=look.edge;ctx.lineWidth=own?1.2:1.6;
    ctx.beginPath();
    if(own||p.source!=='bot'){ctx.arc(0,0,r+.4,0,Math.PI*2);}
    else{
      // Only NPC and Boss projectiles carry the diamond warning outline.
      const d=r+3;ctx.moveTo(d,0);ctx.lineTo(0,d);ctx.lineTo(-d,0);ctx.lineTo(0,-d);ctx.closePath();
    }
    ctx.stroke();ctx.restore();
  }
}
window.game=new Game();
