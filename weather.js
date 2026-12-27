/* Live weather for the map: satellite + radar -> fog / cloud / rain grids.

   Sources (all public, no key, CORS-enabled so the page can read the pixels):
     GOES-18 channel 2  (visible, 0.5 km)      -> daytime cloud brightness
     GOES-18 channel 7  (3.9 um, 2 km)         -> night-time fog test
     GOES-18 channel 13 (10.3 um, 2 km)        -> cloud-top temperature
       calibrated NOAA scan files, every minute in a covering mesoscale sector or every five minutes regionally
     NOAA ACTP cloud phase and ACHA cloud-top height -> confirm low liquid cloud
     NOAA MRMS base reflectivity (1 km)        -> rain
       from NOAA's own map server, new every 2 minutes (see "radar" below)

   Radar and satellite refresh separately: fetchRadar() is cheap enough to call
   every minute, fetchLive() also checks for a new satellite scan every minute.

   The low-cloud layer requires a liquid cloud top, a reliable height at or
   below the local cutoff, and the day or night spectral signature. */
(function () {
  'use strict';
  const M = window.SFMAP, LUT = window.SFLUT;
  const WG = M.NC / 2;                       // weather cells per side (about 440 m)
  const Z = 10;
  const TILES = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/';
  const STAMP = 'https://mesonet.agron.iastate.edu/data/gis/images/';

  const CFG = {
    maxFogTop: 1500,      // Local marine low-cloud cut, metres above sea level
    coldTop: 14,          // K below the surface air: cloud top is above the marine layer
    dayRn: [0.22, 0.34],  // sun-normalised reflectance ramp for low cloud
    day39: [9, 15],       // (T3.9 - T10.3) / cos(sun zenith): sunlit water droplets glow at 3.9 um
    lowSunBoost: 0.025,   // threshold rises as the sun gets low (hazier path)
    nightBTD: [0.6, 1.6], // T(10.3) - T(3.9) ramp for low water cloud
    rainDbz: 13,          // weakest echo drawn as rain. Against 256 airport reports (probe/radar/
                          // validate.js) 13 agreed best for MRMS; it reads about 5 dBZ below the n0q
                          // composite this was first set for (15), which missed light rain.
  };

  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  function tileXY(lat, lon, z) {
    const n = Math.pow(2, z), r = lat * Math.PI / 180;
    return [(lon + 180) / 360 * n, (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n];
  }

  function loadImage(url) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('could not load ' + url));
      im.src = url;
    });
  }

  /* One tile layer over the map square (or other bounds b) -> function (lat, lon) -> [r, g, b, a]. */
  async function layer(name, bucket, b) {
    b = b || M;
    const [x0, y0] = tileXY(b.N, b.W, Z), [x1, y1] = tileXY(b.S, b.E, Z);
    const tx0 = Math.floor(x0), ty0 = Math.floor(y0);
    const nx = Math.floor(x1) - tx0 + 1, ny = Math.floor(y1) - ty0 + 1;
    const cv = document.createElement('canvas');
    cv.width = nx * 256; cv.height = ny * 256;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const jobs = [];
    for (let a = 0; a < nx; a++) for (let c = 0; c < ny; c++) {
      jobs.push(loadImage(`${TILES}${name}/${Z}/${tx0 + a}/${ty0 + c}.png?t=${bucket}`)
        .then(im => cx.drawImage(im, a * 256, c * 256)));
    }
    await Promise.all(jobs);
    const d = cx.getImageData(0, 0, cv.width, cv.height).data, w = cv.width, h = cv.height;
    return (lat, lon) => {
      const [x, y] = tileXY(lat, lon, Z);
      const px = clamp(Math.floor((x - tx0) * 256), 0, w - 1);
      const py = clamp(Math.floor((y - ty0) * 256), 0, h - 1);
      const i = (py * w + px) * 4;
      return [d[i], d[i + 1], d[i + 2], d[i + 3]];
    };
  }

  // ---- colour -> value ------------------------------------------------------
  const key = c => (c[0] << 16) | (c[1] << 8) | c[2];
  const dbzInv = new Map();
  for (const [rgb, dbz] of LUT.n0q) if (!dbzInv.has(rgb)) dbzInv.set(rgb, dbz);

  function nearest(inv, c) {
    let best = 0, bd = 1e9;
    for (const [rgb, v] of inv) {
      const dr = (rgb >> 16) - c[0], dg = ((rgb >> 8) & 255) - c[1], db = (rgb & 255) - c[2];
      const dd = dr * dr + dg * dg + db * db;
      if (dd < bd) { bd = dd; best = v; }
    }
    inv.set(key(c), best);
    return best;
  }
  const lookup = (inv, c) => { const v = inv.get(key(c)); return v === undefined ? nearest(inv, c) : v; };
  const kelvin = i => i < 176 ? 330 - i / 2 : 418 - i;

  // ---- sun --------------------------------------------------------------------
  function sun(date, lat, lon) {
    const rad = Math.PI / 180;
    const start = Date.UTC(date.getUTCFullYear(), 0, 0);
    const doy = (date.getTime() - start) / 864e5;
    const g = 2 * Math.PI / 365.25 * (doy - 1);
    const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g)
      - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
      - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const mins = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
    const ha = ((mins + eqt + 4 * lon) / 4 - 180) * rad;
    const la = lat * rad;
    const sinEl = Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha);
    const el = Math.asin(sinEl);
    let az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
    return { elev: el / rad, az: ((az / rad) + 360) % 360 };
  }

  /* Reflectivity -> rain strength 0..1. Below CFG.rainDbz it is drizzle at most, or
     rain that dries up before it lands; 40 dBZ and up is a downpour. */
  const rainOf = dbz => dbz >= CFG.rainDbz ? clamp((dbz - 8) / 32, 0.25, 1) : 0;

  // ---- the classifier ------------------------------------------------------------
  /* s: {R, T13, T7, dbz, elev, Ts}  ->  {fog, cloud, rain} each 0..1
     cloud < 0.4 is thin high cloud (the sun still gets through). */
  function classify(s) {
    const mu = Math.max(Math.sin(s.elev * Math.PI / 180), 0.1);
    const colder = s.Ts - s.T13;
    const Rn = s.R / mu;
    const day = smooth(2, 9, s.elev), night = 1 - smooth(-7, -2, s.elev);
    let fog = 0, cloud = 0;
    if (colder > CFG.coldTop) {
      let thickIR = smooth(26, 48, colder);
      // Thin cirrus looks cold at 10.3 um but lets the warm ground through at 3.9 um, so it reads a few
      // degrees warmer there. That is high, see-through cloud (stars still out), not an overcast.
      // Only trusted for moderately cold tops; very cold tops are thick whatever 3.9 um says.
      if (colder < 45) thickIR *= 1 - smooth(0, 2.5, s.T7 - s.T13);
      // A solid deck of water cloud above the marine layer reads colder at 3.9 um instead, like fog does.
      thickIR = Math.max(thickIR, 0.7 * smooth(0.6, 1.6, s.T13 - s.T7));
      const thickVis = smooth(0.45, 0.75, Rn);
      const thick = day * Math.max(thickVis, thickIR * 0.6) + (1 - day) * thickIR;
      cloud = 0.25 + 0.75 * thick;
    } else {
      const lo = CFG.dayRn[0] + CFG.lowSunBoost / mu, hi = CFG.dayRn[1] + CFG.lowSunBoost / mu;
      // bright in visible light AND glowing at 3.9 um; brightness alone (sand, haze) is capped
      const g39 = smooth(CFG.day39[0], CFG.day39[1], (s.T7 - s.T13) / mu);
      const fDay = smooth(lo, hi, Rn) * (0.35 + 0.65 * g39);
      const fNight = smooth(CFG.nightBTD[0], CFG.nightBTD[1], s.T13 - s.T7);
      // twilight: neither test is at full strength, so each gets its weight
      fog = day * fDay + night * fNight;
    }
    const liquid = s.phase === 1 || s.phase === 2;
    const lowTop = liquid && Number.isFinite(s.height) && s.height >= 0 && s.height <= CFG.maxFogTop;
    if (!lowTop) {
      if (s.phase === 0) cloud = 0;
      else if (s.phase === 4) cloud = Math.max(cloud, 0.25);
      else if (liquid || s.phase === 3 || Number.isFinite(s.height)) cloud = Math.max(cloud, 0.55);
      else cloud = Math.max(cloud, 0.7*fog);
      fog = 0;
    } else if (fog < 0.45) {
      cloud = Math.max(cloud, 0.55);
    }
    const rain = rainOf(s.dbz);
    if (rain > 0) {
      cloud = Math.max(cloud, 0.7);
      fog *= 0.3;
    }
    return { fog, cloud, rain, lowTop };
  }

  // Track the resolved pattern across the SF grid. Positive x is east, positive y south.
  // Return weather-grid cells per second. A flat or ambiguous match has no direction.
  function layerDrift(before, now, seconds) {
    if (!before.some(v => v >= 0.08) || !now.some(v => v >= 0.08)) return null;
    const radius = Math.min(12, Math.ceil(seconds / 12));
    const scores = new Map();
    let best = -1, dx = 0, dy = 0;
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      let n = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0;
      // Use the same interior on every shift so an edge leaving the map cannot improve a match.
      for (let j = radius; j < WG-radius; j += 2) for (let i = radius; i < WG-radius; i += 2) {
        const p = before[j*WG+i], q = now[(j+y)*WG+i+x];
        if (p < 0.03 && q < 0.03) continue;
        n++; a += p; b += q; aa += p*p; bb += q*q; ab += p*q;
      }
      const va = aa-a*a/n, vb = bb-b*b/n;
      const score = n >= 16 && va > 0.0002*n && vb > 0.0002*n ? (ab-a*b/n)/Math.sqrt(va*vb) : -1;
      scores.set(y*(2*radius+1)+x, score);
      if (score > best) { best = score; dx = x; dy = y; }
    }
    if (best < 0.68 || Math.abs(dx) === radius || Math.abs(dy) === radius) return null;
    const at = (x,y) => scores.get(y*(2*radius+1)+x);
    let runnerUp = -1;
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      if (Math.hypot(x-dx,y-dy) >= 3) runnerUp = Math.max(runnerUp, at(x,y));
    }
    if (best-runnerUp < 0.018) return null;
    const refine = (lo,hi) => {
      const curvature = 2*best-lo-hi;
      return curvature > 0.002 ? clamp((hi-lo)/(2*curvature), -0.5, 0.5) : 0;
    };
    const x = dx + refine(at(dx-1,dy),at(dx+1,dy));
    const y = dy + refine(at(dx,dy-1),at(dx,dy+1));
    return Math.hypot(x,y) < 0.24 ? null : {x: x/seconds, y: y/seconds};
  }

  function scanMotion(previous, current) {
    const seconds = (current.tSat - previous?.tSat) / 1000;
    if (!(seconds >= 25 && seconds <= 480) || !previous?.raw || !current.raw) return {};
    // Cloud-top temperature retains structure even when classified coverage fills the map.
    const tops = w => Float32Array.from(w.cloud, (c,k) =>
      c * (0.35 + clamp((w.Ts - w.raw.T13[k])/55, 0, 1.4)));
    return {
      cloud: layerDrift(tops(previous), tops(current), seconds),
      fog: layerDrift(previous.fog, current.fog, seconds),
    };
  }

  function cellLatLon(i, j, fx, fy, b) {
    b = b || M;
    return [b.N - (j + fy) / WG * (b.N - b.S), b.W + (i + fx) / WG * (b.E - b.W)];
  }

  function blur(a) {
    const o = new Float32Array(a.length);
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      let s = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const x = i + di, y = j + dj;
        if (x < 0 || y < 0 || x >= WG || y >= WG) continue;
        const w = (di === 0 && dj === 0) ? 4 : (di === 0 || dj === 0) ? 2 : 1;
        s += a[y * WG + x] * w; n += w;
      }
      o[j * WG + i] = s / n;
    }
    return o;
  }

  async function stamp(path) {
    try {
      const r = await fetch(STAMP + path, { cache: 'no-store' });
      const valid = (await r.json()).meta.valid;
      const date = valid ? new Date(valid) : null;
      return date && Number.isFinite(+date) ? date : null;
    } catch (e) { return null; }
  }

  async function surfaceTemp() {
    for (const id of ['KSFO', 'KOAK']) {
      try {
        const r = await fetch(`https://api.weather.gov/stations/${id}/observations/latest`, {signal:AbortSignal.timeout(4500)});
        const t = (await r.json()).properties.temperature.value;
        if (typeof t === 'number') return t + 273.15;
      } catch (e) { /* try the next station */ }
    }
    return null;
  }

  // ---- radar ---------------------------------------------------------------------
  /* Rain is NOAA's MRMS "MergedBaseReflectivityQC" mosaic: the lowest sweep of
     every NEXRAD radar in range (KMUX on Mt Umunhum is San Francisco's nearest),
     quality-controlled to remove ground clutter and merged onto a 0.01-degree
     (about 1 km) grid. NCEP publishes a new mosaic every 2 minutes on its
     GeoServer WMS (layer conus_bref_qcd); measured, a frame appears 70 to 120
     seconds after its valid time. The server keeps the last 2 hours and sends
     Access-Control-Allow-Origin: *.

     How a frame is read:
       1. GetCapabilities (8 kB) lists the frame times; the last one is the newest.
          If it is the frame we already hold, nothing else is downloaded.
       2. GetMap for that exact time, in EPSG:4326, with the bounding box snapped
          to the 0.01-degree grid lines and one image pixel per grid cell, so the
          server does no resampling: every pixel is one MRMS value. For the map
          square that is a 20 x 17 pixel PNG (under 1 kB).

     The colour ramp. The server paints 0.5 dBZ steps, one colour each, straight
     between anchor colours 5 dBZ apart: colour = round(a * (1 - t) + b * t),
     t = 0, 0.1 .. 0.9. Checked against the raw MRMS GRIB2 files of two frames
     (probe/radar/ramp_check.py, ramp_table_check.js): 1.4 million echo pixels,
     every 0.5 dBZ step from -16.5 to 45 (and a few values out to -19 and 49.5),
     each matched its one colour with no exceptions. The anchors outside that range were read off the un-filtered
     single-radar layers, which use the same style (probe/radar/harvest_sites.py);
     they reproduce every colour seen there from -30 to 76.5 dBZ, and the
     nearest-colour search absorbs anything else. No echo is transparent (60 dBZ is
     opaque white, so test alpha, not colour).

     If NCEP does not answer, or its newest frame is over 20 minutes old, rain falls
     back to the Iowa Environmental Mesonet NEXRAD composite tiles (n0q): a new
     frame every 5 minutes, no clutter filter, and a time stamp that is the end of
     its 5-minute slot rather than the time of the scans in it. */
  const MRMS_WMS = 'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows';
  const MRMS_RAMP = [   // dBZ, r, g, b
    [-35, 105, 57, 192],   // approximate: -32 is the lowest value a NEXRAD reports
    [-30, 132, 110, 144], [-25, 141, 129, 128], [-20, 150, 145, 83], [-15, 178, 178, 131],
    [-10, 210, 212, 180], [-5, 176, 182, 180], [0, 148, 155, 181], [5, 99, 118, 168],
    [10, 67, 94, 159], [15, 94, 173, 207], [20, 82, 214, 162], [25, 14, 214, 20],
    [30, 11, 136, 15], [35, 9, 94, 9], [40, 255, 226, 0], [45, 255, 177, 0],
    [50, 255, 0, 0], [55, 177, 0, 0], [60, 255, 255, 255], [65, 255, 117, 255],
    [70, 172, 0, 252], [75, 5, 236, 240],
    [80, 5, 159, 160],     // approximate: nothing above 76.5 dBZ was seen
  ];
  const mrmsInv = new Map();
  for (let s = 0; s + 1 < MRMS_RAMP.length; s++) for (let k = 0; k < 10; k++) {
    const a = MRMS_RAMP[s], b = MRMS_RAMP[s + 1], t = k / 10;
    mrmsInv.set(key([1, 2, 3].map(i => Math.round(a[i] * (1 - t) + b[i] * t))), a[0] + k / 2);
  }

  const RADAR = {
    name: 'NOAA MRMS base reflectivity',
    cadenceSec: 120,          // a new mosaic every 2 minutes
    pollSec: 60,              // how often fetchRadar() is worth calling
    fallback: 'NEXRAD composite (Iowa State)',
  };
  const NO_ECHO = -99;
  const STALE_MS = 20 * 60000;

  function within(ms, promise, what) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(what + ' timed out')), ms);
      promise.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); });
    });
  }

  /* ISO time of the newest MRMS frame on the server. */
  async function mrmsNewest() {
    const r = await within(8000, fetch(MRMS_WMS + '?service=WMS&version=1.3.0&request=GetCapabilities',
      { cache: 'no-store' }), 'radar frame list');
    if (!r.ok) throw new Error('radar frame list: HTTP ' + r.status);
    const m = /<Dimension name="time"[^>]*>([^<]+)</.exec(await r.text());
    if (!m) throw new Error('radar frame list has no times');
    const last = m[1].trim().split(',').pop().split('/');     // "t1,t2,..." or "start/end/step"
    return last.length > 1 ? last[1] : last[0];
  }

  /* One MRMS frame over bounds b -> function (lat, lon) -> dBZ, NO_ECHO where dry.
     Between grid points the value is interpolated (dry counts as 0 dBZ), because an
     MRMS pixel is about two map cells wide. */
  async function mrmsFrame(b, iso) {
    const q = 100;                                   // grid cells per degree
    const w = Math.floor(b.W * q + 1e-6) - 1, e = Math.ceil(b.E * q - 1e-6) + 1;
    const s = Math.floor(b.S * q + 1e-6) - 1, n = Math.ceil(b.N * q - 1e-6) + 1;
    const nx = e - w, ny = n - s, f = v => (v / q).toFixed(2);
    const im = await within(12000, loadImage(MRMS_WMS + '?service=WMS&version=1.3.0&request=GetMap'
      + '&layers=conus_bref_qcd&styles=&crs=EPSG:4326&format=image/png&transparent=true'
      + `&bbox=${f(s)},${f(w)},${f(n)},${f(e)}&width=${nx}&height=${ny}&time=${encodeURIComponent(iso)}`), 'radar image');
    if (im.naturalWidth !== nx || im.naturalHeight !== ny) throw new Error('radar image has the wrong size');
    const cv = document.createElement('canvas');
    cv.width = nx; cv.height = ny;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(im, 0, 0);
    const d = cx.getImageData(0, 0, nx, ny).data;
    const z = new Float32Array(nx * ny);
    for (let k = 0; k < nx * ny; k++) {
      z[k] = d[k * 4 + 3] < 128 ? NO_ECHO : lookup(mrmsInv, d.subarray(k * 4, k * 4 + 3));
    }
    return mrmsGrid(b, z, w, n, nx, ny, new Date(iso));
  }

  function mrmsGrid(b, z, w, n, nx, ny, tRadar) {
    const q = 100;
    const native = (i, j) => z[clamp(j, 0, ny - 1) * nx + clamp(i, 0, nx - 1)];
    const at = (i, j) => Math.max(0, native(i, j));
    const interpolated = (lat, lon) => {
      const x = lon * q - w - 0.5, y = n - lat * q - 0.5;        // in pixels, from pixel centres
      const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
      const v = (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy)
              + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
      return v >= 0.25 ? v : NO_ECHO;
    };
    const result = radarResult((i, j) => interpolated(...cellLatLon(i, j, 0.5, 0.5, b)), tRadar, RADAR.name, 'mrms ' + tRadar.toISOString());
    result.image = radarImage(b, (lat, lon) => native(Math.floor(lon*q-w), Math.floor(n-lat*q)));
    return result;
  }

  /* Per-cell dBZ -> the radar result. */
  function radarResult(cellDbz, tRadar, source, id) {
    const dbz = new Float32Array(WG * WG), rain = new Float32Array(WG * WG);
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      const k = j * WG + i;
      dbz[k] = cellDbz(i, j);
      rain[k] = rainOf(dbz[k]);
    }
    return { WG, rain: blur(rain), dbz, tRadar, source, id };
  }

  async function radarMRMS(b, time, held) {
    const iso = time || await mrmsNewest();
    const id = 'mrms ' + iso;
    if (held && held.id === id) return held;                     // same frame as last time
    const tRadar = new Date(iso);
    if (!time && Date.now() - tRadar > STALE_MS) throw new Error('newest MRMS frame is from ' + iso);
    const result = await mrmsFrame(b, iso);
    result.id = id;
    return result;
  }

  /* The NEXRAD composite tiles: the live layer, or with a time the archived frame
     of that 5-minute slot (ridge::USCOMP-N0Q-YYYYMMDDHHMM). */
  async function radarN0Q(b, time, held) {
    let name = 'nexrad-n0q-900913', tRadar, id;
    if (time) {
      tRadar = new Date(Math.floor(new Date(time).getTime() / 300000) * 300000);
      name = 'ridge::USCOMP-N0Q-' + tRadar.toISOString().replace(/[-T:]/g, '').slice(0, 12);
      id = name;
    } else {
      tRadar = await stamp('4326/USCOMP/n0q_0.json');            // the slot's nominal time
      id = 'n0q ' + (tRadar ? tRadar.toISOString() : Math.floor(Date.now() / 120000));
      if (held && held.id === id) return held;
    }
    const px = await within(20000, layer(name, encodeURIComponent(id), b), 'radar tiles');
    const native = (lat, lon) => {
      const c = px(lat, lon);
      return c[3] ? lookup(dbzInv, c) : NO_ECHO;
    };
    const result = radarResult((i, j) => {
      let dbz = NO_ECHO;
      for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
        dbz = Math.max(dbz, native(...cellLatLon(i, j, fx, fy, b)));
      }
      return dbz;
    }, tRadar, RADAR.fallback, id);
    result.image = radarImage(b, native);
    return result;
  }

  let radarHeld = null, radarBusy = null;

  /* The newest radar frame -> { rain: Float32Array(WG*WG) 0..1, blurred; dbz: per cell;
     tRadar: Date the frame is valid for; source: string }.
     Call it every RADAR.pollSec seconds: when the newest frame is the one already
     held it costs one small request and resolves to the same object as before.
     opts (tests and replays only): { bounds: {W, E, S, N}, time: ISO string,
     source: 'mrms' | 'n0q' }. A time for MRMS must be one of the server's frame
     times from the last 2 hours (it answers any other with its nearest frame);
     older times go to the archived n0q composite of that 5-minute slot. */
  function fetchRadar(opts) {
    const o = opts || {};
    if (o.bounds || o.time || o.source) {
      const old = o.time && Date.now() - new Date(o.time) > 110 * 60000;
      return loadRadar(o.bounds || M, o.time, o.source || (old ? 'n0q' : o.time ? 'mrms' : null), null);
    }
    if (!radarBusy) {
      radarBusy = loadRadar(M, null, null, radarHeld).then(
        r => { radarBusy = null; radarHeld = r; return r; },
        e => { radarBusy = null; throw e; });
    }
    return radarBusy;
  }

  async function loadRadar(b, time, source, held) {
    let why = null;
    if (source !== 'n0q') {
      try { return await radarMRMS(b, time, held); }
      catch (e) { if (source === 'mrms') throw e; why = e; }
    }
    try {
      const r = await radarN0Q(b, time, held);
      if (why && r !== held) r.note = 'MRMS unavailable (' + why.message + ')';
      return r;
    } catch (e) {
      // both sources failed: a recent frame is better than none
      if (held && Date.now() - held.tRadar < STALE_MS) return held;
      throw e;
    }
  }

  // Use a shared geographic raster for both source views. Its centers include every weather cell center.
  function sourceImage(bounds, colorAt) {
    const image = document.createElement('canvas');
    image.width = image.height = WG * 5;
    const ctx = image.getContext('2d'), pixels = ctx.createImageData(image.width, image.height);
    for (let y = 0; y < image.height; y++) {
      const lat = bounds.N - (y + 0.5) * (bounds.N - bounds.S) / image.height;
      for (let x = 0; x < image.width; x++) {
        const lon = bounds.W + (x + 0.5) * (bounds.E - bounds.W) / image.width;
        pixels.data.set(colorAt(lat, lon), (y * image.width + x) * 4);
      }
    }
    ctx.putImageData(pixels, 0, 0);
    return image;
  }

  // Draw the native echo before interpolation, the rain threshold or map smoothing.
  const echoColors = [[0,0,0,0], [111,131,169,255], [73,172,207,255], [45,190,120,255],
                      [255,214,64,255], [251,131,62,255], [224,64,85,255]];
  function radarImage(b, native) {
    let hasEcho = false;
    const image = sourceImage(b, (lat, lon) => {
      const z = native(lat, lon);
      if (z !== NO_ECHO) hasEcho = true;
      return echoColors[z === NO_ECHO ? 0 : z < CFG.rainDbz ? 1 : z < 20 ? 2 : z < 30 ? 3 : z < 40 ? 4 : z < 50 ? 5 : 6];
    });
    image.hasEcho = hasEcho;
    return image;
  }

  function cropIndex(lat, lon, width, height) {
    const x = clamp(Math.floor((lon-M.W)/(M.E-M.W)*width),0,width-1);
    const y = clamp(Math.floor((M.N-lat)/(M.N-M.S)*height),0,height-1);
    return y*width+x;
  }

  function nativeFrame(bands, radar, time, tsObs, when, live, cloudTop) {
    const sample = band => (lat,lon) => band[cropIndex(lat,lon,WG*5,WG*5)];
    return weatherFrame(sample(bands[0]), sample(bands[1]), sample(bands[2]), radar, time, tsObs, when, live, cloudTop);
  }

  async function fetchLive(onSatellite) {
    // A radar or station timeout should never hold back an available fog scan.
    let radar, tsObs;
    const auxiliaries = Promise.all([
      fetchRadar().catch(e => ({error:e.message})).then(r => { radar = r; }),
      surfaceTemp().then(t => { tsObs = t; }),
    ]);
    const scan = await window.SFRECENT.latest();
    function frame() {
      const w = nativeFrame(scan.bands, radar || {}, new Date(scan.ref.sat), tsObs, new Date(), true, scan.cloudTop);
      w.sector = scan.ref.sector;
      w.goes = scan.ref.goes;
      return w;
    }
    if (onSatellite && (!radar || tsObs === undefined)) onSatellite(frame());
    await auxiliaries;
    return frame();
  }

  function weatherFrame(visible, temperature7, temperature13, radar, tSat, tsObs, time, live, cloudTop) {
    const when = tSat || time;
    const sp = sun(when, (M.N + M.S) / 2, (M.E + M.W) / 2);
    const raw = { R: new Float32Array(WG * WG), T13: new Float32Array(WG * WG),
                  T7: new Float32Array(WG * WG), dbz: new Float32Array(WG * WG) };
    let warmest = 0;
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      const k = j * WG + i;
      let R = 0;
      for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        R += visible(...cellLatLon(i, j, fx, fy)) / 5;
      }
      const ll = cellLatLon(i, j, 0.5, 0.5);
      raw.R[k] = R;
      raw.T13[k] = temperature13(...ll);
      raw.T7[k] = temperature7(...ll);
      raw.dbz[k] = radar.dbz ? radar.dbz[k] : NO_ECHO;
      warmest = Math.max(warmest, raw.T13[k]);
    }
    // Surface reference: the airport thermometer, or failing that the warmest pixel.
    const Ts = tsObs || Math.max(warmest, 283);
    const fogAllowed = new Uint8Array(WG * WG);
    let fog = new Float32Array(WG * WG), cloud = new Float32Array(WG * WG), rain = new Float32Array(WG * WG);
    for (let k = 0; k < WG * WG; k++) {
      const c = classify({ R: raw.R[k], T13: raw.T13[k], T7: raw.T7[k], dbz: raw.dbz[k], elev: sp.elev, Ts,
                           phase: cloudTop?.phase[k], height: cloudTop?.height[k] });
      fogAllowed[k] = c.lowTop;
      fog[k] = c.fog; cloud[k] = c.cloud; rain[k] = c.rain;
    }
    const infrared = sourceImage(M, (lat, lon) => {
      const grey = 255 * (25 - (temperature13(lat, lon) - 273.15)) / 85;
      return [grey, grey, grey, 255];
    });
    return { WG, fog: blur(fog).map((v,k)=>fogAllowed[k] ? v : 0), fogAllowed, cloudTop, cloud: blur(cloud), rain: blur(rain), raw, Ts, infrared, radarImage: radar.image,
             tSat, tRadar: radar.tRadar, radarSource: radar.source, radarError: radar.error || null,
             time, live };
  }

  // Adjacent satellite scans often share the same two-minute radar mosaic.
  const replayRadar = new Map();
  async function archivedRadar(entry) {
    if (entry.echo && entry.radar) {
      const echo = Float32Array.from(atob(entry.echo), c => c.charCodeAt(0) ? (c.charCodeAt(0)-65)/2 : NO_ECHO);
      const west = Math.floor(M.W * 100 + 1e-6) - 1, north = Math.ceil(M.N * 100 - 1e-6) + 1;
      const nx = Math.ceil(M.E * 100 - 1e-6) + 1 - west, ny = north - Math.floor(M.S * 100 + 1e-6) + 1;
      if (echo.length !== nx*ny) throw Error('Radar crop does not cover this map');
      return mrmsGrid(M, echo, west, north, nx, ny, new Date(entry.radar));
    }
    if (entry.direct && entry.radar) {
      if (!replayRadar.has(entry.radar)) {
        if (replayRadar.size >= 32) replayRadar.delete(replayRadar.keys().next().value);
        const pending = mrmsFrame(M, entry.radar).catch(() => {
          if (replayRadar.get(entry.radar) === pending) replayRadar.delete(entry.radar);
          return {};
        });
        replayRadar.set(entry.radar, pending);
      }
      return replayRadar.get(entry.radar);
    }
    return {};
  }
  async function archivedCloudTop(entry) {
    // Existing published hours contain only imagery. Recover their exact NOAA
    // products on demand until the rolling archive has been refreshed.
    if (entry.cloudTop) {
      const bytes=Uint8Array.from(atob(entry.cloudTop),c=>c.charCodeAt(0));
      const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      const view=new DataView(await new Response(stream).arrayBuffer());
      if (view.byteLength!==WG*WG*5) throw Error('Incomplete archived cloud properties');
      const phase=new Uint8Array(WG*WG), height=new Float32Array(WG*WG);
      for (let i=0; i<phase.length; i++) {
        phase[i]=view.getUint8(i*5);
        height[i]=view.getFloat32(i*5+1,true);
      }
      return {phase,height,keys:entry.cloudKeys};
    }
    return window.SFRECENT.readCloudTop(entry).catch(()=>null);
  }
  async function archiveFrame(entry) {
    if (!entry.direct && entry.grid !== WG) throw Error('Satellite crop does not cover this map');
    const [radar, cloudTop, imagery] = await Promise.all([
      archivedRadar(entry), archivedCloudTop(entry),
      entry.direct ? window.SFRECENT.readBands(entry) : loadImage('data:image/png;base64,' + entry.bands),
    ]);
    const time = new Date(entry.sat), when = new Date(entry.slot);
    const tsObs = entry.station ? entry.station.c + 273.15 : null;
    let w;
    if (entry.direct) {
      w = nativeFrame(imagery, radar, time, tsObs, when, false, cloudTop);
    } else {
      const im = imagery;
      const cv = document.createElement('canvas');
      const width = cv.width = im.width, height = cv.height = im.height;
      const ctx = cv.getContext('2d');
      ctx.drawImage(im,0,0);
      const d = ctx.getImageData(0,0,width,height).data;
      const index = (lat,lon) => cropIndex(lat,lon,width,height);
      const visible = (lat,lon) => (d[4*index(lat,lon)]/255)**2;
      // Older archives stored only the display PNG, in half-degree steps.
      let thermal;
      if (entry.thermal) {
        const bytes = Uint8Array.from(atob(entry.thermal), c=>c.charCodeAt(0));
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        thermal = new Float32Array(await new Response(stream).arrayBuffer());
        if (thermal.length !== 2*width*height) throw Error('Incomplete archived infrared bands');
      }
      const temperature = band => (lat,lon) => {
        const k = index(lat,lon);
        return thermal ? thermal[(band-1)*width*height+k] : kelvin(d[4*k+band]);
      };
      w = weatherFrame(visible,temperature(1),temperature(2),radar,time,tsObs,when,false,cloudTop);
    }
    w.goes = entry.goes;
    w.archived = true;
    w.sector = entry.sector || 'conus';
    w.station = entry.station;
    return w;
  }

  // ---- demo scenes: the art with made-up weather, clearly labelled ---------------
  function demo(kind, t) {
    const fog = new Float32Array(WG * WG), cloud = new Float32Array(WG * WG), rain = new Float32Array(WG * WG);
    const n = (x, y) => Math.sin(x * 0.9 + 1.3) * Math.cos(y * 0.7 - 0.4) * 0.5 + Math.sin(x * 0.31 - y * 0.43) * 0.5;
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      const k = j * WG + i, u = i / WG, v = j / WG;
      if (kind === 'fog' || kind === 'mix') {
        // marine layer: in from the ocean, through the Golden Gate, stalling at the hills
        let edge = 0.47 + 0.07 * n(i * 0.5, j * 0.5);
        if (v < 0.22) edge += 0.25 * (1 - v / 0.22);        // pours through the Gate
        fog[k] = clamp((edge - u) * 7 + 0.5, 0, 1);
      }
      if (kind === 'rain' || kind === 'mix') {
        const band = kind === 'rain' ? (u * 0.7 + v * 0.5) : (u - 0.25 + v * 0.6);
        const core = kind === 'rain' ? 1 - Math.abs(band - 0.55) * 3.2 : (band - 0.95) * 5;
        rain[k] = clamp(core + 0.15 * n(i, j), 0, 1);
        cloud[k] = kind === 'rain' ? 0.85 : clamp(rain[k] * 2 + 0.2 * (u > 0.7), 0, 0.9);
      }
      if (kind === 'cloud') cloud[k] = clamp(0.62 + 0.3 * n(i * 0.6, j * 0.6), 0, 1);
    }
    return { WG, fog, cloud, rain, time: t || new Date(), tSat: null, tRadar: null, live: false, demo: kind };
  }

  /* A stored real scene (site/replay.js), classified offline with the same rules. */
  // The bundled demo replays were captured on the original 36 × 36 city grid.
  function cityReplayGrid(values) {
    const result = new Float32Array(WG * WG);
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      const [lat, lon] = cellLatLon(i, j, 0.5, 0.5);
      const x = Math.floor((lon + 122.53) / 0.18 * 36), y = Math.floor((37.842 - lat) / 0.142 * 36);
      if (x >= 0 && x < 36 && y >= 0 && y < 36) result[j * WG + i] = values[y * 36 + x];
    }
    return result;
  }
  function replay(r) {
    const fog = cityReplayGrid(r.fog), cloud = cityReplayGrid(r.cloud);
    return { WG, fog: blur(fog), cloud: blur(cloud), rain: new Float32Array(WG * WG),
             time: new Date(r.when), tSat: new Date(r.when), tRadar: null, live: false, replay: true };
  }

  window.SFWX = { WG, CFG, RADAR, classify, scanMotion, sun, fetchLive, fetchRadar, archivedRadar, archiveFrame, demo, replay, cityReplayGrid, tileXY };
})();
