const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = {};
const document = {createElement() {
  return {getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(4*w*h)}),
    putImageData(){},
  })};
}};
const load = name => vm.runInNewContext(fs.readFileSync(require.resolve('../'+name), 'utf8'), {window,document,atob});
for (const file of ['map-data.js','tiles/manifest.js','luts.js','weather.js','routes.js','replay.js','replay-rain.js']) load(file);
const M = window.SFMAP;
const towns = [[37.77,-122.44],[37.6645,-122.4],[37.616,-122.386],[37.565,-122.324],
  [37.486,-122.232],[37.444,-122.16],[37.4,-122.12]];

test('old SF scale, full terrain pyramid and weather cells extend through Palo Alto',()=>{
  assert.ok(Math.abs((M.E-M.W)/M.NC - .27/108)<1e-10);
  assert.ok(Math.abs((M.N-M.S)/M.NC - .213/108)<1e-10);
  assert.equal(window.SFWX.WG, M.NC/2);
  assert.equal(window.SFREPLAY.grid, window.SFWX.WG);
  for (const [lat,lon] of towns) {
    const u=(lon-M.W)/(M.E-M.W)*M.NC, v=(M.N-lat)/(M.N-M.S)*M.NC;
    assert.ok(u>=0 && v>=0 && u<M.NC && v<M.NC);
    for (const s of [1,2,4]) {
      const level = window.SFLEVELS[s];
      assert.equal(level.W,M.CW*s);
      assert.equal(level.H,M.CH*s);
      const tx=Math.floor((M.OX+4*(u-v))*s/512), ty=Math.floor((M.TOP+2*(u+v))*s/512);
      assert.ok(level.tiles.includes(tx+'_'+ty));
      assert.ok(fs.existsSync(require.resolve('../tiles/'+s+'/'+tx+'_'+ty+'.js')));
    }
  }
});

test('both directions on 101 and 280 have connected animation and measured segments across the old edge',()=>{
  const sensors = Object.values(require('../freeways.json'));
  const roads = require('../arteries.json');
  for(const [route,name] of [['101','US 101'],['280','I-280']]) {
    for(const dir of ['N','S']) {
      const sign = dir==='N' ? 1 : -1;
      const paths=sensors.filter(([r])=>r===route+dir).map(([,line])=>line);
      assert.ok(paths.some(line=>sign*(line[0][1]-37.6645)<0 && sign*(line.at(-1)[1]-37.6645)>0));
      assert.ok(paths.some(line=>Math.abs(line[0][1]-37.44)<.03));
      assert.ok(roads.some(([,label,,coords])=>label===name &&
        sign*(coords[1]-(-10550))<0 && sign*(coords.at(-1)-(-10550))>0));
    }
  }
});

test('Caltrain and SamTrans routes are selectable using regional vehicle IDs',()=>{
  for (const route of ['CT:Local Weekday','CT:Local Weekend','SM:ECR']) {
    assert.ok(window.SFROUTES[route].lines.some(line=>line.some((x,i)=>i%2===0 && Math.abs(x-37.444)<.01 && Math.abs(line[i+1]+122.16)<.012)));
  }
});

test('archived MRMS covers the full Peninsula and rejects a city-only crop',async()=>{
  const wx=window.SFWX, r=window.SFREPLAY_RAIN;
  const frame=await wx.archivedRadar(r);
  assert.equal(frame.rain.length, wx.WG**2);
  assert.ok(frame.dbz.every(Number.isFinite));
  assert.ok(frame.rain.slice(-wx.WG*25).some(x=>x>0));
  await assert.rejects(wx.archivedRadar({...r,echo:Buffer.alloc(29*24).toString('base64')}),/does not cover/);
});

test('satellite replay has co-registered visible, thermal and cloud data for the larger map',()=>{
  const wx=window.SFWX, r=window.SFREPLAY, size=wx.WG*5;
  const png=Buffer.from(r.bands,'base64'), {gunzipSync}=require('node:zlib');
  assert.equal(png.readUInt32BE(16),size);
  assert.equal(png.readUInt32BE(20),size);
  assert.equal(gunzipSync(Buffer.from(r.thermal,'base64')).length,8*size*size);
  assert.equal(gunzipSync(Buffer.from(r.cloudTop,'base64')).length,5*wx.WG*wx.WG);
});

test('live satellite samples stay on the original cell spacing beyond the SF boundary',async()=>{
  const wx=window.SFWX, size=wx.WG*5;
  const band=new Float32Array(size*size);
  for(let j=0;j<size;j++) band.fill(270+j/100,j*size,(j+1)*size);
  window.SFRECENT={
    readBands:async()=>[new Float32Array(band.length),band,band],
    readCloudTop:async()=>null,
  };
  const slot='2026-12-25T18:30:00Z';
  const w=await wx.archiveFrame({slot,sat:slot,direct:true});
  for (const [lat,lon] of [...towns,[37.667,-122.41],[37.661,-122.41]]) {
    const j=Math.floor((M.N-lat)/(.213/54)), i=Math.floor((lon-M.W)/(.27/54));
    assert.ok(Math.abs(w.raw.T13[j*wx.WG+i] - (270+(j*5+2)/100))<.0001);
  }
});

test('South Bay vehicles resolve to their own bus, light rail and shuttle routes',()=>{
  const routes=window.SFROUTES;
  for(const key of ['SC:22','SC:Rapid 522','SC:89','SC:Orange Line','MV:A - AM']) {
    const route=routes[key];
    assert.ok(route.lines.some(line=>line.some((lat,i)=>i%2===0 && lat>=M.S && lat<37.5 &&
      line[i+1]>=M.W && line[i+1]<=M.E)),key);
  }
  assert.ok(routes['SC:Orange Line'].rail);
  assert.notEqual(routes['SC:22'].name,routes['22'].name);
});

test('live VTA and Mountain View vehicles use regional IDs, agency names and rail icons',async()=>{
  const local = { SFMAP:M };
  const entries = [['SC:22',3],['SC:Orange Line',0],['MV:A - AM',3]];
  const feed = {
    last_updated_time_ms:Date.now(),
    vehicle_route_cache:Object.fromEntries(entries.map(([id,type])=>[id,{route_type:type}])),
    vehicle_positions:entries.map(([id])=>({
      position:{latitude:37.40,longitude:-122.08},trip:{route_id:id},
    })),
  };
  let poll;
  vm.runInNewContext(fs.readFileSync(require.resolve('../transit.js'),'utf8'),{
    window:local,document:{addEventListener(){},removeEventListener(){}},
    AbortController,clearTimeout(){},setTimeout(fn,ms){ if(ms===0) poll=fn; },
    fetch:async url=>url.includes('/bus/') ? {ok:true,text:async()=>JSON.stringify(feed)} : {status:204},
  });
  local.SFTRANSIT.start();
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  local.SFTRANSIT.stop();
  const vehicles=local.SFTRANSIT.vehicles();
  assert.deepEqual(Array.from(vehicles,v=>[v.route,v.title,v.kind]),[
    ['SC:22','VTA 22','bus'],['SC:Orange Line','VTA Orange Line','lrv'],['MV:A - AM','Mountain View A - AM','bus'],
  ]);
  assert.equal(local.SFTRANSIT.vehicles(Date.now()+181000).length,0);
});
