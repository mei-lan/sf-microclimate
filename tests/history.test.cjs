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

function fixture() {
  const recent = deferred(), reads = new Map(), controls = new Map(), events = {};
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
    SFRENDER:{init:async () => {}, attach() {}, setRoutes() {}, home() {}, setWeather() {}, conditionAt:() => 'clear'},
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
  }, SFRECENT:{list:() => recent.promise, maxAge:() => Infinity},
  URLSearchParams, location:{search:''}, fetch:async url => ({
    ok:true, json:async () => url.includes('coast') ? {version:2, frames:[ref(0),ref(1)]} : {},
  }), requestAnimationFrame() {}, setInterval() {}, clearTimeout() {}, setTimeout() {}});
  function key(key) { events.keydown({key, target:control('map'), preventDefault() {}}); }
  return {window, control, recent, reads, key,
    finish:minute => reads.get(stamp(minute)).resolve(),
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
