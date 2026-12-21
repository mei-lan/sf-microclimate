const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require.resolve('../traffic.js'),'utf8');
const now = Date.parse('2026-12-21T18:00:00Z');
const row = {
  status:'Permitted', veh_imp:'all-lanes-closed',
  start_utc:'2026-12-21T18:00:00.000', end_utc:'2026-12-21T19:00:00.000',
  shape:{type:'LineString', coordinates:[[-122.5,37.75],[-122.4,37.76]]}
};

function fixture(fetch) {
  const controls = {};
  const window = {SFRENDER:{
    llToUV:(lat,lon)=>[lat,lon], llToScreen:(lat,lon)=>[lon,lat]
  }};
  vm.runInNewContext(code, {window, fetch, AbortController, AbortSignal, URLSearchParams,
    Date:class extends Date { static now(){return now;} },
    setInterval(){}, clearInterval(){}, setTimeout(){}, clearTimeout(){}, document:{
      addEventListener(){}, getElementById:id=>controls[id] ||= {removeAttribute(name){delete this[name];}}
    }});
  return {traffic:window.SFTraffic, controls};
}

test('only currently permitted closures draw, with full closures above lane closures', () => {
  const {traffic} = fixture();
  const lines = traffic.closures([row, {...row,status:'Application In Review'},
    {...row,veh_imp:'some-lanes-closed'}, {...row,shape:null},
    {...row,start_utc:row.end_utc}, {...row,end_utc:row.start_utc}],now);
  assert.deepEqual(Array.from(lines,l=>l.severity),['some-lanes-closed','all-lanes-closed']);
  assert.deepEqual(Array.from(lines[0].uv.slice(0,2)),[37.75,-122.5]);
});

const road = [[-122.47,37.77],[-122.47,37.78]];
const roads = {1:['1N',road],2:['1S',road],3:['101N',road]};
const sample = {start:now-10*60000,mph:{1:23,2:64,3:32}};
const district = '12/21/2026 09:50:00\n1,200,0.2,23,88,1,23,,0,40,100\n2,555,0.1,64,110,2,64,,0,40,50\n3,100,0.2,35,80,1,35,,0,40,0';
const response = data=>({ok:true,json:async()=>data,text:async()=>district});
const settle = () => new Promise(resolve=>setImmediate(resolve));

test('draw slowest last at low zoom, excluding missing, invalid and stale observations',()=>{
  const {traffic}=fixture();
  const lines=traffic.speeds(sample,roads,now);
  assert.deepEqual(Array.from(lines,l=>l.severity),['fast','medium','slow']);
  assert.equal(traffic.speeds({...sample,mph:{1:null,2:-4,3:NaN,99:55}},roads,now).length,0);
  assert.equal(traffic.speeds(sample,roads,now+21*60000).length,0);
  assert.equal(traffic.speeds(sample,roads,now-8*60000).length,0);
});

test('traffic is opt-in, uses one map, and ignores late requests after closing',async()=>{
  const requests=[];
  let resolve;
  const pending=new Promise(done=>{resolve=done;});
  const {traffic,controls}=fixture(async url=>{
    requests.push(url);
    if (url.includes('freeways.json')) return response(roads);
    if (url.includes('data.sf.gov')) return response([row]);
    return pending;
  });
  assert.equal(requests.length,0);
  traffic.start();
  await settle();
  assert.equal(requests.length,3);
  assert.equal(traffic.lines.length,1);
  assert.ok(!requests.some(url=>/waze|key=/i.test(url)));
  assert.doesNotMatch(fs.readFileSync(require.resolve('../index.html'),'utf8'),/iframe|trafficDock|trafficKey/i);
  traffic.stop();
  resolve(response(sample));
  await settle();
  assert.equal(traffic.lines.length,0);
  assert.ok(controls.trafficInfo.hidden);
});

test('road speed remains visible when permits fail, and tap separates directions',async()=>{
  const {traffic,controls}=fixture(async url=>{
    if (url.includes('freeways.json')) return response(roads);
    if (url.includes('data.sf.gov')) return {ok:false};
    return response({...sample,mph:{1:23,2:64}});
  });
  traffic.start();
  await settle();
  assert.equal(traffic.lines.length,2);
  assert.match(controls.trafficStatus.textContent,/Caltrans.*Closures unavailable/);
  assert.ok(traffic.inspect(-122.47,37.775));
  assert.match(controls.trafficInfo.textContent,/CA 1.*NB 23 mph.*SB 64 mph/);
  assert.ok(!traffic.inspect(0,0));
});

test('permits remain visible when speed source fails',async()=>{
  const {traffic,controls}=fixture(async url=>url.includes('data.sf.gov')?response([row]):{ok:false});
  traffic.start();
  await settle();
  assert.equal(traffic.lines.length,1);
  assert.match(controls.trafficStatus.textContent,/speeds unavailable/);
});

test('PeMS timestamps use San Francisco time and entirely imputed readings are skipped',()=>{
  const {traffic}=fixture();
  const sf=traffic.parseDistrict(district,roads,now);
  assert.equal(sf.start,now-10*60000);
  assert.deepEqual({...sf.mph},{1:23,2:64});
  assert.throws(()=>traffic.parseDistrict(district,roads,now+25*60000),/recent/);
  assert.throws(()=>traffic.parseDistrict(district,roads,now-15*60000),/recent/);
  assert.throws(()=>traffic.parseDistrict(district+'\n2,4,5',roads,now),/format/);
  const summer=Date.parse('2026-07-04T17:00:00Z');
  assert.equal(traffic.parseDistrict(district.replace('12/21','07/04'),roads,summer).start,summer-10*60000);
});
