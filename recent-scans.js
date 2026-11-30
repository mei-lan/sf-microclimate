// Fill the interval between the published replay and the live feed using NOAA's own files.
window.SFRECENT = (() => {
  const GOES='https://noaa-goes18.s3.amazonaws.com/', MRMS='https://noaa-mrms-pds.s3.amazonaws.com/';
  const M=window.SFMAP, bounds=[M.W,M.E,M.S,M.N], MIN=60000, HOUR=60*MIN;
  const coverage=new Map(), requests=new Map(), listings=new Map();
  let worker, nextId=0;
  function work(input) {
    if (!worker) {
      worker=new Worker('scan-worker.js?v=3');
      worker.onmessage=({data})=>{
        const req=requests.get(data.id);
        if (!req) return;
        requests.delete(data.id);
        if (data.error) req.reject(Error(data.error)); else req.resolve(data);
      };
      worker.onerror=()=>{
        for (const req of requests.values()) req.reject(Error('Satellite reader unavailable'));
        requests.clear(); worker.terminate(); worker=null;
      };
    }
    const id=++nextId;
    return new Promise((resolve,reject)=>{ requests.set(id,{resolve,reject}); worker.postMessage({...input,bounds,id}); });
  }
  const pad=n=>String(n).padStart(2,'0');
  async function files(base,prefix) {
    const key=base+prefix, cached=listings.get(key);
    if (cached && Date.now()-cached.at<45000) return cached.list;
    let token='', list=[];
    do {
      const query=new URLSearchParams({'list-type':'2',prefix});
      if (token) query.set('continuation-token',token);
      const r=await fetch(base+'?'+query,{cache:'no-store',signal:AbortSignal.timeout(12000)});
      if (!r.ok) throw Error('NOAA listing HTTP '+r.status);
      const doc=new DOMParser().parseFromString(await r.text(),'text/xml');
      if (doc.querySelector('parsererror')) throw Error('Invalid NOAA catalog');
      for (const item of doc.querySelectorAll('Contents')) list.push({key:item.querySelector('Key').textContent,size:Number(item.querySelector('Size').textContent)});
      token=doc.querySelector('NextContinuationToken')?.textContent;
    } while (token);
    if (listings.size>=48) listings.delete(listings.keys().next().value);
    listings.set(key,{at:Date.now(),list});
    return list;
  }
  async function catalog(hour,sector) {
    const d=new Date(hour), year=d.getUTCFullYear();
    const day=String(1+Math.floor((hour-Date.UTC(year,0,1))/86400000)).padStart(3,'0');
    const type=sector==='conus'?'C':'M', product='ABI-L2-CMIP'+type;
    const prefix=product+'/'+year+'/'+day+'/'+pad(d.getUTCHours())+'/OR_'+product+(type==='M'?sector.slice(-1):'')+'-M6C';
    const groups=await Promise.all(['02','07','13'].map(b=>files(GOES,prefix+b+'_G18_')));
    const scans=new Map();
    groups.forEach((group,i)=>{for (const file of group) {
      // A minute can contain multiple starts. Only join identical acquisition IDs.
      const start=file.key.match(/_s(\d{14})_/)[1];
      const ms=hour+Number(start.slice(9,11))*MIN+Number(start.slice(11,13))*1000;
      if (!scans.has(start)) scans.set(start,[]);
      scans.get(start)[i]={...file,ms};
    }});
    return [...scans.values()].filter(f=>f[0]&&f[1]&&f[2]).map(f=>({
      sector,ms:f[2].ms,slot:new Date(f[2].ms).toISOString(),sat:new Date(f[2].ms).toISOString(),
      goes:f.map(b=>b.key),sizes:f.map(b=>b.size),header:f[2],direct:true
    }));
  }
  async function verified(ref) {
    if (ref.sector==='conus') return true;
    const key=ref.header.key;
    if (!coverage.has(key)) {
      if (coverage.size>=360) coverage.delete(coverage.keys().next().value);
      coverage.set(key,work({header:ref.header}).then(r=>r.covered).catch(e=>{coverage.delete(key);throw e;}));
    }
    return coverage.get(key);
  }
  async function radarCatalog(hour) {
    const iso=new Date(hour).toISOString(), day=iso.slice(0,10).replaceAll('-','');
    const root='CONUS/MergedBaseReflectivityQC_00.50/'+day+'/MRMS_MergedBaseReflectivityQC_00.50_'+day+'-'+iso.slice(11,13);
    return (await files(MRMS,root)).map(f=>{
      const t=f.key.match(/-(\d\d)(\d\d)(\d\d)\.grib2/);
      return {key:f.key,ms:hour+Number(t[2])*MIN+Number(t[3])*1000};
    });
  }
  let temperatures=[], tempUpdated=0;
  async function stationReports(end) {
    if (Date.now()-tempUpdated<5*MIN) return temperatures;
    const start=new Date(end-3*HOUR).toISOString(), finish=new Date(end).toISOString();
    for (const station of ['KSFO','KOAK']) {
      try {
        const query=new URLSearchParams({start,end:finish,limit:'60'});
        const r=await fetch('https://api.weather.gov/stations/'+station+'/observations?'+query,{signal:AbortSignal.timeout(4500)});
        if (!r.ok) continue;
        const readings=(await r.json()).features.map(f=>f.properties).filter(p=>Number.isFinite(p.temperature?.value));
        if (readings.length) {
          temperatures=readings.map(p=>({id:station,time:p.timestamp,c:p.temperature.value})).sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
          tempUpdated=Date.now();break;
        }
      } catch (_) {}
    }
    return temperatures;
  }
  // Bridge archive delays beyond the rapid feed with five-minute regional scans.
  const regionalHours = new Map();
  async function regionalHour(hour) {
    if (!regionalHours.has(hour)) {
      const batch = Promise.all([catalog(hour,'conus'), radarCatalog(hour).catch(()=>[])])
        .then(([refs,echoes]) => {
          echoes.sort((a,b) => b.ms-a.ms);
          return refs.map(ref => {
            const echo = echoes.find(r => r.ms <= ref.ms && ref.ms-r.ms <= 6*MIN);
            return echo ? {...ref, radar:new Date(echo.ms).toISOString(), mrms:echo.key} : ref;
          });
        }).catch(error => { regionalHours.delete(hour); throw error; });
      regionalHours.set(hour,batch);
    }
    return regionalHours.get(hour);
  }

  async function list(after,live,onNewest) {
    const end=+live.tSat, start=Math.max(after,end-HOUR);
    if (!Number.isFinite(end) || end-start<25000) return [];
    const hours=[];
    for (let h=Math.floor((start-6*MIN)/HOUR)*HOUR;h<=end;h+=HOUR) hours.push(h);
    const sectors=live.sector==='mesoscale-2'?['mesoscale-2','mesoscale-1','conus']:['mesoscale-1','mesoscale-2','conus'];
    const [groups,radar,stations]=await Promise.all([
      Promise.all(hours.filter(h=>h+HOUR>start).flatMap(h=>sectors.map(s=>catalog(h,s)))),
      Promise.all(hours.map(radarCatalog)).then(a=>a.flat().sort((a,b)=>b.ms-a.ms)).catch(()=>[]), stationReports(end)
    ]);
    const byMinute=new Map();
    for (const ref of groups.flat()) {
      if (ref.ms<=start || ref.ms>=end-1000) continue;
      const minute=Math.floor(ref.ms/MIN);
      if (!byMinute.has(minute)) byMinute.set(minute,[]);
      byMinute.get(minute).push(ref);
    }
    const minutes = [...byMinute.keys()].sort((a,b) => b-a);
    const result = [];
    let announced = false;
    // Verify the newest block first so the first two arrow presses needn't wait for the hour.
    for (let i=0; i<minutes.length; i+=6) {
      await Promise.all(minutes.slice(i,i+6).map(async minute => {
        for (const ref of byMinute.get(minute)) {
          if (!await verified(ref)) continue;
          const echo=radar.find(r=>r.ms<=ref.ms && ref.ms-r.ms<=6*MIN);
          if (echo) { ref.radar=new Date(echo.ms).toISOString(); ref.mrms=echo.key; }
          ref.station=stations.find(s=>Date.parse(s.time)<=ref.ms && ref.ms-Date.parse(s.time)<=2*HOUR) || null;
          result.push(ref); break;
        }
      }));
      if (!announced && result.length >= 2) {
        onNewest?.([...result].sort((a,b) => a.ms-b.ms));
        announced = true;
      }
    }
    if (after && after < start) {
      const oldest = Math.max(after,end-24*HOUR);
      for (const hour of regionalHours.keys()) if (hour+HOUR <= oldest) regionalHours.delete(hour);
      for (let hour=Math.floor(oldest/HOUR)*HOUR; hour<=start; hour+=HOUR) {
        const refs = await regionalHour(hour).catch(()=>[]);
        result.push(...refs.filter(ref => ref.ms > oldest && ref.ms <= start));
      }
    }
    return result.sort((a,b)=>a.ms-b.ms);
  }
  async function readBands(ref) {
    return (await work({keys:ref.goes,sizes:ref.sizes})).bands;
  }

  // Use the actual CMI filename: the archive display slot can differ from its acquisition.
  async function cloudProducts(ref) {
    const c13=ref.goes[2], start=c13.match(/_s(\d{14})_/)[1];
    const groups=await Promise.all(['ACTP','ACHA'].map(product=>{
      const prefix=c13.replaceAll('CMIP',product).replace(/-M6C13_G18_.+$/, '-M6_G18_');
      return files(GOES,prefix);
    }));
    const pair=groups.map(group=>group.findLast(file=>file.key.includes('_s'+start+'_')));
    return pair.every(Boolean) ? pair : null;
  }

  async function readCloudTop(ref) {
    const pair=await cloudProducts(ref);
    if (!pair) return null;
    const keys=pair.map(file=>file.key);
    const {bands}=await work({cloudTop:true,keys,sizes:pair.map(file=>file.size)});
    return {phase:bands[0],height:bands[1],keys};
  }

  const maxAge = sector => (sector === 'conus' ? 18 : 4) * MIN;
  let lastScan;
  async function latest(now = Date.now()) {
    const sectors = ['mesoscale-1','mesoscale-2','conus'];
    const jobs = [];
    for (const sector of sectors) {
      const firstHour = Math.floor((now-maxAge(sector))/HOUR)*HOUR;
      for (let hour=firstHour; hour<=now; hour+=HOUR) jobs.push(catalog(hour,sector));
    }
    const results = await Promise.allSettled(jobs);
    const candidates = results.filter(r=>r.status==='fulfilled').flatMap(r=>r.value);
    if (lastScan) candidates.push(lastScan.ref);
    const fresh = candidates.filter(ref=>ref.ms<=now && now-ref.ms<=maxAge(ref.sector));
    fresh.sort((a,b)=>b.ms-a.ms || Number(a.sector==='conus')-Number(b.sector==='conus'));
    let failure, fallback;
    for (const ref of fresh) {
      if (lastScan?.cloudTop && ref.header.key === lastScan.ref.header.key) return lastScan;
      try {
        if (!await verified(ref)) continue;
        fallback ||= ref;
        const cloudTop = await readCloudTop(ref);
        if (!cloudTop) continue;
        const bands = await readBands(ref);
        lastScan = {ref,bands,cloudTop};
        return lastScan;
      } catch (e) { failure = e; }
    }
    // Keep satellite and radar available during a cloud-product outage. The
    // classifier withholds fog anywhere phase or height is unavailable.
    if (fallback) return {ref:fallback,bands:await readBands(fallback),cloudTop:null};
    throw failure || Error('No recent complete NOAA scan covers San Francisco');
  }
  return {list,latest,readBands,readCloudTop,maxAge};
})();
