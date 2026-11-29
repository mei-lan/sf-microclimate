const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

test('uses the completed, quality-checked swell spectrum at the selected time',async()=>{
  const window={};
  const axes='waveTime[3]\n10000, 11800, 13600\n\nwaveFrequency[4]\n0.04, 0.06, 0.08, 0.2';
  const block=(name,rows)=>name+'\n'+rows.join('\n');
  const data=[
    block('waveTimeBounds[3][2]',['[0], 10000, 11800','[1], 11800, 13600','[2], 13600, 15400']),
    block('waveFlagPrimary[3]',['1, 1, 4']),
    block('waveFrequencyFlagPrimary[3]',['4, 1, 1']),
    block('waveBandwidth[3]',['0.02, 0.02, 0.02']),
    block('waveEnergyDensity.waveFrequency[3]',['0.04, 0.06, 0.08']),
    block('waveEnergyDensity.waveEnergyDensity[3][3]',['[0], 90, 1, 2','[1], 90, 3, 1','[2], 90, 3, 1']),
    block('waveMeanDirection.waveMeanDirection[3][3]',['[0], 5, 290, 260','[1], 5, 290, 260','[2], 5, 290, 260'])
  ].join('\n\n');
  const fetch=async url=>({ok:true,text:async()=>'Dataset {}\n--------------\n'+(url.includes('waveTimeBounds')?data:axes)});
  vm.runInNewContext(fs.readFileSync(require.resolve('../swell.js'),'utf8'),{window,fetch,AbortSignal});
  const {at,beach}=window.SFSwell;
  at(12000000);
  await new Promise(r=>setImmediate(r));
  assert.equal(at(11799999),null);
  const swell=at(11800000);
  assert.equal(swell.from,260);
  assert.equal(swell.period,12.5);
  assert.ok(swell.across>0 && swell.along>0);
  assert.ok(at(13600000).along<0);
  assert.equal(at(15400000),null); // rejected sample supersedes previous sample
  assert.equal(at(24900000),null);
  assert.equal(at(12800000),swell); // scrub back
  const map={W:-122.62,E:-122.35,N:37.8775,S:37.6645,NC:108};
  const u=lon=>(lon-map.W)/(map.E-map.W)*map.NC;
  const v=lat=>(map.N-lat)/(map.N-map.S)*map.NC;
  const coast=u(-122.510), surf=beach(map,x=>x<coast);
  assert.equal(surf(u(-122.4),v(37.757),0,swell,4),-1);
  assert.equal(surf(coast,v(37.80),0,swell,4),-1);
  const crest=t=>{
    let best=-1, position;
    for (let x=coast-1.86;x<coast-1.04;x+=0.005) {
      const light=surf(x,v(37.757),t,swell,4);
      if (light>best) {best=light;position=x;}
    }
    return [position,best];
  };
  // At the same spot, crests recur at the measured period. Between crests,
  // the peak moves east toward the beach on this west-facing coastline.
  let eastward=false;
  for (let t=0;t<swell.period;t+=0.25) {
    const [x,h]=crest(t), [next,nextH]=crest(t+0.5);
    if (h>0.1 && nextH>0.1 && next>x+0.02 && next<x+0.12) {
      assert.ok(surf(x,v(37.757),t+swell.period,swell,4)>0); eastward=true; break;
    }
  }
  assert.ok(eastward);
});
