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
    llToUV:(lat,lon)=>[lat,lon], fitZoom:()=>1, cam:{z:8}, landingAt:()=>({lat:37.75,lon:-122.5})
  }};
  vm.runInNewContext(code, {window, fetch, AbortController, AbortSignal, URLSearchParams,
    Date:class extends Date { static now(){return now;} },
    setInterval(){}, clearInterval(){}, document:{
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

test('traffic is opt-in, follows map center, and ignores late requests after closing', async()=>{
  let complete;
  const requests = [];
  const {traffic, controls} = fixture(url=>{
    requests.push(url);
    return new Promise(resolve=>{complete = resolve;});
  });
  assert.equal(controls.trafficFlow.src,undefined);
  assert.equal(requests.length,0);
  traffic.start();
  const url = new URL(controls.trafficFlow.src);
  assert.equal(url.host,'embed.waze.com');
  assert.equal(url.searchParams.get('lat'),'37.7500');
  assert.equal(url.searchParams.get('lon'),'-122.5000');
  assert.equal(requests.length,1);
  assert.equal(new URL(requests[0]).host,'data.sf.gov');
  traffic.stop();
  complete({ok:true,json:async()=>[row]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(traffic.lines.length,0);
  assert.equal(controls.trafficFlow.src,undefined);
  assert.ok(controls.trafficDock.hidden);
});

test('a closure feed failure leaves live congestion available',async()=>{
  const {traffic,controls} = fixture(async()=>({ok:false,status:503}));
  traffic.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(controls.trafficStatus.textContent,/unavailable/);
  assert.ok(controls.trafficFlow.src);
  assert.equal(controls.trafficDock.hidden,false);
});
