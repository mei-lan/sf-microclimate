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
  const WIDE = [['Pacific Ocean', 37.765, -122.583], ['Ocean Beach', 37.758, -122.510], ['Sunset', 37.753, -122.490], ['Richmond', 37.779, -122.490], ['Downtown', 37.783, -122.397],
    ['Mission', 37.757, -122.418], ['Bayview', 37.730, -122.388]];
  const WORD = { fog: 'Low cloud or fog', rain: 'Rain', cloudy: 'Cloudy', thin: 'Thin cloud', sun: 'Sun', clear: 'Clear' };
  const KIND = { bus: 'bus', trolley: 'trolleybus', lrv: 'Muni Metro', streetcar: 'streetcar', cablecar: 'cable car', other: 'ferry or train' };

  const params = new URLSearchParams(location.search);
  let scene = params.get('scene') || '';
  const fixed = params.get('at');            // e.g. ?at=2026-07-04T07:30 (local) for testing the light
  const still = params.get('still');         // freeze the animation clock (screenshots)

  /* For testing the light: ?hour=7.5 swaps the time of day (San Francisco time) but keeps the date and the weather. */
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
    if (current && current.archived) return current.time;
    if (fixed) return new Date(fixed);
    if (scene === 'replay' && window.SFREPLAY) return new Date(window.SFREPLAY.when);
    if (scene === 'rainreplay' && window.SFREPLAY_RAIN) return new Date(window.SFREPLAY_RAIN.when);
    if (scene === 'night') { const d = new Date(); d.setHours(22, 30, 0, 0); return d; }
    return new Date();
  }
  const fmt = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let elev = 0, current = null, liveFrame = null, mode = '';
  let stepsBeforeLive = 0;
  let historyOpen = false, frames = [], frameIndex = 0, generation = 0, timer = 0, playing = false;
  const visitor=window.SFVisitor({view:()=>({w:current,elev,mode}),neighborhoods:HOODS});
  const decoded = new Map();
  const scanTime = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });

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

  function label(w) {
    const d = realClock(), sf = { timeZone: 'America/Los_Angeles' };
    const stale = w.live && Date.now()-w.tSat > SFRECENT.maxAge(w.sector);
    $('now').textContent = w.replay
      ? 'Replay · ' + d.toLocaleDateString('en-GB', { ...sf, day: 'numeric', month: 'long', year: 'numeric' })
        + ', ' + d.toLocaleTimeString([], { ...sf, hour: 'numeric', minute: '2-digit' }) + (w.radarOnly ? ' · real radar data' : ' · real satellite data')
      : w.live ? (stale ? 'Last scan · ' : 'Live · ')+(w.tSat ? scanTime.format(w.tSat) : fmt(d)) : 'Demo · made-up weather · ' + fmt(d);
    if (hourOverride != null) $('now').textContent = (w.live ? 'Live weather' : w.replay ? 'Replay weather' : 'Demo weather') + ' · light set to ' + hourText(hourOverride);
    if (w.archived) $('now').textContent = 'Replay · ' + scanTime.format(w.time);
    $('satellite').hidden = !w.infrared;
    $('radar').hidden = !w.radarImage;
    $('satellite').setAttribute('aria-pressed', String(mode === 'satellite'));
    $('radar').setAttribute('aria-pressed', String(mode === 'radar'));
    $('radarLegend').hidden = mode !== 'radar';
    $('scanLegend').hidden = mode !== 'satellite';
    if (mode === 'satellite') {
      $('now').textContent = w.tSat ? scanTime.format(w.tSat) : 'Scan time unavailable';
      $('summary').textContent = 'GOES-18 infrared · 10.3 µm · ' + (w.sector && w.sector !== 'conus' ? '1 min sector' : '5 min regional');
    } else if (mode === 'radar') {
      $('now').textContent = w.tRadar ? scanTime.format(w.tRadar) : 'Scan time unavailable';
      $('summary').textContent = w.radarSource + (w.radarImage.hasEcho ? '' : ' · No echoes in view');
    } else {
      $('summary').innerHTML = describe();
    }
    const parts = [], now = new Date();
    if (w.live || w.archived) {
      if (w.tSat) parts.push('Satellite ' + fmt(w.tSat));
      if (w.tRadar) parts.push('radar ' + fmt(w.tRadar > now ? now : w.tRadar));
    }
    if ((w.live || w.archived) && !w.cloudTop) parts.push('Fog assessment unavailable');
    if (w.archived) parts.push(w.station ? w.station.id + ' ' + w.station.c + ' °C' : 'Surface temperature estimated');
    const ts = w.live && T && T.status();
    if (ts && ts.ok) parts.push(ts.count + ' buses and trains live');
    else if (ts && ts.error) parts.push('transit feed down');
    $('src').textContent = parts.join(' · ') || ' ';
    $('src').style.display = parts.length && !mode ? '' : 'none';
  }

  /* A stored real radar frame. Radar says nothing about cloud, so the sky is simply drawn overcast. */
  function rainReplay() {
    const r = window.SFREPLAY_RAIN, n = WX.WG * WX.WG, when = new Date(r.when);
    return { WG: WX.WG, fog: new Float32Array(n), cloud: new Float32Array(n).fill(0.8), rain: WX.cityReplayGrid(r.rain),
             time: when, tSat: null, tRadar: when, live: false, replay: true, radarOnly: true };
  }

  function showFrame(w) {
    current = w;
    $('map').style.visibility = '';
    if ((mode === 'satellite' && !w.infrared) || (mode === 'radar' && !w.radarImage)) mode = '';
    R.setWeather(w);
    window.SFSTATE = w;
    if ((w.live || w.replay) && w.goes) updateFiles(w);
    elev = WX.sun(realClock(), 37.77, -122.44).elev;
    label(w);
    $('startup').hidden = true;
  }

  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const w = scene === 'replay' ? Object.assign(await WX.archiveFrame(window.SFREPLAY), {archived:false, replay:true})
        : scene === 'rainreplay' ? rainReplay()
        : scene === 'night' ? WX.demo('clear', clock())
        : scene ? WX.demo(scene, clock()) : await WX.fetchLive();
      if (!await rendererReady) return;
      if (w.live && w.tSat) {
        if (liveFrame?.motion && +liveFrame.tSat === +w.tSat) w.motion = liveFrame.motion;
        else {
          const age = w.tSat - liveFrame?.tSat;
          const prev = age >= 25000 && age <= 480000 ? liveFrame : null;
          if (prev) w.motion = WX.scanMotion(prev,w);
        }
      }
      liveFrame = w;
      if (!historyOpen) showFrame(w);
      if (w.live && !historyOpen) {
        updateTimeline();
        refreshRecent();
      }
    } catch (e) {
      if (!await rendererReady) return;
      $('startup').hidden = true;
      if (!historyOpen) $('summary').textContent = 'Live data did not load (' + e.message + '). Retrying in a minute.';
      setTimeout(refresh, 60000);
    } finally { refreshing = false; }
  }
  /* Radar is checked every minute, on its own, so rain shows up as soon as a new scan is out. */
  async function refreshRadar() {
    if (scene || !liveFrame || !liveFrame.live || !WX.fetchRadar || document.hidden) return;
    try {
      const r = await WX.fetchRadar();
      if (liveFrame.tRadar && r.tRadar && +r.tRadar === +liveFrame.tRadar && r.source === liveFrame.radarSource) return;
      liveFrame = Object.assign({}, liveFrame, { rain: r.rain, tRadar: r.tRadar, radarSource: r.source, radarImage: r.image,
        raw: { ...liveFrame.raw, dbz: r.dbz } });
      if (!historyOpen) showFrame(liveFrame);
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
    const occupied = [];
    for (const l of labelEls) {
      const [x, y] = R.llToScreen(l.lat, l.lon, l.el.textContent === 'Golden Gate Bridge' ? 30 : near ? 4 : 12, mode);
      let show = (l.set === 'near') === near && x > 30 && y > 20 && x < w - 30 && y < h - 20;
      if (show && !near) {
        const halfWidth = 5 + l.el.textContent.length * 3.5;
        show = !occupied.some(box => Math.abs(y-box.y) < 16 && Math.abs(x-box.x) < halfWidth + box.halfWidth);
        if (show) occupied.push({x, y, halfWidth});
      }
      l.el.style.display = show ? '' : 'none';
      if (show) { l.el.style.left = x.toFixed(1) + 'px'; l.el.style.top = y.toFixed(1) + 'px'; }
    }
  }

  // ---- frame loop ---------------------------------------------------------------------------
  let last = 0, lastInput = 0, lastSkyKey = '';
  let shownSwell;
  function loop(ms) {
    requestAnimationFrame(loop);
    const busy = ms - lastInput < 400;
    if ((!busy && ms - last < 95) || document.hidden) return;
    last = ms;
    const info = R.frame(still ? Number(still) : ms / 1000, clock(), mode);
    if (!info) return;
    if (info.swell!==shownSwell) {
      shownSwell=info.swell;
      $('swellReading').textContent=shownSwell
        ? 'Swell from '+Math.round(shownSwell.from)+'° · '+shownSwell.period.toFixed(1)+' s · '+scanTime.format(shownSwell.end)
        : 'No recent swell reading for this frame';
    }
    visitor.update(ms);
    placeLabels();
    const key = Math.round(info.sun.elev * 4) + '/' + Math.round(info.overcast * 10) + '/' + Math.round(info.fog * 10);
    if (key !== lastSkyKey) {
      lastSkyKey = key;
      elev = info.sun.elev;
      document.body.classList.toggle('dark', elev < -3);
      document.body.style.background = `rgb(${info.sky.map(Math.round).join(',')})`;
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
  window.addEventListener('keydown', ev => {
    if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey ||
        ev.target?.isContentEditable || ev.target?.matches('textarea, input:not(#scrub)')) return;
    const speedSelect = ev.target === $('speed');
    if (speedSelect && CSS.supports('selector(select:open)') && ev.target.matches(':open')) return;
    if (!scene && frames.length && !ev.shiftKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      stopPlayback();
      const direction = ev.key === 'ArrowRight' ? 1 : -1;
      if (historyOpen) {
        const index = Math.max(0, frameIndex + direction);
        if (index === frames.length) leaveHistory();
        else if (index !== frameIndex) selectFrame(index);
      } else {
        const steps = stepsBeforeLive - direction;
        if (steps > 0) stepFromLive(steps);
        else if (steps === 0) leaveHistory();
      }
      return;
    }
    if (ev.target === $('scrub') || speedSelect) return;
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
    if (mode) return;
    const hit = R.pick(p[0], p[1]), tip = $('tip');
    let text = '';
    // tapping a vehicle shows just its line and the vehicles on it; tapping one again, or anywhere else, brings them all back
    if (tapped) R.routes.only = hit.vehicle && hit.vehicle.route !== R.routes.only ? hit.vehicle.route : null;
    if (hit.vehicle) text = hit.vehicle.title + ' · ' + (KIND[hit.vehicle.kind] || 'transit') + (hit.vehicle.toStart ? ' · heading to first stop' : '');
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
    R.setView(SFMAP.OX + (u - v) * 4, SFMAP.TOP + (u + v) * 2 - 6, z);
    lastInput = performance.now();
  }
  for (const source of ['satellite', 'radar']) {
    $(source).addEventListener('click', () => {
      mode = mode === source ? '' : source;
      $('tip').style.display = 'none';
      if (current) label(current);
    });
  }

  function stopPlayback() {
    playing = false;
    clearTimeout(timer);
    $('play').textContent = 'Play';
  }

  function updateFiles(entry) {
    const links = $('weatherFiles');
    links.replaceChildren();
    const add = (label, url) => {
      const link = document.createElement('a');
      link.textContent = label; link.href = url; link.target = '_blank'; link.rel = 'noopener';
      links.appendChild(link);
    };
    entry.goes.forEach((key, i) => add(['Visible', '3.9 µm', '10.3 µm'][i], 'https://noaa-goes18.s3.amazonaws.com/' + key));
    entry.cloudTop?.keys?.forEach((key,i)=>add(['Cloud phase','Cloud-top height'][i],'https://noaa-goes18.s3.amazonaws.com/'+key));
    if (entry.mrms) add('Radar', 'https://noaa-mrms-pds.s3.amazonaws.com/' + entry.mrms);
    if (entry.station) links.append(document.createTextNode(entry.station.id + ' · ' + entry.station.c + ' °C · ' + scanTime.format(new Date(entry.station.time))));
    $('files').hidden = false;
  }

  const dataRoot = 'https://raw.githubusercontent.com/mei-lan/sf-microclimate/weather-history/';
  const hourCache = new Map();
  let timelineLabel = 'Last 24 h', originScan = 0, originClock = 0;
  const minuteDuration = 450;
  const speed = () => Number($('speed').value);

  async function readJSON(path) {
    const response = await fetch(dataRoot + path, {cache: 'no-cache'});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  function readHour(ref) {
    if (!hourCache.has(ref.path)) {
      const promise = readJSON(ref.path).catch(error => { hourCache.delete(ref.path); throw error; });
      hourCache.set(ref.path, promise);
      if (hourCache.size > 4) hourCache.delete(hourCache.keys().next().value);
    }
    return hourCache.get(ref.path);
  }

  async function observation(ref) {
    if (!ref.path) return ref;
    const hour = await readHour(ref);
    const entry = hour.frames[new Date(ref.slot).getUTCMinutes()];
    if (entry?.slot !== ref.slot) throw new Error('Scan unavailable');
    return {...entry, echo: hour.echoes[entry.mrms]};
  }

  function decodeScan(entry) {
    if (!decoded.has(entry.sat)) {
      const pending = WX.archiveFrame(entry).catch(error => { decoded.delete(entry.sat); throw error; });
      if (decoded.size >= 10) decoded.delete(decoded.keys().next().value);
      decoded.set(entry.sat, pending);
    }
    return decoded.get(entry.sat);
  }

  // Warm the same decoded frames used by the scrubber. A keypress can join an in-flight read.
  function preloadPrevious(live) {
    if (historyOpen || !live?.tSat) return;
    for (const ref of frames.slice(-2).reverse()) {
      observation(ref).then(decodeScan).then(previous => {
        if (ref !== frames.at(-1) || historyOpen || !liveFrame || +live.tSat !== +liveFrame.tSat || liveFrame.motion) return;
        const age = liveFrame.tSat - previous.tSat;
        if (age < 25000 || age > 480000) return;
        liveFrame.motion = WX.scanMotion(previous, liveFrame);
        if (current === liveFrame && liveFrame.motion) R.setWeather(liveFrame);
      }).catch(() => {}); // A failed preload can be retried by selecting the frame.
    }
  }

  function resetPlaybackClock() {
    originScan = frames[frameIndex]?.ms || 0;
    originClock = performance.now();
  }

  function scheduleNext() {
    clearTimeout(timer);
    const next = frameIndex + 1;
    if (next === frames.length) {
      timer = setTimeout(() => { originClock = 0; selectFrame(0); }, minuteDuration / speed());
      return;
    }
    const toClock = minuteDuration / (60000 * speed());
    const delay = originClock + (frames[next].ms - originScan) * toClock - performance.now();
    timer = setTimeout(() => {
      const target = originScan + (performance.now() - originClock) / toClock;
      let i = next;
      while (i + 1 < frames.length && frames[i+1].ms <= target) i++;
      selectFrame(i);
    }, Math.max(0, delay));
  }

  async function selectFrame(index) {
    const ticket = ++generation, ref = frames[index];
    stepsBeforeLive = 0;
    historyOpen = true;
    $('goLive').setAttribute('aria-pressed', 'false');
    frameIndex = index;
    $('scrub').value = index;
    const stamp = scanTime.format(new Date(ref.slot));
    $('scrub').setAttribute('aria-valuetext', stamp);
    $('historyStatus').textContent = 'Loading ' + stamp + '…';
    try {
      const entry = await observation(ref);
      if (ticket !== generation) return;
      const w = await decodeScan(entry);
      if (ticket !== generation) return;
      showFrame(w);
      last = 0;
      updateFiles({...entry,cloudTop:w.cloudTop});
      const newest = new Date(frames[frames.length-1].slot);
      const stale = Date.now() - newest > 90 * 60000;
      $('historyStatus').textContent = stamp + ' · ' + (isRapid(ref) ? '1 min scan' : '5 min scan')
        + (stale ? ' · archive ends ' + scanTime.format(newest) : '');
      // The preceding scan supplies animation only. Draw the selection as soon as it is ready.
      const predecessor = frames[frameIndex - 1];
      if (predecessor && ref.ms - predecessor.ms <= 480000 && !w.motion) {
        observation(predecessor).then(decodeScan).then(previous => {
          if (generation !== ticket || current !== w) return;
          w.motion = WX.scanMotion(previous, w);
          if (w.motion) R.setWeather(w);
        }).catch(() => {});
      }
      if (playing) {
        if (!originClock) resetPlaybackClock();
        const ahead = frames[Math.min(index + 3, frames.length - 1)];
        if (ahead.path && ahead.path !== ref.path) readHour(ahead).catch(() => {});
        scheduleNext();
      }
    } catch (error) {
      if (ticket !== generation) return;
      stopPlayback();
      $('historyStatus').textContent = 'Could not read ' + stamp + '. Choose another time.';
    }
  }

  function leaveHistory() {
    stepsBeforeLive = 0;
    historyOpen = false; generation++;
    stopPlayback();
    $('goLive').setAttribute('aria-pressed', 'true');
    $('files').hidden = true;
    $('scrub').value = frames.length;
    $('scrub').setAttribute('aria-valuetext', 'Live');
    updateTimeline();
    refreshRecent();
    if (liveFrame) showFrame(liveFrame);
    else { current = window.SFSTATE = null; $('map').style.visibility = 'hidden'; refresh(); }
  }

  let published = [], recent = [], recentJob = null, lastRecent = '';
  let newestVerifiedFor = 0;
  const isRapid = f => !!f.path || (f.direct && f.sector !== 'conus');
  function updateTimeline(extendHistory = false) {
    if (historyOpen && (!extendHistory || playing)) return;
    const selected = historyOpen ? frames[frameIndex] : null;
    const end = published.at(-1)?.ms || 0;
    // The archive can catch up to (or pass) the live scan. Reserve the
    // live slider position for its scan, so Left always goes back in time.
    const cutoff = liveFrame?.tSat ? +liveFrame.tSat - 1000 : Infinity;
    const merged = published.concat(recent.filter(f=>f.ms>end))
      .filter(f=>Date.parse(f.sat || f.slot)<cutoff);
    if (!merged.length) {
      if (selected) return;
      frames = [];
      if (published.length) $('historyStatus').textContent = 'No earlier observations available';
      $('scrub').max = $('scrub').value = 0;
      $('scrub').setAttribute('aria-valuetext', 'Live');
      $('scrub').disabled = $('play').disabled = true;
      return;
    }
    const endMinute = Math.floor(merged.at(-1).ms/60000);
    const nextFrames = merged.filter(f=>Math.floor(f.ms/60000)>=endMinute-1440);
    if (selected) {
      const index = nextFrames.findIndex(f => f.ms === selected.ms);
      if (index < 0) return;
      frames = nextFrames;
      frameIndex = index;
      $('scrub').max = frames.length;
      $('scrub').value = index;
      return;
    }
    frames = nextFrames;
    const rapid=frames.some(isRapid), regional=frames.some(f=>!isRapid(f));
    timelineLabel = 'Last 24 h · '+(rapid && regional?'1–5':rapid?'1':'5')+' min scans';
    const lag = liveFrame?.tSat - frames.at(-1).ms;
    if (lag>6*60000) timelineLabel = 'History through '+scanTime.format(new Date(frames.at(-1).ms));
    $('scrub').max = frames.length;
    $('scrub').value = frames.length;
    $('scrub').setAttribute('aria-valuetext','Live');
    $('scrub').disabled = $('play').disabled = false;
    $('historyStatus').textContent = timelineLabel;
  }
  function refreshRecent() {
    if (recentJob) return recentJob;
    if (historyOpen || !liveFrame?.tSat) return;
    const after = published.at(-1)?.ms || 0, live = liveFrame, key = after + '/' + Number(live.tSat);
    if (lastRecent === key) { updateTimeline(); preloadPrevious(live); return; }
    function useRecent(refs, complete) {
      if (+live.tSat !== +liveFrame.tSat) return;
      // Keep older known scans while the rest of this hour is being verified.
      newestVerifiedFor = +live.tSat;
      recent = complete ? refs : recent.filter(f => f.ms < refs[0].ms).concat(refs);
      updateTimeline(true);
      preloadPrevious(live);
      if (stepsBeforeLive && refs.length >= stepsBeforeLive && frames.length >= stepsBeforeLive) {
        selectFrame(frames.length - stepsBeforeLive);
      }
    }
    recentJob = SFRECENT.list(after, live, refs => useRecent(refs, false)).then(refs => {
      lastRecent = key;
      useRecent(refs, true);
    }).catch(() => { updateTimeline(); preloadPrevious(live); }).finally(() => {
      recentJob = null;
      if (!historyOpen && +liveFrame.tSat !== +live.tSat) refreshRecent();
    });
    return recentJob;
  }
  async function stepFromLive(steps) {
    const ticket = ++generation;
    stepsBeforeLive = steps;
    if (newestVerifiedFor !== +liveFrame?.tSat && liveFrame?.tSat - frames.at(-1)?.ms > 75000) {
      $('scrub').value = Math.max(0, frames.length - steps);
      const pending = steps === 1 ? '1 observation back' : steps + ' observations back';
      $('scrub').setAttribute('aria-valuetext', pending);
      $('historyStatus').textContent = 'Checking recent scans · ' + pending;
      await refreshRecent();
    }
    if (ticket !== generation) return;
    stepsBeforeLive = 0;
    if (frames.length) selectFrame(Math.max(0, frames.length - steps));
  }

  let loadingArchive = false;
  async function loadTimeline() {
    if (scene || loadingArchive || (historyOpen && published.length)) return;
    loadingArchive = true;
    try {
      const [regional, rapid] = await Promise.allSettled([readJSON('coast-5min.json'), readJSON('rapid/index.json')]);
      const coarse = regional.value?.version === 2 ? regional.value.frames : [];
      const fine = rapid.value?.version === 1 ? rapid.value.hours.flatMap(h => h.slots.map(slot => ({
        slot, ms: Date.parse(slot), path: 'rapid/' + h.hour + '.json?v=' + h.version,
      }))) : [];
      // A regional composite can use a scan from four minutes before its display time.
      // Keep it only when it adds an observation more recent than the last rapid scan.
      const fineMinutes = new Set(fine.map(f => Math.floor(f.ms / 60000)));
      const fallback = coarse.filter(f => {
        for (let m = Math.floor(Date.parse(f.sat)/60000); m <= Math.floor(Date.parse(f.slot)/60000); m++) {
          if (fineMinutes.has(m)) return false;
        }
        return true;
      }).map(f => ({...f, ms: Date.parse(f.slot)}));
      const merged = [...fine, ...fallback].sort((a,b) => a.ms - b.ms);
      if (!merged.length) throw new Error('No archived scans');
      published = merged;
      updateTimeline(true);
      if (liveFrame?.tSat - frames.at(-1)?.ms <= 75000) preloadPrevious(liveFrame);
      refreshRecent();
    } catch (error) {
      if (!frames.length) $('historyStatus').textContent = 'History unavailable · retrying';
    } finally {
      loadingArchive = false;
    }
  }

  $('timeline').hidden = !!scene;
  $('goLive').onclick = () => { leaveHistory(); loadTimeline(); };
  $('scrub').oninput = () => {
    stopPlayback();
    const index = Number($('scrub').value);
    if (index === frames.length) leaveHistory();
    else if (!historyOpen && index === frames.length - 1) stepFromLive(1);
    else selectFrame(index);
  };
  try { $('speed').value = localStorage.getItem('sf-playback-speed') || '1'; } catch (_) {}
  if (!speed()) $('speed').value = '1';
  $('speed').onchange = () => {
    try { localStorage.setItem('sf-playback-speed', $('speed').value); } catch (_) {}
    if (playing) { resetPlaybackClock(); scheduleNext(); }
  };
  $('play').onclick = () => {
    if (playing) stopPlayback();
    else {
      playing = true; originClock = 0; $('play').textContent = 'Pause';
      selectFrame(historyOpen ? (frameIndex + 1) % frames.length : 0);
    }
  };
  for (const [id, factor] of [['zoomIn', 1.5], ['zoomOut', 1 / 1.5]]) {
    $(id).onclick = () => R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, factor);
  }
  $('creditsBtn').addEventListener('click', () => $('credits').classList.toggle('open'));


  const rendererReady = R.init().then(() => {
    R.attach(canvas);
    R.setRoutes(window.SFROUTES);
    R.home();
    if (params.get('ll')) {                     // ?ll=37.79,-122.40&z=24 opens on a spot
      const [la, lo] = params.get('ll').split(',').map(Number);
      flyTo(la, lo, Number(params.get('z')) || 24);
    }
    makeLabels();
    window.addEventListener('resize', () => { R.resize(); R.setView(R.cam.x, R.cam.y, R.cam.z); });
    loadTimeline();
    setInterval(() => { if (!document.hidden) loadTimeline(); }, 5 * 60000);
    if (T) T.start();
    requestAnimationFrame(loop);
    setInterval(() => { if (!scene && !document.hidden) refresh(); }, 60000);
    setInterval(refreshRadar, 60 * 1000);
    setInterval(() => { if (current) label(current); }, 5 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && playing) stopPlayback();
      if (!document.hidden && !scene && liveFrame) {
        if (Date.now() - liveFrame.time > 60000) refresh();
        else preloadPrevious(liveFrame);
      }
    });
    return true;
  }).catch(() => {
    $('startup').hidden = true;
    $('summary').textContent = 'The map could not load. Refresh to try again.';
    return false;
  });
  // Start the NOAA request alongside the overview tiles.
  refresh();
})();
