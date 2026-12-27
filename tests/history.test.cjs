const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
};
const stamp = minute => new Date(Date.UTC(2026, 10, 29, 20, minute)).toISOString();
const ref = minute => ({slot:stamp(minute), sat:stamp(minute), ms:Date.parse(stamp(minute)), goes:[]});

function fixture(initMap = async () => {}, archive = [ref(0),ref(1)], auto = false, search = '', fetchLive) {
  const recent = deferred(), reads = new Map(), controls = new Map(), events = {};
  const archiveRequests = [];
  let announceNewest, catalog = recent;
  const timers = [], intervals = [];
  function control(id) {
    if (!controls.has(id)) controls.set(id, {
      style:{}, hidden:false, disabled:['play','scrub'].includes(id), value:'1', setAttribute(name, value) { this[name] = value; },
      addEventListener() {}, appendChild() {}, replaceChildren() {}, matches:() => false,
    });
    return controls.get(id);
  }
  let live = {live:true, tSat:new Date(stamp(10)), time:new Date(stamp(10)), goes:[]};
  const window = {
    SFVisitor:() => ({}), addEventListener:(type, fn) => { events[type] = fn; },
    SFRENDER:{routes:{only:null},init:initMap, attach() {}, setRoutes() {}, home() {}, setWeather() {}, conditionAt:() => 'clear'},
    SFTraffic:{start(){this.active = true;},stop(){this.active = false;}},
    SFWX:{
      WG:54, fetchLive:fetchLive || (async () => live), sun:() => ({elev:0}), scanMotion:() => ({}),
      archiveFrame(entry) {
        const read = deferred();
        if (auto || !entry.direct) read.resolve();
        assert.ok(!reads.has(entry.sat), "an observation should decode once");
        reads.set(entry.sat, read);
        return read.promise.then(() => ({archived:true,time:new Date(entry.slot),tSat:new Date(entry.sat)}));
      },
    },
  };
  vm.runInNewContext(app, {window, document:{
    getElementById:control, createElement:() => control('element'), addEventListener() {},
  }, SFRECENT:{list:(_after, _live, callback) => { announceNewest = callback; return catalog.promise; }, maxAge:() => Infinity},
  Date:class extends Date { static now() { return Date.parse(stamp(12)); } },
  URLSearchParams, AbortSignal, location:{search}, fetch:async url => ({
    ok:true, json:async () => {
      if (url.includes('index.json')) return {version:1, hours:archive.map(r=>({
        hour:r.slot.slice(0,13), version:'1', slots:[r.slot],
      }))};
      assert.ok(url.includes('/rapid/'));
      const hour = url.split('/').pop().split('.json')[0];
      archiveRequests.push(url);
      return {frames:Object.fromEntries(archive.filter(r=>r.slot.startsWith(hour))
        .map(r=>[new Date(r.slot).getUTCMinutes(),r])), echoes:{}};
    },
  }), requestAnimationFrame() {}, setInterval(fn,delay) {intervals.push({fn,delay});}, clearTimeout() {}, setTimeout(fn,delay) {timers.push({fn,delay}); return timers.length;}});
  function key(key) { events.keydown({key, target:control('map'), preventDefault() {}}); }
  return {window, control, recent, reads, key, archiveRequests, timers,
    refreshWith(minute, refs) {
      live = {...live, tSat:new Date(stamp(minute)), time:new Date(stamp(minute))};
      catalog = deferred();
      catalog.resolve(refs);
      intervals.find(t=>t.delay===60000).fn();
    },
    finish:minute => reads.get(stamp(minute)).resolve(),
    announce:() => announceNewest([ref(8), ref(9)].map(r=>({...r,direct:true}))),
    populate:() => recent.resolve([ref(6),ref(7),ref(8),ref(9)].map(r=>({...r,direct:true}))),
  };
}

test('map and traffic work before any weather arrives, including during a feed outage', async () => {
  const scan = deferred();
  const f = fixture(undefined, [], false, '', () => scan.promise);
  await settle();
  assert.equal(f.control('startup').hidden, true);
  assert.equal(f.window.SFSTATE.fog.length, 54 * 54);
  assert.match(f.control('now').textContent, /Loading fog/);
  assert.ok(f.control('scrub').disabled);
  assert.ok(f.window.SFTraffic.active);
  assert.equal(f.control('trafficToggle')['aria-pressed'],'true');
  assert.equal(f.control('trafficPanel').hidden,false);
  scan.reject(Error('offline'));
  await settle();
  assert.match(f.control('now').textContent, /unavailable/);
  assert.equal(f.control('startup').hidden, true);
  f.control('trafficToggle').onclick();
  assert.equal(f.window.SFTraffic.active, false);
});

test('traffic=0 opts out and the toggle remains usable', async () => {
  const f = fixture(undefined, [], false, '?traffic=0');
  await settle();
  assert.ok(!f.window.SFTraffic.active);
  assert.equal(f.control('trafficPanel').hidden,true);
  f.control('trafficToggle').onclick();
  assert.ok(f.window.SFTraffic.active);
});

test('the first decoded scans are usable while the rest of the hour loads', async () => {
  const f = fixture();
  await settle();
  f.announce();
  await settle();
  f.finish(9);
  f.finish(8);
  await settle();
  assert.ok(f.window.SFSTATE.live);
  assert.equal(f.control('startup').hidden, true);
  assert.equal(f.control('scrub').disabled, false);
  assert.equal(Number(f.control('scrub').max),4);
  f.key('ArrowLeft');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(),stamp(9));
  f.key('ArrowRight');
  assert.ok(f.window.SFSTATE.live);
  f.populate();
  await settle();
  f.finish(6);
  await settle();
  assert.equal(f.control('startup').hidden, true);
  assert.match(f.control('historyStatus').textContent, /5 ready/);
  f.finish(7);
  await settle();
  assert.equal(f.control('startup').hidden, true);
  assert.equal(f.control('scrub').disabled, false);
  // Quick arrows can immediately use the cached history in either direction.
  f.key('ArrowLeft'); f.key('ArrowLeft'); f.key('ArrowLeft'); f.key('ArrowRight');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(8));
  f.key('ArrowRight'); f.key('ArrowRight');
  assert.ok(f.window.SFSTATE.live);
});

test('a later refresh keeps the ready window usable until the new scan is decoded', async () => {
  const f = fixture();
  await settle();
  f.recent.resolve([]);
  await settle();
  const scrub = f.control('scrub');
  assert.equal(f.control('startup').hidden,true);
  assert.equal(Number(scrub.max),2);
  f.refreshWith(11,[{...ref(10),direct:true}]);
  await settle();
  assert.equal(f.control('startup').hidden,true);
  assert.equal(Number(scrub.max),2);
  f.key('ArrowLeft');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(),stamp(1));
  f.finish(10);
  await settle();
  assert.equal(Number(scrub.max),3);
  assert.equal(f.window.SFSTATE.tSat.toISOString(),stamp(1));
  f.key('ArrowRight');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(),stamp(10));
});

test('a failed decode leaves the live map and other scans available during retries', async () => {
  const f = fixture();
  await settle();
  f.populate();
  await settle();
  f.reads.get(stamp(9)).reject(Error('connection lost'));
  f.reads.delete(stamp(9));
  f.finish(8);
  await settle();
  f.finish(6);
  f.finish(7);
  await settle();
  assert.equal(f.control('startup').hidden,true);
  assert.equal(Number(f.control('scrub').max),5);
  f.timers.find(t=>t.delay===30000).fn();
  await settle();
  f.finish(9);
  await settle();
  assert.equal(f.control('startup').hidden,true);
  assert.equal(Number(f.control('scrub').max),6);
});

test('the traffic link opens the live map while a missing history scan retries', async () => {
  const f = fixture(undefined, [], false, '?traffic=1');
  await settle();
  assert.ok(f.window.SFSTATE.live);
  assert.equal(f.control('startup').hidden, true);
  assert.ok(f.window.SFTraffic.active);
  f.recent.resolve([{...ref(9), direct:true}]);
  await settle();
  f.reads.get(stamp(9)).reject(Error('connection lost'));
  f.reads.delete(stamp(9));
  await settle();
  assert.equal(f.control('startup').hidden, true);
  assert.ok(f.control('scrub').disabled);
  assert.match(f.control('historyStatus').textContent, /Retrying/);
  f.timers.find(t=>t.delay===30000).fn();
  await settle();
  f.finish(9);
  await settle();
  assert.equal(f.control('scrub').disabled, false);
  assert.ok(f.window.SFSTATE.live);
  f.key('ArrowLeft');
  await settle();
  assert.equal(f.window.SFTraffic.active, false);
  f.key('ArrowRight');
  assert.ok(f.window.SFTraffic.active);
});

test('a failed overview leaves the retry message on the loader', async () => {
  const f = fixture(async () => { throw Error('missing overview tile'); });
  await settle();
  assert.equal(f.control('startup').hidden, false);
  assert.match(f.control('startupStatus').textContent, /Refresh to try again/);
  assert.equal(f.window.SFSTATE, undefined);
});

test('history includes the one-hour boundary and excludes older observations', async () => {
  const f = fixture(undefined, [ref(-49), ref(-48), ref(0), ref(10)]);
  f.recent.resolve([]);
  await settle();
  const scrub = f.control('scrub');
  assert.equal(Number(scrub.max), 2);
  assert.match(f.control('historyStatus').textContent, /Last hour|History through/);
  scrub.value = 0;
  scrub.oninput();
  await settle();
  assert.ok(f.reads.has(stamp(-48)));
  f.finish(-48);
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(-48));
});

test('an old archive leaves playback disabled until recent scans arrive', async () => {
  const f = fixture(undefined, [ref(-1700), ref(-49)], true);
  await settle();
  assert.ok(f.control('play').disabled);
  assert.equal(Number(f.control('scrub').max || 0), 0);
  f.populate();
  await settle();
  assert.equal(f.control('play').disabled, false);
  assert.equal(Number(f.control('scrub').max), 4);
});


test('preloads and retains the entire rolling hour, including direct scans across the archive boundary', async () => {
  const archive = Array.from({length:54}, (_,i) => ref(i-52));
  const f = fixture(undefined, archive, true);
  await settle();
  f.populate();
  await settle();
  const scrub = f.control('scrub');
  const minutes = [...archive.filter(r=>r.ms>=ref(-48).ms), ref(6),ref(7),ref(8),ref(9)];
  assert.equal(Number(scrub.max), minutes.length);
  assert.equal(f.reads.size, minutes.length);
  assert.match(f.control('historyStatus').textContent, /54 ready/);
  for (const [i,r] of minutes.entries()) {
    scrub.value=i;
    scrub.oninput();
    await settle();
    assert.equal(f.window.SFSTATE.tSat.toISOString(),r.sat);
  }
});
