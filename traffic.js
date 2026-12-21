window.SFTraffic = (() => {
  const $ = id => document.getElementById(id);
  const styles = {
    fast: {color:[9,150,117], dash:0},
    medium: {color:[246,172,28], dash:0},
    slow: {color:[239,70,41], dash:0},
    'all-lanes-closed': {color:[134,54,146], dash:0},
    'some-lanes-closed': {color:[134,54,146], dash:3},
  };
  const status = $('trafficStatus'), info = $('trafficInfo');
  const card = $('closureInfo');
  let selected = null;
  const endTime = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles',month:'short',
    day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
  function dismiss() {
    selected = null;
    card.hidden = true;
  }
  $('closureClose').onclick = dismiss;
  document.addEventListener('keydown',e=>{ if (e.key==='Escape') dismiss(); });
  const interval = 5 * 60000, maxAge = 30 * 60000;
  const sfTime = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'});
  let active = false, request, timer, tooltip, paths, startTime = 0;
  let readings = [], permits = [], lines = [], permitError = false;

  // The traffic layer uses a compact, directed OSM network. Positions stay
  // in metres along the road, independent of zoom, frame rate and map tilt.
  let network, previousTime, anchors=[], lastView='';
  const names=$('roadNames');
  function streetNames(rows) {
    const result=[];
    for (const [kind,name,,coords] of rows) {
      if (!name || kind==='ramp') continue;
      const shield=kind==='motorway';
      const label=name.replace(/ Street$/,' St').replace(/ Avenue$/,' Ave').replace(/ Boulevard$/,' Blvd');
      let distance=0;
      for (let i=2;i<coords.length;i+=2) {
        distance+=Math.hypot(.881*(coords[i]-coords[i-2]),1.11*(coords[i+1]-coords[i-1]));
        if (distance<300) continue;
        distance=0;
        result.push({shield,label,kind,lat:37.77+coords[i+1]/1e5,lon:-122.44+coords[i]/1e5});
      }
    }
    const priority={motorway:0,trunk:1,primary:2,secondary:3};
    return result.sort((a,b)=>priority[a.kind]-priority[b.kind]);
  }
  function labelRoads(zoom) {
    const r=window.SFRENDER;
    if (!r.cam) return;
    const view=[r.cam.x,r.cam.y,zoom,innerWidth,innerHeight,$('neighborhoodLabels').hidden].join('/');
    if (lastView===view) return;
    lastView=view;
    names.replaceChildren();
    if (zoom<1.3 || !$('neighborhoodLabels').hidden) return;
    const placed=[];
    for (const point of anchors) {
      const {label,shield,kind}=point;
      if ((!shield && zoom<2.4) || (kind==='secondary' && zoom<5)) continue;
      const [x,y]=r.llToScreen(point.lat,point.lon,shield?4:2,'');
      const margin=label.length*3+10;
      if (x<margin || x>innerWidth-margin || y<50 || y>innerHeight-55) continue;
      if (placed.some(p=>p.label===label || (Math.abs(p.x-x)<margin+p.margin+56 && Math.abs(p.y-y)<74))) continue;
      const el=document.createElement('span');
      el.textContent=label;
      if (shield) el.className='shield';
      el.style.left=x+'px'; el.style.top=y+'px';
      names.appendChild(el);
      placed.push({x,y,label,margin});
    }
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  function buildFlow(rows) {
    return rows.map(([kind,name,two,coords,changes],seed)=>{
      const uv = new Float32Array(coords.length), legs=[], cars=[];
      let length=0, change=0;
      for (let i=0; i<coords.length; i+=2) {
        const lon=-122.44+coords[i]/1e5, lat=37.77+coords[i+1]/1e5;
        uv.set(window.SFRENDER.llToUV(lat,lon),i);
        if (!i) continue;
        while (changes[change+1]?.[0] <= i/2-1) change++;
        const [,limit,sensor] = changes[change];
        const meters=Math.hypot(.881*(coords[i]-coords[i-2]),1.11*(coords[i+1]-coords[i-1]));
        const estimate=limit*(kind==='motorway' ? .92 : kind==='ramp' ? .8 : .67);
        legs.push({start:length,end:length+meters,estimate,sensor,mph:estimate});
        length+=meters;
      }
      const spacing = {motorway:130,trunk:160,primary:190,secondary:235,ramp:165}[kind];
      const count = Math.max(1,Math.round(length/spacing));
      for (let direction=1; direction >= (two ? -1 : 1); direction-=2) {
        const phase=((seed+1)*.61803+(direction===1?0:.45))%1;
        for (let i=0;i<count;i++) {
          const distance=(i+phase)*length/count;
          cars.push({distance,direction,index:legs.findIndex(l=>l.end>distance),tone:(i+seed)%5});
        }
      }
      return {kind,name,two,uv,cars,length,legs};
    });
  }
  function applySpeeds(roads,observations) {
    const byId = new Map(observations.map(r=>[+r.id,r.mph]));
    for (const road of roads) for (const leg of road.legs)
      leg.mph=byId.get(leg.sensor) ?? leg.estimate;
  }
  function advance(road,car,seconds) {
    const {legs}=road, dir=car.direction;
    // Carry leftover time into the next sensor zone at its own speed.
    while (seconds>0) {
      const leg=legs[car.index], speed=leg.mph*.44704;
      if (!speed) break;
      const remaining=dir>0 ? leg.end-car.distance : car.distance-leg.start;
      if (seconds*speed<remaining) { car.distance+=dir*speed*seconds; break; }
      seconds-=remaining/speed;
      car.index=(car.index+dir+legs.length)%legs.length;
      car.distance=dir>0 ? legs[car.index].start : legs[car.index].end;
    }
  }
  // One map cell spans about 220 m. Suppress car sprites within a road
  // width of full closures, including divided roads with offset centerlines.
  function closed(u,v) {
    for (const line of blocked) {
      const {uv,minU,minV,maxU,maxV}=line;
      if (u<minU || v<minV || u>maxU || v>maxV) continue;
      for (let i=2;i<uv.length;i+=2) {
        const a=u-uv[i-2], b=v-uv[i-1], dx=uv[i]-uv[i-2], dy=uv[i+1]-uv[i-1];
        const f=Math.max(0,Math.min(1,(a*dx+b*dy)/(dx*dx+dy*dy || 1)));
        if (Math.hypot(a-f*dx,b-f*dy)<.065) return true;
      }
    }
    return false;
  }
  let blocked=[], nextExpiry=Infinity;
  function flow(t,zoom,drawRoad,drawSensors,drawCar) {
    if (!active || !network) return drawSensors();
    const seconds = reduced?.matches || previousTime==null ? 0 : Math.min(.25,Math.max(0,t-previousTime))*6;
    previousTime=t;
    labelRoads(zoom);
    for (const road of network) {
      const {kind,length}=road;
      const major=kind==='motorway'||kind==='trunk';
      if (zoom<1.1 && kind==='secondary') continue;
      if (zoom<1.6 && length<100 && !major) continue;
      drawRoad(road);
    }
    drawSensors();
    for (const road of network) {
      const {uv,cars,legs,kind,length}=road;
      const major=kind==='motorway'||kind==='trunk';
      if ((zoom<1.1 && kind==='secondary') || (zoom<2 && length<155 && !major)) continue;
      const stride=zoom<1.6 ? (major?2:3) : zoom<3 ? 2 : 1;
      for (let n=0;n<cars.length;n++) {
        const car=cars[n];
        advance(road,car,seconds);
        if (n%stride) continue;
        const leg=legs[car.index], i=car.index*2;
        const f=(car.distance-leg.start)/(leg.end-leg.start);
        const du=uv[i+2]-uv[i], dv=uv[i+3]-uv[i+1];
        const u=uv[i]+f*du, v=uv[i+1]+f*dv;
        if (closed(u,v)) continue;
        drawCar(u,v,du*car.direction,dv*car.direction,car.tone,road.two,major);
      }
    }
  }

  const pacific = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles',
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'});
  function parseDistrict(text,roads,now) {
    // District 4 uses one Pacific timestamp line for the whole five-minute
    // interval. Match recent intervals in SF even on a phone in another zone.
    const rows = text.trim().split(/\r?\n/);
    const stamp = rows.shift();
    let start = Math.floor(now/interval)*interval - interval;
    while (now-start <= maxAge && pacific.format(start).replace(',','') !== stamp) start -= interval;
    if (now-start > maxAge) throw Error('No recent Caltrans interval');
    const mph = Object.create(null);
    for (const row of rows) {
      const fields = row.split(','), id = fields[0];
      if (!Object.hasOwn(roads,id)) continue;
      // Compact D4 records contain station, flow, occupancy, mph, travel
      // metrics, and % observed. Exclude entirely imputed stations.
      if (fields.length !== 11) throw Error('Unknown District 4 format');
      if (+fields[10] > 0 && +fields[10] <= 100 && fields[3].trim()) mph[id] = Number(fields[3]);
    }
    return {start,mph};
  }

  function speeds(data, roads, now) {
    const start = data.start;
    if (!(now >= start+interval && now-start <= maxAge)) return [];
    const segments = [];
    for (const [id,mph] of Object.entries(data.mph)) {
      if (!Number.isFinite(mph) || mph < 0 || mph > 120 || !Object.hasOwn(roads,id)) continue;
      const [route,points] = roads[id];
      const uv = new Float32Array(points.flatMap(([lon,lat]) => window.SFRENDER.llToUV(lat,lon)));
      const severity = mph < 25 ? 'slow' : mph < 50 ? 'medium' : 'fast';
      segments.push({id,route,mph,severity,uv,points});
    }
    // At city scale, opposite directions can share a pixel. Show the slower one.
    return segments.sort((a,b) => b.mph-a.mph);
  }

  function closures(records, now) {
    const paths = [];
    for (const row of records) {
      // DataSF's UTC fields are floating timestamps, without a trailing Z.
      const start = Date.parse(row.start_utc + 'Z'), end = Date.parse(row.end_utc + 'Z');
      const severity = row.veh_imp, points = row.shape?.coordinates;
      if (row.status !== 'Permitted' || !(start <= now && now < end) ||
          !['all-lanes-closed','some-lanes-closed'].includes(severity) || row.shape?.type !== 'LineString' ||
          !Array.isArray(points) || points.length < 2 || !points.every(p =>
            Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) continue;
      const uv = new Float32Array(points.flatMap(([lon,lat]) => window.SFRENDER.llToUV(lat,lon)));
      const text = (row.info || '').replace(/\s+/g,' ');
      const work = text.match(/to perform:\s*(.+?)(?=location:|date\/time:|lane requirements:|$)/i)?.[1].trim();
      const hours = text.match(/date\/time:\s*(.+?)(?=lane requirements:|$)/i)?.[1].trim();
      const reason = work ? work[0].toUpperCase()+work.slice(1)
        : (row.type !== 'Special Traffic Permit' && row.case_name) || 'SFMTA didn’t give a reason';
      const schedule = hours?.replace(/\)(?=\d)/g,') ').replace(/([ap]m)(?=[a-z])/gi,'$1 · ')
        .replace(/(\d)\s*([ap]m)\b/gi,(_,n,ap)=>n+' '+ap.toUpperCase());
      const title = str => str?.toLowerCase().replace(/\b[a-z]/g,c=>c.toUpperCase());
      const cross = [row.from_st,row.to_st].filter(Boolean).map(title).join(' to ');
      const street = [title(row.street),cross].filter(Boolean).join(' · ') || row.loc_desc || 'Street closure';
      paths.push({severity,uv,points,street,reason,schedule,end,key:row.cnn || JSON.stringify(points)});
    }
    return paths.sort((a,b) => styles[b.severity].dash - styles[a.severity].dash);
  }

  function showPermit(key) {
    const matches = permits.filter(p=>p.key===key).sort((a,b)=>b.end-a.end);
    if (!matches.length) return dismiss();
    const details = matches.map(p=>{
      const full = p.severity==='all-lanes-closed';
      const lines = [(full?'Street closed':'Lane closure')+' · '+p.reason];
      const label = full && !p.schedule && matches.length===1 ? 'Scheduled reopening' : 'Permit ends';
      lines.push(label+' '+endTime.format(p.end)+' PT');
      if (p.schedule) lines.push('Work hours · '+p.schedule);
      return lines.join('\n');
    });
    $('closureStreet').textContent = matches[0].street;
    $('closureDetails').textContent = [...new Set(details)].join('\n\n');
    if (selected!==key) card.scrollTop = 0;
    selected = key;
    card.hidden = false;
  }

  function display() {
    const now = Date.now();
    if (now-startTime > maxAge) { readings = []; info.hidden = true; }
    if (network) applySpeeds(network,readings);
    permits = permits.filter(p=>p.end>now);
    nextExpiry=permits.reduce((t,p)=>Math.min(t,p.end),Infinity);
    blocked=permits.filter(p=>p.severity==='all-lanes-closed').map(({uv})=>{
      const us=uv.filter((_,i)=>!(i%2)), vs=uv.filter((_,i)=>i%2);
      return {uv,minU:Math.min(...us)-.065,minV:Math.min(...vs)-.065,maxU:Math.max(...us)+.065,maxV:Math.max(...vs)+.065};
    });
    if (selected!==null) showPermit(selected);
    lines = readings.concat(permits);
    const stamp = readings.length
      ? 'Caltrans · ' + sfTime.format(startTime+interval) + ' PT'
      : request ? 'Loading freeway speeds…' : 'Freeway speeds unavailable · retrying';
    status.textContent = stamp + (permitError ? ' · Closures unavailable' : '');
  }

  async function read(url,signal,plain=false) {
    const r = await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if (!r.ok) throw Error('Traffic HTTP '+r.status);
    return plain ? r.text() : r.json();
  }
  async function refresh() {
    if (!active || document.hidden || request) return;
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    if (startTime) display();
    const now = new Date().toISOString().slice(0,19);
    const query = new URLSearchParams({
      $where: "status='Permitted' AND start_utc <= '" + now + "' AND end_utc > '" + now + "'",
      $select: 'status,start_utc,end_utc,veh_imp,shape,type,case_name,info,street,from_st,to_st,loc_desc,cnn', $limit:'5000'
    });
    // PeMS publishes an open text file without a cross-origin header. Only
    // request this fixed public URL. No map center or location is sent.
    const feed = 'https://proxy.cors.dev/https://pems.dot.ca.gov/feeds/D4/Data/5min/5minagg_latest.txt';
    const roadsJob = network || read('arteries.json',signal).then(data=>{
      if (controller.signal.aborted) return;
      anchors=streetNames(data);
      network=buildFlow(data);
      applySpeeds(network,readings);
      $('flowNote').textContent='Color = sensor speeds · Gray = estimated flow';
    }).catch(()=>{ if (!controller.signal.aborted) $('flowNote').textContent='Road animation unavailable · retrying'; });
    const traffic = Promise.all([read(feed,signal,true),
      paths || read('freeways.json',signal)]).then(([text,roads])=>{
      if (controller !== request) return;
      paths = roads;
      const data = parseDistrict(text,roads,Date.now());
      const valid = speeds(data,roads,Date.now());
      if (data.start>=startTime) {
        readings = valid;
        startTime = data.start;
      }
    }).catch(()=>{ /* Retain a recent reading during a transient outage. */ }).finally(()=>{ if (controller === request) display(); });
    const closuresJob = read('https://data.sf.gov/resource/8x25-yybr.json?' + query,signal).then(data=>{
      if (controller !== request) return;
      permits = closures(data,Date.now());
      permitError = false;
    }).catch(()=>{
      if (controller !== request) return;
      permits = [];
      permitError = true;
    }).finally(()=>{
      if (controller === request) display();
    });
    await Promise.allSettled([traffic,closuresJob,roadsJob]);
    if (controller === request) {
      request = null;
      display();
    }
  }

  function distanceTo(line,x,y) {
    let best = Infinity;
    // Use the actual rasterized pixels where available, including terrain lift.
    if (line.pixels) {
      const p = line.pixels;
      for (let i=0; i<p.length; i+=2)
        best = Math.min(best, Math.hypot(x-p[i], y-p[i+1]));
      return best - line.radius;
    }
    let previous;
    for (const [lon,lat] of line.points) {
      const p = window.SFRENDER.llToScreen(lat,lon,0,'');
      if (previous) {
        const dx = p[0]-previous[0], dy = p[1]-previous[1];
        const u = x-previous[0], v = y-previous[1];
        const t = Math.max(0, Math.min(1, (u*dx+v*dy)/(dx*dx+dy*dy || 1)));
        best = Math.min(best,Math.hypot(u-t*dx,v-t*dy));
      }
      previous=p;
    }
    return best;
  }
  function inspect(x,y) {
    info.hidden = true;
    dismiss();
    if (!active) return;
    const directions = new Map();
    let nearest, limit = 12;
    for (const line of lines) {
      const distance = distanceTo(line,x,y);
      if (distance>12) continue;
      if (distance<=limit) { nearest=line; limit=distance; }
      const {route,mph} = line;
      if (route && distance < (directions.get(route)?.distance ?? Infinity))
        directions.set(route,{route,distance,mph});
    }
    if (nearest && !nearest.route) { showPermit(nearest.key); return true; }
    const matches = [...directions.values()].sort((a,b)=>a.distance-b.distance || a.route.localeCompare(b.route));
    if (!matches.length) return;
    const road = matches[0].route.slice(0,-1);
    const name = {'1':'CA 1','101':'US 101','80':'I-80','280':'I-280'}[road];
    info.textContent = name+' · '+matches.filter(m=>m.route.slice(0,-1)===road)
      .map(m=>m.route.at(-1)+'B '+Math.round(m.mph)+' mph').join(' · ');
    info.hidden = false;
    clearTimeout(tooltip);
    tooltip = setTimeout(()=>{info.hidden = true;},5000);
    return true;
  }
  function start() {
    if (active) return;
    active = true;
    status.textContent = 'Loading freeway speeds…';
    refresh();
    timer = setInterval(refresh,interval);
  }
  function stop() {
    active = false;
    previousTime = undefined;
    names.replaceChildren();
    lastView='';
    dismiss();
    clearInterval(timer);
    clearTimeout(tooltip);
    info.hidden = true;
    request?.abort();
    request = null;
    if (network) applySpeeds(network,[]);
    readings = []; permits = []; blocked = []; nextExpiry=Infinity; lines = []; permitError = false; startTime = 0;
  }
  document.addEventListener('visibilitychange', () => {
    previousTime=undefined;
    if (!document.hidden && active) { display(); refresh(); }
  });
  return {start,stop,get active(){return active;},buildFlow,applySpeeds,advance,flow,styles,closures,parseDistrict,speeds,inspect,get lines(){
    if ((readings.length && Date.now()-startTime > maxAge) || Date.now()>=nextExpiry) display();
    return lines;
  }};
})();
