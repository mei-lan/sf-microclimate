const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const reader = fs.readFileSync(require.resolve('../recent-scans.js'), 'utf8');
const now = Date.parse('2026-11-29T07:45:59Z');

// Exercise catalog selection without depending on the weather at test time.
function catalogFixture(entries, unavailable = [], products = []) {
  const keys = entries.flatMap(([sector,start,bands = ['02','07','13'],hour = '07']) => {
    const product = sector === 'C' ? 'CMIPC' : 'CMIPM';
    return bands.map(b => 'ABI-L2-'+product+'/2026/333/'+hour+'/OR_ABI-L2-CMIP'+sector+'-M6C'+b+'_G18_s2026333'+hour+start+'_e.nc');
  });
  for (const [sector,start,product] of products) {
    const type=sector==='C' ? 'C' : 'M';
    keys.push('ABI-L2-'+product+type+'/2026/333/07/OR_ABI-L2-'+product+sector+'-M6_G18_s202633307'+start+'_e.nc');
  }
  const window = { SFMAP:{W:-123,E:-122,S:37,N:38} };
  class DOMParser {
    parseFromString(body) {
      return {querySelector:()=>null,querySelectorAll:()=>JSON.parse(body).map(key=>({
        querySelector:field=>({textContent:field==='Key'?key:'100000'})
      }))};
    }
  }
  class Worker {
    postMessage({id,header,keys}) {
      const data = header ? {id,covered:!unavailable.includes(header.key)} : {id,bands:keys};
      queueMicrotask(()=>this.onmessage({data}));
    }
  }
  async function fetch(url) {
    const prefix = new URL(url).searchParams.get('prefix');
    return {ok:true,text:async()=>JSON.stringify(keys.filter(k=>k.startsWith(prefix)))};
  }
  vm.runInNewContext(reader,{window,fetch,DOMParser,Worker,URLSearchParams,AbortSignal});
  return window.SFRECENT;
}

test('all bands and the displayed timestamp come from one acquisition',async()=>{
  const reader = catalogFixture([['M1','42258'],['M1','45258',['02','13']],['M1','45259',['07']]]);
  const {ref,bands} = await reader.latest(now);
  assert.equal(ref.sat,'2026-11-29T07:42:25.000Z');
  assert.deepEqual([...bands],[...ref.goes]);
  assert.ok(bands.every(key=>key.includes('_s20263330742258_')));
});

test('an incomplete rapid scan falls back to a complete regional acquisition',async()=>{
  const reader = catalogFixture([['M1','45258',['02','13']],['C','41170']]);
  const {ref} = await reader.latest(now);
  assert.equal(ref.sector,'conus');
  assert.equal(ref.sat,'2026-11-29T07:41:17.000Z');
});

test('a previously read acquisition expires when all newer scans are incomplete',async()=>{
  const reader = catalogFixture([['M1','45258']]);
  await reader.latest(now);
  await assert.rejects(reader.latest(now+5*60000),/No recent complete NOAA scan/);
});

test('a sector outside the map cannot supply the live image',async()=>{
  const key='ABI-L2-CMIPM/2026/333/07/OR_ABI-L2-CMIPM1-M6C13_G18_s20263330745258_e.nc';
  const reader = catalogFixture([['M1','45258'],['C','41170']],[key]);
  assert.equal((await reader.latest(now)).ref.sector,'conus');
});

test('cloud products must match the imagery sector and exact scan start',async()=>{
  const reader=catalogFixture([['M1','43258'],['M1','45258']],[],[
    ['M1','43258','ACTP'],['M1','43258','ACHA'],
    ['M1','45258','ACTP'],['M1','45259','ACHA'],['M2','45258','ACHA']
  ]);
  const {ref,cloudTop}=await reader.latest(now);
  assert.equal(ref.sat,'2026-11-29T07:43:25.000Z');
  assert.ok(cloudTop.keys.every(k=>k.includes('M1-M6_G18_s20263330743258_')));
});

test('imagery is still available when no cloud retrieval matches it',async()=>{
  const reader=catalogFixture([['M1','45258']],[],[['M1','45258','ACTP']]);
  const scan=await reader.latest(now);
  assert.equal(scan.cloudTop,null);
  assert.equal(scan.bands.length,3);
});

test('recent history announces the newest verified scans before the rest of the hour', async () => {
  const entries = Array.from({length:12}, (_,i) => ['M1', String(30+i)+'258']);
  const reader = catalogFixture(entries);
  const early = [];
  const all = await reader.list(Date.parse('2026-11-29T07:30:00Z'),
    {tSat:new Date(now),sector:'mesoscale-1'}, refs => early.push(...refs));
  assert.equal(early.length, 6);
  assert.equal(all.length, 12);
  assert.deepEqual(early.map(f => f.sat), Array.from(all.slice(-6), f => f.sat));
});


test('recent scans exclude older hours and minutes supplied by the archive', async () => {
  const reader = catalogFixture([['C','11170',undefined,'05'],['M1','43258'],['M1','45258']]);
  const scans = await reader.list(Date.parse('2026-11-29T05:10:00Z'),
    {tSat:new Date(now),sector:'mesoscale-1'}, undefined, new Set([Math.floor(Date.parse('2026-11-29T07:43:25Z')/60000)]));
  assert.deepEqual(Array.from(scans,ref=>ref.sat),[
    '2026-11-29T07:45:25.000Z',
  ]);
});
