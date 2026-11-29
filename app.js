/* Page glue: camera gestures, labels, the text summary, live refresh and the preview scenes. */
(function () {
  'use strict';
  const R = window.SFRENDER, WX = window.SFWX, T = window.SFTRANSIT;
  const $ = id => document.getElementById(id);
  const canvas = $('map'), stage = $('stage');

  const HOODS = [   // west to east
    ['Ocean Beach', 37.760, -122.509], ['Outer Sunset', 37.755, -122.494], ['Outer Richmond', 37.778, -122.494],
    ['Lake Merced', 37.724, -122.490], ['Golden Gate Bridge', 37.8199, -122.4783], ['Inner Sunset', 37.762, -122.468],
    ['Inner Richmond', 37.780, -122.465], ['Presidio', 37.798, -122.466], ['West Portal', 37.740, -122.466],
    ['Twin Peaks', 37.752, -122.447], ['Haight', 37.770, -122.446], ['Marina', 37.803, -122.437],
    ['Castro', 37.761, -122.435], ['Pacific Heights', 37.792, -122.435], ['Noe Valley', 37.750, -122.433],
    ['Excelsior', 37.722, -122.432], ['Mission', 37.760, -122.415], ['Bernal Heights', 37.741, -122.415],
    ['North Beach', 37.801, -122.409], ['SoMa', 37.778, -122.405], ['Downtown', 37.794, -122.400],
    ['Potrero Hill', 37.760, -122.398], ['Bayview', 37.730, -122.390], ['Dogpatch', 37.760, -122.389],
    ['Treasure Island', 37.823, -122.371],
  ];
  // the few names shown on the whole-city view; zoomed in, every neighbourhood is named
  const WIDE = [['Sunset', 37.753, -122.490], ['Richmond', 37.779, -122.490], ['Downtown', 37.783, -122.397],
    ['Mission', 37.757, -122.418], ['Bayview', 37.730, -122.388]];
  const WORD = { fog: 'Fog', rain: 'Rain', cloudy: 'Cloudy', sun: 'Sun', clear: 'Clear' };
  const KIND = { bus: 'bus', trolley: 'trolleybus', lrv: 'Muni Metro', streetcar: 'streetcar', cablecar: 'cable car', other: 'ferry or train' };

  const params = new URLSearchParams(location.search);
  let scene = params.get('scene') || '';
  const fixed = params.get('at');            // e.g. ?at=2026-07-04T07:30 (local) for testing the light
  const still = params.get('still');         // freeze the animation clock (screenshots)

  /* Temporary light tester: the slider swaps the time of day (San Francisco time) but keeps the date and the weather. */
  let hourOverride = params.get('hour') != null ? Number(params.get('hour')) : null;
  function atSFHour(d, hour) {
    const sf = new Date(d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
    const shift = d.getTime() - sf.getTime();          // how far the viewer's clock is from San Francisco's
    sf.setHours(0, 0, 0, 0);
    return new Date(sf.getTime() + hour * 3600e3 + shift);
  }
  const hourText = h => { const m = Math.round(h * 60) % 1440, hh = Math.floor(m / 60), mm = m % 60;
    return (hh % 12 || 12) + ':' + String(mm).padStart(2, '0') + (hh < 12 ? ' AM' : ' PM'); };
  function clock() {
    const d = realClock();
    return hourOverride == null ? d : atSFHour(d, hourOverride);
  }
  function realClock() {
    if (fixed) return new Date(fixed);
    if (scene === 'replay' && window.SFREPLAY) return new Date(window.SFREPLAY.when);
    if (scene === 'rainreplay' && window.SFREPLAY_RAIN) return new Date(window.SFREPLAY_RAIN.when);
    if (scene === 'night') { const d = new Date(); d.setHours(22, 30, 0, 0); return d; }
    return new Date();
  }
  const fmt = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let elev = 0, current = null;

  function describe() {
    const groups = {};
    for (const [name, lat, lon] of HOODS) {
      const c = R.conditionAt(lat, lon, elev);
      (groups[c] = groups[c] || []).push(name);
    }
    // smallest group first; the biggest is simply "everywhere else"
    const kinds = Object.keys(groups).sort((p, q) => groups[p].length - groups[q].length);
    if (kinds.length === 1) {
      const k = kinds[0];
      return k === 'sun' ? '<b>Sun</b> across the city.' : k === 'clear' ? '<b>Clear</b> night across the city.'
        : `<b>${WORD[k]}</b> across the city.`;
    }
    return kinds.map((k, n) => {
      const g = groups[k];
      if (n === kinds.length - 1) return `<b>${WORD[k]}</b> everywhere else`;
      return `<b>${WORD[k]}</b> in ` + g.slice(0, 3).join(', ') + (g.length > 3 ? ` and ${g.length - 3} more` : '');
    }).join(' · ') + '.';
  }

  function listHoods() {
    const names = HOODS.map(h => h[0]).sort();
    $('hoods').innerHTML = names.map(n => {
      const h = HOODS.find(q => q[0] === n), c = R.conditionAt(h[1], h[2], elev);
      return `<li data-n="${n}"><i class="${c}"></i>${n}<span>${WORD[c].toLowerCase()}</span></li>`;
    }).join('');
  }

  function label(w) {
    const d = realClock(), sf = { timeZone: 'America/Los_Angeles' };
    $('now').textContent = w.replay
      ? 'Replay · ' + d.toLocaleDateString('en-GB', { ...sf, day: 'numeric', month: 'long', year: 'numeric' })
        + ', ' + d.toLocaleTimeString([], { ...sf, hour: 'numeric', minute: '2-digit' }) + (w.radarOnly ? ' · real radar data' : ' · real satellite data')
      : w.live ? d.toLocaleDateString([], { weekday: 'long' }) + ' ' + fmt(d) : 'Demo · made-up weather · ' + fmt(d);
    if (hourOverride != null) $('now').textContent = (w.live ? 'Live weather' : w.replay ? 'Replay weather' : 'Demo weather') + ' · light set to ' + hourText(hourOverride);
    $('summary').innerHTML = describe();
    listHoods();
    const parts = [], now = new Date();
    if (w.live) {
      if (w.tSat) parts.push('Satellite ' + fmt(w.tSat));
      if (w.tRadar) parts.push('radar ' + fmt(w.tRadar > now ? now : w.tRadar));
    }
    const ts = w.live && T && T.status();
    if (ts && ts.ok) parts.push(ts.count + ' buses and trains live');
    else if (ts && ts.error) parts.push('transit feed down');
    $('src').textContent = parts.join(' · ') || ' ';
    $('src').style.display = parts.length ? '' : 'none';
    for (const l of document.querySelectorAll('#scenes a')) l.classList.toggle('on', l.dataset.s === scene);
  }

  /* A stored real radar frame. Radar says nothing about cloud, so the sky is simply drawn overcast. */
  function rainReplay() {
    const r = window.SFREPLAY_RAIN, n = WX.WG * WX.WG, when = new Date(r.when);
    return { WG: WX.WG, fog: new Float32Array(n), cloud: new Float32Array(n).fill(0.8), rain: Float32Array.from(r.rain),
             time: when, tSat: null, tRadar: when, live: false, replay: true, radarOnly: true };
  }

  async function refresh() {
    try {
      const w = scene === 'replay' ? WX.replay(window.SFREPLAY)
        : scene === 'rainreplay' ? rainReplay()
        : scene === 'night' ? WX.demo('clear', clock())
        : scene ? WX.demo(scene, clock()) : await WX.fetchLive();
      current = w;
      R.setWeather(w);
      window.SFSTATE = w;
      label(w);
    } catch (e) {
      $('summary').textContent = 'Live data did not load (' + e.message + '). Retrying in a minute.';
      setTimeout(refresh, 60000);
    }
  }
  /* Radar is checked every minute, on its own, so rain shows up as soon as a new scan is out. */
  async function refreshRadar() {
    if (scene || !current || !current.live || !WX.fetchRadar || document.hidden) return;
    try {
      const r = await WX.fetchRadar();
      if (!current.live || (current.tRadar && r.tRadar && +r.tRadar === +current.tRadar)) return;
      current = Object.assign({}, current, { rain: r.rain, tRadar: r.tRadar });
      R.setWeather(current);
      window.SFSTATE = current;
      label(current);
    } catch (e) { /* keep the last scan */ }
  }

  // ---- labels on the map --------------------------------------------------------------------
  const labelEls = [];
  function makeLabels() {
    for (const [set, list] of [['wide', WIDE], ['near', HOODS]]) {
      for (const [name, lat, lon] of list) {
        const el = document.createElement('span');
        el.textContent = name;
        $('labels').appendChild(el);
        labelEls.push({ el, lat, lon, set });
      }
    }
  }
  function placeLabels() {
    const near = R.cam.z >= 5, w = stage.clientWidth, h = stage.clientHeight;
    for (const l of labelEls) {
      const [x, y] = R.llToScreen(l.lat, l.lon, l.el.textContent === 'Golden Gate Bridge' ? 30 : near ? 4 : 12);
      const show = (l.set === 'near') === near && x > 30 && y > 20 && x < w - 30 && y < h - 20;
      l.el.style.display = show ? '' : 'none';
      if (show) { l.el.style.left = x.toFixed(1) + 'px'; l.el.style.top = y.toFixed(1) + 'px'; }
    }
  }

  // ---- little sun and moon in the corner -----------------------------------------------------
  const SUN = [".......y.......", ".......y.......", "..y.........y..", "...y.YYYYY.y...", "....YYYYYYY....", "...YYYYYYYYY...",
    "...YYeYYYeYY...", "yy.YYYYYYYYY.yy", "...YcYYmYYcY...", "...YYYmmmYYY...", "....YYYYYYY....", "...y.YYYYY.y...",
    "..y.........y..", ".......y.......", ".......y......."];
  const MOON = ["...............", "....mmmmm......", "...mmmmm.......", "..mmmmm........", "..mmmm.........", ".mmemm.........",
    ".mmmmm.....s...", ".mmcmm.........", ".mmmmmm........", "..mmmmmm.......", "..mmmmmmmm.mm..", "...mmmmmmmmm...",
    "....mmmmmmm....", "...............", "..............."];
  const CLOUD = ["...............", "...............", "......WWWW.....", "....WWWWWWW....", "...WWWWWWWWWW..", ".WWWWWWWWWWWWW.",
    "WWWeWWWWWeWWWWW", "WWWWWWWWWWWWWWW", "WWcWWWmmWWWcWWW", ".LLLLLLLLLLLLL.", "..LLLLLLLLLLL..", "...............",
    "...............", "...............", "..............."];
  function drawSky(info) {
    const c = $('sky').getContext('2d'), e = info.sun.elev;
    const rows = info.overcast > 0.6 || info.fog > 0.5 ? CLOUD : e > -3 ? SUN : MOON;     // what most of the city is under
    const warm = e < 10 ? 1 - Math.max(0, e) / 10 : 0;
    const pal = { Y: [255, 228 - 56 * warm, 110 - 40 * warm], y: [255, 206 - 60 * warm, 84 - 24 * warm], e: [92, 64, 40],
                  c: [255, 150, 130], m: [92, 64, 40], s: [255, 255, 255], W: [240, 244, 250], L: [198, 208, 222] };
    if (rows === MOON) Object.assign(pal, { m: [246, 240, 206], e: [120, 110, 90], c: [240, 190, 170] });
    if (rows === CLOUD) Object.assign(pal, { m: [90, 100, 124], e: [90, 100, 124], c: [240, 170, 176] });
    const im = c.createImageData(15, 15);
    rows.forEach((r, y) => [...r].forEach((ch, x) => {
      if (ch === '.') return;
      const p = pal[ch], o = (y * 15 + x) * 4;
      im.data[o] = p[0]; im.data[o + 1] = p[1]; im.data[o + 2] = p[2]; im.data[o + 3] = 255;
    }));
    c.putImageData(im, 0, 0);
  }

  // ---- frame loop ---------------------------------------------------------------------------
  let last = 0, lastInput = 0, lastSkyKey = '';
  function loop(ms) {
    requestAnimationFrame(loop);
    const busy = ms - lastInput < 400;
    if ((!busy && ms - last < 95) || document.hidden) return;
    last = ms;
    const info = R.frame(still ? Number(still) : ms / 1000, clock());
    if (!info) return;
    placeLabels();
    const key = Math.round(info.sun.elev * 4) + '/' + Math.round(info.overcast * 10) + '/' + Math.round(info.fog * 10);
    if (key !== lastSkyKey) {
      lastSkyKey = key;
      elev = info.sun.elev;
      document.body.classList.toggle('dark', elev < -3);
      document.body.style.background = `rgb(${info.sky.map(Math.round).join(',')})`;
      drawSky(info);
      if (current) label(current);
    }
  }

  // ---- gestures -------------------------------------------------------------------------------
  const pts = new Map();
  let pinch = 0, moved = 0;
  const local = ev => { const r = stage.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  stage.addEventListener('pointerdown', ev => {
    stage.setPointerCapture(ev.pointerId);
    pts.set(ev.pointerId, local(ev)); moved = 0; pinch = 0;
    stage.classList.add('drag');
  });
  stage.addEventListener('pointermove', ev => {
    lastInput = performance.now();
    const p = local(ev), old = pts.get(ev.pointerId);
    if (!old) { hover(p); return; }
    pts.set(ev.pointerId, p);
    const dpr = window.devicePixelRatio || 1;
    if (pts.size === 1) {
      moved += Math.abs(p[0] - old[0]) + Math.abs(p[1] - old[1]);
      R.setView(R.cam.x - (p[0] - old[0]) * dpr / R.cam.z, R.cam.y - (p[1] - old[1]) * dpr / R.cam.z, R.cam.z);
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) R.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch);
      pinch = d; moved = 99;
    }
    $('tip').style.display = 'none';
  });
  const up = ev => {
    const p = pts.get(ev.pointerId);
    pts.delete(ev.pointerId); pinch = 0;
    if (!pts.size) stage.classList.remove('drag');
    if (p && moved < 6) hover(p, true);               // a tap: say what is there
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('pointerleave', () => { $('tip').style.display = 'none'; });
  stage.addEventListener('wheel', ev => {
    ev.preventDefault();
    lastInput = performance.now();
    const p = local(ev);
    R.zoomAt(p[0], p[1], Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0022)));
  }, { passive: false });
  stage.addEventListener('dblclick', ev => { const p = local(ev); lastInput = performance.now(); R.zoomAt(p[0], p[1], 2); });
  for (const b of document.querySelectorAll('#zoom button')) {
    b.addEventListener('click', () => {
      lastInput = performance.now();
      const f = Number(b.dataset.z);
      if (f) R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, f); else R.home();
    });
  }
  window.addEventListener('keydown', ev => {
    if (ev.target && ev.target.tagName === 'INPUT') return;
    const step = 40 * (window.devicePixelRatio || 1) / R.cam.z, k = ev.key;
    lastInput = performance.now();
    if (k === '+' || k === '=') R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.5);
    else if (k === '-') R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.5);
    else if (k === 'ArrowLeft') R.setView(R.cam.x - step, R.cam.y, R.cam.z);
    else if (k === 'ArrowRight') R.setView(R.cam.x + step, R.cam.y, R.cam.z);
    else if (k === 'ArrowUp') R.setView(R.cam.x, R.cam.y - step, R.cam.z);
    else if (k === 'ArrowDown') R.setView(R.cam.x, R.cam.y + step, R.cam.z);
    else if (k === '0') R.home();
  });

  function hover(p, tapped) {
    const hit = R.pick(p[0], p[1]), tip = $('tip');
    let text = '';
    // tapping a vehicle shows just its line and the vehicles on it; tapping one again, or anywhere else, brings them all back
    if (tapped) R.routes.only = hit.vehicle && hit.vehicle.route !== R.routes.only ? hit.vehicle.route : null;
    if (hit.vehicle) text = hit.vehicle.title + ' · ' + (KIND[hit.vehicle.kind] || 'transit');
    else if (hit.lat != null) {
      let best = null, bd = 1.3;                 // km
      for (const [name, lat, lon] of HOODS) {
        const d = Math.hypot((lat - hit.lat) * 111, (lon - hit.lon) * 88);
        if (d < bd) { bd = d; best = [name, lat, lon]; }
      }
      if (best) text = best[0] + ' · ' + WORD[R.conditionAt(best[1], best[2], elev)].toLowerCase();
    }
    if (!text) { tip.style.display = 'none'; return; }
    tip.textContent = text;
    tip.style.left = p[0] + 'px'; tip.style.top = p[1] + 'px';
    tip.style.display = 'block';
  }

  function flyTo(lat, lon, z) {
    const [u, v] = R.llToUV(lat, lon);
    R.setView(288 + (u - v) * 4, 40 + (u + v) * 2 - 6, z);
    lastInput = performance.now();
  }
  function syncHour() {
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
    $('hour').value = hourOverride == null ? now.getHours() + now.getMinutes() / 60 : hourOverride;
    $('hourOut').textContent = hourOverride == null ? 'now' : hourText(hourOverride);
    $('hourNow').style.visibility = hourOverride == null ? 'hidden' : '';
    lastInput = performance.now();
    if (current) label(current);
  }
  $('hour').addEventListener('input', () => { hourOverride = Number($('hour').value); syncHour(); });
  $('hourNow').addEventListener('click', () => { hourOverride = null; syncHour(); });
  syncHour();
  $('hoodsBtn').addEventListener('click', () => $('hoods').classList.toggle('open'));
  $('creditsBtn').addEventListener('click', () => $('credits').classList.toggle('open'));
  $('routesBtn').addEventListener('click', () => {
    R.routes.on = !R.routes.on; R.routes.only = null;
    $('routesBtn').classList.toggle('on', R.routes.on);
    lastInput = performance.now();
  });
  $('hoods').addEventListener('click', ev => {
    const li = ev.target.closest('li');
    if (!li) return;
    const h = HOODS.find(q => q[0] === li.dataset.n);
    flyTo(h[1], h[2], Math.max(R.cam.z, 16));
    $('hoods').classList.remove('open');
  });
  for (const a of document.querySelectorAll('#scenes a')) {
    a.href = a.dataset.s ? '?scene=' + a.dataset.s : location.pathname;
    a.addEventListener('click', ev => {
      ev.preventDefault();
      scene = a.dataset.s;
      history.replaceState(null, '', a.href);
      refresh();
    });
  }

  R.init().then(async () => {
    R.attach(canvas);
    R.setRoutes(window.SFROUTES);
    R.home();
    if (params.get('ll')) {                     // ?ll=37.79,-122.40&z=24 opens on a spot
      const [la, lo] = params.get('ll').split(',').map(Number);
      flyTo(la, lo, Number(params.get('z')) || 24);
    }
    makeLabels();
    window.addEventListener('resize', () => { R.resize(); R.setView(R.cam.x, R.cam.y, R.cam.z); });
    if (T) T.start();
    await refresh();
    requestAnimationFrame(loop);
    setInterval(() => { if (!scene && !document.hidden) refresh(); }, 5 * 60 * 1000);
    setInterval(refreshRadar, 60 * 1000);
    setInterval(() => { if (current) label(current); }, 5 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !scene && current && Date.now() - current.time > 5 * 60 * 1000) refresh();
    });
  });
})();
