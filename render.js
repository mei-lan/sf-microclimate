/* Pixel renderer with zoom and pan.

   The map exists at three sizes: overview, 2x and street detail at 4x, each cut into 512 px tiles holding
   colours plus a "meta" image: R = height of whatever is drawn at that pixel,
   G = material (low 4 bits), extra height bits (bits 4-5) and a water flag for
   the ground lattice (bit 7), B = terrain height of the ground lattice point
   that sits at that pixel when flat.

   Every frame the visible window is composited at the level's own pixel size
   and then scaled up by the browser, so art pixels stay square and crisp.

   Depth rule used throughout: something at height H drawn at a screen pixel is
   in front of the map there when H >= the map's stored height for that pixel.
   Fog and rain use it, so towers and hilltops stand clear of the fog deck. */
(function () {
  'use strict';
  const M = window.SFMAP, WX = window.SFWX, LV = window.SFLEVELS;
  const NC = M.NC, WG = WX.WG;
  const W1 = M.CW, H1 = M.CH, TOP1 = M.TOP, OX1 = M.OX;
  const MAT = { WATER: 1, WINDOW: 2, ROAD: 3, BEACON: 4, WHITE: 5, FOAM: 6, SKIRT: 8 };
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;
  function hash(a, b, c) {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0;
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  // ---- tiles -----------------------------------------------------------------
  const tiles = new Map();          // "S/tx_ty" -> { base, meta, w, h, used } | 'loading'
  let frameNo = 0, tileBase = 'tiles/';
  function decode(uri) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => {
        const c = document.createElement('canvas');
        c.width = im.width; c.height = im.height;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(im, 0, 0);
        res({ d: x.getImageData(0, 0, im.width, im.height).data, w: im.width, h: im.height });
      };
      im.onerror = rej; im.src = uri;
    });
  }
  const waiters = new Map();
  function tileFailed(key) {
    tiles.delete(key);
    const pending = waiters.get(key);
    if (pending) {
      waiters.delete(key);
      pending.reject(Error('Could not load map tile ' + key));
    }
  }
  window.SFTILE = (key, baseURI, metaURI) => {
    Promise.all([decode(baseURI), decode(metaURI)]).then(([b, m]) => {
      tiles.set(key, { base: b.d, meta: m.d, w: b.w, h: b.h, used: frameNo });
      const w = waiters.get(key); if (w) { waiters.delete(key); w.resolve(); }
    }).catch(() => tileFailed(key));
  };
  function want(S, tx, ty) {
    const key = S + '/' + tx + '_' + ty;
    const t = tiles.get(key);
    if (t) { if (t !== 'loading') t.used = frameNo; return t === 'loading' ? null : t; }
    if (!LV[S].set.has(tx + '_' + ty)) return null;
    tiles.set(key, 'loading');
    const s = document.createElement('script');
    s.src = tileBase + S + '/' + tx + '_' + ty + '.js' + (window.SFVER ? '?v=' + window.SFVER : '');
    s.onload = () => s.remove();
    s.onerror = () => { tileFailed(key); s.remove(); };
    document.head.appendChild(s);
    return null;
  }
  function evict() {
    const old = [...tiles].filter(([k, t]) => t !== 'loading' && k[0] !== '1');
    if (old.length <= 40) return;
    old.sort((a, b) => a[1].used - b[1].used);
    for (let i = 0; i < old.length - 32; i++) tiles.delete(old[i][0]);
  }

  let L1 = null;                    // level 1 as flat arrays: always present, the fallback picture
  async function init() {
    for (const S of Object.keys(LV)) LV[S].set = new Set(LV[S].tiles);
    const jobs = [];
    for (const name of LV[1].tiles) {
      const [tx, ty] = name.split('_').map(Number);
      jobs.push(new Promise((resolve, reject) => { waiters.set('1/' + name, {resolve, reject}); want(1, tx, ty); }));
    }
    await Promise.all(jobs);
    const base = new Uint8ClampedArray(W1 * H1 * 4), meta = new Uint8ClampedArray(W1 * H1 * 4);
    for (const name of LV[1].tiles) {
      const [tx, ty] = name.split('_').map(Number), t = tiles.get('1/' + name);
      for (let y = 0; y < t.h; y++) {
        base.set(t.base.subarray(y * t.w * 4, (y + 1) * t.w * 4), ((ty * 512 + y) * W1 + tx * 512) * 4);
        meta.set(t.meta.subarray(y * t.w * 4, (y + 1) * t.w * 4), ((ty * 512 + y) * W1 + tx * 512) * 4);
      }
    }
    L1 = { base, meta };
    buildPuffs();
    buildShoreline();
    const water = new Uint8Array(NC*NC);
    for (let j=0; j<NC; j++) for (let i=0; i<NC; i++) {
      const [x,y]=groundXY(i+0.5,j+0.5);
      water[j*NC+i] = L1.meta[(y*W1+x)*4+1] & 128;
    }
    tidalField = window.SFCurrents.createField(M,water);
    oceanBeach = window.SFSwell.beach(M,(u,v)=>{
      const [x,y]=groundXY(u,v);
      return L1.meta[(Math.floor(y)*W1+Math.floor(x))*4+1] & 128;
    });
  }

  // ---- geometry ------------------------------------------------------------------
  function llToUV(lat, lon) { return [(lon - M.W) / (M.E - M.W) * NC, (M.N - lat) / (M.N - M.S) * NC]; }
  function uvToLL(u, v) { return [M.N - v / NC * (M.N - M.S), M.W + u / NC * (M.E - M.W)]; }
  const groundXY = (u, v) => [OX1 + (u - v) * 4, TOP1 + (u + v) * 2];          // level-1 pixels
  function sampleGrid(a, u, v) {
    const x = clamp(u / NC * WG - 0.5, 0, WG - 1.001), y = clamp(v / NC * WG - 0.5, 0, WG - 1.001);
    const i = Math.floor(x), j = Math.floor(y), k = j * WG + i, fx = x - i, fy = y - j;
    return (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fy) + (a[k + WG] * (1 - fx) + a[k + WG + 1] * fx) * fy;
  }

  function sampleFog(w,u,v) {
    if (w.fogAllowed) {
      const x=clamp(Math.floor(u/NC*WG),0,WG-1), y=clamp(Math.floor(v/NC*WG),0,WG-1);
      if (!w.fogAllowed[y*WG+x]) return 0;
    }
    return sampleGrid(w.fog,u,v);
  }

  // ---- camera -------------------------------------------------------------------------
  // Home frames the original 108-cell SF square even as the grid grows southeast.
  const cityCells = 108, homeY = TOP1 + 2 * cityCells - 8;
  const cam = { x: OX1, y: homeY, z: 2 };       // centre in level-1 pixels, device px per level-1 px
  let canvas, ctx, vw = 800, vh = 600, dpr = 1;
  function attach(c) { canvas = c; ctx = c.getContext('2d'); resize(); }
  function resize() {
    dpr = window.devicePixelRatio || 1;
    const r = canvas.parentElement.getBoundingClientRect();
    vw = Math.max(50, Math.round(r.width * dpr)); vh = Math.max(50, Math.round(r.height * dpr));
  }
  const fitZoom = () => Math.min(vw / (8 * cityCells + 18), vh / (4 * cityCells + 92));
  function setView(x, y, z) {
    const zmin = fitZoom() * 0.8;
    cam.z = clamp(z, zmin, 48);
    // Keep the center on the diamond so a long swipe cannot lose the map.
    cam.y = clamp(y, TOP1, TOP1 + M.GH);
    const radius = 2 * Math.min(cam.y - TOP1, TOP1 + M.GH - cam.y);
    cam.x = clamp(x, OX1 - radius, OX1 + radius);
  }
  function home() {
    setView(OX1, homeY, fitZoom());
  }
  // One drawing (level 4); levels 2 and 1 are the same picture averaged down for the far views.
  // Use the sharpest copy whose pixels are at least one device pixel and that is not too many pixels to composite.
  function levelFor(z) {
    for (const L of [4, 2]) { const a = z / L; if (a >= 1 && (vw / a) * (vh / a) <= 5e5) return L; }
    return 1;
  }
  /* screen (CSS px relative to the canvas box) <-> level-1 pixel coordinates */
  const toMap = (cx, cy) => [cam.x + (cx * dpr - vw / 2) / cam.z, cam.y + (cy * dpr - vh / 2) / cam.z];
  const toScreen = (x1, y1) => [((x1 - cam.x) * cam.z + vw / 2) / dpr, ((y1 - cam.y) * cam.z + vh / 2) / dpr];
  function zoomAt(cx, cy, factor) {
    const [mx, my] = toMap(cx, cy), z0 = cam.z;
    setView(cam.x, cam.y, cam.z * factor);
    const k = z0 / cam.z;
    setView(mx - (mx - cam.x) * k, my - (my - cam.y) * k, cam.z);
  }
  function terrainAt(u, v) {         // level-1 terrain height at a map position
    const [x, y] = groundXY(u, v), xi = Math.floor(x), yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= W1 || yi >= H1) return 0;
    return L1.meta[(yi * W1 + xi) * 4 + 2];
  }
  // Fractional heights keep cars on the slope between terrain samples.
  function roadXY(u,v) {
    const [x,y]=groundXY(u,v);
    const a=clamp(x-.5,0,W1-1.001), b=clamp(y-.5,0,H1-1.001);
    const i=Math.floor(a), j=Math.floor(b), k=(j*W1+i)*4+2, data=L1.meta;
    const h0=lerp(data[k],data[k+4],a-i);
    const h1=lerp(data[k+4*W1],data[k+4*W1+4],a-i);
    return [x,y-lerp(h0,h1,b-j)];
  }
  function llToScreen(lat, lon, lift, source) {
    const [u, v] = llToUV(lat, lon), [x, y] = groundXY(u, v);
    return toScreen(x, source ? y - (source === "radar" ? 0 : ALT) : y - terrainAt(u, v) - (lift || 0));
  }

  // ---- time of day --------------------------------------------------------------------------
  const KEYS = [   // sun elevation, ground tint, sky, fog (bright, mid, shade, wall)
    [-12, [0.30, 0.36, 0.58], [16, 22, 48], [[112, 124, 164], [96, 108, 148], [80, 90, 130], [66, 76, 114]]],
    [-5, [0.52, 0.50, 0.72], [62, 60, 108], [[176, 172, 206], [154, 152, 190], [128, 128, 170], [108, 110, 152]]],
    [-0.5, [0.95, 0.74, 0.72], [240, 164, 134], [[255, 218, 196], [244, 192, 180], [214, 164, 178], [182, 142, 168]]],
    [3, [1.05, 0.92, 0.78], [252, 220, 176], [[255, 244, 222], [250, 230, 208], [232, 208, 204], [206, 188, 198]]],
    [6, [1.04, 0.96, 0.86], [244, 232, 206], [[255, 250, 236], [246, 238, 226], [224, 218, 222], [198, 196, 210]]],
    [10, [1.02, 0.99, 0.94], [206, 230, 240], [[255, 254, 248], [238, 242, 244], [212, 220, 230], [188, 198, 212]]],
    [15, [1, 1, 1], [188, 226, 244], [[255, 255, 255], [236, 242, 248], [210, 220, 232], [186, 198, 214]]],
  ];
  let overcast = 0;
  function grade(elev) {
    let a = KEYS[0], b = KEYS[KEYS.length - 1];
    if (elev <= a[0]) b = a; else if (elev >= b[0]) a = b;
    else for (let i = 0; i < KEYS.length - 1; i++) if (elev >= KEYS[i][0] && elev <= KEYS[i + 1][0]) { a = KEYS[i]; b = KEYS[i + 1]; }
    const t = a === b ? 0 : (elev - a[0]) / (b[0] - a[0]);
    const mix3 = (p, q) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t), lerp(p[2], q[2], t)];
    const g = {
      mul: mix3(a[1], b[1]), sky: mix3(a[2], b[2]),
      darkPalette: elev < -3,  // same solar elevation as the map’s dark palette
      fog: a[3].map((c, i) => mix3(c, b[3][i]).map(Math.round)),
      lights: 1 - smooth(-6, 1.5, elev), day: smooth(-2, 8, elev), night: 1 - smooth(-10, -4, elev),
    };
    const lum = 0.3 * g.sky[0] + 0.59 * g.sky[1] + 0.11 * g.sky[2], dull = overcast * 0.85;   // overcast loses its colour
    g.sky = [lerp(g.sky[0], lum * 0.88, dull), lerp(g.sky[1], lum * 0.92, dull), lerp(g.sky[2], lum * 0.98, dull)];
    return g;
  }

  // ---- weather state --------------------------------------------------------------------------
  const SG = NC * 2;                   // light grid: 110 m cells
  let wx = null, coverage = 0, anyRain = false, anyFog = false, anyShade = false;
  const shadeG = new Uint8Array(SG * SG), wetG = new Uint8Array(SG * SG), fogShadeG = new Uint8Array(SG * SG);
  const fogNear = new Uint8Array(SG * SG);   // any fog in or next to this cell: lets the fog pass skip clear areas
  function despeckle(a, min, thr, fill) {      // patches under about 2 km2 are noise at this scale
    thr = thr || 0.3; fill = fill || 0;
    const seen = new Uint8Array(WG * WG), out = Float32Array.from(a);
    for (let s0 = 0; s0 < WG * WG; s0++) {
      if (seen[s0] || a[s0] < thr) continue;
      const comp = [s0]; seen[s0] = 1;
      for (let q = 0; q < comp.length; q++) {
        const k = comp[q], x = k % WG, y = (k / WG) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy, n = ny * WG + nx;
          if (nx < 0 || ny < 0 || nx >= WG || ny >= WG || seen[n] || a[n] < thr) continue;
          seen[n] = 1; comp.push(n);
        }
      }
      if (comp.length < min) for (const k of comp) out[k] = fill;
    }
    return out;
  }
  function soften(a) {
    const o = new Float32Array(a.length);
    for (let j = 0; j < WG; j++) for (let i = 0; i < WG; i++) {
      let t = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const x = i + di, y = j + dj;
        if (x >= 0 && y >= 0 && x < WG && y < WG) { t += a[y * WG + x]; n++; }
      }
      o[j * WG + i] = t / n;
    }
    return o;
  }
  const deck1 = () => 8 + Math.round(2 * smooth(0.15, 0.7, coverage));     // fog top, level-1 pixels
  function setWeather(w) {
    w = Object.assign({}, w, { fog: soften(despeckle(w.fog, 10)), cloud: despeckle(w.cloud, 12, 0.5, 0.3) });
    if (w.fogAllowed) {
      for (let k=0; k<w.fog.length; k++) if (!w.fogAllowed[k]) w.fog[k]=0;
    }
    const previous = wx;
    wx = w;
    fogSites = faceSites(w.fog,w.fog,0.37);
    updateCloudLayer(w,previous);
    let sum = 0, grey = 0;
    anyRain = anyFog = false;
    for (let k = 0; k < WG * WG; k++) {
      sum += w.fog[k] > 0.5 ? 1 : 0; grey += w.cloud[k] >= 0.5 ? 1 : 0;
      if (w.rain[k] > 0.1) anyRain = true;
      if (w.fog[k] > 0.3) anyFog = true;
    }
    coverage = sum / (WG * WG); overcast = grey / (WG * WG);
    anyShade = anyRain || anyFog || grey > 0;
    for (let j = 0; j < SG; j++) for (let i = 0; i < SG; i++) {
      const u = (i + 0.5) / 2, v = (j + 0.5) / 2, k = j * SG + i;
      const c = sampleGrid(w.cloud, u, v), r = sampleGrid(w.rain, u, v);
      shadeG[k] = 255 * Math.max(smooth(0.5, 0.75, c), smooth(0.04, 0.3, r));
      fogShadeG[k] = 150 * smooth(0.3, 0.6, sampleFog(w, u, v));
      wetG[k] = 255 * smooth(0.08, 0.36, r);
    }
    for (let j = 0; j < SG; j++) for (let i = 0; i < SG; i++) {
      let any = 0;
      for (let dj = -2; dj <= 2 && !any; dj++) for (let di = -2; di <= 2; di++) {
        const x = i + di, y = j + dj;
        if (x >= 0 && y >= 0 && x < SG && y < SG && fogShadeG[y * SG + x]) { any = 1; break; }
      }
      fogNear[j * SG + i] = any;
    }
  }

  // ---- fog billows --------------------------------------------------------------------------------
  const PW = 240, PH = 120;
  let puffSoft, faces;
  function buildPuffs() {
    // irregular overlapping blobs over a 240 x 120 patch of level-1 ground lattice
    const inside = new Uint8Array(PW * PH), blobs = [];
    faces = [];
    for (let gy = 0; gy < PH; gy += 10) for (let gx = 0; gx < PW; gx += 20) {
      if (hash(gx, gy, 41) < 0.22) continue;
      const rx = 6 + hash(gx, gy, 42) * 11, b = [gx + hash(gx, gy, 43) * 20, gy + hash(gx, gy, 44) * 10, rx, rx * (0.38 + hash(gx, gy, 45) * 0.14)];
      blobs.push(b);
      if (rx > 14.2) faces.push([Math.round(b[0]), Math.round(b[1]), Math.floor(hash(gx, gy, 48) * 3)]);
      if (hash(gx, gy, 46) < 0.55) blobs.push([b[0] + b[2] * 0.8, b[1] + (hash(gx, gy, 47) - 0.5) * 4, b[2] * 0.6, b[3] * 0.7]);
    }
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) for (const [cx, cy, rx, ry] of blobs) {
      let dx = Math.abs(x - cx), dy = Math.abs(y - cy);
      dx = Math.min(dx, PW - dx); dy = Math.min(dy, PH - dy);
      if ((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) < 1) { inside[y * PW + x] = 1; break; }
    }
    // softened copy so the outline stays smooth when sampled at street level
    puffSoft = new Float32Array(PW * PH);
    for (let y = 0; y < PH; y++) for (let x = 0; x < PW; x++) {
      let t = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) t += inside[((y + dy + PH) % PH) * PW + (x + dx + PW) % PW];
      puffSoft[y * PW + x] = t / 9;
    }
  }
  function puffAt(px, py) {         // bilinear, px/py in level-1 lattice units (may be fractional)
    px = ((px % PW) + PW) % PW; py = ((py % PH) + PH) % PH;
    const x0 = Math.floor(px), y0 = Math.floor(py), x1 = (x0 + 1) % PW, y1 = (y0 + 1) % PH, fx = px - x0, fy = py - y0;
    return (puffSoft[y0 * PW + x0] * (1 - fx) + puffSoft[y0 * PW + x1] * fx) * (1 - fy)
      + (puffSoft[y1 * PW + x0] * (1 - fx) + puffSoft[y1 * PW + x1] * fx) * fy;
  }

  // ---- frame buffers ---------------------------------------------------------------------------------
  let img = null, bw = 0, bh = 0, ext = 0, hbuf, mbuf, gbuf, fmask, topH, fa, fRow = null, lRow = null;
  let S = 1, ax0 = 0, ay0 = 0, artPx = 2, rx0 = 0, rx1 = 0, ry0 = 0, ry1 = 0;
  function alloc(w, h, e) {
    if (img && w === bw && h === bh && e === ext) return;
    bw = w; bh = h; ext = e;
    img = ctx.createImageData(bw, bh);
    hbuf = new Int16Array(bw * bh); mbuf = new Uint8Array(bw * bh); fmask = new Uint8Array(bw * bh);
    gbuf = new Int16Array(bw * (bh + ext)); topH = new Int16Array(bw * (bh + ext)); fa = new Uint8Array(bw * (bh + ext));
    canvas.width = bw; canvas.height = bh;
  }

  let tidalField, oceanBeach;
  const SHADE = [0.78, 0.83, 0.92], WET = [0.90, 0.92, 0.95];
  function drawGround(out, g, t, swell) {
    const Lw = W1 * S, Lh = H1 * S, OXs = OX1 * S, TOPs = TOP1 * S, halfTW = 4 * S, halfTH = 2 * S;
    const sh = [lerp(1, SHADE[0], g.day), lerp(1, SHADE[1], g.day), lerp(1, SHADE[2], g.day)];
    const mul = g.mul, sky = g.sky, lightsOn = g.lights * 255, deck = (deck1() + 3) * S;
    const blink = Math.floor(t * 1.2), beacon = Math.floor(t * 1.1) % 2 === 0;
    let tile = null, ttx = -1, tty = -1, tok = false;
    // sky everywhere first, then only the part of the window the map actually covers
    new Uint32Array(out.buffer).fill((255 << 24) | (Math.round(sky[2]) << 16) | (Math.round(sky[1]) << 8) | Math.round(sky[0]));
    hbuf.fill(-1); mbuf.fill(0); gbuf.fill(-1);
    rx0 = Math.max(0, -ax0); rx1 = Math.min(bw, Lw - ax0); ry0 = Math.max(0, -ay0); ry1 = Math.min(bh + ext, Lh - ay0);
    for (let by = ry0; by < ry1; by++) {
      const Y = ay0 + by, vis = by < bh;
      for (let bx = rx0; bx < rx1; bx++) {
        const X = ax0 + bx, k = by * bw + bx, o = k * 4;
        let r = 0, gg = 0, b = 0, al = 0, m0 = 0, m1 = 0, m2 = 0, ma = 0;
        {
          if (S === 1) {
            const i = (Y * W1 + X) * 4;
            r = L1.base[i]; gg = L1.base[i + 1]; b = L1.base[i + 2]; al = L1.base[i + 3];
            m0 = L1.meta[i]; m1 = L1.meta[i + 1]; m2 = L1.meta[i + 2]; ma = L1.meta[i + 3];
          } else {
            const tx = X >> 9, ty = Y >> 9;
            if (tx !== ttx || ty !== tty) { ttx = tx; tty = ty; tile = want(S, tx, ty); tok = !!tile; }
            if (tok) {
              const i = ((Y & 511) * tile.w + (X & 511)) * 4;
              r = tile.base[i]; gg = tile.base[i + 1]; b = tile.base[i + 2]; al = tile.base[i + 3];
              m0 = tile.meta[i]; m1 = tile.meta[i + 1]; m2 = tile.meta[i + 2]; ma = tile.meta[i + 3];
            } else {
              // not loaded yet: the overview, enlarged
              const i = (((Y / S) | 0) * W1 + ((X / S) | 0)) * 4;
              r = L1.base[i]; gg = L1.base[i + 1]; b = L1.base[i + 2]; al = L1.base[i + 3];
              m0 = L1.meta[i] * S; m1 = L1.meta[i + 1] & 0xcf; m2 = Math.min(255, L1.meta[i + 2] * S); ma = L1.meta[i + 3];
              if (m0 > 255) { m1 |= (m0 >> 8) << 4; m0 &= 255; }
            }
          }
        }
        gbuf[k] = ma ? (m2 | ((m1 & 0x80) << 1)) : -1;         // terrain height, +256 on water
        if (!vis || !al) continue;
        const hgt = m0 | (((m1 >> 4) & 3) << 8), mat = m1 & 15;
        hbuf[k] = hgt; mbuf[k] = mat | ((m1 & 0x40) >> 2);     // +16: part of something tall
        // where on the ground is this pixel, and what is the weather there
        const a = (X + 0.5 - OXs) / halfTW, bb = (Y + hgt + 0.5 - TOPs) / halfTH;
        let surf=-1;
        if (swell && hgt===0 && (mat===MAT.WATER || mat===MAT.FOAM)) {
          surf=oceanBeach((bb+a)/2,(bb-a)/2,t,swell,S);
          if (surf>=0) {
            // Leave a thin wash on the wet edge between incoming whitecaps.
            if (mat===MAT.FOAM) { r=113; gg=169; b=187; }
            surf=Math.floor(surf*6+BAYER[(Y&3)*4+(X&3)])/6;
            r=lerp(r,238,surf); gg=lerp(gg,248,surf); b=lerp(b,244,surf);
          }
        }
        if (anyShade && mat !== MAT.SKIRT) {
          const fu = clamp(a + bb - 0.5, 0, SG - 1.001), fv = clamp(bb - a - 0.5, 0, SG - 1.001);
          const i0 = fu | 0, j0 = fv | 0, tx = fu - i0, ty = fv - j0, q = j0 * SG + i0;
          const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
          let sd = shadeG[q] * w00 + shadeG[q + 1] * w10 + shadeG[q + SG] * w01 + shadeG[q + SG + 1] * w11;
          if (hgt <= deck) sd = Math.max(sd, fogShadeG[q] * w00 + fogShadeG[q + 1] * w10 + fogShadeG[q + SG] * w01 + fogShadeG[q + SG + 1] * w11);
          const wv = (wetG[q] * w00 + wetG[q + 1] * w10 + wetG[q + SG] * w01 + wetG[q + SG + 1] * w11) / 255;
          if (sd > 4) { sd /= 255; r *= 1 - (1 - sh[0]) * sd; gg *= 1 - (1 - sh[1]) * sd; b *= 1 - (1 - sh[2]) * sd; }
          if (wv > 0.02) { r += (lerp(r * WET[0], 120, 0.3) - r) * wv; gg += (lerp(gg * WET[1], 130, 0.3) - gg) * wv; b += (lerp(b * WET[2], 152, 0.3) - b) * wv; }
        }
        r *= mul[0]; gg *= mul[1]; b *= mul[2];
        if (mat === MAT.FOAM && surf<0) {
          if (hash((X / S) | 0, (Y / S) | 0, blink) < 0.4) { r *= 0.82; gg *= 0.92; b *= 0.97; }
        } else if (lightsOn > 0 && mat >= MAT.WINDOW && mat <= MAT.WHITE) {
          if (mat === MAT.BEACON) { if (beacon) { r = 255; gg = 70; b = 60; } }
          else if (hash(X, Y, 77) * 255 < lightsOn) {
            if (mat === MAT.WINDOW) { r = 255; gg = 214; b = 128; }
            else if (mat === MAT.ROAD) { r = 255; gg = 186; b = 104; }
            else { r = 236; gg = 244; b = 255; }
          }
        }
        out[o] = r; out[o + 1] = gg; out[o + 2] = b; out[o + 3] = 255;
      }
    }
    if (g.night > 0.3) {            // stars in the open sky
      for (let i = 0; i < 220; i++) {
        const x = Math.floor(hash(i, 1, 5) * bw), y = Math.floor(hash(i, 2, 5) * bh), k = y * bw + x;
        if (hbuf[k] >= 0) continue;
        const v = 150 + hash(i, 3, 5) * 105 * g.night, o = k * 4;
        out[o] = v; out[o + 1] = v; out[o + 2] = Math.min(255, v + 20);
      }
    }
  }

  // Short-lived glints mark the flow. Seed them in map coordinates so panning
  // doesn't drag the water with the camera. Clip every pixel under boats and land.
  const currentMotionScale = 3;
  function drawWaterMotion(out, t, when) {
    tidalField.update(when);
    const detail=Math.sqrt(S), spacing=Math.round(12*detail);
    const margin=spacing*4*currentMotionScale;
    function glint(x,y,strength) {
      const bx=x-ax0, by=y-ay0;
      if (bx<0 || by<0 || bx>=bw || by>=bh) return;
      const k=by*bw+bx;
      if (mbuf[k]!==MAT.WATER || hbuf[k]!==0) return;
      const o=k*4;
      out[o]+=(out[o]*0.85+22)*strength;
      out[o+1]+=(out[o+1]*0.47+15)*strength;
      out[o+2]+=(out[o+2]*0.30+12)*strength;
    }
    for (let j=Math.floor((ay0-margin)/spacing); j*spacing<ay0+bh+margin; j++) {
      for (let i=Math.floor((ax0-margin)/spacing); i*spacing<ax0+bw+margin; i++) {
        const x=(i+hash(i,j,61))*spacing, y=(j+hash(i,j,62))*spacing;
        const a=(x/S-OX1)/4, b=(y/S-TOP1)/2;
        const u=Math.floor((b+a)/2), v=Math.floor((b-a)/2);
        if (u<0 || v<0 || u>=NC || v>=NC) continue;
        const cell=v*NC+u, vx=tidalField.dx[cell], vy=tidalField.dy[cell];
        const period=5+hash(i,j,63)*3, phase=(t/period+hash(i,j,64))%1;
        const strength=Math.min(1,phase*5,(1-phase)*5)*(0.45+0.55*hash(i,j,65));
        // At slack or with no prediction the glint just brightens and fades in place.
        const age=(phase-0.5)*period*detail*currentMotionScale;
        const px=Math.round(x+age*vx), py=Math.round(y+age*vy);
        glint(px,py,strength);
        if (S>1) glint(px+1,py,strength*0.7);
        const speed=Math.hypot(vx,vy);
        if (speed>0.3) {
          const length=Math.min(4,Math.ceil(speed*detail*0.65));
          for (let k=1; k<=length; k++) {
            glint(px-Math.round(k*vx/speed),py-Math.round(k*vy/speed),strength*0.6*(1-k/(length+1)));
          }
        }
      }
    }
  }

  const FACES = {   // per level: happy, sleepy, content.  e eye, c cheek, m mouth
    1: [[".e...e.", ".e...e.", "c.mmm.c"], ["ee...ee", ".......", "c..m..c"], [".e...e.", "c.....c", "..mmm.."]],
    2: [[".ee...ee.", ".ee...ee.", "c.......c", "..mmmmm.."], ["eee...eee", ".........", "c..mmm..c"], [".ee...ee.", "c.......c", "...mmm..."]],
    4: [["..ee.......ee..", "..ee.......ee..", "..ee.......ee..", "...............", "cc..m.....m..cc", "cc...mmmmm...cc"],
        ["...............", ".eeee.....eeee.", "...............", "cc...........cc", "cc....mmm....cc"],
        ["..ee.......ee..", "..ee.......ee..", "...............", "cc...........cc", "cc...mmmmm...cc"]],
  };
  function drawFog(out, g) {
    if (!wx || !anyFog) return;
    const OXs = OX1 * S, TOPs = TOP1 * S, halfTW = 4 * S, halfTH = 2 * S;
    const deck = deck1() * S, pal = g.fog, veil = 1;
    const ox = fogX, oy = -fogY, rows = bh + ext;
    fmask.fill(0); topH.fill(-1);
    // fog density and billow shape change slowly: at the full-size level work them out once per 2 x 2 pixels
    const step = S === 4 ? 2 : 1, cw = Math.ceil(bw / step) + 1;
    if (!fRow || fRow.length < cw) { fRow = new Float32Array(cw); lRow = new Float32Array(cw); }
    for (let by = ry0; by < ry1; by++) {
      const gl = ay0 + by - TOPs;
      if ((by - ry0) % step === 0) {
        const bb = (gl + 0.5) / halfTH;
        for (let ci = (rx0 / step) | 0; ci * step < rx1; ci++) {
          const X = ax0 + ci * step, a = (X + 0.5 - OXs) / halfTW;
          if (!fogNear[clamp((bb - a) | 0, 0, SG - 1) * SG + clamp((a + bb) | 0, 0, SG - 1)]) { fRow[ci] = 0; continue; }
          fRow[ci] = sampleFog(wx, (a + bb) / 2, (bb - a) / 2);
          lRow[ci] = fRow[ci] < 0.3 ? 0 : puffAt((X - OXs) / S - ox, gl / S + oy);
        }
      }
      for (let bx = rx0; bx < rx1; bx++) {
        const k = by * bw + bx, s0 = gbuf[k];
        if (s0 < 0) continue;
        const ci = (bx / step) | 0, f = fRow[ci];
        if (f < 0.3) continue;
        const s = s0 & 255, lump = lRow[ci];
        const full = deck + (lump > 0.5 ? S : 0);
        if (full <= s + S) continue;                    // ground above the deck stays clear
        fa[k] = f < 0.36 ? 115 : f < 0.44 ? 190 : 255;     // the edge thins in two clean steps
        topH[k] = (s + S + Math.round((full - s - S) * smooth(0.3, 0.8, f))) | (lump > 0.5 ? 0x4000 : 0)
          | (f < 0.42 ? 0x2000 : 0) | (lump > 0.35 && lump <= 0.5 ? 0x1000 : 0);
      }
    }
    const paint = (i, c, a) => {
      if (fmask[i] || (mbuf[i] & 15) === MAT.SKIRT) return;
      fmask[i] = 1;
      const o = i * 4;
      if (a >= 1) { out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; }
      else { out[o] += (c[0] - out[o]) * a; out[o + 1] += (c[1] - out[o + 1]) * a; out[o + 2] += (c[2] - out[o + 2]) * a; }
    };
    const clear = 3 * S;
    for (let by = ry1 - 1; by >= ry0; by--) {           // front to back, each pixel fogged once
      for (let bx = rx0; bx < rx1; bx++) {
        const k = by * bw + bx, raw = topH[k];
        if (raw < 0) continue;
        const T = raw & 0xfff, tone = (raw & 0x2000) ? 1 : (raw & 0x4000) ? 0 : (raw & 0x1000) ? 2 : 1;
        let sy = by - T;
        const al = veil * fa[k] / 255;
        if (sy >= 0 && sy < bh) { const i = sy * bw + bx; if (T + clear >= hbuf[i]) paint(i, pal[tone], al); }
        const front = by + 1 < rows ? topH[k + bw] : -1;
        const low = Math.max(gbuf[k] & 255, front < 0 ? -1 : front & 0xfff);
        for (let hh = T - 1; hh >= low; hh--) {
          sy = by - hh;
          if (sy < 0 || sy >= bh) continue;
          const i = sy * bw + bx;
          if (hh + clear < hbuf[i]) continue;
          paint(i, pal[front >= 0 ? tone : T - hh <= 3 * S ? 1 : 2], al);
        }
      }
    }
    // sleepy faces riding on the biggest billows
    const eye = [pal[3][0] * 0.45, pal[3][1] * 0.47, pal[3][2] * 0.6], cheek = [246, 160, 170];
    const x0p = (ax0 - OXs) / S - ox, y0p = (ay0 - TOPs) / S + oy;
    const marked = new Set();
    function paintFace(bx,sy,kind) {
      const rowsF = FACES[S][kind], fw = rowsF[0].length;
      if (bx < fw || bx >= bw-fw || sy < 1 || sy >= bh-rowsF.length) return false;
      for (let r = 0; r < rowsF.length; r++) for (let c = 0; c < fw; c++) {
        const ch = rowsF[r][c];
        if (ch === '.') continue;
        const i = (sy+r)*bw+bx-(fw>>1)+c;
        if (!fmask[i]) return false;
      }
      for (let r = 0; r < rowsF.length; r++) for (let c = 0; c < fw; c++) {
        const ch = rowsF[r][c];
        if (ch === '.') continue;
        const col = ch === 'c' ? cheek : eye, o = ((sy+r)*bw+bx-(fw>>1)+c)*4;
        out[o] = col[0]; out[o+1] = col[1]; out[o+2] = col[2];
      }
      return true;
    }
    for (let ry = Math.floor(y0p / PH) - 1; ry <= Math.ceil((y0p + rows / S) / PH); ry++) {
      for (let rx = Math.floor(x0p / PW) - 1; rx <= Math.ceil((x0p + bw / S) / PW) + 1; rx++) {
        for (const [fx, fy, kind] of faces) {
          const X = Math.round((fx + rx * PW + ox) * S) + OXs, gl = Math.round((fy + ry * PH - oy) * S);
          const bx = X - ax0, by = gl + TOPs - ay0, rowsF = FACES[S][kind], fw = rowsF[0].length;
          if (bx < fw || by < 0 || bx >= bw - fw || by >= rows) continue;
          const raw = topH[by * bw + bx];
          if (raw < 0 || !(raw & 0x4000) || (raw & 0x2000)) continue;
          const T = raw & 0xfff, sy = by - T;
          const u = ((X - OXs) / halfTW + gl / halfTH) / 2, v = (gl / halfTH - (X - OXs) / halfTW) / 2;
          if (sampleFog(wx,u,v) >= 0.8 && paintFace(bx,sy,kind)) {
            marked.add(fogSites.labels[Math.floor(v*WG/NC)*WG+Math.floor(u*WG/NC)]);
          }
        }
      }
    }
    // Give a small visible fog bank a face even if it missed the billow lattice.
    for (const face of fogSites.sites) {
      if (marked.has(face.id)) continue;
      const [x,y] = groundXY(face.u,face.v);
      const bx = Math.round(x*S)-ax0, by = Math.round(y*S)-ay0;
      if (bx < 0 || bx >= bw || by < 0 || by >= rows) continue;
      const raw = topH[by*bw+bx];
      if (raw >= 0) paintFace(bx,by-(raw & 0xfff),1);
    }
  }

  // ---- clouds and rain ----------------------------------------------------------------------------------------
  // Find a face site inside each connected cloud. On a broad sheet, a separate
  // cold or dense lobe can carry another face. All coordinates come from the scan.
  function faceSites(field, depth, threshold) {
    const labels = new Int16Array(field.length), sites = [];
    let id = 0;
    for (let k = 0; k < field.length; k++) {
      if (field[k] < threshold || labels[k]) continue;
      const cells = [k]; labels[k] = ++id;
      let cx = 0, cy = 0, weight = 0;
      for (let n = 0; n < cells.length; n++) {
        const p = cells[n], x = p%WG, y = Math.floor(p/WG);
        cx += x*depth[p]; cy += y*depth[p]; weight += depth[p];
        for (const q of [x ? p-1 : -1, x+1<WG ? p+1 : -1, p-WG, p+WG]) {
          if (q < 0 || q >= field.length || labels[q] || field[q] < threshold) continue;
          labels[q] = id; cells.push(q);
        }
      }
      cx /= weight; cy /= weight;
      const candidates = [];
      for (const p of cells) {
        const x = p%WG, y = Math.floor(p/WG);
        const u = (x+0.5)*NC/WG, v = (y+0.5)*NC/WG;
        // Require room for the eyes and cheeks at the projected height.
        if (x === 0 || y === 0 || x === WG-1 || y === WG-1 ||
            Math.min(sampleGrid(field,u-0.8,v+0.8),sampleGrid(field,u+0.8,v-0.8)) < threshold) continue;
        const local = (depth[p-1]+depth[p+1]+depth[p-WG]+depth[p+WG]+4*depth[p])/8;
        candidates.push({u,v,p,id,local, score: local - 0.012*Math.hypot(x-cx,y-cy)});
      }
      if (!candidates.length) continue;
      candidates.sort((a,b) => b.score-a.score);
      const primary = candidates[0]; sites.push(primary);
      if (depth === field || cells.length < 120) continue;
      const chosen = [primary];
      for (const peak of candidates) {
        if (chosen.length >= Math.min(24, Math.ceil(cells.length/280))) break;
        if (chosen.some(f => Math.hypot(peak.u-f.u,peak.v-f.v) < cityCells*0.23)) continue;
        // Additional faces belong to actual peaks, including weak, thin-cloud peaks.
        const {u,v,local} = peak;
        const surround = [[-5,0],[5,0],[0,-5],[0,5]].map(([dx,dy]) => sampleGrid(depth,u+dx,v+dy));
        if (local < Math.max(...surround) || local < surround.reduce((a,b)=>a+b)/4+0.025) continue;
        chosen.push(peak); sites.push(peak);
      }
    }
    return {labels, sites};
  }

  const ALT = 28;
  const cloudLayer = document.createElement('canvas');
  cloudLayer.width = cloudLayer.height = NC;
  const cloudCtx = cloudLayer.getContext('2d');
  const cloudPixels = cloudCtx.createImageData(NC, NC);
  const cloudCover = new Float32Array(NC*NC);
  let cloudCold = null, activeStamp = null, sheetAge = 0;
  let hasCloudLayer = false, sheetFaces = [], shadeTick = -1;
  let fogSites = {labels: [], sites: []};
  let lastArtTime = null, cloudU = 0, cloudV = 0, fogX = 0, fogY = 0;

  function cloudTexture(u, v) {
    const x = (u + 0.35*v)/12, y = (v - 0.35*u)/2.6;
    const i = Math.floor(x), j = Math.floor(y);
    const fx = smooth(0,1,x-i), fy = smooth(0,1,y-j);
    return lerp(lerp(hash(i,j,61),hash(i+1,j,61),fx),lerp(hash(i,j+1,61),hash(i+1,j+1,61),fx),fy);
  }

  const savedFaces = new WeakMap();
  function updateCloudLayer(w,previous) {
    hasCloudLayer = w.cloud.some(value => value > 0);
    if (!hasCloudLayer) { sheetFaces = []; return; }
    cloudCold = w.raw ? Float32Array.from(w.raw.T13, t => smooth(12,58,w.Ts-t)) : w.cloud;
    const depth = Float32Array.from(w.cloud, (v,k) => v*(0.5+cloudCold[k]));
    const key = w.raw?.T13 || w.cloud;
    const cached = savedFaces.get(key);
    if (cached) sheetFaces = cached;
    else {
      const {sites,labels} = faceSites(w.cloud,depth,0.085);
      const dt = (w.tSat - previous?.tSat)/1000;
      const drift = dt > 0 ? w.motion?.cloud : previous?.motion?.cloud;
      if (drift && Math.abs(dt) <= 310) {
        // Follow the old faces into the same observed patch. Start a fresh face
        // when patches split, merge, disappear, or a tracked point leaves its lobe.
        const old = sheetFaces.map(f => ({u:f.u+drift.x*dt*NC/WG,v:f.v+drift.y*dt*NC/WG}));
        for (const site of sites) {
          let nearest = -1, distance = cityCells*0.20;
          for (let i = 0; i < old.length; i++) {
            const {u,v} = old[i], x = Math.floor(u*WG/NC), y = Math.floor(v*WG/NC);
            if (x<1 || x>=WG-1 || y<1 || y>=WG-1 || labels[y*WG+x] !== site.id) continue;
            if (Math.min(sampleGrid(w.cloud,u-0.8,v+0.8),sampleGrid(w.cloud,u+0.8,v-0.8)) < 0.085) continue;
            const d = Math.hypot(u-site.u,v-site.v);
            if (d < distance) { distance = d; nearest = i; }
          }
          if (nearest >= 0) {
            const [match] = old.splice(nearest,1);
            site.u = match.u; site.v = match.v;
          }
        }
      }
      sheetFaces = sites;
      savedFaces.set(key,sites);
    }
    for (let j = 0; j < NC; j++) for (let i = 0; i < NC; i++) {
      const k = j*NC+i, edge = Math.min(i+0.5,j+0.5,NC-i-0.5,NC-j-0.5);
      cloudCover[k] = sampleGrid(w.cloud,i+0.5,j+0.5)*smooth(0,3,edge);
    }
    shadeTick = -1;
  }

  function advanceCloudArt(t) {
    const dt = lastArtTime === null ? 0 : clamp(t-lastArtTime,0,0.5);
    lastArtTime = t;
    // Move the shading within the observed boundaries. Both layers may travel in
    // different directions. Keep the scale gentle enough to read at street zoom.
    const stamp = +wx.tSat || +wx.time;
    if (activeStamp !== stamp) {
      if (stamp <= activeStamp || stamp-activeStamp > 480000) { cloudU = 0; cloudV = 0; }
      activeStamp = stamp;
      sheetAge = 0;
    }
    sheetAge += dt;
    const motion = wx.motion || {};
    if (motion.cloud) {
      cloudU += dt*motion.cloud.x*NC/WG*4;
      cloudV += dt*motion.cloud.y*NC/WG*4;
    }
    if (motion.fog) {
      const vx = 4*(motion.fog.x-motion.fog.y)*NC/WG*4;
      const vy = 2*(motion.fog.x+motion.fog.y)*NC/WG*4;
      const speed = Math.hypot(vx,vy);
      // Keep the measured bearing legible even for a subpixel shift between scans.
      if (speed > 0) {
        const scale = dt*clamp(speed,0.72,1.8)/speed;
        fogX += vx*scale; fogY += vy*scale;
      }
    } else {
      // Keep the billows drifting on a held scan even when image matching is inconclusive.
      fogX += dt*0.7; fogY -= dt*0.18;
    }
  }

  function shadeCloudLayer(g,du,dv) {
    const pixels = cloudPixels.data;
    for (let j = 0; j < NC; j++) for (let i = 0; i < NC; i++) {
      const k = j*NC+i, cover = cloudCover[k], off = 4*k;
      if (!cover) { pixels[off+3] = 0; continue; }
      const u = i+0.5-du, v = j+0.5-dv;
      const cold = sampleGrid(cloudCold,u,v), density = sampleGrid(wx.cloud,u,v);
      const grain = cloudTexture(i-cloudU,j-cloudV);
      const tone = clamp(Math.floor((0.50*cold+0.25*density+0.25*grain)*7)/6, 0, 1);
      for (let c = 0; c < 3; c++) pixels[off+c] = lerp(g.fog[2][c],g.fog[0][c],tone);
      const column = clamp(density,cover*0.72,Math.min(1,cover*1.12));
      const optical = lerp(column,Math.sqrt(column),0.32)*(0.33+0.42*cold+0.22*grain);
      // Stepped tones on a continuous veil; the faintest observed edges still transmit.
      pixels[off+3] = 255*lerp(optical,Math.round(optical*18)/18,0.78);
    }
    cloudCtx.putImageData(cloudPixels,0,0);
  }

  // Trace land/water boundaries from the overview tile's ground metadata once.
  // Keep the outline independent of the infrared pixels and one screen pixel wide at every zoom.
  const shoreline = new Path2D();
  function buildShoreline() {
    const water = new Uint8Array(SG * SG);
    for (let j = 0; j < SG; j++) for (let i = 0; i < SG; i++) {
      const [x, y] = groundXY((i + 0.5) * NC / SG, (j + 0.5) * NC / SG);
      const k = j * SG + i;
      water[k] = L1.meta[(Math.floor(y) * W1 + Math.floor(x)) * 4 + 1] & 128;
      if (i && water[k] !== water[k - 1]) {
        shoreline.moveTo(i, j); shoreline.lineTo(i, j + 1);
      }
      if (j && water[k] !== water[k - SG]) {
        shoreline.moveTo(i, j); shoreline.lineTo(i + 1, j);
      }
    }
  }

  function projectCloudPlane(altitude = ALT) {
    const step = NC * S / SG;
    ctx.setTransform(4 * step, 2 * step, -4 * step, 2 * step, OX1 * S - ax0, (TOP1 - altitude) * S - ay0);
  }

  function drawScan(source) {
    ctx.fillStyle = '#191d29';
    ctx.fillRect(0, 0, bw, bh);
    ctx.save();
    const radar = source === 'radar';
    projectCloudPlane(radar ? 0 : ALT);
    ctx.imageSmoothingEnabled = false;
    if (radar) {
      ctx.fillStyle = '#253343';
      ctx.fillRect(0, 0, SG, SG);
    }
    ctx.drawImage(radar ? wx.radarImage : wx.infrared, 0, 0, SG, SG);
    ctx.strokeStyle = '#dba752';
    ctx.lineWidth = 0.65 * dpr / cam.z;
    ctx.stroke(shoreline);
    ctx.restore();
  }

  // Project the high sheet onto the same art pixels as drawClouds. Fog
  // already supplies a terrain-tested silhouette in fmask. Keep a separate
  // ground test too: the isometric projection offsets clouds from their roads.
  const coverCanvas=document.createElement('canvas');
  const coverCtx=coverCanvas.getContext('2d');
  let coverImage, coverReady=false, nightTraffic=false;
  function highCloud(x,y) {
    if (!hasCloudLayer) return false;
    const a=(ax0+x+.5-OX1*S)/(4*S), b=(ay0+y+.5-TOP1*S)/(2*S);
    const u=Math.floor((b+a)/2), v=Math.floor((b-a)/2);
    return u>=0 && v>=0 && u<NC && v<NC && cloudCover[v*NC+u]>0;
  }
  function coveredGround(x,y,includeHigh=true) {
    if (x<0 || x>=bw || y<0 || y>=bh+ext) return false;
    const k=y*bw+x;
    if (anyFog && topH[k]>=0) return true;
    return includeHigh && hasCloudLayer && (gbuf[k]&255)<ALT*S && highCloud(x,y);
  }
  function coveredRoad(u,v) {
    if (u<0 || v<0 || u>=NC || v>=NC) return true;
    if (!coverReady) return false;
    const x=Math.round((OX1+4*(u-v))*S)-ax0, y=Math.round((TOP1+2*(u+v))*S)-ay0;
    // A light can extend into the viewport from just beyond the buffer.
    if (x<0 || x>=bw || y<0 || y>=bh+ext || gbuf[y*bw+x]<0) {
      const h=terrainAt(u,v);
      return (hasCloudLayer && h<ALT && cloudCover[Math.floor(v)*NC+Math.floor(u)]>0) ||
        (anyFog && h<deck1() && sampleFog(wx,u,v)>=.3);
    }
    return coveredGround(x,y);
  }
  function prepareCover() {
    coverReady=anyFog || hasCloudLayer;
    if (!coverReady) return;
    // Bit 1 hides everything in fog. Bit 2 clips traffic lights and roads.
    // The translucent high sheet itself tints transit when drawn last.
    if (!anyFog) fmask.fill(0);
    if (hasCloudLayer) {
      for (let y=0;y<bh;y++) for (let x=0;x<bw;x++) {
        const k=y*bw+x;
        if (hbuf[k]<ALT*S && highCloud(x,y+ALT*S)) fmask[k]|=2;
      }
    }
    if (!window.SFTraffic?.active) return;
    if (!coverImage || coverCanvas.width!==bw || coverCanvas.height!==bh) {
      coverCanvas.width=bw; coverCanvas.height=bh;
      coverImage=coverCtx.createImageData(bw,bh);
    }
    const pixels=coverImage.data;
    for (let i=0;i<fmask.length;i++) pixels[4*i+3]=fmask[i] ? 255 : 0;
    coverCtx.putImageData(coverImage,0,0);
  }
  function maskTraffic(pen) {
    // Clip the entire light trail at a bank's edge, including subpixel
    // movement between weather frames. Match the pixelated canvas transform.
    if (coverReady && coverImage) {
      const scale=artPx/dpr;
      pen.save();
      pen.globalAlpha=1;
      pen.globalCompositeOperation='destination-out';
      pen.imageSmoothingEnabled=false;
      pen.drawImage(coverCanvas,(ax0-cam.x*S)*scale+vw/(2*dpr),
        (ay0-cam.y*S)*scale+vh/(2*dpr),bw*scale,bh*scale);
      pen.restore();
    }
    clearTransitIcons(pen);
  }

  function drawClouds(g,t) {
    if (!hasCloudLayer) return;
    const drift = wx.motion?.cloud;
    // Carry the measured folds and their faces together inside the current outline.
    // After one weather cell of travel, wait for a new scan to move the folds farther.
    let du = 0, dv = 0;
    if (drift) {
      const speed = Math.hypot(drift.x,drift.y);
      const seconds = Math.tanh(sheetAge*4*speed)/speed;
      du = drift.x*seconds*NC/WG; dv = drift.y*seconds*NC/WG;
    }
    const tick = drift ? Math.floor(t*6) : 0;
    if (tick !== shadeTick) { shadeCloudLayer(g,du,dv); shadeTick = tick; }
    ctx.save();
    projectCloudPlane();
    ctx.imageSmoothingEnabled = false;
    const light = lerp(0.57,0.88,g.day)*lerp(1,0.72,smooth(3,14,cam.z));
    ctx.globalAlpha = light;
    ctx.drawImage(cloudLayer,0,0,SG,SG);
    // Only the fog's eyes, cheeks and mouth are painted onto the observed sheet.
    ctx.setTransform(S,0,0,S,OX1*S-ax0,(TOP1-ALT)*S-ay0);
    for (const {u,v,local} of sheetFaces) {
      const rows = FACES[1][local > 0.72 ? 0 : local > 0.35 ? 2 : 1];
      const room = smooth(0.085,0.23,Math.min(sampleGrid(wx.cloud,u+du-0.8,v+dv+0.8),
        sampleGrid(wx.cloud,u+du+0.8,v+dv-0.8)));
      const fx = u+du*room, fy = v+dv*room;
      const left = Math.round(4*(fx-fy))-3, top = Math.round(2*(fx+fy))-1;
      // Use the veil's own opacity at the moving face, before the whole layer is dimmed for night or zoom.
      const cell = clamp(Math.floor(fy),0,NC-1)*NC + clamp(Math.floor(fx),0,NC-1);
      const wispyAtNight = g.darkPalette && cloudPixels.data[4*cell+3] < 255*0.35;
      const ink = wispyAtNight ? '#fff' : '#505a73';
      ctx.globalAlpha = light*(0.40+0.55*smooth(0.085,0.65,sampleGrid(wx.cloud,u,v)));
      for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) {
        const ch = rows[r][c];
        if (ch === '.') continue;
        ctx.fillStyle = ch === 'c' ? '#e6a1b1' : ink;
        ctx.fillRect(left+c,top+r,1,1);
      }
    }
    ctx.restore();
  }
  function drawRain(out, g, t) {
    if (!wx || !anyRain) return;
    const OXs = OX1 * S, TOPs = TOP1 * S, halfTW = 4 * S, halfTH = 2 * S, alt = (ALT - 8) * S;
    const tick = Math.floor(t * 14), len = S === 1 ? 3 : S === 4 ? 5 : 7, dens = 2.2 / (S * S);
    const m = g.mul, col = [196 * lerp(1, m[0], 0.6), 216 * lerp(1, m[1], 0.6), 242 * lerp(1, m[2], 0.6)];
    const hi = [232 * lerp(1, m[0], 0.5), 242 * lerp(1, m[1], 0.5), 255 * lerp(1, m[2], 0.5)];
    const rows = Math.min(ry1, bh + alt);
    for (let by = ry0; by < rows; by++) {
      const gl = ay0 + by - TOPs;
      for (let bx = rx0; bx < rx1; bx++) {
        const X = ax0 + bx, hsh = hash(X, gl, 9);
        if (hsh > (0.006 + 0.026) * dens) continue;
        const k = by * bw + bx;
        if (gbuf[k] < 0) continue;
        const a = (X + 0.5 - OXs) / halfTW, bb = (gl + 0.5) / halfTH;
        const r = sampleGrid(wx.rain, (a + bb) / 2, (bb - a) / 2);
        if (r < 0.1 || hsh > (0.006 + 0.026 * r) * dens) continue;
        const s = gbuf[k] & 255, span = Math.max(4, alt - s);
        const fall = (tick * 3 * S + Math.floor(hash(X, gl, 10) * span)) % span, hd = alt - fall;
        for (let q = 0; q < len; q++) {
          const hh = hd + q, sx = bx + ((q * 2 / len) | 0), sy = by - hh;
          if (sy < 0 || sy >= bh || sx >= bw) continue;
          const i = sy * bw + sx;
          if (hbuf[i] < 0 || hh < hbuf[i]) continue;        // rain stays over the map
          const o = i * 4; out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2];
        }
        if (hd - s < 3 * S && by - s >= 0 && by - s < bh) {   // splash where it lands
          const i = (by - s) * bw + bx;
          if (s >= hbuf[i] - S) { const o = i * 4; out[o] = hi[0]; out[o + 1] = hi[1]; out[o + 2] = hi[2]; }
        }
      }
    }
  }

  // ---- transit ---------------------------------------------------------------------------------------------------
  const VCOL = {   // roof, body, dot colour for the whole-city view
    vta: [[242,252,255], [18,114,183], [52,192,255]],
    bus: [[250, 248, 242], [216, 54, 47], [224, 60, 50]], trolley: [[250, 248, 242], [216, 54, 47], [224, 60, 50]],
    lrv: [[200, 48, 44], [208, 214, 222], [255, 255, 255]], streetcar: [[246, 236, 200], [62, 134, 92], [70, 170, 110]],
    cablecar: [[240, 206, 110], [128, 40, 44], [250, 200, 70]], other: [[250, 250, 250], [70, 110, 180], [120, 150, 220]],
  };
  const BUS4 = [".ooooooo.", "owwwwwwwo", "obgbgbgyo", "obbbbbbbo", "ookoookoo"];
  const LRV4 = [".ooooooooooo.", "owwwwwwwwwwwo", "obgbgbobgbgyo", "obbbbbobbbbbo", "ookoookoookoo"];
  let drawn = [];                   // what was drawn last frame, for picking
  const routeState = { on: false, only: null };
  let routeLines = {};              // route -> { rgb, lines: [Float32Array of u,v pairs], alts: [{ m, line }], heads }
  function setRoutes(R) {
    routeLines = {};
    const uv = l => {
      const a = new Float32Array(l.length);
      for (let i = 0; i < l.length; i += 2) { const [u, v] = llToUV(l[i], l[i + 1]); a[i] = u; a[i + 1] = v; }
      return a;
    };
    for (const [id, r] of Object.entries(R || {})) {
      const n = parseInt(r.color.slice(1), 16);
      routeLines[id] = { rgb: [n >> 16, (n >> 8) & 255, n & 255], name: r.name, lines: r.lines.map(uv),
                         alts: (r.alts || []).map(a => ({ m: a.m, line: uv(a.line), on: 0 })), heads: r.heads || {} };
    }
  }
  /* A vehicle or a route line is on the ground. Towers, landmarks and bridges (flagged tall in the art)
     hide it whenever they stand in front of it; so does a hill that rises well above it. Ordinary houses
     and trees do not, or the streets behind them would show nothing at all. */
  const hideTol = () => Math.round(2.5 * S);
  /* One path onto the picture. dash > 0 draws it dotted: `dash` steps on, `dash` steps off. */
  function strokeLine(out, l, c, thick, dash, offset = 0, alpha = .82, hit = null, traffic = false) {
    const OXs = OX1 * S, TOPs = TOP1 * S, tol = hideTol(), rows = bh + ext;
    const road = traffic || !!hit, coverBits = road ? 3 : 1;
    let px = 0, py = 0, n = 0;
    for (let i = 0; i < l.length; i += 2) {
      const x = Math.round(OXs + (l[i] - l[i + 1]) * 4 * S) - ax0, y = Math.round(TOPs + (l[i] + l[i + 1]) * 2 * S) - ay0;
      if (i && !((x < 0 && px < 0) || (y < 0 && py < 0) || (x >= bw && px >= bw) || (y >= rows && py >= rows))) {
        // walk the segment on the ground lattice, lifting each step onto the terrain
        let dx = Math.abs(x - px), dy = Math.abs(y - py), sx = px < x ? 1 : -1, sy = py < y ? 1 : -1, err = dx - dy, qx = px, qy = py;
        for (let guard = 0; guard < 6000; guard++) {
          if (qx >= 0 && qy >= 0 && qx < bw && qy < rows && !(dash && (n % (2 * dash)) >= dash)
              && !(coverReady && coveredGround(qx,qy,road)) && gbuf[qy*bw+qx]>=0) {
            const g0 = gbuf[qy * bw + qx], s0 = g0 < 0 ? 0 : g0 & 255;
            for (let w = 0; w < thick; w++) {
              const yy = qy - s0 - w + offset;
              if (yy < 0 || yy >= bh) continue;
              const k = yy * bw + qx;
              if (coverReady && (fmask[k] & coverBits)) continue;
              const behind=hbuf[k] > s0 + ((mbuf[k] & 16) ? 0 : tol);
              if (behind && !traffic && !hit) continue;
              const opacity=behind && traffic ? alpha*.68 : alpha;
              if (hit) {
                const scale=artPx/dpr;
                hit.push(((ax0+qx+.5)-cam.x*S)*scale+vw/(2*dpr), ((ay0+yy+.5)-cam.y*S)*scale+vh/(2*dpr));
              }
              const o = k * 4;
              out[o] += (c[0] - out[o]) * opacity; out[o + 1] += (c[1] - out[o + 1]) * opacity; out[o + 2] += (c[2] - out[o + 2]) * opacity;
            }
          }
          n++;
          if (qx === x && qy === y) break;
          const e2 = 2 * err;
          if (e2 > -dy) { err -= dy; qx += sx; }
          if (e2 < dx) { err += dx; qy += sy; }
        }
      }
      px = x; py = y;
    }
  }
  /* How far a point is from a path, in map cells (one cell is about 220 m). */
  function pathDist(u, v, l) {
    let best = 1e9;
    for (let i = 0; i + 3 < l.length; i += 2) {
      const ax = l[i], ay = l[i + 1], dx = l[i + 2] - ax, dy = l[i + 3] - ay;
      const t = clamp(((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy || 1e-9), 0, 1);
      best = Math.min(best, Math.hypot(u - ax - t * dx, v - ay - t * dy));
    }
    return best;
  }
  /* A route's other paths (branches, other terminals) are drawn, dotted, only while a vehicle is using one:
     it is either on that stretch, away from the usual path, or its headsign names a destination only they serve. */
  const NEAR = 45 / 220, CLEAR = 12 / 220;
  function markAlts(list) {
    const use = (r, need) => {
      let any = false;
      for (const a of r.alts) if ((a.m & need) === need) { a.on = frameNo; any = true; }
      if (!any) for (const a of r.alts) if (a.m & need) a.on = frameNo;
    };
    for (const vh of list) {
      const r = routeLines[vh.route];
      if (!r || !r.alts.length || (routeState.only && vh.route !== routeState.only)) continue;
      const bound = r.heads[vh.dir + '|' + String(vh.headsign || '').toLowerCase().replace(/[^a-z0-9]/g, '')];
      if (bound) use(r, bound);
      const [u, v] = llToUV(vh.lat, vh.lon);
      let dMain = 1e9;
      for (const l of r.lines) dMain = Math.min(dMain, pathDist(u, v, l));
      if (dMain < CLEAR) continue;
      for (const a of r.alts) {
        const d = pathDist(u, v, a.line);
        if (d < NEAR && dMain > d + CLEAR) use(r, a.m);
      }
    }
  }
  const asphalt=[53,64,78];
  function drawTraffic(out) {
    if (!wx.live || !window.SFTraffic?.active) return;
    const lines=SFTraffic.lines;
    SFTraffic.drawRoads(cam.z/dpr,({uv,major})=>{
      const width = S===4 ? (major?3:2) : S===2 && major ? 2 : 1;
      strokeLine(out,uv,asphalt,width,0,width>>1,major ? .66 : .58,null,true);
    });
    function paint(line) {
      const {severity,uv,route}=line;
      const style = SFTraffic.styles[severity];
      const width = route ? (S===4 ? 3 : S===2 ? 2 : 1) : (S===4 ? 3 : 2);
      const offset = S===4 && (routeState.only || routeState.on) ? width : width>>1;
      const pixels = line.pixels ||= [];
      pixels.length=0;
      line.radius=.5*artPx/dpr;
      // Let the moving cars carry the brighter speed color.
      strokeLine(out,uv,style.color,width,style.dash,offset,route ? .55 : .93,pixels);
    }
    for (const line of lines) if (line.route) paint(line);
    return () => { for (const line of lines) if (!line.route) paint(line); };
  }
  function drawRoutes(out, list) {
    // Sparse South Bay service is hard to spot from the overview. Trace
    // just the lines with live vehicles until the user chooses a route.
    const overview = !routeState.on && !routeState.only;
    if (overview) list = list.filter(v => /^(SC|MV):/.test(v.route));
    if (!list.length) return;
    const alpha = overview ? .52 : .82;
    const active = new Set(list.map(q => q.route)), thick = S === 4 && routeState.only ? 2 : 1;
    markAlts(list);
    for (const [id, r] of Object.entries(routeLines)) {
      if (routeState.only ? id !== routeState.only : !active.has(id)) continue;
      for (const l of r.lines) strokeLine(out, l, r.rgb, thick, 0, 0, alpha);
      for (const a of r.alts) if (a.on === frameNo) strokeLine(out, a.line, r.rgb, thick, S === 4 ? 2 : 1, 0, alpha);
    }
  }
  // The moving car canvas sits above the map. Keep the original transit
  // sprites visible when a car passes under them.
  function clearTransitIcons(pen) {
    const px=artPx/dpr;
    for (const {x,y,v} of drawn) {
      const rail=v.kind==='lrv';
      const w=S===4 ? (rail?LRV4:BUS4)[0].length : S===2 ? (rail?4:3) : (rail?2:1);
      const h=S===4 ? BUS4.length : S===2 ? 3 : 1;
      const left=S===4 ? w>>1 : S===2 ? 1 : 0;
      pen.clearRect((x-cam.x)*cam.z/dpr+vw/(2*dpr)-left*px,
        (y-cam.y)*cam.z/dpr+vh/(2*dpr)-(h-1)*px,w*px,h*px);
    }
  }
  function drawVehicles(out, g, now) {
    drawn = [];
    const T = window.SFTRANSIT;
    if (!T || !wx.live) return;     // replays and demos are not now: no live vehicles on them
    const list = T.vehicles(now), dim = lerp(1, 0.78, g.night);
    const OXs = OX1 * S, TOPs = TOP1 * S, tol = hideTol(), ink = [38, 40, 58];
    drawRoutes(out, list);
    for (const vh of list) {
      if (routeState.only && vh.route !== routeState.only) continue;
      const [u, v] = llToUV(vh.lat, vh.lon);
      if (u < 0 || v < 0 || u >= NC || v >= NC) continue;
      const X = Math.round(OXs + (u - v) * 4 * S), gl = Math.round((u + v) * 2 * S);
      const bx = X - ax0, by = gl + TOPs - ay0;
      if (bx < -8 || by < 0 || bx >= bw + 8 || by >= bh + ext) continue;
      if (anyFog && coveredGround(bx,by,false)) continue;
      const gk = by * bw + clamp(bx, 0, bw - 1), s = gbuf[gk] < 0 ? 0 : gbuf[gk] & 255;
      const sy = by - s, pal = vh.route.startsWith('SC:') ? VCOL.vta : VCOL[vh.kind] || VCOL.other;
      if (sy < 0 || sy >= bh || (anyFog && (fmask[sy*bw+bx] & 1))) continue;
      const behind = (x, y) => {
        if (x < 0 || y < 0 || x >= bw || y >= bh) return false;
        const k = y * bw + x;
        return (anyFog && (fmask[k] & 1)) || hbuf[k] > s + (sy - y) + ((mbuf[k] & 16) ? 0 : tol);           // something tall stands in front of it
      };
      // mostly behind a building: leave it out rather than draw a sliver
      let hid = 0;
      for (let dy = 0; dy < 4; dy++) for (let dx = -3; dx <= 3; dx += 2) hid += behind(bx + dx * (S >> 1), sy - dy * (S >> 2)) ? 1 : 0;
      if (hid > 9) continue;
      drawn.push({ v: vh, x: X / S, y: (ay0 + sy) / S });
      const put = (x, y, c) => {
        if (x < 0 || y < 0 || x >= bw || y >= bh || behind(x, y)) return;
        const o = (y * bw + x) * 4; out[o] = c[0] * dim; out[o + 1] = c[1] * dim; out[o + 2] = c[2] * dim;
      };
      if (S === 1) {
        put(bx, sy, pal[2]);
        if (vh.kind === 'lrv') put(bx + 1, sy, pal[2]);
      } else if (S === 2) {
        const w = vh.kind === 'lrv' ? 4 : 3;
        for (let dx = 0; dx < w; dx++) { put(bx - 1 + dx, sy - 2, pal[0]); put(bx - 1 + dx, sy - 1, pal[1]); put(bx - 1 + dx, sy, ink); }
      } else {
        const rows = vh.kind === 'lrv' ? LRV4 : BUS4, w = rows[0].length;
        const west = vh.heading != null && vh.heading > 180 && vh.heading < 360;
        const colors = { o: ink, w: pal[0], b: pal[1], g: [70, 96, 130], y: [255, 230, 150], k: [20, 20, 28] };
        for (let r = 0; r < rows.length; r++) for (let c = 0; c < w; c++) {
          const ch = rows[r][west ? w - 1 - c : c];
          if (ch !== '.') put(bx - (w >> 1) + c, sy - rows.length + 1 + r, colors[ch]);
        }
      }
    }
  }

  // ---- frame -----------------------------------------------------------------------------------------------------------
  function frame(tSec, when, source) {
    if (!wx || !ctx || !L1) return null;
    frameNo++;
    advanceCloudArt(tSec);
    S = levelFor(cam.z);
    artPx = cam.z / S;                               // device pixels per art pixel
    const w = Math.ceil(vw / artPx) + 2, h = Math.ceil(vh / artPx) + 2;
    alloc(w, h, anyFog || anyRain ? (ALT + 6) * S : 2);
    const fx = cam.x * S - vw / (2 * artPx), fy = cam.y * S - vh / (2 * artPx);
    ax0 = Math.floor(fx); ay0 = Math.floor(fy);
    const sp = WX.sun(when, (M.N + M.S) / 2, (M.E + M.W) / 2), g = grade(sp.elev), out = img.data;
    const swell=window.SFSwell.at(wx.tSat || wx.time || when);
    if (source) {
      drawScan(source);
    } else {
      drawGround(out, g, tSec, swell);
      drawWaterMotion(out, tSec, wx.tSat || wx.time || when);
      drawFog(out, g);
      nightTraffic=g.darkPalette;
      coverReady=false;
      if (wx.live) prepareCover();
      drawRain(out, g, tSec);
      const drawClosures=drawTraffic(out);
      drawVehicles(out, g, Date.now());
      drawClosures?.();
      ctx.putImageData(img, 0, 0);
      drawClouds(g,tSec);
    }
    const st = canvas.style;
    st.width = (bw * artPx / dpr) + 'px'; st.height = (bh * artPx / dpr) + 'px';
    st.transform = `translate(${((ax0 - fx) * artPx / dpr).toFixed(2)}px,${((ay0 - fy) * artPx / dpr).toFixed(2)}px)`;
    if (frameNo % 30 === 0) evict();
    return { swell, sun: sp, sky: g.sky, level: S, overcast, fog: coverage, night: g.night };
  }

  /* What is under a point of the canvas box (CSS px): the ground position, and a vehicle if one is close. */
  function pick(cx, cy) {
    const [mx, my] = toMap(cx, cy);
    let best = null, bd = 12 * dpr / cam.z;
    for (const d of drawn) {
      // Test against the visible sprite, including the roof at street zoom.
      const halfWidth = S===4 ? (d.v.kind==='lrv' ? 6 : 4)/S : S===2 ? 1/S : 0;
      const height = S===1 ? 0 : 1;
      const dd = Math.hypot(Math.max(0,Math.abs(d.x-mx)-halfWidth), my-clamp(my,d.y-height,d.y));
      if (dd < bd) { bd = dd; best = d.v; }
    }
    // undo the terrain lift: step down until the ground under the pixel matches
    let u = 0, v = 0;
    for (let hh = 0; hh < 26; hh++) {
      const a = (mx - OX1) / 4, b = (my + hh - TOP1) / 2;
      u = (a + b) / 2; v = (b - a) / 2;
      if (u < 0 || v < 0 || u >= NC || v >= NC) continue;
      if (terrainAt(u, v) <= hh) break;
    }
    if (u < 0 || v < 0 || u >= NC || v >= NC) return { vehicle: best };
    const [lat, lon] = uvToLL(u, v);
    return { lat, lon, vehicle: best };
  }
  // Invert the same surface used by llToScreen, including hills and the flat scan views.
  function landingAt(cx,cy,source) {
    if (!L1) return null;
    const [mx,my] = toMap(cx,cy), a = (mx-OX1)/4;
    const plane = source === 'radar' ? 0 : ALT;
    let best = null, error = Infinity;
    for (let h = source ? plane : 64; h >= (source ? plane : 0); h--) {
      const b=(my+h-TOP1)/2, u=(a+b)/2, v=(b-a)/2;
      if (u<0 || v<0 || u>=NC || v>=NC) continue;
      const d = source ? 0 : Math.abs(h-terrainAt(u,v));
      if (d >= error) continue;
      const [lat,lon] = uvToLL(u,v), [x,y]=groundXY(u,v);
      const k=(Math.floor(y)*W1+Math.floor(x))*4;
      best={lat,lon,water:!!(L1.meta[k+1]&128)}; error=d;
      if (!d) break;
    }
    return error<=1.5 ? best : null;
  }
  function localConditions(lat,lon,elev) {
    if (!wx || wx.pending) return 'Waiting for observations';
    const kind=conditionAt(lat,lon,elev);
    const labels={rain:'Rain',fog:'Low cloud or fog',cloudy:'Cloudy',thin:'Thin cloud',sun:'Sunny',clear:'Clear night'};
    return labels[kind];
  }
  function conditionAt(lat, lon, elev) {
    if (!wx || wx.pending) return null;
    const [u, v] = llToUV(lat, lon);
    const f = sampleFog(wx, u, v), c = sampleGrid(wx.cloud, u, v), r = sampleGrid(wx.rain, u, v);
    if (r > 0.12) return 'rain';
    if (f > 0.45) return 'fog';
    if (c >= 0.5) return 'cloudy';
    if (c >= 0.12) return 'thin';
    return elev > -1 ? 'sun' : 'clear';
  }

  window.SFRENDER = { get ready(){return !!ctx && !!L1;}, init, attach, resize, setWeather, frame, pick, landingAt, localConditions, conditionAt, llToUV, llToScreen, roadXY, coveredRoad, maskTraffic, get nightTraffic(){return nightTraffic;}, cam, setView,
                      zoomAt, home, fitZoom, toMap, levelFor, setRoutes, routes: routeState, setTileBase: b => { tileBase = b; } };
})();
