// A map-anchored visitor. The landing shadow, weather and nearby stops share one point.
window.SFVisitor = function({view,neighborhoods}) {
  const R=window.SFRENDER, $=id=>document.getElementById(id);
  const actor=$('visitor'), dock=$('visitorDock'), card=$('visitorCard'), shadow=$('visitorShadow'), stage=$('stage');
  const pen=actor.querySelector('canvas').getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const streets=window.SFStreets, message=$('addressMessage'), choices=$('addressChoices');
  let action=0;
  const radius=500;
  let point=null, target=null, cursor=null, held=false, pointer=null, start=null, moved=false;
  let stopsPromise=null, lastWeather=null, vehicleTick=-1;
  // Native-pixel poses, drawn facing right and mirrored at the crown for the left-facing set.
  // Each row gives left/right hand and foot endpoints, relative to the corresponding joint.
  const kicks = [
    [-6,-6, 6, 2, -5, 5,  4, 6],
    [-7,-2, 4,-6, -6, 1,  1, 7],
    [-5, 3, 6,-5, -3, 6,  6, 0],
    [-2, 5, 7,-1,  1, 7,  6,-2],
    [-6, 1, 4, 5, -5, 3,  3, 6],
    [-5,-5, 6, 1, -6,-1,  0, 7],
  ];
  const rest = [-1,4, 1,4, -1,5, 1,5];
  let facing = 1, lastPose = '';
  function sprite(frame) {
    const key = facing + '/' + frame;
    if (key === lastPose) return;
    lastPose = key;
    pen.setTransform(1,0,0,1,0,0);
    pen.clearRect(0,0,28,32);
    if (facing < 0) pen.setTransform(-1,0,0,1,28,0);
    const outline='#53694d', shade='#b3c99f', skin='#dcebd0', light='#eef4df', ink='#384b31';
    function dot(x,y,w,h,color) {
      pen.fillStyle=color; pen.fillRect(x,y,w,h);
    }
    function oval(x,y,rx,ry) {
      for(let dy=-ry;dy<=ry;dy++) for(let dx=-rx;dx<=rx;dx++) {
        const d=(dx/rx)**2+(dy/ry)**2;
        if(d<=1) dot(x+dx,y+dy,1,1,d>.78?outline:dy/ry+dx/rx>.65?shade:dy/ry+dx/rx<-.7?light:skin);
      }
    }
    function limb(x,y,dx,dy) {
      const length=Math.max(Math.abs(dx),Math.abs(dy));
      for(const [width,color] of [[4,outline],[2,skin]]) {
        for(let i=0;i<=length;i++) {
          dot(x+Math.round(dx*i/length)-width/2,y+Math.round(dy*i/length)-width/2,width,width,color);
        }
      }
    }
    const [lx,ly,rx,ry,lfx,lfy,rfx,rfy]=frame<0?rest:kicks[frame];
    limb(12,23,lfx,lfy); limb(16,23,rfx,rfy);
    oval(14,21,5,5);
    limb(10,19,lx,ly); limb(18,19,rx,ry);
    oval(14,10,9,9);
    // A three-quarter face: the far eye is narrower, with the nose near the leading cheek.
    dot(14,11,2,2,ink); dot(20,11,1,2,ink);
    dot(19,13,2,1,shade); dot(17,15,2,1,ink);
  }
  sprite(-1);

  // The held canvas is displayed at native resolution. Its crown sits at (14, 2).
  const gripToGround = 34;
  let vx=0, vy=0, angle=0, phase=0, sampleTime=0, animationTime=0, animationId=0;
  let turnX=0, dragDistance=0;
  function animateHeld(now) {
    const dt=Math.max(0,Math.min((now-animationTime)/1000,0.05));
    animationTime=now;
    // A quick reversal changes the gaze immediately; the body takes a moment to swing through.
    const decay=Math.exp(-Math.max(0,now-sampleTime-35)/100);
    const dx=vx*decay, dy=vy*decay;
    const speed=Math.min(1,Math.hypot(dx,dy)/700);
    phase+=dt*(7+11*speed);
    const targetAngle=36*Math.tanh(dx/420)+4*Math.sin(phase*0.85);
    angle+=(targetAngle-angle)*(1-Math.exp(-13*dt));
    const stretch=1-0.18*Math.tanh(dy/420);
    // For reduced motion, change poses only in response to travel and skip the idle squirm.
    const tilt=reduced.matches?10*Math.tanh(dx/420):angle;
    const bodyStretch=reduced.matches?1:stretch;
    actor.firstElementChild.style.transform='rotate('+tilt.toFixed(1)+'deg) scaleY('+bodyStretch.toFixed(3)+')';
    const pose=reduced.matches?Math.floor(dragDistance/16):Math.floor(phase);
    sprite(pose%kicks.length);
    animationId=requestAnimationFrame(animateHeld);
  }
  const distance=(a,b)=>Math.hypot((a.lat-b.lat)*111130,(a.lon-b.lon)*111320*Math.cos(a.lat*Math.PI/180));
  const clock=d=>d?.toLocaleTimeString('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'});
  function place(el,x,y) { el.style.left=x+'px'; el.style.top=y+'px'; }
  function onMap(x,y) {
    const el=document.elementFromPoint(x,y);
    return !!el && (stage.contains(el) || el===actor || actor.contains(el));
  }
  function position() {
    if(R.ready) streets.draw(held,view().mode);
    if (held && cursor) {
      const ground=onMap(cursor.x,cursor.y)?R.landingAt(cursor.x,cursor.y,view().mode):null;
      target=streets.nearest(ground,85);
      dock.textContent=!streets.ready?'Loading streets…':target?(target.pic?'Drop at camera':'Drop on street'):'Aim for a street';
      place(actor,cursor.x,cursor.y-gripToGround);
    }
    const p=held?target:point;
    shadow.hidden=!p;
    if (p) {
      const [x,y]=R.llToScreen(p.lat,p.lon,0,view().mode);
      const level=R.levelFor(R.cam.z);
      const artPixel=R.cam.z/(level*(devicePixelRatio||1));
      const busWidth=(level===4?9:level===2?3:1)*artPixel;
      const pin=Math.max(2,Math.min(8,busWidth));
      shadow.style.width=pin+'px';
      shadow.style.height=Math.max(2,pin*0.55)+'px';
      if (!held) actor.style.setProperty('--standing-size',Math.max(4,Math.min(18,busWidth*1.2))+'px');
      place(shadow,x,y);
      if (!held) place(actor,x,y);
    }

  }
  function update(ms) {
    if (!held && !point) return;
    position();
    if (!point || held) return;
    const {w,elev}=view();
    if (w!==lastWeather) {
      lastWeather=w;
      const when=w?.tSat || w?.tRadar || w?.time;
      $('visitorCondition').textContent=R.localConditions(point.lat,point.lon,elev)+(when?' · '+clock(when):'');
    }
    const tick=Math.floor(ms/5000);
    if (tick===vehicleTick) return;
    vehicleTick=tick;
    let label='';
    if (w?.live && window.SFTRANSIT) {
      const fleet=SFTRANSIT.vehicles().map(v=>({v,d:distance(point,v)})).filter(o=>o.d<=radius&&!o.v.toStart).sort((a,b)=>a.d-b.d);
      if (fleet.length) label='Nearest live vehicle · '+fleet[0].v.title+' · '+Math.round(fleet[0].d)+' m';
    }
    $('visitorVehicles').textContent=label;
  }
  function stopData() {
    if (!stopsPromise) stopsPromise=fetch('visitor-stops.json?v=1').then(r=>{
      if (!r.ok) throw Error('stop data'); return r.json();
    }).catch(e=>{stopsPromise=null;throw e;});
    return stopsPromise;
  }
  function showStops(rows,p) {
    const nearby=new Map();
    for(const [lat,lon,name,agency,routes] of rows) {
      const d=distance(p,{lat,lon});
      if(d>radius) continue;
      const key=agency+'|'+name;
      if(!nearby.has(key)) nearby.set(key,{name,agency,d,routes:new Set()});
      const stop=nearby.get(key);
      stop.d=Math.min(stop.d,d); for(const r of routes) stop.routes.add(r);
    }
    const box=$('visitorStops');
    box.replaceChildren();
    const sorted=[...nearby.values()].sort((a,b)=>a.d-b.d);
    if(!sorted.length) {box.textContent='No transit stops within 500 m.';return;}
    const cableCars={PH:'Powell–Hyde',PM:'Powell–Mason',CA:'California cable car'};
    const describe=s=>s.agency+' '+[...s.routes].map(r=>s.agency==='Muni'?(cableCars[r]||r):r).join(', ')+' · '+s.name+' · '+Math.round(s.d)+' m';
    const first=document.createElement('p'); first.textContent=describe(sorted[0]);
    if (sorted.length===1) { box.append('Transit within 500 m',first);return; }
    const details=document.createElement('details'), title=document.createElement('summary'), list=document.createElement('ul');
    title.textContent=sorted.length+' stops within 500 m';
    for(const s of sorted.slice(1)) {const li=document.createElement('li');li.textContent=describe(s);list.append(li);}
    details.append(title,list);box.append(first,details);
  }
  const addressTiles=new Map();
  function addressTile(name) {
    if (!addressTiles.has(name)) {
      if(addressTiles.size>16) addressTiles.delete(addressTiles.keys().next().value);
      addressTiles.set(name,fetch('places/'+name+'.json?v=1').then(r=>{
        if(!r.ok) throw Error('Address tile unavailable');
        return r.json();
      }).catch(e=>{addressTiles.delete(name);throw e;}));
    }
    return addressTiles.get(name);
  }
  async function address(p) {
    if(p.water) return;
    const keys=await addressTile('index'), nearby=[];
    for(let x=Math.floor((p.lon-.0008)*50);x<=Math.floor((p.lon+.0008)*50);x++)
      for(let y=Math.floor((p.lat-.0006)*50);y<=Math.floor((p.lat+.0006)*50);y++) {
        const key=x+'_'+y;
        if(keys.includes(key)) nearby.push(addressTile(key).then(rows=>({x,y,rows})));
      }
    let nearest='',best=65;
    for(const {x,y,rows} of await Promise.all(nearby)) for(const [dx,dy,label] of rows) {
      const d=distance(p,{lat:(y*2000+dy)/1e5,lon:(x*2000+dx)/1e5});
      if(d<best) {best=d;nearest=label;}
    }
    if(point===p && nearest) $('visitorPlace').textContent='Near '+nearest;
  }
  function report(p) {
    const hood=neighborhoods.map(([name,lat,lon])=>({name,d:distance(p,{lat,lon})})).sort((a,b)=>a.d-b.d)[0];
    $('visitorPlace').textContent=p.street || (p.water?'Open water':hood.d<1300?'Near '+hood.name:'Selected location');
    $('visitorCoord').textContent=p.lat.toFixed(5)+'°, '+p.lon.toFixed(5)+'°';
    $('visitorStops').textContent='Finding nearby stops…';
    stopData().then(rows=>{if(point===p)showStops(rows,p);}).catch(()=>{if(point===p)$('visitorStops').textContent='Stop data unavailable.';});
    if(p.address) $('visitorPlace').textContent=p.address;
    else address(p).catch(()=>{});
    streets.showView(p);
    card.scrollTop=0;
    lastWeather=undefined; vehicleTick=-1; update(performance.now());
  }
  function finish(drop) {
    if(drop && target) point=target;
    cancelAnimationFrame(animationId);
    actor.firstElementChild.style.transform='';
    sprite(-1);
    held=false; pointer=null; start=null; cursor=null; target=null;
    actor.classList.remove('held','dragging'); actor.classList.toggle('placed',!!point);
    actor.setAttribute('aria-label',point?'Pick up the explorer again':'Pick up the explorer');
    card.hidden=!point; dock.hidden=!!point; dock.textContent='Drag to explore';
    if(!point) {actor.style.left='';actor.style.top='';shadow.hidden=true;}
    else if(drop) report(point);
    position();
  }
  // cursor is always the intended ground point. A physical drag supplies the crown position.
  function aim(x,y) {
    const now=performance.now();
    if (cursor) {
      const dx=x-cursor.x, dy=y-cursor.y;
      if (dx || dy) {
        dragDistance+=Math.hypot(dx,dy);
        const dt=Math.max(8,Math.min(100,now-sampleTime));
        const blend=1-Math.exp(-dt/28);
        vx+=(1000*dx/dt-vx)*blend;
        vy+=(1000*dy/dt-vy)*blend;
        if (Math.sign(dx)!==Math.sign(turnX) && dx) turnX=0;
        turnX+=dx;
        if (Math.abs(turnX)>=2) facing=Math.sign(turnX);
        sampleTime=now;
      }
    }
    cursor={x,y}; position();
  }
  function lift(x,y) {
    action++; message.textContent=''; choices.replaceChildren();
    streets.load().then(()=>{if(held)position();}).catch(()=>{if(held)message.textContent='Street locations could not load. Try again.';});
    cancelAnimationFrame(animationId);
    cursor=null; turnX=0; dragDistance=0; vx=0; vy=0; angle=0; phase=0;
    animationTime=sampleTime=performance.now();
    held=true; moved=false; card.hidden=true; dock.hidden=false; dock.textContent='Choose a spot';
    actor.classList.add('held'); actor.classList.remove('placed'); actor.focus({preventScroll:true});
    actor.setAttribute('aria-label','Choose a spot with arrow keys, then press Enter to drop');
    aim(x,y); animateHeld(animationTime);
  }
  function defaultAim() {
    const [x,y]=point?R.llToScreen(point.lat,point.lon,0,view().mode):[stage.clientWidth/2,stage.clientHeight/2];
    lift(x,y);
  }
  function press(e) {
    if (pointer!==null || e.button!==0) return;
    e.preventDefault();
    lift(e.clientX,e.clientY+gripToGround); actor.classList.add('dragging'); pointer=e.pointerId; start=[e.clientX,e.clientY];
    e.currentTarget.setPointerCapture(pointer);
  }
  function follow(e) {
    if (e.pointerId!==pointer) return;
    if(Math.hypot(e.clientX-start[0],e.clientY-start[1])>4) moved=true;
    aim(e.clientX,e.clientY+gripToGround);
  }
  async function dropHere() {
    const landing=cursor && onMap(cursor.x,cursor.y)?R.landingAt(cursor.x,cursor.y,view().mode):null;
    const ticket=++action;
    if(!streets.ready && landing) {
      finish(false); message.textContent='Loading street locations…';
      try { await streets.load(); } catch {
        if(ticket===action) message.textContent='Street locations could not load. Try again.';
        return;
      }
      if(ticket!==action) return;
    }
    target=streets.nearest(landing,85);
    message.textContent=target?'':'Choose a marked street or camera spot.';
    finish(!!target);
  }
  function release(e) {
    if (e.pointerId!==pointer) return;
    follow(e); pointer=null;
    if (moved) dropHere();
    else { actor.classList.remove('dragging'); defaultAim(); }
  }
  for(const el of [actor,dock]) {
    el.addEventListener('pointerdown',press);el.addEventListener('pointermove',follow);
    el.addEventListener('pointerup',release);el.addEventListener('pointercancel',()=>finish(false));
    el.addEventListener('lostpointercapture',e=>{if(pointer===e.pointerId)finish(false);});
  }
  // Touch users can tap the figure, then tap a destination without dragging.
  for (const type of ['pointerdown','pointermove','pointerup','pointercancel']) stage.addEventListener(type,e=>{
    if (!held || pointer!==null) return;
    e.preventDefault();e.stopImmediatePropagation();
    // A hovering mouse carries him by the crown. A second tap selects the tapped ground point.
    aim(e.clientX,e.clientY+(e.pointerType==='mouse'?gripToGround:0));
    if(type==='pointerup') dropHere();
    if(type==='pointercancel') finish(false);
  },true);
  actor.onclick=e=>{if(e.detail===0 && !held) defaultAim();};
  window.addEventListener('keydown',e=>{
    if (e.target.closest?.('#addressForm, #addressChoices') || !held || pointer!==null || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key==='Escape') finish(false);
    else if(e.key==='Enter' || e.key===' ') {dropHere();}
    else if(e.key.startsWith('Arrow')) {
      const d=e.shiftKey?32:6, x=cursor.x+({'ArrowLeft':-d,'ArrowRight':d}[e.key]||0);
      const y=cursor.y+({'ArrowUp':-d,'ArrowDown':d}[e.key]||0);
      aim(Math.max(0,Math.min(innerWidth-1,x)),Math.max(0,Math.min(innerHeight-1,y)));
    } else return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  $('visitorClose').onclick=()=>{action++; $('streetViewer').removeAttribute('src'); message.textContent=''; point=null;finish(false);actor.focus({preventScroll:true});};
  $('visitorMove').onclick=defaultAim;
  function placeAddress(address) {
    if(!R.ready) {message.textContent='The map is loading. Try again in a moment.';return;}
    action++; choices.replaceChildren();
    const street=streets.nearest(address,160);
    const p={...(street || address),address:address.label};
    const metres=Math.round(distance(address,p));
    if(metres>5) p.heading=(360+Math.round(Math.atan2((address.lon-p.lon)*Math.cos(p.lat*Math.PI/180),address.lat-p.lat)*180/Math.PI))%360;
    target=p; finish(true);
    message.textContent=metres>5?'Street view spot · '+metres+' m from '+address.label:'';
    // Frame a searched block at a readable scale; the explorer must clear both panels.
    const zoom=Math.max(R.cam.z,3*(devicePixelRatio||1));
    R.setView(R.cam.x,R.cam.y,zoom);
    const [x,y]=R.llToScreen(p.lat,p.lon,0,view().mode);
    const header=document.querySelector('header').getBoundingClientRect(), panel=card.getBoundingClientRect();
    const coveredBy=(box)=>x>box.left-12 && x<box.right+12 && y>box.top-18 && y<box.bottom+18;
    if(x<25 || x>innerWidth-25 || y<25 || y>innerHeight-90 || coveredBy(header) || coveredBy(panel)) {
      const wide=innerWidth-header.right>160;
      const destX=wide?(header.right+innerWidth)/2:innerWidth/2;
      const destY=wide?innerHeight/2:(header.bottom+panel.top)/2;
      const [groundX,groundY]=R.toMap(x,y), [centerX,centerY]=R.toMap(destX,destY);
      R.setView(R.cam.x+groundX-centerX,R.cam.y+groundY-centerY,zoom);
    }
    position();
  }
  $('addressInput').addEventListener('input',()=>{action++;choices.replaceChildren();message.textContent='';});
  $('addressForm').addEventListener('submit',async e=>{
    e.preventDefault();
    if(held) finish(false);
    const ticket=++action, query=$('addressInput').value;
    choices.replaceChildren();message.textContent='Finding address…';
    try {
      const [found]=await Promise.all([streets.search(query,addressTile),streets.load()]);
      if(ticket!==action) return;
      if(found.length===1) {placeAddress(found[0]);return;}
      if(!found.length) {message.textContent='No matching address in this map area.';return;}
      message.textContent='Choose an address.';
      for(const match of found) {
        const b=document.createElement('button');b.type='button';b.textContent=match.label;
        b.onclick=()=>placeAddress(match);choices.append(b);
      }
    } catch(err) {
      if(ticket===action) message.textContent=err.message==='Enter a house number and street.'?err.message:'Address data could not load. Try again.';
    }
  });

  return {update};
};
