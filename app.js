/* Page glue: camera gestures, live refresh and the preview scenes. */
(function () {
  'use strict';
  const R = window.SFRENDER, WX = window.SFWX, T = window.SFTRANSIT;
  const $ = id => document.getElementById(id);
  const canvas = $('map'), stage = $('stage');

  const nearbyPlaces = [   // west to east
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
  // Keep the whole-city view sparse.
  const citywidePlaces = [['Pacific Ocean', 37.765, -122.583], ['Ocean Beach', 37.758, -122.510], ['Sunset', 37.753, -122.490], ['Richmond', 37.779, -122.490], ['Downtown', 37.783, -122.397],
    ['Mission', 37.757, -122.418], ['Bayview', 37.730, -122.388]];

  const peninsulaPlaces = [
    ['Palo Alto', 37.444, -122.160], ['San Mateo', 37.565, -122.324],
    ['South San Francisco', 37.655, -122.407], ['Redwood City', 37.486, -122.232],
    ['Daly City', 37.687, -122.470], ['SFO', 37.616, -122.386],
    ['Half Moon Bay', 37.464, -122.429], ['Pacifica', 37.610, -122.493],
    ['San Bruno', 37.630, -122.412], ['Millbrae', 37.600, -122.390],
    ['Burlingame', 37.579, -122.346], ['Foster City', 37.558, -122.271],
    ['Belmont', 37.521, -122.275], ['San Carlos', 37.505, -122.261],
    ['Menlo Park', 37.453, -122.182], ['Stanford', 37.427, -122.170],
    ['East Palo Alto', 37.468, -122.140], ['Mountain View', 37.394, -122.079],
    ['Oakland', 37.804, -122.271], ['Alameda', 37.765, -122.244],
    ['Hayward', 37.669, -122.082], ['Fremont', 37.548, -121.989],
  ];
  citywidePlaces.push(...peninsulaPlaces);
  nearbyPlaces.push(...peninsulaPlaces, ['Brisbane', 37.681, -122.401],
    ['Colma', 37.676, -122.459], ['Hillsborough', 37.575, -122.380],
    ['San Carlos Airport', 37.512, -122.249], ['Atherton', 37.462, -122.198],
    ['Woodside', 37.429, -122.254], ['Portola Valley', 37.385, -122.235],
    ['San Antonio', 37.407, -122.107], ['California Avenue', 37.428, -122.143]);

  const neighborhoodLayer = $('neighborhoodLabels');
  const neighborhoodToggle = $('neighborhoods');
  const placeLabels = [];
  let lastLabelView = '', neighborhoodBoxes = [];

  function setNeighborhoods(visible) {
    if (visible && !placeLabels.length) {
      for (const [near, places] of [[false, citywidePlaces], [true, nearbyPlaces]]) {
        for (const [name, lat, lon] of places) {
          const el = document.createElement('span');
          el.textContent = name;
          el.hidden = true;
          neighborhoodLayer.appendChild(el);
          placeLabels.push({ el, lat, lon, near });
        }
      }
    }
    neighborhoodLayer.hidden = !visible;
    neighborhoodBoxes = [];
    neighborhoodToggle.setAttribute('aria-pressed', String(visible));
    lastLabelView = '';
  }
  neighborhoodToggle.onclick = () => {
    setNeighborhoods(neighborhoodLayer.hidden);
    try { localStorage.setItem('sf-neighborhoods', String(!neighborhoodLayer.hidden)); } catch (_) {}
  };
  try { setNeighborhoods(localStorage.getItem('sf-neighborhoods') === 'true'); } catch (_) {}

  function positionNeighborhoods() {
    if (neighborhoodLayer.hidden) return;
    const width = stage.clientWidth, height = stage.clientHeight, dpr = window.devicePixelRatio || 1;
    const view = [R.cam.x, R.cam.y, R.cam.z, width, height, dpr, mode].join('/');
    if (view === lastLabelView) return;
    lastLabelView = view;
    const near = R.cam.z / dpr >= 5, occupied = [];
    neighborhoodBoxes = occupied;
    for (const { el, lat, lon, near: detail } of placeLabels) {
      el.hidden = true;
      if (detail !== near) continue;
      const lift = el.textContent === 'Golden Gate Bridge' ? 30 : near ? 4 : 12;
      const [x, y] = R.llToScreen(lat, lon, lift, mode);
      const halfWidth = 5 + el.textContent.length * 3.5;
      if (x < halfWidth || x > width - halfWidth || y < 8 || y > height - 8) continue;
      if (occupied.some(box => Math.abs(y - box.y) < 16 && Math.abs(x - box.x) < halfWidth + box.halfWidth)) continue;
      occupied.push({ x, y, halfWidth });
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      el.hidden = false;
    }
  }

  const params = new URLSearchParams(location.search);
  const trafficMode = params.get('traffic');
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
  let historyOpen = false, frames = [], frameIndex = 0, generation = 0, timer = 0, playing = false;
  const decoded = new Map();
  const scanTime = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });

  function label(w) {
    const d = realClock(), sf = { timeZone: 'America/Los_Angeles' };
    const stale = w.live && w.tSat && Date.now()-w.tSat > SFRECENT.maxAge(w.sector);
    $('now').textContent = w.replay
      ? 'Replay · ' + d.toLocaleDateString('en-GB', { ...sf, day: 'numeric', month: 'long', year: 'numeric' })
        + ', ' + d.toLocaleTimeString([], { ...sf, hour: 'numeric', minute: '2-digit' }) + (w.radarOnly ? ' · real radar data' : ' · real satellite data')
      : w.live ? (stale ? 'Last scan · ' : 'Live · ')+(w.tSat ? scanTime.format(w.tSat) : fmt(d)) : 'Demo · made-up weather · ' + fmt(d);
    if (hourOverride != null) $('now').textContent = (w.live ? 'Live weather' : w.replay ? 'Replay weather' : 'Demo weather') + ' · light set to ' + hourText(hourOverride);
    if (w.pending) $('now').textContent = w.pending;
    if (w.archived) $('now').textContent = 'Replay · ' + scanTime.format(w.time);
    $('satellite').hidden = !w.infrared;
    $('radar').hidden = !w.radarImage;
    $('satellite').setAttribute('aria-pressed', String(mode === 'satellite'));
    $('radar').setAttribute('aria-pressed', String(mode === 'radar'));
    $('radarLegend').hidden = mode !== 'radar';
    $('scanLegend').hidden = mode !== 'satellite';
    syncTraffic();
    if (mode === 'satellite') {
      $('now').textContent = w.tSat ? scanTime.format(w.tSat) : 'Scan time unavailable';
      $('summary').textContent = 'GOES-18 infrared · 10.3 µm · ' + (w.sector && w.sector !== 'conus' ? '1 min sector' : '5 min regional');
    } else if (mode === 'radar') {
      $('now').textContent = w.tRadar ? scanTime.format(w.tRadar) : 'Scan time unavailable';
      $('summary').textContent = w.radarSource + (w.radarImage.hasEcho ? '' : ' · No echoes in view');
    } else {
      $('summary').textContent = '';
    }
    const parts = [], now = new Date();
    if (w.live || w.archived) {
      if (w.tSat) parts.push('Satellite ' + fmt(w.tSat));
      if (w.tRadar) parts.push('radar ' + fmt(w.tRadar > now ? now : w.tRadar));
    }
    if (!w.pending && (w.live || w.archived) && !w.cloudTop) parts.push('Fog assessment unavailable');
    if (w.archived) parts.push(w.station ? w.station.id + ' ' + w.station.c + ' °C' : 'Surface temperature estimated');
    if (w.pending) parts.push(w.pending);
    const ts = w.live && T && T.status();
    if (ts && ts.ok) parts.push(ts.count + ' buses and trains live');
    else if (ts && ts.error) parts.push('transit feed down');
    $('src').textContent = parts.join(' · ') || ' ';
    $('src').style.display = parts.length && !mode ? '' : 'none';
  }

  /* A stored real radar frame. Radar says nothing about cloud, so the sky is simply drawn overcast. */
  async function rainReplay() {
    const r = window.SFREPLAY_RAIN, n = WX.WG * WX.WG, when = new Date(r.when);
    const radar = await WX.archivedRadar(r);
    return { WG: WX.WG, fog: new Float32Array(n), cloud: new Float32Array(n).fill(0.8), rain: radar.rain,
             radarImage: radar.image, radarSource: radar.source,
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

  // Show the city as soon as the artwork is ready. Empty grids leave all
  // weather layers off until a real observation arrives.
  function showBaseMap() {
    const blank = () => new Float32Array(WX.WG * WX.WG);
    showFrame({live:true, pending:'Loading fog…', time:new Date(), fog:blank(), cloud:blank(), rain:blank()});
  }

  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const w = scene === 'replay' ? Object.assign(await WX.archiveFrame(window.SFREPLAY), {archived:false, replay:true})
        : scene === 'rainreplay' ? await rainReplay()
        : scene === 'night' ? WX.demo('clear', clock())
        : scene ? WX.demo(scene, clock()) : await WX.fetchLive(liveFrame ? null : scan => {
          rendererReady.then(ok => { if (ok && current?.pending && !historyOpen) showFrame(scan); });
        });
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
      if (w.live) {
        updateTimeline(true);
        refreshRecent();
      }
    } catch (e) {
      if (!await rendererReady) return;
      if (scene) {
        $('startupStatus').textContent = 'Preview unavailable. Refresh to try again.';
      } else if (current?.pending) {
        current.pending = 'Fog unavailable · retrying';
        label(current);
      } else if (!historyOpen) {
        $('summary').textContent = 'Weather update failed. Retrying in a minute.';
      }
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

  // ---- frame loop ---------------------------------------------------------------------------
  let last = 0, lastInput = 0, lastSkyKey = '';
  let trafficOn = trafficMode !== '0', trafficActive = false;
  // Preserve the closer framing of old ?traffic=1 links. A normal visit
  // keeps the original SF overview, even as live data and history load.
  let focusTraffic = trafficMode === '1' && !params.has('ll');
  let overview, trafficView;
  function sameView(view) {
    return view && Math.hypot(view.x-R.cam.x,view.y-R.cam.y)<1e-6 && view.z===R.cam.z;
  }
  function syncTraffic() {
    const live = !!current?.live && !historyOpen && !mode;
    const button = $('trafficToggle');
    button.disabled = !live || !window.SFTraffic;
    if (!window.SFTraffic) return;
    const visible = live && trafficOn;
    button.setAttribute('aria-pressed', String(visible));
    $('trafficPanel').hidden = !visible;
    if (!live) selectTransit(null);
    if (trafficActive === visible) return;
    trafficActive = visible;
    if (visible) {
      // Only reframe an untouched overview. Preserve a chosen location,
      // including deep links and pans made while traffic is enabled.
      if (focusTraffic && sameView(overview)) {
        const narrow=stage.clientWidth<650;
        const [u,v]=R.llToUV(37.761,narrow ? -122.412 : -122.435);
        const scale=narrow ? 4.6 : Math.max(3.5,stage.clientWidth/300);
        const lift=narrow && $('mapPanel').open ? 22 : 6;
        R.setView(SFMAP.OX+(u-v)*4,SFMAP.TOP+(u+v)*2-lift,scale*(window.devicePixelRatio||1));
        trafficView={...R.cam};
      }
      focusTraffic = false;
      window.SFTraffic.start();
    } else {
      window.SFTraffic.stop();
      if (!trafficOn && sameView(trafficView)) R.home();
      if (!trafficOn) trafficView=null;
    }
  }
  $('trafficToggle').onclick = () => {
    trafficOn = !trafficOn;
    syncTraffic();
  };
  let shownSwell;
  function loop(ms) {
    requestAnimationFrame(loop);
    const busy = ms - lastInput < 400;
    if ($('startup').hidden === false || document.hidden) return;
    const time = still ? Number(still) : ms / 1000;
    // Keep the weather raster at its idle cadence while cars use display frames.
    if (!busy && ms - last < 95) {
      if (trafficActive) window.SFTraffic.animate(time);
      return;
    }
    last = ms;
    const info = R.frame(time, clock(), mode);
    if (!info) return;
    if (trafficActive) window.SFTraffic.animate(time,true);
    positionNeighborhoods();
    window.SFTraffic?.labelRoads(mode,neighborhoodBoxes);
    if (userPosition) {
      const [x, y] = R.llToScreen(...userPosition, 0, mode);
      locationDot.style.transform = `translate(${x}px, ${y}px)`;
      locationDot.hidden = false;
    }
    if (info.swell!==shownSwell) {
      shownSwell=info.swell;
      $('swellReading').textContent=shownSwell
        ? 'Swell from '+Math.round(shownSwell.from)+'° · '+shownSwell.period.toFixed(1)+' s · '+scanTime.format(shownSwell.end)
        : 'No recent swell reading for this frame';
    }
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
    const old = pts.get(ev.pointerId);
    if (!old) return;
    lastInput = performance.now();
    const p = local(ev);
    pts.set(ev.pointerId, p);
    const dpr = window.devicePixelRatio || 1;
    if (pts.size === 1) {
      moved += Math.abs(p[0] - old[0]) + Math.abs(p[1] - old[1]);
      const dx = (old[0] - p[0]) * dpr / R.cam.z, dy = (old[1] - p[1]) * dpr / R.cam.z;
      pan(dx, dy, ev.pointerType === 'touch' && Math.abs(dx) < Math.abs(dy) * .35);
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch) R.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch);
      pinch = d; moved = 99;
    }
  });
  function selectTransit(vehicle) {
    const info = $('transitInfo');
    const route = vehicle?.route;
    const selected = route && route !== R.routes.only;
    R.routes.only = selected ? route : null;
    info.hidden = !selected;
    if (selected) {
      window.SFTraffic?.dismiss();
      info.textContent = [vehicle.title, vehicle.headsign].filter(Boolean).join(' → ');
    }
  }
  const up = ev => {
    const p = pts.get(ev.pointerId);
    pts.delete(ev.pointerId); pinch = 0;
    if (!pts.size) stage.classList.remove('drag');
    if (p && ev.type === 'pointerup' && moved < 6 && !mode) {
      if (!current?.live || mode || historyOpen) return;
      const {vehicle} = R.pick(p[0], p[1]);
      selectTransit(vehicle);
      if (!vehicle && trafficActive) window.SFTraffic.inspect(p[0], p[1]);
    }
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  // The isometric map bends left from the Mission toward SFO. On a narrow
  // traffic view, keep a vertical scroll on the Peninsula. Dragging or
  // scrolling sideways always gives direct control back to the user.
  function corridorX(y) {
    let last = trafficView;
    for (const [lat,lon] of [[37.655,-122.407], [37.565,-122.324], [37.444,-122.160]]) {
      const [u,v] = R.llToUV(lat,lon);
      const x1 = SFMAP.OX + 4*(u-v), y1 = SFMAP.TOP + 2*(u+v);
      if (y <= y1) return last.x + (x1-last.x) * Math.max(0,(y-last.y)/(y1-last.y));
      last = {x:x1,y:y1};
    }
    return last.x;
  }
  function pan(dx,dy,vertical) {
    const y = R.cam.y + dy;
    const follow = vertical && trafficView && R.cam.z === trafficView.z &&
      Math.abs(R.cam.x - corridorX(R.cam.y)) < 0.01;
    R.setView(follow ? corridorX(y) : R.cam.x + dx, y, R.cam.z);
  }
  stage.addEventListener('wheel', ev => {
    ev.preventDefault();
    lastInput = performance.now();
    if (ev.ctrlKey || ev.metaKey) {
      const p = local(ev);
      R.zoomAt(p[0], p[1], Math.exp(-ev.deltaY * 0.01));
      return;
    }
    const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? stage.clientHeight : 1;
    const scale = unit * (window.devicePixelRatio || 1) / R.cam.z;
    const horizontal = ev.shiftKey && !ev.deltaX;
    pan((horizontal ? ev.deltaY : ev.deltaX) * scale, horizontal ? 0 : ev.deltaY * scale,
        !horizontal && !ev.deltaX);
  }, { passive: false });
  stage.addEventListener('dblclick', ev => { const p = local(ev); lastInput = performance.now(); R.zoomAt(p[0], p[1], 2); });
  window.addEventListener('keydown', ev => {
    if (!$('startup').hidden || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey ||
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
      } else if (direction < 0) selectFrame(frames.length - 1);
      return;
    }
    if (ev.target === $('scrub') || speedSelect) return;
    const step = 40 * (window.devicePixelRatio || 1) / R.cam.z, k = ev.key;
    lastInput = performance.now();
    if (k === 'Escape') selectTransit(null);
    else if (k === '+' || k === '=') R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.5);
    else if (k === '-') R.zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.5);
    else if (k === 'ArrowLeft') R.setView(R.cam.x - step, R.cam.y, R.cam.z);
    else if (k === 'ArrowRight') R.setView(R.cam.x + step, R.cam.y, R.cam.z);
    else if (k === 'ArrowUp') R.setView(R.cam.x, R.cam.y - step, R.cam.z);
    else if (k === 'ArrowDown') R.setView(R.cam.x, R.cam.y + step, R.cam.z);
    else if (k === '0') R.home();
  });

  function flyTo(lat, lon, z) {
    const [u, v] = R.llToUV(lat, lon);
    R.setView(SFMAP.OX + (u - v) * 4, SFMAP.TOP + (u + v) * 2 - 6, z);
    lastInput = performance.now();
  }
  const locate = $('locate'), locationDot = $('locationDot'), locationStatus = $('locationStatus');
  let userPosition = null, statusTimer;
  function locationMessage(message, pending = false) {
    locate.disabled = pending;
    clearTimeout(statusTimer);
    locationStatus.textContent = message;
    if (!pending) statusTimer = setTimeout(() => { locationStatus.textContent = ''; }, 8000);
  }
  locate.onclick = () => {
    userPosition = null;
    locationDot.hidden = true;
    if (!navigator.geolocation) {
      locationMessage('This browser can’t access your location.');
      return;
    }
    locationMessage('Finding your location…', true);
    navigator.geolocation.getCurrentPosition(({coords}) => {
      const {latitude, longitude} = coords;
      if (longitude < SFMAP.W || longitude > SFMAP.E || latitude < SFMAP.S || latitude > SFMAP.N) {
        locationMessage('Your location is outside the map.');
        return;
      }
      userPosition = [latitude, longitude];
      const center = R.toMap(...R.llToScreen(latitude, longitude, 0, mode));
      R.setView(...center, Math.max(R.cam.z, 4 * (window.devicePixelRatio || 1)));
      lastInput = performance.now();
      locationMessage('The pin marks your location.');
    }, error => {
      const message = error.code === 1 ? 'Allow location access in your browser to see your spot.'
        : error.code === 3 ? 'Location timed out. Tap the location button to try again.'
        : 'Couldn’t find your location. Try again.';
      locationMessage(message);
    }, {enableHighAccuracy: true, timeout: 15000, maximumAge: 0});
  };
  for (const source of ['satellite', 'radar']) {
    $(source).addEventListener('click', () => {
      mode = mode === source ? '' : source;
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
  const historyWindow = 60 * 60000;
  const hourCache = new Map();
  let timelineLabel = 'Last hour', originScan = 0, originClock = 0;
  const minuteDuration = 450;
  const speed = () => Number($('speed').value);

  async function readJSON(path) {
    const response = await fetch(dataRoot + path, {cache: 'no-cache', signal: AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  function readHour(ref) {
    if (!hourCache.has(ref.path)) {
      const promise = readJSON(ref.path).catch(error => { hourCache.delete(ref.path); throw error; });
      hourCache.set(ref.path, promise);
    }
    return hourCache.get(ref.path);
  }

  async function observation(ref) {
    if (!ref.path) return ref;
    const hour = await readHour(ref);
    const entry = hour.frames[new Date(ref.slot).getUTCMinutes()];
    if (entry?.slot !== ref.slot) {
      hourCache.delete(ref.path);
      throw new Error('Scan unavailable');
    }
    return {...entry, echo: hour.echoes[entry.mrms]};
  }

  // Selection and background loading share both the source record and the rendered frame.
  function prepare(ref) {
    if (!decoded.has(ref.ms)) {
      const pending = observation(ref).then(async entry => ({entry, w:await WX.archiveFrame(entry)}));
      decoded.set(ref.ms, pending);
      pending.then(() => {
        if (decoded.get(ref.ms) === pending) ready.add(ref.ms);
      }, () => {
        if (decoded.get(ref.ms) === pending) decoded.delete(ref.ms);
      });
    }
    return decoded.get(ref.ms);
  }

  const ready = new Set();
  let candidates = [], queue = [], workers = 0, retryTimer = 0;
  function retryHistory() {
    if (!frames.length) $('historyStatus').textContent = 'Weather history unavailable. Retrying…';
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = 0;
      updateTimeline(true);
      refreshRecent();
    }, 30000);
  }
  function checkReady() {
    if (!liveFrame?.tSat) return;
    const available = candidates.filter(ref => ready.has(ref.ms));
    // Keep the selected instant and slider stable during playback. A missing
    // scan must never lock out the other observations.
    if (historyOpen && available.length < candidates.length) return;
    if (!available.length && (candidates.length || loadingArchive || lastRecent !== catalogKey())) return;
    if (frames.length !== available.length || frames.some((f,i) => f.ms !== available[i].ms)
        || !available.length) publishWindow(available);
  }
  async function drain() {
    workers++;
    try {
      while (queue.length) {
        const ref = queue.shift();
        try {
          const {w} = await prepare(ref);
          const age = liveFrame?.tSat - w.tSat;
          if (ref.ms === candidates.at(-1)?.ms && age >= 25000 && age <= 480000 && !liveFrame.motion) {
            liveFrame.motion = WX.scanMotion(w, liveFrame);
            if (current === liveFrame && liveFrame.motion) R.setWeather(liveFrame);
          }
        } catch (_) { retryHistory(); continue; }
        checkReady();
      }
    } finally { workers--; }
  }
  function preloadWindow() {
    const keep = new Set([...frames, ...candidates].map(ref => ref.ms));
    for (const key of decoded.keys()) if (!keep.has(key)) {
      decoded.delete(key);
      ready.delete(key);
    }
    queue = candidates.filter(ref => !decoded.has(ref.ms)).reverse();
    while (workers < 2 && queue.length) drain();
    checkReady();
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
      let i = Math.min(frameIndex + 1, frames.length - 1);
      while (i + 1 < frames.length && frames[i+1].ms <= target) i++;
      selectFrame(i);
    }, Math.max(0, delay));
  }

  async function selectFrame(index) {
    const ticket = ++generation, ref = frames[index];
    historyOpen = true;
    $('goLive').setAttribute('aria-pressed', 'false');
    frameIndex = index;
    $('scrub').value = index;
    const stamp = scanTime.format(new Date(ref.slot));
    $('scrub').setAttribute('aria-valuetext', stamp);
    try {
      const {entry, w} = await prepare(ref);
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
        prepare(predecessor).then(({w:previous}) => {
          if (generation !== ticket || current !== w) return;
          w.motion = WX.scanMotion(previous, w);
          if (w.motion) R.setWeather(w);
        }).catch(() => {});
      }
      if (playing) {
        if (!originClock) resetPlaybackClock();
        scheduleNext();
      }
    } catch (error) {
      if (ticket !== generation) return;
      stopPlayback();
      $('historyStatus').textContent = 'Could not read ' + stamp + '. Choose another time.';
    }
  }

  function leaveHistory() {
    historyOpen = false; generation++;
    stopPlayback();
    $('goLive').setAttribute('aria-pressed', 'true');
    $('files').hidden = true;
    $('scrub').value = frames.length;
    $('scrub').setAttribute('aria-valuetext', 'Live');
    updateTimeline();
    if (frames.length) publishWindow(frames);
    refreshRecent();
    if (liveFrame) showFrame(liveFrame);
    else refresh();
  }

  let published = [], recent = [], recentJob = null, lastRecent = '';
  function catalogKey() { return (published.at(-1)?.ms || 0) + '/' + Number(liveFrame.tSat); }
  const isRapid = f => !!f.path || (f.direct && f.sector !== 'conus');
  function updateTimeline(extendHistory = false) {
    if (!liveFrame?.tSat || (historyOpen && !extendHistory)) return;
    const archivedMinutes = new Set(published.map(f => Math.floor(f.ms / 60000)));
    // The archive can catch up to (or pass) the live scan. Reserve the
    // live slider position for its scan, so Left always goes back in time.
    const cutoff = liveFrame?.tSat ? +liveFrame.tSat - 1000 : Infinity;
    const now = Date.now(), start = now - historyWindow;
    candidates = published.concat(recent.filter(f => !archivedMinutes.has(Math.floor(f.ms / 60000)))).sort((a,b) => a.ms-b.ms).filter(f => {
      const observed = Date.parse(f.sat || f.slot);
      return f.ms >= start && f.ms <= now && observed >= start && observed < cutoff;
    });
    preloadWindow();
  }
  // Every position offered by the slider is already decoded.
  function publishWindow(nextFrames) {
    const selected = historyOpen ? frames[frameIndex] : null;
    if (!nextFrames.length) {
      if (selected) {
        historyOpen = false;
        generation++;
        stopPlayback();
        if (liveFrame) showFrame(liveFrame);
        $('goLive').setAttribute('aria-pressed', 'true');
      }
      frames = nextFrames;
      $('historyStatus').textContent = 'No observations from the last hour';
      $('scrub').max = $('scrub').value = 0;
      $('scrub').setAttribute('aria-valuetext', 'Live');
      $('scrub').disabled = $('play').disabled = true;
      return;
    }
    if (selected) {
      const index = nextFrames.findIndex(f => f.ms === selected.ms);
      frames = nextFrames;
      if (index < 0) {
        $('scrub').max = frames.length;
        selectFrame(0);
        return;
      }
      frameIndex = index;
      $('scrub').max = frames.length;
      $('scrub').value = index;
      if (playing) { resetPlaybackClock(); scheduleNext(); }
      return;
    }
    frames = nextFrames;
    const rapid=frames.some(isRapid), regional=frames.some(f=>!isRapid(f));
    timelineLabel = 'Last hour · '+(rapid && regional?'1–5':rapid?'1':'5')+' min scans';
    const lag = liveFrame?.tSat - frames.at(-1).ms;
    if (lag>6*60000) timelineLabel = 'History through '+scanTime.format(new Date(frames.at(-1).ms));
    $('scrub').max = frames.length;
    $('scrub').value = frames.length;
    $('scrub').setAttribute('aria-valuetext','Live');
    $('scrub').disabled = $('play').disabled = false;
    $('historyStatus').textContent = timelineLabel + ' · ' + frames.length + ' ready';
  }
  function refreshRecent() {
    if (recentJob) return recentJob;
    if (!liveFrame?.tSat || loadingArchive) return;
    const live = liveFrame, key = catalogKey();
    if (lastRecent === key) { updateTimeline(); return; }
    function useRecent(refs, complete) {
      if (+live.tSat !== +liveFrame.tSat) return;
      // Keep older known scans while the rest of this hour is being verified.
      recent = complete ? refs : recent.filter(f => f.ms < refs[0].ms).concat(refs);
      updateTimeline(true);
    }
    recentJob = SFRECENT.list(0, live, refs => useRecent(refs, false), new Set(published.map(f => Math.floor(f.ms / 60000)))).then(refs => {
      lastRecent = key;
      useRecent(refs, true);
    }).catch(() => { retryHistory(); }).finally(() => {
      recentJob = null;
      if (key !== catalogKey()) refreshRecent();
    });
    return recentJob;
  }
  let loadingArchive = false;
  async function loadTimeline() {
    if (scene || loadingArchive) return;
    loadingArchive = true;
    try {
      const index = await readJSON('rapid/index.json');
      if (index.version !== 1) throw Error('Unknown archive format');
      const start = Date.now() - historyWindow;
      // Let the direct NOAA reader fill any hour still cropped to the old map.
      published = (window.SFMAP && index.grid !== WX.WG ? [] : index.hours).flatMap(h => h.slots.map(slot => ({
        slot, ms: Date.parse(slot), path: 'rapid/' + h.hour + '.json?v=' + h.version,
      }))).filter(ref => ref.ms >= start).sort((a,b) => a.ms - b.ms);
      const paths = new Set(published.map(ref => ref.path));
      for (const path of hourCache.keys()) if (!paths.has(path)) hourCache.delete(path);
      updateTimeline(true);
    } catch (error) {
      if (!frames.length) $('historyStatus').textContent = 'History unavailable · retrying';
    } finally {
      loadingArchive = false;
      refreshRecent();
    }
  }

  $('timeline').hidden = !!scene;
  $('goLive').onclick = () => { leaveHistory(); loadTimeline(); };
  $('scrub').oninput = () => {
    stopPlayback();
    const index = Number($('scrub').value);
    if (index === frames.length) leaveHistory();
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
    if (R.cam) overview={...R.cam};
    if (params.get('ll')) {                     // ?ll=37.79,-122.40&z=24 opens on a spot
      const [la, lo] = params.get('ll').split(',').map(Number);
      flyTo(la, lo, Number(params.get('z')) || 24);
    }
    function resizeMap() {
      const fitted = R.cam.z === R.fitZoom();
      R.resize();
      R.setView(R.cam.x, R.cam.y, fitted ? R.fitZoom() : R.cam.z);
      if (overview) overview.z=R.fitZoom();
    }
    window.addEventListener('resize', resizeMap);
    if (window.ResizeObserver) new ResizeObserver(resizeMap).observe(stage);
    if (!scene) showBaseMap();
    loadTimeline();
    setInterval(() => { if (!document.hidden) loadTimeline(); }, 5 * 60000);
    if (T) T.start();
    requestAnimationFrame(loop);
    setInterval(() => { if (!scene && !document.hidden) refresh(); }, 60000);
    setInterval(refreshRadar, 60 * 1000);
    setInterval(() => { if (current) label(current); }, 5 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && playing) stopPlayback();
      if (!document.hidden && !scene) {
        if (!liveFrame || Date.now() - liveFrame.time > 60000) refresh();
        else preloadWindow();
      }
    });
    return true;
  }).catch(() => {
    $('startupStatus').textContent = 'Map unavailable. Refresh to try again.';
    return false;
  });
  // Start the NOAA request alongside the overview tiles.
  refresh();
})();
