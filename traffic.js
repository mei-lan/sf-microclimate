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
  const interval = 5 * 60000, maxAge = 30 * 60000;
  const sfTime = new Intl.DateTimeFormat('en-US', {timeZone:'America/Los_Angeles',hour:'numeric',minute:'2-digit'});
  let active = false, request, timer, tooltip, paths, startTime = 0;
  let readings = [], permits = [], lines = [], permitError = false;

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
      segments.push({route,mph,severity,uv,points});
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
      paths.push({severity,uv});
    }
    return paths.sort((a,b) => styles[b.severity].dash - styles[a.severity].dash);
  }

  function display() {
    const now = Date.now();
    if (now-startTime > maxAge) { readings = []; info.hidden = true; }
    lines = readings.concat(permits);
    const stamp = readings.length
      ? 'Caltrans · ' + sfTime.format(startTime+interval) + ' PT · Tap a freeway'
      : 'Freeway speeds unavailable · retrying';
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
      $select: 'status,start_utc,end_utc,veh_imp,shape', $limit:'5000'
    });
    // PeMS publishes an open text file without a cross-origin header. Only
    // request this fixed public URL. No map center or location is sent.
    const feed = 'https://proxy.cors.dev/https://pems.dot.ca.gov/feeds/D4/Data/5min/5minagg_latest.txt';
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
      if (controller === request) lines = readings.concat(permits);
    });
    await Promise.allSettled([traffic,closuresJob]);
    if (controller === request) {
      request = null;
      display();
    }
  }

  function inspect(x,y) {
    info.hidden = true;
    if (!active) return;
    const directions = new Map();
    for (const {route,mph,points} of readings) {
      let previous;
      for (const [lon,lat] of points) {
        const p = window.SFRENDER.llToScreen(lat,lon,0,'');
        if (previous) {
          const dx = p[0]-previous[0], dy = p[1]-previous[1];
          const u = x-previous[0], v = y-previous[1];
          const t = Math.max(0, Math.min(1, (u*dx+v*dy)/(dx*dx+dy*dy || 1)));
          const distance = Math.hypot(u-t*dx,v-t*dy);
          if (distance < 12 && distance < (directions.get(route)?.distance ?? Infinity))
            directions.set(route,{route,distance,mph});
        }
        previous=p;
      }
    }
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
    clearInterval(timer);
    clearTimeout(tooltip);
    info.hidden = true;
    request?.abort();
    request = null;
    readings = []; permits = []; lines = []; permitError = false; startTime = 0;
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && active) { display(); refresh(); }
  });
  return {start,stop,styles,closures,parseDistrict,speeds,inspect,get lines(){
    if (readings.length && Date.now()-startTime > maxAge) display();
    return lines;
  }};
})();
