// Tidal drift in the water connected to NOAA CO-OPS prediction stations.
(function () {
  'use strict';
  // Station, shallowest available prediction bin, latitude, longitude (NOAA MDAPI).
  const stations = [
    ['SFB1203',18,37.82007,-122.47300], // Golden Gate
    ['PCT0206',1,37.75000,-122.53333],  // South Channel, off Ocean Beach
    ['SFB1221',7,37.78529,-122.61400],  // San Francisco Bar
    ['PCT0211',1,37.72050,-122.59783],  // southwest of Point Lobos
    ['PCT0191',1,37.78750,-122.58867],
    ['PCT0201',1,37.77167,-122.53550],
    ['SFB1220',13,37.80110,-122.51840], // Point Bonita
    ['SFB1201',26,37.81060,-122.50200],
    ['PCT0256',1,37.79783,-122.48850],  // Baker Beach
    ['SFB1204',18,37.81425,-122.43200], // Alcatraz
    ['SFB1206',11,37.80530,-122.39728],
    ['SFB1209',23,37.81003,-122.38307],
    ['SFB1210',13,37.83733,-122.38717],
    ['PCT0606',1,37.86117,-122.45200],  // Raccoon Strait
    ['PCT0596',1,37.87700,-122.35883],
    ['PCT0411',1,37.77333,-122.36833],  // Mission Rock
    ['PCT0426',1,37.75750,-122.35783],
    ['PCT0461',1,37.70783,-122.34950],
    ['PCT0471',1,37.68467,-122.35667],
  ];
  const day = 86400000, week = 7*day, rad = Math.PI/180;
  const dateParam = ms => new Date(ms).toISOString().slice(0,10).replaceAll('-','');
  let active, revision = 0;
  const periods = new Map();

  function eventsFrom(response) {
    const events = [];
    for (const row of response.current_predictions?.cp || []) {
      const time = Date.parse(row.Time.replace(' ','T')+'Z');
      const bearing = row.Type === 'ebb' ? row.meanEbbDir : row.meanFloodDir;
      if (!Number.isFinite(time)) continue;
      if (row.Type === 'slack') { events.push([time,0,0]); continue; }
      const speed = Math.abs(row.Velocity_Major);
      if (row.Velocity_Major == null || !Number.isFinite(speed) || !Number.isFinite(bearing) || bearing<0 || bearing>360) {
        events.push([time,null,null]); // keep an explicit break in the series
      } else {
        events.push([time,speed*Math.sin(bearing*rad),speed*Math.cos(bearing*rad)]);
      }
    }
    return events;
  }

  // Curve between predicted maxima and slack. Never extend past the events received.
  function atTime(events, ms) {
    if (!events?.length || ms < events[0][0] || ms > events.at(-1)[0]) return null;
    let lo = 0, hi = events.length-1;
    while (hi-lo > 1) {
      const mid = (hi+lo)>>1;
      if (events[mid][0] <= ms) lo=mid; else hi=mid;
    }
    const a=events[lo], b=events[hi];
    if (ms===a[0]) return a[1]===null ? null : a.slice(1);
    if (ms===b[0]) return b[1]===null ? null : b.slice(1);
    if (a[1]===null || b[1]===null || b[0]-a[0] > 9*3600000) return null;
    const f=(ms-a[0])/(b[0]-a[0]);
    // A quarter sine has a flat slope at peak flow and the fastest change at slack.
    const weight = b[1]===0 && b[2]===0 ? 1-Math.cos(f*Math.PI/2) :
      a[1]===0 && a[2]===0 ? Math.sin(f*Math.PI/2) : f;
    return [a[1]+weight*(b[1]-a[1]), a[2]+weight*(b[2]-a[2])];
  }

  function selectPeriod(ms) {
    // A two-day lead-in keeps yesterday's replay in the live batch even at a week boundary.
    if (active && ms >= active.start-day && ms < active.start+week) return active;
    const start = Math.floor(ms/week)*week;
    if (!periods.has(start)) {
      let rows = [];
      try {
        const saved = JSON.parse(localStorage.getItem('sf-tidal-week-v2'));
        if (saved?.start === start && Array.isArray(saved.rows)) rows = saved.rows;
      } catch {}
      periods.set(start,{start, rows, retry:0});
      if (periods.size>3) periods.delete(periods.keys().next().value);
    }
    active = periods.get(start);
    revision++;
    return active;
  }

  async function load(period) {
    period.loading = true;
    let index = 0;
    async function next() {
      while (index < stations.length) {
        const i = index++, [station,bin] = stations[i];
        if (period.rows[i]?.length) continue;
        const params = new URLSearchParams({product:'currents_predictions', station, bin,
          begin_date:dateParam(period.start-2*day), end_date:dateParam(period.start+week),
          time_zone:'gmt', units:'english', interval:'max_slack', format:'json', application:'SF_Microclimate'});
        try {
          const res = await fetch('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?'+params,
            {signal:AbortSignal.timeout(15000)});
          if (!res.ok) continue;
          const rows = eventsFrom(await res.json());
          if (rows.length >= 2) { period.rows[i]=rows; revision++; }
        } catch {}
      }
    }
    await Promise.all([next(),next(),next()]);
    period.loading = false;
    period.retry = period.rows.filter(r=>r?.length).length === stations.length ? Infinity : Date.now()+300000;
    if (period===active) {
      try { localStorage.setItem('sf-tidal-week-v2',JSON.stringify({start:period.start,rows:period.rows})); } catch {}
    }
  }

  // Interpolate by distance through water. Flood fill cannot cross the peninsula
  // or carry the offshore tide into Lake Merced. One lattice cell is about 220 m.
  function createField(map, water) {
    const n=map.NC, size=n*n, dx=new Float32Array(size), dy=new Float32Array(size);
    const weights=stations.map(([, , lat, lon]) => {
      const u=(lon-map.W)/(map.E-map.W)*n, v=(map.N-lat)/(map.N-map.S)*n;
      let seed=-1, nearest=16;
      for (let y=Math.max(0,Math.floor(v)-3); y<Math.min(n,Math.floor(v)+4); y++)
        for (let x=Math.max(0,Math.floor(u)-3); x<Math.min(n,Math.floor(u)+4); x++) {
          const d=(x+.5-u)**2+(y+.5-v)**2;
          if (water[y*n+x] && d<nearest) { seed=y*n+x; nearest=d; }
        }
      const w=new Float32Array(size);
      if (seed<0) return w;
      const distance=new Uint8Array(size), queue=new Int32Array(size);
      queue[0]=seed; distance[seed]=1;
      let head=0, tail=1;
      while (head<tail) {
        const k=queue[head++], d=distance[k], x=k%n, y=Math.floor(k/n);
        // Taper support to zero beyond roughly 15 km of connected water.
        w[k]=(1-(d/70)**2)**2 / (d*d*d);
        if (d>=69) continue;
        for (const j of [x>0?k-1:-1, x<n-1?k+1:-1, y>0?k-n:-1, y<n-1?k+n:-1]) {
          if (water[j] && !distance[j]) { distance[j]=d+1; queue[tail++]=j; }
        }
      }
      return w;
    });
    const eastAspect=(map.N-map.S)/((map.E-map.W)*Math.cos((map.S+map.N)*rad/2));
    let lastMinute, lastRevision;
    function update(time) {
      const ms=+time;
      if (!Number.isFinite(ms)) { dx.fill(0); dy.fill(0); lastMinute=undefined; return; }
      const period=selectPeriod(ms);
      if (!period.loading && Date.now()>=period.retry) load(period);
      const minute=Math.floor(ms/60000);
      if (minute===lastMinute && revision===lastRevision) return;
      lastMinute=minute; lastRevision=revision;
      const values=stations.map((_,i)=>atTime(period.rows[i],minute*60000));
      for (let k=0; k<size; k++) {
        let east=0,north=0,sum=0;
        if (water[k]) for (let i=0; i<stations.length; i++) {
          const flow=values[i], w=weights[i][k];
          if (!flow || !w) continue;
          east+=w*flow[0]; north+=w*flow[1]; sum+=w;
        }
        // One knot moves a tracer about 1.5 overview pixels/s for legibility.
        // Map basis: east goes right/down and north goes right/up.
        const scale=sum ? 1.5/sum : 0;
        dx[k]=(east*eastAspect+north)*scale;
        dy[k]=(east*eastAspect-north)*scale/2;
      }
    }
    return {dx,dy,update};
  }
  window.SFCurrents={createField};
})();
