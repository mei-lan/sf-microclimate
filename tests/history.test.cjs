const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
};
const stamp = minute => new Date(Date.UTC(2026, 10, 29, 20, minute)).toISOString();
const ref = minute => ({slot:stamp(minute), sat:stamp(minute), ms:Date.parse(stamp(minute)), goes:[]});

function fixture(initMap = async () => {}, archive = [ref(0),ref(1)], rapid = []) {
  const recent = deferred(), reads = new Map(), controls = new Map(), events = {};
  const archiveRequests = [];
  let announceNewest;
  function control(id) {
    if (!controls.has(id)) controls.set(id, {
      style:{}, value:'1', setAttribute(name, value) { this[name] = value; },
      addEventListener() {}, appendChild() {}, replaceChildren() {}, matches:() => false,
    });
    return controls.get(id);
  }
  const live = {live:true, tSat:new Date(stamp(10)), time:new Date(stamp(10)), goes:[]};
  const window = {
    SFVisitor:() => ({}), addEventListener:(type, fn) => { events[type] = fn; },
    SFRENDER:{init:initMap, attach() {}, setRoutes() {}, home() {}, setWeather() {}, conditionAt:() => 'clear'},
    SFWX:{
      fetchLive:async () => live, sun:() => ({elev:0}), scanMotion:() => ({}),
      archiveFrame(entry) {
        const read = deferred();
        reads.set(entry.sat, read);
        return read.promise.then(() => ({archived:true,time:new Date(entry.slot),tSat:new Date(entry.sat)}));
      },
    },
  };
  vm.runInNewContext(app, {window, document:{
    getElementById:control, createElement:() => control('element'), addEventListener() {},
  }, SFRECENT:{list:(_after, _live, callback) => { announceNewest = callback; return recent.promise; }, maxAge:() => Infinity},
  Date:class extends Date { static now() { return Date.parse(stamp(12)); } },
  URLSearchParams, location:{search:''}, fetch:async url => ({
    ok:true, json:async () => {
      if (url.includes('coast')) return {version:2, frames:archive};
      if (url.includes('index.json')) return {version:1, hours:rapid};
      archiveRequests.push(url);
      return {frames:{}, echoes:{}};
    },
  }), requestAnimationFrame() {}, setInterval() {}, clearTimeout() {}, setTimeout() {}});
  function key(key) { events.keydown({key, target:control('map'), preventDefault() {}}); }
  return {window, control, recent, reads, key, archiveRequests,
    finish:minute => reads.get(stamp(minute)).resolve(),
    announce:() => announceNewest([ref(8), ref(9)]),
    populate:() => recent.resolve([ref(6),ref(7),ref(8),ref(9)]),
  };
}

test('rapid arrows count from the newest scan while the recent catalog is pending', async () => {
  const f = fixture();
  await settle();
  f.key('ArrowLeft');
  f.key('ArrowLeft');
  f.key('ArrowLeft');
  assert.match(f.control('historyStatus').textContent, /3 observations back/);
  f.key('ArrowRight');
  assert.match(f.control('historyStatus').textContent, /2 observations back/);
  f.populate();
  await settle();
  assert.equal(Number(f.control('scrub').value), 4);
  f.finish(8);
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(8));
  // Its predecessor is still loading. Move again, then return to live before it finishes.
  f.key('ArrowLeft');
  assert.match(f.control('historyStatus').textContent, /Loading/);
  f.key('ArrowRight');
  f.key('ArrowRight');
  f.key('ArrowRight');
  f.finish(7);
  await settle();
  assert.ok(f.window.SFSTATE.live);
  assert.equal(f.control('scrub')['aria-valuetext'], 'Live');
});

test('returning to live cancels a pending step before the recent catalog arrives', async () => {
  const f = fixture();
  await settle();
  f.key('ArrowLeft');
  f.key('ArrowRight');
  f.populate();
  await settle();
  assert.equal(f.control('scrub')['aria-valuetext'], 'Live');
  assert.ok(f.window.SFSTATE.live);
});

test('the two newest observations are decoded before either arrow press or the full catalog', async () => {
  const f = fixture();
  await settle();
  assert.ok(f.window.SFSTATE.live);
  f.announce();
  await settle();
  const first = f.reads.get(stamp(9)), second = f.reads.get(stamp(8));
  assert.ok(first && second);
  first.resolve();
  second.resolve();
  await settle();
  assert.ok(f.window.SFSTATE.live);
  f.key('ArrowLeft');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(9));
  f.key('ArrowLeft');
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(8));
  f.populate();
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(8));
  assert.equal(Number(f.control('scrub').max) - Number(f.control('scrub').value), 2);
  assert.equal(f.reads.get(stamp(9)), first);
  assert.equal(f.reads.get(stamp(8)), second);
});

test('a failed overview releases the loader and shows the map retry message', async () => {
  const f = fixture(async () => { throw Error('missing overview tile'); });
  await settle();
  assert.equal(f.control('startup').hidden, true);
  assert.match(f.control('summary').textContent, /Refresh to try again/);
  assert.equal(f.window.SFSTATE, undefined);
});

test('history includes the 24-hour boundary and excludes older scans even when their display slot is newer', async () => {
  const f = fixture(undefined, [ref(-1429), ref(-1428), {...ref(-1427), sat:stamp(-1429)}, ref(0), ref(10)]);
  await settle();
  const scrub = f.control('scrub');
  assert.equal(Number(scrub.max), 2);
  assert.match(f.control('historyStatus').textContent, /Last 24 hours|History through/);
  scrub.value = 0;
  scrub.oninput();
  await settle();
  assert.ok(f.reads.has(stamp(-1428)));
  f.finish(-1428);
  await settle();
  assert.equal(f.window.SFSTATE.tSat.toISOString(), stamp(-1428));
});

test('an old archive leaves playback disabled until recent scans arrive', async () => {
  const f = fixture(undefined, [ref(-1700), ref(-1429)]);
  await settle();
  assert.ok(f.control('play').disabled);
  assert.equal(Number(f.control('scrub').max), 0);
  f.populate();
  await settle();
  assert.equal(f.control('play').disabled, false);
  assert.equal(Number(f.control('scrub').max), 4);
});


test('preloads every archived hour in the day after the live map is ready', async () => {
  const gate = deferred();
  const hours = Array.from({length:25}, (_,i) => ({
    hour:'hour'+i, version:'v1', slots:[stamp(5-i*60)],
  }));
  const f = fixture(() => gate.promise, [], hours);
  await settle();
  assert.equal(f.archiveRequests.length, 0);
  gate.resolve();
  await settle();
  assert.ok(f.window.SFSTATE.live);
  assert.deepEqual(f.archiveRequests.map(url => url.split('/').pop()).sort(),
    hours.slice(0,24).map(h => h.hour+'.json?v=v1').sort());
});
