// A map-anchored visitor. The landing shadow, weather and nearby stops share one point.
window.SFVisitor = function({view,neighborhoods}) {
  const R=window.SFRENDER, $=id=>document.getElementById(id);
  const actor=$('visitor'), dock=$('visitorDock'), card=$('visitorCard'), shadow=$('visitorShadow'), stage=$('stage');
  const pen=actor.querySelector('canvas').getContext('2d');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const radius=500;
  let point=null, target=null, cursor=null, held=false, pointer=null, start=null, moved=false, pose=-1;
  let stopsPromise=null, lastWeather=null, vehicleTick=-1;
  // Hand-pixelled pale green figure: round head, low-set features, dangling feet.
  function sprite(frame) {
    if (pose===frame) return;
    pose=frame; pen.clearRect(0,0,32,40);
    const dot=(x,y,w,h,color)=>{pen.fillStyle=color;pen.fillRect(x,y,w,h);};
    function oval(cx,cy,rx,ry) {
      for(let y=Math.floor(cy-ry);y<=cy+ry;y++) for(let x=Math.floor(cx-rx);x<=cx+rx;x++) {
        const u=(x-cx)/rx,v=(y-cy)/ry, d=u*u+v*v;
        if (d>1) continue;
        const light=u*0.6+v*0.65;
        dot(x,y,1,1,d>.84?'#526749':light>.54?'#b2c79b':light>.20?'#caddb7':light<-.55?'#ecf2df':'#deebd2');
      }
    }
    const kick=frame===1?2:frame===3?-2:0;
    oval(13-kick,35,3.6,3.1); oval(20+kick,35+(frame===3?1:0),3.5,3.3);
    oval(16.4,28.6,7.5,6.5);
    oval(10.4-kick,29.3,2.8,4); oval(22.2+kick,28.6,2.8,4.1);
    oval(16.7,13.9,13.9,12.9);
    dot(9,17,2,2,'#3f5234'); dot(17,16,2,2,'#3f5234');
    dot(13,18,1,2,'#98a787'); dot(14,20,1,1,'#adb99c');
    dot(14,22,3,1,'#536044'); dot(13,23,5,1,'#4b583e');
  }
  sprite(0);
  const distance=(a,b)=>Math.hypot((a.lat-b.lat)*111130,(a.lon-b.lon)*111320*Math.cos(a.lat*Math.PI/180));
  const clock=d=>d?.toLocaleTimeString('en-US',{timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'});
  function place(el,x,y) { el.style.left=x+'px'; el.style.top=y+'px'; }
  function onMap(x,y) {
    const el=document.elementFromPoint(x,y);
    return !!el && (stage.contains(el) || el===actor || actor.contains(el));
  }
  function position() {
    if (held && cursor) {
      target=onMap(cursor.x,cursor.y)?R.landingAt(cursor.x,cursor.y,view().mode):null;
      place(actor,cursor.x,cursor.y-14);
    }
    const p=held?target:point;
    shadow.hidden=!p;
    if (p) {
      const [x,y]=R.llToScreen(p.lat,p.lon,0,view().mode);
      place(shadow,x,y);
      if (!held) place(actor,x,y+1);
    }
    sprite(held && !reduced.matches?1+Math.floor(performance.now()/145)%3:0);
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
    $('visitorPlace').textContent=p.water?'Open water':hood.d<1300?'Near '+hood.name:'Selected location';
    $('visitorCoord').textContent=p.lat.toFixed(5)+'°, '+p.lon.toFixed(5)+'°';
    $('visitorStops').textContent='Finding nearby stops…';
    stopData().then(rows=>{if(point===p)showStops(rows,p);}).catch(()=>{if(point===p)$('visitorStops').textContent='Stop data unavailable.';});
    address(p).catch(()=>{});
    lastWeather=undefined; vehicleTick=-1; update(performance.now());
  }
  function finish(drop) {
    if(drop && target) point=target;
    held=false; pointer=null; start=null; cursor=null; target=null;
    actor.classList.remove('held','dragging'); actor.classList.toggle('placed',!!point);
    actor.setAttribute('aria-label',point?'Pick up the explorer again':'Pick up the explorer');
    card.hidden=!point; dock.hidden=!!point; dock.textContent='Drag to explore';
    if(!point) {actor.style.left='';actor.style.top='';shadow.hidden=true;}
    else if(drop) report(point);
    position();
  }
  function aim(x,y) {cursor={x,y};position();}
  function lift(x,y) {
    held=true; moved=false; card.hidden=true; dock.hidden=false; dock.textContent='Choose a spot';
    actor.classList.add('held'); actor.classList.remove('placed'); actor.focus({preventScroll:true});
    actor.setAttribute('aria-label','Choose a spot with arrow keys, then press Enter to drop');
    aim(x,y);
  }
  function defaultAim() {
    const [x,y]=point?R.llToScreen(point.lat,point.lon,0,view().mode):[stage.clientWidth/2,stage.clientHeight/2];
    lift(x,y);
  }
  function press(e) {
    if (pointer!==null || e.button!==0) return;
    e.preventDefault();
    lift(e.clientX,e.clientY); actor.classList.add('dragging'); pointer=e.pointerId; start=[e.clientX,e.clientY];
    e.currentTarget.setPointerCapture(pointer);
  }
  function follow(e) {
    if (e.pointerId!==pointer) return;
    if(Math.hypot(e.clientX-start[0],e.clientY-start[1])>4) moved=true;
    aim(e.clientX,e.clientY-(e.pointerType==='touch'?26:0));
  }
  function release(e) {
    if (e.pointerId!==pointer) return;
    follow(e); pointer=null;
    if (moved) finish(!!target);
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
    e.preventDefault();e.stopImmediatePropagation();aim(e.clientX,e.clientY);
    if(type==='pointerup') finish(!!target);
    if(type==='pointercancel') finish(false);
  },true);
  actor.onclick=e=>{if(e.detail===0 && !held) defaultAim();};
  window.addEventListener('keydown',e=>{
    if (!held || pointer!==null || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key==='Escape') finish(false);
    else if(e.key==='Enter' || e.key===' ') {if(target) finish(true);}
    else if(e.key.startsWith('Arrow')) {
      const d=e.shiftKey?32:6, x=cursor.x+({'ArrowLeft':-d,'ArrowRight':d}[e.key]||0);
      const y=cursor.y+({'ArrowUp':-d,'ArrowDown':d}[e.key]||0);
      aim(Math.max(0,Math.min(innerWidth-1,x)),Math.max(0,Math.min(innerHeight-1,y)));
    } else return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  $('visitorClose').onclick=()=>{point=null;finish(false);actor.focus({preventScroll:true});};
  $('visitorMove').onclick=defaultAim;
  return {update};
};
