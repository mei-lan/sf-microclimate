const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = { SFMAP: {}, SFLUT: {n0q: []} };
vm.runInNewContext(fs.readFileSync(require.resolve('../weather.js'),'utf8'),{window});
const {classify} = window.SFWX;
// Marin Headlands, GOES-18 mesoscale 1, 2026-11-29 08:21:25 UTC.
const marin = {R:0, Ts:287.15, elev:-30, dbz:0, T13:279.55, T7:277.89, phase:4, height:3824.51};
// Offshore of San Francisco, GOES-18 CONUS, 2026-07-06 21:01:17 UTC.
const coastal = {R:0.44554, Ts:292.59, elev:71.78, dbz:0, T13:282.0918, T7:296.6314, phase:1, height:1032.50};

test('the Marin ice cloud remains cloud despite a strong night fog difference',()=>{
  const result = classify(marin);
  assert.equal(result.fog,0);
  assert.ok(result.cloud>0);
});

test('daytime low liquid stratus is retained',()=>{
  assert.ok(classify(coastal).fog>0.9);
});

test('phase and height each have to support low cloud, by day or night',()=>{
  for (const candidate of [marin,coastal]) {
    for (const phase of [1,2]) assert.ok(classify({...candidate,phase,height:600}).fog>0);
    for (const phase of [0,3,4,5,255,NaN]) assert.equal(classify({...candidate,phase,height:600}).fog,0);
    for (const height of [-1,NaN,undefined,1501,3800]) assert.equal(classify({...candidate,phase:1,height}).fog,0);
  }
  const wet=classify({...marin,dbz:25});
  assert.ok(wet.rain>0 && wet.fog===0);
});
