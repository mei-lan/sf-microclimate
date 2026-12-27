window.SFTraffic = (() => {
  const $ = id => document.getElementById(id);
  const styles = {
    fast: {color:[9,150,117], dash:0},
    medium: {color:[246,172,28], dash:0},
    slow: {color:[239,70,41], dash:0},
    'all-lanes-closed': {color:[134,54,146], dash:0},
    'some-lanes-closed': {color:[134,54,146], dash:3},
  };
  const carPaint = {
    slow: ['#ff462c','#ff9b79'],
    medium: ['#ffad16','#ffe07c'],
    fast: ['#0dce93','#89ffcd'],
    estimated: ['#ccc8bc','#fff9e6'],
  };
  const speedBand = mph => mph < 25 ? 'slow' : mph < 50 ? 'medium' : 'fast';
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

  let network, previousTime, anchors=[], lastView='', roadsRequest;
  function loadRoads() {
    // Labels and animation share public geometry. Street names alone never
    // start speed or permit requests.
    return roadsRequest ||= read('arteries.json',AbortSignal.timeout(15000)).then(data=>{
      anchors=streetNames(data);
      lastView='';
      return data;
    }).catch(error=>{ roadsRequest=null; throw error; });
  }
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
  const toggleNames=$('streetNames');
  function setNames(show) {
    names.hidden=!show;
    toggleNames.setAttribute('aria-pressed',String(show));
    lastView='';
    if (show) loadRoads().catch(()=>{
      if (names.hidden) return;
      setNames(false);
      toggleNames.title='Street names unavailable. Tap to retry.';
    });
  }
  toggleNames.onclick=()=>{
    toggleNames.title='';
    setNames(names.hidden);
    try { localStorage.setItem('sf-street-names',String(!names.hidden)); } catch (_) {}
  };
  try { setNames(localStorage.getItem('sf-street-names')==='true'); } catch (_) {}
  function labelRoads(mode,neighbors) {
    if (names.hidden) return;
    const zoom=window.SFRENDER.cam.z/(window.devicePixelRatio||1);
    const r=window.SFRENDER;
    const view=[r.cam.x,r.cam.y,zoom,innerWidth,innerHeight,mode,$('neighborhoodLabels').hidden].join('/');
    if (lastView===view) return;
    lastView=view;
    names.replaceChildren();
    const placed=[];
    for (const point of anchors) {
      const {label,shield,kind}=point;
      if (kind==='secondary' && zoom<5) continue;
      const [x,y]=r.llToScreen(point.lat,point.lon,shield?4:2,mode);
      const margin=label.length*3+10;
      if (x<margin || x>innerWidth-margin || y<50 || y>innerHeight-55) continue;
      if (neighbors.some(p=>Math.abs(p.y-y+7)<20 && Math.abs(p.x-x)<p.halfWidth+margin)) continue;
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
  // Keep vehicle distances in projected map pixels. A mile per hour then
  // covers the same visible distance on a northbound road and a diagonal.
  const surface=$('trafficCars');
  let pen, frozenView;
  const gaps={motorway:14,trunk:16,primary:16,secondary:19,ramp:17};
  function buildFlow(rows) {
    return rows.map(([kind,name,two,coords,changes],seed)=>{
      const vertices=[], legs=[], cars=[];
      let length=0, change=0;
      const append=(u,v)=>{
        const [x,y]=window.SFRENDER.roadXY(u,v);
        const a=vertices.at(-1);
        if (a) {
          const dx=x-a.x, dy=y-a.y, distance=Math.hypot(dx,dy);
          if (distance<.0001) return;
          const [,limit,sensor]=changes[change];
          const estimate=limit*(kind==='motorway' ? .92 : kind==='ramp' ? .8 : .67);
          legs.push({start:length,end:length+distance,estimate,sensor,mph:estimate,band:"estimated",
            dx:dx/distance,dy:dy/distance});
          length+=distance;
        }
        vertices.push({x,y,u,v});
      };
      for (let i=0;i<coords.length;i+=2) {
        const [u,v]=window.SFRENDER.llToUV(37.77+coords[i+1]/1e5,-122.44+coords[i]/1e5);
        if (!i) { append(u,v); continue; }
        while (changes[change+1]?.[0]<=i/2-1) change++;
        const prev=vertices.at(-1);
        const distance=Math.hypot(.881*(coords[i]-coords[i-2]),1.11*(coords[i+1]-coords[i-1]));
        // Sample long straight roads too, so a hill in the middle isn't skipped.
        const pieces=Math.ceil(distance/48);
        for (let j=1;j<=pieces;j++)
          append(prev.u+(u-prev.u)*j/pieces,prev.v+(v-prev.v)*j/pieces);
      }
      const uv=new Float32Array(vertices.length*2);
      let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
      for (const [i,p] of vertices.entries()) {
        uv[2*i]=p.u; uv[2*i+1]=p.v;
        left=Math.min(left,p.x); right=Math.max(right,p.x);
        top=Math.min(top,p.y); bottom=Math.max(bottom,p.y);
        const a=legs[i-1]||legs[i], b=legs[i]||a;
        if (!a) continue;
        const norm=Math.hypot(a.dx+b.dx,a.dy+b.dy)||1;
        p.tx=(a.dx+b.dx)/norm; p.ty=(a.dy+b.dy)/norm;
      }
      if (!legs.length) return null;
      // The camera looks toward decreasing u+v. Average the road bearing
      // across bends, ignoring elevation so climbing a hill cannot flip lights.
      let approaching=true;
      for (let i=0;i<legs.length;i++) {
        const a=vertices[Math.max(i-2,0)], b=vertices[Math.min(i+3,legs.length)];
        const depth=(b.u-a.u)+(b.v-a.v), across=(b.u-a.u)-(b.v-a.v);
        if (Math.abs(depth)>.08*Math.abs(across)) approaching=depth>0;
        else if (!i) approaching=across>=0;
        legs[i].approaching=approaching;
      }
      // Nested samples keep every other car in place when zooming out.
      const count=2**Math.max(0,Math.round(Math.log2(length/(gaps[kind]/26))));
      for (let direction=1;direction>=(two?-1:1);direction-=2) {
        const phase=((seed+1)*.61803+(direction===1?0:.45))%1;
        let index=0;
        for (let n=0;n<count;n++) {
          const distance=((n/count+phase)%1)*length;
          if (distance<legs[index].start) index=0;
          while (legs[index].end<=distance && index+1<legs.length) index++;
          cars.push({distance,direction,index});
        }
      }
      return {kind,name,two,uv,cars,count,length,legs,vertices,left,right,top,bottom,
        major:kind==='motorway'||kind==='trunk'};
    }).filter(Boolean);
  }
  function applySpeeds(roads,observations) {
    const byId=new Map(observations.map(r=>[+r.id,r.mph]));
    for (const road of roads) for (const leg of road.legs) {
      const observed=byId.get(leg.sensor);
      leg.mph=observed ?? leg.estimate;
      leg.band=observed==null ? 'estimated' : speedBand(observed);
    }
  }
  function advance(road,car,time) {
    const {legs}=road, dir=car.direction;
    while (time>0) {
      const leg=legs[car.index];
      if (!leg.mph) break;
      const remaining=dir>0 ? leg.end-car.distance : car.distance-leg.start;
      if (time*leg.mph<remaining) { car.distance+=dir*leg.mph*time; break; }
      time-=remaining/leg.mph;
      car.index=(car.index+dir+legs.length)%legs.length;
      car.distance=dir>0 ? legs[car.index].start : legs[car.index].end;
    }
  }
  // One map cell spans about 220 m. Suppress car sprites within a road
  // width of full closures, including divided roads with offset centerlines.
  function closed(u,v,sensor) {
    for (const line of blocked) {
      if (line.sensor!==sensor) continue;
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
  function visible(road,zoom) {
    return (zoom>=1.1 || road.kind!=='secondary') &&
      (road.major || road.length*zoom>=2);
  }
  function drawRoads(zoom,draw) {
    if (!active || !network) return;
    const {x,y} = window.SFRENDER.cam;
    const rx=(innerWidth/2+16)/zoom, ry=(innerHeight/2+16)/zoom;
    for (const road of network) {
      if (road.right<x-rx || road.left>x+rx || road.bottom<y-ry || road.top>y+ry) continue;
      if (visible(road,zoom)) draw(road);
    }
  }
  function flow(t,zoom,cx,cy,width,height,drawCar) {
    if (!active || !network) return;
    // Screen travel scales gently with zoom. Keep the ratios between
    // reported speeds and discard elapsed time while the tab was hidden.
    const dt=reduced?.matches || previousTime==null ? 0 : Math.min(.08,Math.max(0,t-previousTime));
    previousTime=t;
    const time=dt*Math.min(1.12,.245*Math.sqrt(zoom))/zoom;
    const rx=(width/2+16)/zoom, ry=(height/2+16)/zoom;
    for (const road of network) {
      if (!visible(road,zoom) || road.right<cx-rx || road.left>cx+rx || road.bottom<cy-ry || road.top>cy+ry) continue;
      const {cars,count,legs,vertices,kind,major}=road;
      // Advance the hidden samples too. Otherwise zooming in reveals old
      // positions interleaved with the current traffic.
      if (time) for (const car of cars) advance(road,car,time);
      const span=road.length*zoom;
      // Tiny connectors would blink several times per second at city scale.
      // Their road stays visible until there's room to follow a car.
      if (span<7) continue;
      const gap=gaps[kind]*Math.max(.75,Math.min(1.65,Math.pow(zoom/4,.2)));
      const stride=Math.min(count,2**Math.max(0,Math.round(Math.log2(gap*count/span))));
      const both=road.two && zoom>=4;
      const limit=both ? cars.length : count;
      for (let n=0;n<limit;n+=stride) {
        const car=cars[n];
        const i=car.index, leg=legs[i], a=vertices[i], b=vertices[i+1];
        const f=(car.distance-leg.start)/(leg.end-leg.start);
        const x=(a.x+(b.x-a.x)*f-cx)*zoom+width/2;
        const y=(a.y+(b.y-a.y)*f-cy)*zoom+height/2;
        if (x< -12 || x>width+12 || y< -12 || y>height+12) continue;
        const u=a.u+(b.u-a.u)*f, v=a.v+(b.v-a.v)*f;
        if (window.SFRENDER.coveredRoad(u,v) || closed(u,v,leg.sensor)) continue;
        // Ease around bends and fade at the ends of disconnected roads.
        const dx=(a.tx+(b.tx-a.tx)*f)*car.direction;
        const dy=(a.ty+(b.ty-a.ty)*f)*car.direction;
        const edge=Math.min(car.distance,road.length-car.distance)*zoom;
        const alpha=Math.min(1,edge/Math.min(5,span*.28),span/8);
        const offset=both ? Math.min(3,1.25+zoom*.09) : major ? Math.min(1.65,.88+zoom*.11) : 0;
        drawCar(x-dy*offset,y+dx*offset,dx,dy,leg.mph,major,alpha,leg.band,leg.approaching===(car.direction===1));
      }
    }
  }
  function animate(t,weatherFrame=false) {
    if (!active || !network) return;
    expire();
    const {cam}=window.SFRENDER;
    const dpr=window.devicePixelRatio||1, zoom=cam.z/dpr, scale=Math.min(2,dpr);
    const w=innerWidth,h=innerHeight;
    const view=reduced?.matches ? [cam.x,cam.y,zoom,w,h,dpr].join('/') : null;
    if (!weatherFrame && view && view===frozenView) return;
    frozenView=view;
    if (!pen) pen=surface.getContext('2d');
    if (surface.width!==Math.round(w*scale) || surface.height!==Math.round(h*scale)) {
      surface.width=Math.round(w*scale); surface.height=Math.round(h*scale);
    }
    surface.hidden=false;
    pen.setTransform(scale,0,0,scale,0,0);
    pen.clearRect(0,0,w,h);
    pen.lineCap='round';
    const size=Math.min(1.55,Math.max(.64,.54+.19*Math.sqrt(zoom)));
    function stroke(x,y,dx,dy,from,to,weight,color) {
      pen.beginPath();
      pen.moveTo(x+dx*from,y+dy*from);
      pen.lineTo(x+dx*to,y+dy*to);
      pen.lineWidth=weight;
      pen.strokeStyle=color;
      pen.stroke();
    }
    const night=window.SFRENDER.nightTraffic;
    if (weatherFrame) {
      const text=night ? 'White lights approach · Red lights recede' : 'Car colors show speed · Ivory means estimated';
      if ($('flowNote').textContent!==text) $('flowNote').textContent=text;
    }
    flow(t,zoom,cam.x,cam.y,w,h,(x,y,dx,dy,mph,major,alpha,band,approaching)=>{
      const [color,highlight]=carPaint[band];
      const body=size*(major?2.05:1.85);
      const tail=size*(1.45+Math.min(mph,70)*.052);
      pen.globalAlpha=alpha*(major ? .96 : .89);
      if (night) {
        const light=approaching ? '#fffceb' : '#ff4239';
        const glow=approaching ? 'rgba(255,239,188,.28)' : 'rgba(255,38,26,.36)';
        const edge=approaching ? .65*size : -.65*size;
        stroke(x,y,dx,dy,-size,size,body,'#182538');
        stroke(x,y,dx,dy,-tail,edge,body+.6,glow);
        if (zoom<7) {
          stroke(x,y,dx,dy,edge-.82*size,edge+.82*size,body,light);
        } else {
          const lamp=size*Math.min(1.6,1+zoom/45);
          stroke(x,y,dx,dy,edge-.55*lamp,edge+.55*lamp,3.4*lamp,glow);
          for (const side of [-1,1]) {
            const lane=side*.86*lamp;
            stroke(x-dy*lane,y+dx*lane,dx,dy,edge-.32*lamp,edge+.32*lamp,1.14*lamp,light);
          }
        }
        return;
      }
      stroke(x,y,dx,dy,-tail,.5*size,body+1.1,'rgba(23,38,46,.64)');
      stroke(x,y,dx,dy,-tail,0,body,color);
      stroke(x,y,dx,dy,-size,.5*size,body,highlight);
    });
    window.SFRENDER.maskTraffic(pen);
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
      const severity = speedBand(mph);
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
      paths.push({severity,uv,points,street,reason,schedule,end,road:row.street||'',direction:row.direction||'',key:row.cnn || JSON.stringify(points)});
    }
    return paths.sort((a,b) => styles[b.severity].dash - styles[a.severity].dash);
  }

  // SFMTA names streets, while PeMS uses numbered, directed routes.
  // Require both the route and an aligned stretch of road. An intersection,
  // frontage road or nearby exit does not inherit a freeway reading.
  const routeNames = {
    '101': /^(?:US 101|JAMES LICK FWY|BAYSHORE FWY|CENTRAL FWY|PRESIDIO PKWY|GOLDEN GATE BRIDGE|REDWOOD HWY)$/,
    '280': /^(?:I 280|JOHN F FORAN FWY|JUNIPERO SERRA FWY|SOUTHERN EMBARCADERO FWY)$/,
    '80': /^(?:I 80|DWIGHT D EISENHOWER HWY|(?:SAN FRANCISCO OAKLAND )?BAY BRIDGE)$/,
    '1': /^(?:CA 1|SR 1|VETERANS BLVD|CABRILLO HWY|GENERAL DOUGLAS MACARTHUR TUNNEL)$/,
  };
  function onRoute(permit,route) {
    const name=permit.road.toUpperCase().replace(/\./g,'').replace(/[-\s]+/g,' ').trim()
      .replace(/FREEWAY/g,'FWY').replace(/HIGHWAY/g,'HWY').replace(/BOULEVARD/g,'BLVD')
      .replace(/PARKWAY/g,'PKWY').replace(/^(US|I|CA|SR)(\d)/,'$1 $2');
    const dir=permit.direction.toUpperCase().match(/^([NSEW])(?:B|ORTH|OUTH|AST|EST)?(?:BOUND)?$/);
    if (dir && dir[1]!==route.at(-1)) return false;
    const number=route.slice(0,-1);
    return routeNames[number]?.test(name) || /^(?:(?:HWY|INTERSTATE|ROUTE) )?(\d+)(?: FWY)?$/.exec(name)?.[1]===number;
  }

  // Clip each measured segment to the permit's longitudinal extent and
  // allow an 18 m offset between a street centerline and its carriageway.
  function overlap(a,b,c,d) {
    const x=(b[0]-a[0])*88100, y=(b[1]-a[1])*111000;
    const length=Math.hypot(x,y);
    if (!length) return;
    const project=p=>{
      const u=(p[0]-a[0])*88100, v=(p[1]-a[1])*111000;
      return [(x*u+y*v)/length,(x*v-y*u)/length];
    };
    let [s,h]=project(c), [e,k]=project(d);
    if (s>e) { [s,e]=[e,s]; [h,k]=[k,h]; }
    if (e<=0 || s>=length || e===s || Math.abs(k-h)>.45*(e-s)) return;
    const lo=Math.max(0,s), hi=Math.min(length,e);
    const offset=t=>h+(t-s)*(k-h)/(e-s);
    if (Math.max(Math.abs(offset(lo)),Math.abs(offset(hi)))>18) return;
    return [lo/length,hi/length];
  }

  function coveredClosures(permits,readings) {
    const result=[];
    for (const permit of permits) for (const sensor of readings) {
      if (!onRoute(permit,sensor.route)) continue;
      const path=sensor.points, p=permit.points;
      let run=[];
      function flush() {
        if (run.length>1) {
          const uv=new Float32Array(run.flatMap(([lon,lat])=>window.SFRENDER.llToUV(lat,lon)));
          result.push({severity:permit.severity,key:permit.key,permit,sensor:+sensor.id,points:run,uv});
        }
        run=[];
      }
      for (let i=1;i<path.length;i++) {
        const a=path[i-1], b=path[i], ranges=[];
        for (let j=1;j<p.length;j++) {
          const range=overlap(a,b,p[j-1],p[j]);
          if (range) ranges.push(range);
        }
        const at=t=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
        let end=0;
        for (const [lo,hi] of ranges.sort((r,s)=>r[0]-s[0])) {
          if (hi<=end) continue;
          if (lo>end+.001) flush();
          if (!run.length) run.push(at(lo));
          run.push(at(hi));
          end=hi;
        }
        if (end<.999) flush();
      }
      flush();
    }
    return result;
  }

  function showPermit(key) {
    const matches = [...new Set(lines.filter(line=>line.permit && line.key===key)
      .map(line=>line.permit))].sort((a,b)=>b.end-a.end);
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
    frozenView=null;
    const now = Date.now();
    if (now-startTime > maxAge) { readings = []; info.hidden = true; }
    if (network) applySpeeds(network,readings);
    permits = permits.filter(p=>p.end>now);
    nextExpiry=permits.reduce((t,p)=>Math.min(t,p.end),Infinity);
    const covered=coveredClosures(permits,readings);
    lines=readings.concat(covered);
    $('closureLegend').hidden=!covered.length;
    $('trafficHint').textContent=covered.length ? 'Tap a freeway for mph or purple for closures.' : 'Tap a colored freeway for mph.';
    $('speedLegend').hidden = $('trafficHint').hidden = !readings.length;
    blocked=covered.filter(p=>p.severity==='all-lanes-closed').map(({uv,sensor})=>{
      const us=uv.filter((_,i)=>!(i%2)), vs=uv.filter((_,i)=>i%2);
      return {uv,sensor,minU:Math.min(...us)-.065,minV:Math.min(...vs)-.065,maxU:Math.max(...us)+.065,maxV:Math.max(...vs)+.065};
    });
    if (selected!==null) showPermit(selected);
    const stamp = readings.length
      ? 'Caltrans · ' + sfTime.format(startTime+interval) + ' PT'
      : request ? 'Loading freeway speeds…'
      : network ? 'Estimated speeds · retrying Caltrans' : 'Freeway speeds unavailable · retrying';
    status.textContent = stamp + (permitError && readings.length ? ' · Closures unavailable' : '');
  }

  async function read(url,signal,plain=false) {
    if (window.SFVER && !url.startsWith('https:')) url += '?v=' + window.SFVER;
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
      $select: 'status,start_utc,end_utc,veh_imp,shape,type,direction,case_name,info,street,from_st,to_st,loc_desc,cnn', $limit:'5000'
    });
    // PeMS publishes an open text file without a cross-origin header. Only
    // request this fixed public URL. No map center or location is sent.
    const feed = 'https://proxy.cors.dev/https://pems.dot.ca.gov/feeds/D4/Data/5min/5minagg_latest.txt';
    const roadsJob = network || loadRoads().then(data=>{
      if (controller.signal.aborted) return;
      network=buildFlow(data);
      applySpeeds(network,readings);
      $('flowNote').textContent='Car colors show speed · Ivory means estimated';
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
    const name = road==='101' ? 'US 101' :
      (['80','238','280','380','580','680','880','980'].includes(road) ? 'I-' : 'CA ') + road;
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
    $('closureLegend').hidden=true;
    $('speedLegend').hidden = $('trafficHint').hidden = true;
    status.textContent = 'Loading freeway speeds…';
    refresh();
    timer = setInterval(refresh,interval);
  }
  function stop() {
    active = false;
    frozenView=null;
    surface.hidden=true;
    previousTime = undefined;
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
  function expire() {
    const now=Date.now();
    if ((readings.length && now-startTime>maxAge) || now>=nextExpiry) display();
  }
  return {start,stop,dismiss() { dismiss(); info.hidden=true; },get active(){return active;},buildFlow,applySpeeds,advance,flow,drawRoads,
    animate,labelRoads,styles,closures,parseDistrict,speeds,inspect,get lines(){expire(); return lines;}};

})();
