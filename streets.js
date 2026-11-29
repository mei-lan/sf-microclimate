// Street-level destinations for the pixel map. Coordinates use the map's own projection.
window.SFStreets = (() => {
  const R=window.SFRENDER, grid=new Map(), spots=[];
  const guide=document.getElementById('streetGuide'), ctx=guide.getContext('2d');
  const bucket=n=>Math.floor(n*1000);
  let pending, lastGuide='', streetNames;
  async function json(file) {
    const response=await fetch(file);
    if(!response.ok) throw Error('Street data unavailable');
    return response.json();
  }
  function load() {
    if(!pending) pending=json('street-spots.json?v=2').then(data=>{
      for(const rows of [data.cameras,data.streets]) for(const [a,b,id,streetId] of rows) {
        const p={lat:a/1e5,lon:b/1e5};
        if(rows===data.cameras) {p.pic=id;p.street=data.names[streetId];}
        else p.street=data.names[id];
        const key=bucket(p.lat)+'/'+bucket(p.lon);
        if(!grid.has(key)) grid.set(key,[]);
        grid.get(key).push(p); spots.push(p);
      }
    }).catch(err=>{pending=null; throw err;});
    return pending;
  }
  function nearest(at,limit) {
    if(!at) return null;
    let best=null,score=Infinity;
    const dy=limit/111130, dx=limit/88000;
    for(let y=bucket(at.lat-dy);y<=bucket(at.lat+dy);y++)
      for(let x=bucket(at.lon-dx);x<=bucket(at.lon+dx);x++) {
        const cell=grid.get(y+'/'+x);
        if(!cell) continue;
        for(const p of cell) {
          const d=Math.hypot((p.lat-at.lat)*111130,(p.lon-at.lon)*88000);
          // Prefer a known public camera when it is only a few metres off the street sample.
          const ranked=d-(p.pic?8:0);
          if(d<=limit && ranked<score) {score=ranked;best=p;}
        }
      }
    return best;
  }
  function draw(held,mode) {
    guide.hidden=!held;
    if(!held) {lastGuide='';return;}
    const w=innerWidth,h=innerHeight,cam=R.cam;
    const signature=[w,h,cam.x,cam.y,cam.z,devicePixelRatio,mode,spots.length].join('/');
    if(lastGuide===signature) return;
    lastGuide=signature; guide.width=w; guide.height=h;
    const spacing=cam.z/(devicePixelRatio||1)<2?9:6, cols=Math.ceil(w/spacing);
    const occupied=new Uint8Array(cols*Math.ceil(h/spacing));
    ctx.fillStyle='#69d4cd';ctx.strokeStyle='#174e55';
    // Camera points come first, so a street won't cover one at overview zoom.
    for(const p of spots) {
      const [x,y]=R.llToScreen(p.lat,p.lon,0,mode);
      if(x<0 || y<0 || x>=w || y>=h) continue;
      const k=Math.floor(y/spacing)*cols+Math.floor(x/spacing);
      if(occupied[k]) continue;
      occupied[k]=1;
      const size=p.pic?3:2,l=Math.round(x)-1,t=Math.round(y)-1;
      ctx.fillRect(l,t,size,size);ctx.strokeRect(l-.5,t-.5,size+1,size+1);
    }
  }
  const suffix={street:'st',avenue:'ave',drive:'dr',boulevard:'blvd',terrace:'ter',court:'ct',lane:'ln',place:'pl',road:'rd',circle:'cir',highway:'hwy',alley:'aly',plaza:'plz'};
  function normal(text) {
    return text.toLowerCase().replace(/[.’']/g,'').replace(/\b0+(\d+(?:st|nd|rd|th))\b/g,'$1').trim().split(/\s+/).map(w=>suffix[w]||w).join(' ');
  }
  let lookupId=0;
  // The Census geocoder supports JSONP for cross-origin browser lookups.
  function census(input) {
    return new Promise((resolve,reject)=>{
      const name='sfCensusAddress'+(++lookupId), script=document.createElement('script');
      const done=()=>{clearTimeout(timeout);script.remove();delete window[name];};
      const fail=()=>{done();reject(Error('Address service unavailable'));};
      const timeout=setTimeout(fail,10000);
      window[name]=data=>{
        done();
        const matches=(data?.result?.addressMatches||[]).map(m=>({
          label:m.matchedAddress.split(',').slice(0,2).join(',').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase()),
          lat:m.coordinates.y,lon:m.coordinates.x
        })).filter(p=>p.lat>=SFMAP.S&&p.lat<=SFMAP.N&&p.lon>=SFMAP.W&&p.lon<=SFMAP.E);
        resolve(matches);
      };
      const address=/\b(ca|california)\b|\b9\d{4}\b/i.test(input)?input:input+', CA';
      script.src='https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?'+new URLSearchParams({
        address,benchmark:'Public_AR_Current',format:'jsonp',callback:name});
      script.onerror=fail;document.head.append(script);
    });
  }
  async function search(input,readTile) {
    const text=normal(input.replace(/,.*$/,'').replace(/\s+san francisco\b.*$/i,''));
    const match=/^(\d+[a-z]?(?:-\d+[a-z]?)?)\s+(.+)$/.exec(text);
    if(!match) throw Error('Enter a house number and street.');
    const locality=input.split(',').slice(1).join(' ').trim();
    if(locality && !/^(san francisco|sf|ca(?:lifornia)?)(?:\W|$)/i.test(locality)) return census(input);
    if(!streetNames) streetNames=json('address-streets.json?v=1').catch(e=>{streetNames=null;throw e;});
    const index=await streetNames, keys=new Set();
    const matchesStreet=s=>s===match[2] || s.startsWith(match[2]+' ');
    for(const [name,tiles] of Object.entries(index)) if(matchesStreet(normal(name))) for(const t of tiles) keys.add(t);
    const found=new Map();
    await Promise.all([...keys].map(async key=>{
      const [x,y]=key.split('_').map(Number);
      for(const [dx,dy,label] of await readTile(key)) {
        const n=normal(label);
        if(!n.startsWith(match[1]+' ')||!matchesStreet(n.slice(match[1].length+1))) continue;
        const lat=(y*2000+dy)/1e5, lon=(x*2000+dx)/1e5;
        if(lat<SFMAP.S||lat>SFMAP.N||lon<SFMAP.W||lon>SFMAP.E) continue;
        found.set(label+'/'+lat+'/'+lon,{label,lat,lon});
      }
    }));
    const result=[...found.values()].sort((a,b)=>a.label.localeCompare(b.label));
    const exact=result.filter(p=>normal(p.label)===text);
    if(exact.length || result.length) return exact.length?exact:result;
    return census(input);
  }
  function showView(at,openPhoto=false) {
    const isPhoto=openPhoto && at.pic, ll=at.lat+','+at.lon;
    const params=new URLSearchParams({api:1,map_action:'pano',viewpoint:ll});
    if(at.heading!=null) params.set('heading',at.heading);
    const maps='https://www.google.com/maps/@?'+params;
    const photo='https://api.panoramax.xyz/?'+new URLSearchParams({focus:'pic',pic:at.pic||''});
    const viewer=document.getElementById('streetViewer'), link=document.getElementById('streetLink');
    viewer.title=isPhoto?'Public street photo on Panoramax':'Google Street View near the drop point';
    viewer.src=isPhoto?photo:'https://maps.google.com/maps?'+new URLSearchParams({layer:'c',cbll:ll,cbp:'11,'+(at.heading||0)+',0,0,0',output:'svembed'});
    link.href=isPhoto?photo:maps;link.textContent=isPhoto?'Open Panoramax ↗':'Open Google Maps ↗';
    const toggle=document.getElementById('streetAlternative');
    toggle.hidden=!at.pic;toggle.textContent=isPhoto?'Google Street View':'Exact camera photo';
    toggle.onclick=()=>showView(at,!isPhoto);
  }
  return {load,nearest,draw,search,showView,get ready(){return spots.length>0;}};
})();
