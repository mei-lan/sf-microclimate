const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('the same water reverses with the displayed tide and slack has no drift',async()=>{
  // Golden Gate station SFB1203 bin 18, November 29, 2026, UTC (knots).
  const cp=[
    {Type:'slack',Time:'2026-11-29 06:13',Velocity_Major:-0.01},
    {Type:'flood',Time:'2026-11-29 09:29',Velocity_Major:2.79},
    {Type:'slack',Time:'2026-11-29 13:06',Velocity_Major:0.01},
    {Type:'ebb',Time:'2026-11-29 15:13',Velocity_Major:-0.99},
    {Type:'flood',Time:'2026-11-29 19:29',Velocity_Major:2,meanFloodDir:null}
  ].map(row=>({meanFloodDir:69,meanEbbDir:257,...row}));
  const window={}, fetch=async url=>({ok:true,json:async()=>({
    current_predictions:{cp:new URL(url).searchParams.get('station')==='SFB1203'?cp:[]}
  })});
  vm.runInNewContext(fs.readFileSync(require.resolve('../currents.js'),'utf8'),{window,fetch,URLSearchParams,AbortSignal});
  const n=20,water=new Uint8Array(n*n).fill(1);
  for(let j=0;j<n;j++) water[j*n+12]=0; // disconnected water on the right
  const field=window.SFCurrents.createField({NC:n,N:37.83,S:37.81,W:-122.483,E:-122.463},water);
  const sample=(hm,k=10*n+9)=>{
    field.update(Date.parse('2026-11-29T'+hm+'Z'));
    return [field.dx[k],field.dy[k]];
  };
  assert.deepEqual(sample('09:29'),[0,0]);
  await new Promise(resolve=>setImmediate(resolve));
  const [fx,fy]=sample('09:29');
  assert.ok(fx>0 && fy>0); // ENE in this projection
  assert.deepEqual(sample('13:06'),[0,0]);
  const [ex,ey]=sample('15:13');
  assert.ok(ex<0 && ey<0 && Math.abs(ex)<fx);
  assert.ok(sample('14:00')[0]>ex && sample('14:00')[0]<0);
  assert.deepEqual(sample('09:29'),[fx,fy]); // stepping backward
  assert.deepEqual(sample('09:29',10*n+18),[0,0]); // cannot cross land
  assert.deepEqual(sample('04:00'),[0,0]); // never extrapolate outside coverage
  assert.deepEqual(sample('18:00'),[0,0]); // missing bearing interrupts interpolation
});
