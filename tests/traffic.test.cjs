const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require.resolve('../traffic.js'),'utf8');
const now = Date.parse('2026-12-21T18:00:00Z');
const row = {
  street:'VETERANS BLVD', status:'Permitted', veh_imp:'all-lanes-closed',
  start_utc:'2026-12-21T18:00:00.000', end_utc:'2026-12-21T19:00:00.000',
  shape:{type:'LineString', coordinates:[[-122.5,37.75],[-122.4,37.76]]}
};

function fixture(fetch, motion={matches:false}, preferences=new Map()) {
  const controls = {};
  let clock=now;
  const window = {matchMedia:()=>motion,SFRENDER:{
    coveredRoad:()=>false, llToUV:(lat,lon)=>[lat,lon], roadXY:(lat,lon)=>[(lon+122.44)*1800,(lat-37.77)*2100], llToScreen:(lat,lon)=>[lon,lat]
  }};
  const localStorage={getItem:key=>preferences.get(key),setItem:(key,value)=>preferences.set(key,value)};
  vm.runInNewContext(code, {window, localStorage, innerWidth:390,innerHeight:844,fetch, AbortController, AbortSignal, URLSearchParams,
    Date:class extends Date { static now(){return clock;} },
    setInterval(){}, clearInterval(){}, setTimeout(){}, clearTimeout(){}, document:{
      addEventListener(){}, createElement:()=>({style:{}}),
      getElementById:id=>controls[id] ||= {children:[],replaceChildren(){this.children=[];},
        appendChild(el){this.children.push(el);},setAttribute(key,value){this[key]=value;},
        removeAttribute(name){delete this[name];}}
    }});
  return {traffic:window.SFTraffic, renderer:window.SFRENDER, controls, tick:ms=>{clock+=ms;}};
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

test('the traffic module waits for start and ignores late requests after closing',async()=>{
  const requests=[];
  let resolve;
  const pending=new Promise(done=>{resolve=done;});
  const {traffic,controls}=fixture(async url=>{
    requests.push(url);
    if (url.includes("arteries.json")) return response([]);
    if (url.includes('freeways.json')) return response(roads);
    if (url.includes('data.sf.gov')) return response([row]);
    return pending;
  });
  assert.equal(requests.length,0);
  traffic.start();
  await settle();
  assert.equal(requests.length,4);
  assert.equal(traffic.lines.length,0);
  assert.ok(controls.closureLegend.hidden);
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
  assert.equal(controls.speedLegend.hidden,false);
  assert.match(controls.trafficStatus.textContent,/Caltrans.*Closures unavailable/);
  assert.ok(traffic.inspect(-122.47,37.775));
  assert.match(controls.trafficInfo.textContent,/CA 1.*NB 23 mph.*SB 64 mph/);
  assert.ok(!traffic.inspect(0,0));
});

test('permits stay hidden when the speed source fails',async()=>{
  const {traffic,controls}=fixture(async url=>url.includes('data.sf.gov')?response([row]):{ok:false});
  traffic.start();
  await settle();
  assert.equal(traffic.lines.length,0);
  assert.ok(controls.closureLegend.hidden);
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

function coveredFixture(records) {
  return fixture(async url=>{
    if (url.includes('freeways.json')) return response({1:['1N',row.shape.coordinates]});
    if (url.includes('arteries.json')) return response([]);
    if (url.includes('data.sf.gov')) return response(records);
    return response(sample);
  });
}

test('a purple tap shows a scheduled reopening in Pacific time and stays dismissible',async()=>{
  const permit={...row,from_st:'A ST',to_st:'B ST',case_name:'Winter Walk 2026',
    type:'Special Event',end_utc:'2026-12-31T02:00:00.000'};
  const {traffic,controls}=coveredFixture([permit]);
  traffic.start();
  await settle();
  const line=traffic.lines.find(l=>l.permit);
  line.pixels=[124,426]; line.radius=2;
  assert.ok(traffic.inspect(129,430));
  assert.equal(controls.closureStreet.textContent,'Veterans Blvd · A St to B St');
  assert.match(controls.closureDetails.textContent,/Street closed · Winter Walk 2026\nScheduled reopening Dec 30, 2026.*6:00 PM PT/);
  assert.equal(controls.closureInfo.hidden,false);
  controls.closureClose.onclick();
  assert.ok(controls.closureInfo.hidden);
  traffic.inspect(124,426);
  traffic.stop();
  assert.ok(controls.closureInfo.hidden);
});

test('overlapping lane permits show work hours, unknown reasons and permit ends',async()=>{
  const permit={...row,cnn:'ABC',type:'Special Traffic Permit',case_name:'A CONTRACTOR',veh_imp:'some-lanes-closed'};
  const detail={...permit,info:'to perform:sewer repair   location: oak st  date/time: dec 21 (mon)10:00 am to 2:00 pm  lane requirements: other'};
  const {traffic,controls}=coveredFixture([detail,detail,{...permit,info:'no detail available'}]);
  traffic.start();
  await settle();
  assert.ok(traffic.inspect(-122.45,37.755));
  const text=controls.closureDetails.textContent;
  assert.match(text,/Lane closure · Sewer repair/);
  assert.match(text,/10:00 AM to 2:00 PM/);
  assert.match(text,/didn’t give a reason/);
  assert.doesNotMatch(text,/CONTRACTOR|Scheduled reopening|lane requirements/i);
  assert.equal(text.match(/Permit ends/g).length,2);
  traffic.inspect(0,0);
  assert.ok(controls.closureInfo.hidden);
});

test('cars follow their own sensor speeds, stop at zero and cross boundaries continuously',()=>{
  const {traffic}=fixture();
  const [road]=traffic.buildFlow([['motorway','I-80',0,[0,0,50,0,100,0],[[0,55,1],[1,55,2]]]]);
  const car={index:0,direction:1,distance:0};
  traffic.applySpeeds([road],[{id:'1',mph:10},{id:'2',mph:50}]);
  traffic.advance(road,car,.01);
  const slow=car.distance;
  car.distance=road.legs[0].end;
  const boundary=car.distance;
  traffic.advance(road,car,.01);
  assert.ok(Math.abs(car.distance-boundary-5*slow)<1e-6);
  const stopped=car.distance;
  traffic.applySpeeds([road],[{id:'2',mph:0}]);
  traffic.advance(road,car,2);
  assert.equal(car.distance,stopped);
  traffic.applySpeeds([road],[]);
  assert.equal(road.legs[1].mph,road.legs[1].estimate);
  car.direction=-1;
  traffic.advance(road,car,.015);
  assert.ok(car.distance<boundary && car.index===0);
});

test('major road extract includes ramps and every measured station, omitting local streets',()=>{
  const {traffic}=fixture();
  const network=traffic.buildFlow(require('../arteries.json'));
  const sensors=new Set();
  assert.ok(network.some(r=>r.kind==='ramp'));
  for (const road of network) {
    assert.match(road.kind,/^(motorway|trunk|primary|secondary|ramp)$/);
    for (const leg of road.legs) {
      assert.ok(leg.end>leg.start && leg.mph>0);
      if (leg.sensor) sensors.add(String(leg.sensor));
    }
    for (const car of road.cars) {
      traffic.advance(road,car,.015);
      assert.ok(car.distance>=0 && car.distance<=road.length);
    }
  }
  assert.deepEqual(sensors,new Set(Object.keys(require('../freeways.json'))));
});

test('reduced motion freezes cars and full closures mask them',async()=>{
  const motion={matches:true};
  const shape=[['motorway','CA 1',0,[0,0,250,0],[[0,25,1]]]];
  const path=[[-122.44,37.77],[-122.4375,37.77]];
  const setup=async permits=>{
    const {traffic}=fixture(async url=>url.includes('arteries.json') ? response(shape) :
      url.includes('data.sf.gov') ? response(permits) : url.includes('freeways.json') ? response({1:['1N',path]}) : response(sample),motion);
    traffic.start();
    await settle();
    return t=>{
      const cars=[];
      traffic.flow(t,6,0,0,390,844,(x,y)=>cars.push([x,y]));
      return cars;
    };
  };
  const sample=await setup([]);
  const first=sample(1);
  assert.ok(first.length);
  assert.deepEqual(sample(1.1),first);
  motion.matches=false;
  assert.notDeepEqual(sample(1.2),first);
  const hidden=await setup([{...row,street:'SIDE ST',shape:{...row.shape,coordinates:path}}]);
  assert.deepEqual(hidden(1),first);
  const closed=await setup([{...row,shape:{...row.shape,coordinates:path}}]);
  assert.deepEqual(closed(1),[]);
});

test('equal speeds look equal on different bearings and 60 mph moves four times as far as 15 mph',async()=>{
  const rows=[
    ['motorway','fast',0,[0,0,1000,0],[[0,65,2]]],
    ['motorway','slow',0,[0,50,1000,50],[[0,65,1]]],
    ['motorway','vertical',0,[0,0,0,1000],[[0,65,1]]],
  ];
  const data=district.replace(',23,88',',15,88').replace(',64,110',',60,110');
  const {traffic}=fixture(async url=>url.includes('arteries') ? response(rows) :
    url.includes('freeways') ? response(roads) : url.includes('data.sf.gov') ? response([]) :
      {ok:true,text:async()=>data});
  traffic.start();
  await settle();
  function snapshot(time) {
    const cars=[];
    traffic.flow(time,8,0,0,800,800,(x,y,dx,dy,mph)=>cars.push({x,y,mph}));
    return cars;
  }
  const a=snapshot(1), b=snapshot(1+1/60);
  assert.ok(a.length>20 && a.length===b.length);
  for (const [i,p] of a.entries()) {
    const distance=Math.hypot(p.x-b[i].x,p.y-b[i].y);
    assert.ok(distance>0 && distance<1);
    assert.ok(Math.abs(distance-p.mph*.245*Math.sqrt(8)/60)<1e-5);
  }
  assert.deepEqual([...new Set(a.map(p=>p.mph))],[60,15]);
});

test('changing zoom reveals moving cars and a hidden tab does not jump ahead',async()=>{
  const rows=[['motorway','road',0,[0,0,1500,0],[[0,60,0]]]];
  const setup=async()=>{
    const {traffic}=fixture(async url=>url.includes('arteries')?response(rows):{ok:false});
    traffic.start();
    await settle();
    return (t,z)=>{
      const cars=[];
      traffic.flow(t,z,0,0,1500,600,(x,y)=>cars.push(x));
      return cars;
    };
  };
  const first=await setup(), second=await setup();
  const far=first(0,2);
  first(.04,2);
  const initial=second(0,12);
  second(.04,2);
  const near=first(.04,12);
  assert.ok(near.length>far.length);
  assert.equal(near.length,initial.length);
  const expected=.04*.245*Math.sqrt(2)/2*12*60*.92;
  assert.ok(near.every((x,i)=>Math.abs(x-initial[i]-expected)<1e-5 || x<initial[i]));
  assert.deepEqual(first(600,12),second(.12,12));
});

test('car colors use measured mph in either direction, with neutral estimates and a measured zero',()=>{
  const {traffic}=fixture();
  const net=traffic.buildFlow([
    ['motorway','US 101',0,[0,0,50,0],[[0,55,1]]],
    ['motorway','US 101',0,[50,0,0,0],[[0,55,2]]],
  ]);
  for (const [mph,band] of [[0,'slow'],[24.9,'slow'],[25,'medium'],[49.9,'medium'],[50,'fast']]) {
    traffic.applySpeeds(net,[{id:1,mph},{id:2,mph}]);
    for (const r of net) assert.equal(r.legs[0].band,band);
  }
  traffic.applySpeeds(net,[{id:2,mph:65}]);
  assert.equal(net[0].legs[0].band,'estimated');
  assert.equal(net[1].legs[0].band,'fast');
});

test('only permit sections along the measured road and direction are shown and tappable',async()=>{
  const permit={...row,street:'CA-1',direction:'northbound',shape:{...row.shape,
    coordinates:[[-122.47,37.775],[-122.47,37.785]]}};
  const cases=[permit,{...permit,direction:'SB'},{...permit,street:'SIDE ST'},
    {...permit,shape:{...row.shape,coordinates:[[-122.471,37.775],[-122.469,37.775]]}},
    {...permit,shape:{...row.shape,coordinates:[[-122.471,37.775],[-122.471,37.785]]}}];
  const {traffic,controls,tick}=fixture(async url=>url.includes('data.sf.gov')?response(cases):
    url.includes('freeways')?response({1:['1N',road]}):url.includes('arteries')?response([]):response(sample));
  traffic.start();
  await settle();
  const matches=traffic.lines.filter(l=>l.permit);
  assert.equal(matches.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(matches[0].points)),[[-122.47,37.775],[-122.47,37.78]]);
  assert.equal(controls.closureLegend.hidden,false);
  assert.ok(traffic.inspect(-122.47,37.776));
  assert.equal(controls.closureInfo.hidden,false);
  tick(21*60000);
  assert.equal(traffic.lines.length,0);
  assert.ok(controls.closureLegend.hidden && controls.closureInfo.hidden);
});

test('street names default off, load independently, coexist with neighborhoods and persist',async()=>{
  const preferences=new Map(), urls=[];
  const load=async url=>{
    urls.push(url);
    return response([['primary','Market Street',0,[0,0,450,0],[[0,25,0]]]]);
  };
  const {traffic,renderer,controls}=fixture(load,undefined,preferences);
  renderer.cam={x:0,y:0,z:6};
  renderer.llToScreen=()=>[200,420];
  assert.ok(controls.roadNames.hidden);
  assert.equal(controls.streetNames['aria-pressed'],'false');
  assert.equal(urls.length,0);
  controls.streetNames.onclick();
  await settle();
  traffic.labelRoads('',[{x:80,y:300,halfWidth:34}]);
  assert.deepEqual(urls,['arteries.json']);
  assert.equal(controls.roadNames.children[0].textContent,'Market St');
  assert.equal(traffic.active,false);
  traffic.stop();
  assert.equal(controls.roadNames.hidden,false);
  assert.equal(fixture(load,undefined,preferences).controls.roadNames.hidden,false);
  controls.streetNames.onclick();
  assert.ok(controls.roadNames.hidden);
});

test('night lights follow the road bearing, switch on reversal, and disappear under cover',async()=>{
  const rows=[['primary','Street',1,[0,0,500,0],[[0,25,0]]]];
  const {traffic,renderer,controls}=fixture(async url=>url.includes('arteries')?response(rows):{ok:false});
  renderer.cam={x:0,y:0,z:7};
  // Ground runs toward the viewer, even though the hill makes y decrease.
  renderer.roadXY=(lat,lon)=>[(lon+122.44)*1800,-(lon+122.44)*700];
  renderer.maskTraffic=()=>{};
  const paints=[];
  const ctx={beginPath(){},moveTo(){},lineTo(){},stroke(){paints.push(this.strokeStyle);},setTransform(){},clearRect(){}};
  controls.trafficCars.getContext=()=>ctx;
  traffic.start();
  await settle();
  assert.match(controls.trafficStatus.textContent,/Estimated speeds/);
  assert.ok(controls.speedLegend.hidden && controls.trafficHint.hidden);
  const directions=[];
  traffic.flow(0,7,0,0,390,844,(x,y,dx,dy,mph,major,alpha,band,approaching)=>{
    assert.equal(approaching,dx>0);
    directions.push(approaching);
  });
  assert.equal(new Set(directions).size,2);
  renderer.nightTraffic=true;
  traffic.animate(1,true);
  assert.ok(paints.includes('#fffceb') && paints.includes('#ff4239'));
  assert.match(controls.flowNote.textContent,/White lights/);
  paints.length=0;
  renderer.coveredRoad=()=>true;
  traffic.animate(2,true);
  assert.equal(paints.length,0);
  renderer.coveredRoad=()=>false;
  renderer.nightTraffic=false;
  traffic.animate(3,true);
  assert.ok(paints.includes('#fff9e6') && !paints.includes('#ff4239'));
  assert.match(controls.flowNote.textContent,/speed/);
});

test('Peninsula freeway taps name state routes and interstates',async()=>{
  for (const [route,name] of [['92','CA 92'],['380','I-380']]) {
    const {traffic,controls}=fixture(async url=>url.includes('freeways.json')
      ? response({1:[route+'E',road],2:[route+'W',road]}) : response([]));
    traffic.start();
    await settle();
    assert.ok(traffic.inspect(-122.47,37.775));
    assert.equal(controls.trafficInfo.textContent,name+' · EB 23 mph · WB 64 mph');
  }
});
