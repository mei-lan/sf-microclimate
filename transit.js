/* transit.js — live transit vehicle positions for the SF map (no key, no backend).
 *
 * Source: Catenary Maps' open backend, which re-serves the Bay Area 511 regional
 * GTFS-realtime vehicle feed as JSON with CORS for any origin (file:// included):
 *   GET birch.catenarymaps.org/get_realtime_locations/san-francisco-bay-area/
 *       {bus|metro|rail|other}/{last_updated_ms}/{route_hash}
 * Sending back the last_updated/hash we already hold gets 204 (nothing new) or a
 * body without the route table, so polling every 10 s is cheap. The data itself
 * is a snapshot refreshed every ~15 s (Muni), ~45 s old on arrival, in which a
 * given vehicle's position really changes every 15-60 s.
 * It is an undocumented third-party service: failures just surface in status().
 *
 * Covers Muni buses, trolleybuses, Metro and F streetcars, plus whatever other
 * agencies have inside the map bounds (Golden Gate Transit, SamTrans, AC Transit,
 * PresidiGo, SF Bay Ferry, Caltrain). The feed carries no cable cars and no BART.
 *
 * Defines window.SFTRANSIT and nothing else.
 */
(function () {
  'use strict';

  const BASE = 'https://birch.catenarymaps.org/get_realtime_locations/san-francisco-bay-area/';
  const CATEGORIES = ['bus', 'metro', 'rail', 'other']; // other = ferries
  const SOURCE = 'Catenary Maps (511 SF Bay)';
  const POLL_MS = 10000;          // snapshots change every ~15 s; unchanged polls cost a 204
  const MAX_BACKOFF_MS = 120000;
  const FETCH_TIMEOUT_MS = 15000;
  const STALE_SEC = 180;          // drop vehicles not reported for 3 minutes
  const GONE_MS = 45000;          // ...or missing from the feed for this long
  const SNAP_M = 1500;            // a bigger step than this is a re-assignment, not travel
  const RESUME_MS = 90000;        // ...and so is any step after this long without reports
  const GLIDE_MIN_MS = 3000, GLIDE_MAX_MS = 40000;
  const MIN_MPS = 2, MAX_MPS = 35; // glide speed limits, m/s
  const MARGIN_DEG = 0.02;        // keep a little beyond the map so vehicles glide in
  const DEFAULT_BOUNDS = { W: -122.530, E: -122.350, S: 37.700, N: 37.842 };
  const AGENCY = { AC: 'AC Transit', GG: 'Golden Gate Transit', GF: 'Golden Gate Ferry',
    SC: 'VTA', MV: 'Mountain View', SM: 'SamTrans', SB: 'SF Bay Ferry', CT: 'Caltrain', PG: '' };
  const CABLE = { CA: 1, PH: 1, PM: 1 };

  const fleet = new Map();   // id -> { route, title, kind, heading, glide from/to/t0/dur, rx, ... }
  const routes = {};         // 'SF:N' -> { route_short_name, route_long_name, route_type }
  const feeds = {};          // category -> { lu, hash } we already hold
  let running = false, busy = false, timer = null, fails = 0;
  let lastError = null, updatedMs = 0;

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const bounds = () => Object.assign({}, DEFAULT_BOUNDS, window.SFMAP);
  const inside = (lat, lon, b, m) => lat >= b.S - m && lat <= b.N + m && lon >= b.W - m && lon <= b.E + m;

  // Small-area flat-earth helpers; x/y in metres.
  const dx = (a, b) => (b.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180);
  const dy = (a, b) => (b.lat - a.lat) * 110540;
  const metres = (a, b) => Math.hypot(dx(a, b), dy(a, b));
  const bearing = (a, b) => (Math.atan2(dx(a, b), dy(a, b)) * 180 / Math.PI + 360) % 360;

  // "O'SHAUGHNESSY" -> "O'Shaughnessy"; names that are already mixed case are left alone.
  const nice = s => (s !== s.toUpperCase() ? s
    : s.toLowerCase().replace(/(^|[\s\-/'&])([a-z])/g, (m, a, c) => a + c.toUpperCase()));

  // Muni trolleybuses are told apart by fleet number (New Flyer XT40 57xx-58xx,
  // XT60 72xx): motor coaches routinely substitute on trolley routes, so the route
  // is not a reliable signal.
  function kindOf(agency, tag, routeType, vehicleId) {
    if (routeType === 5 || (agency === 'SF' && CABLE[tag])) return 'cablecar';
    if (agency === 'CT' || routeType === 0 || routeType === 1) return agency === 'SF' && tag === 'F' ? 'streetcar' : 'lrv';
    if (routeType !== 3) return 'other'; // ferries, Caltrain
    const n = agency === 'SF' ? parseInt(vehicleId, 10) : 0;
    return (n >= 5701 && n <= 5899) || (n >= 7201 && n <= 7299) ? 'trolley' : 'bus';
  }

  // Muni: "N Judah". Other agencies: "Golden Gate Transit 101", "SF Bay Ferry Vallejo".
  function titleOf(agency, tag, info) {
    const long = nice(String((info && info.route_long_name) || ''));
    if (agency === 'SC') return 'VTA ' + tag;
    if (agency === 'SF') return long ? tag + ' ' + long : tag;
    const name = info && info.route_type !== 3 && long ? long : tag;
    return ((AGENCY[agency] === undefined ? agency : AGENCY[agency]) + ' ' + name).trim();
  }

  // Where a vehicle is drawn at `now`: a straight glide from where it was drawn when
  // its newest position arrived to that position, then it waits there. It never
  // extrapolates past a reported position, so it cannot run away.
  function drawn(v, now) {
    const k = v.dur ? clamp((now - v.t0) / v.dur, 0, 1) : 1;
    return { lat: v.fromLat + (v.lat - v.fromLat) * k, lon: v.fromLon + (v.lon - v.fromLon) * k };
  }

  function ingest(cat, text, now) {
    const data = JSON.parse(text);
    // The hash is a 64-bit integer; take it from the raw text so it survives intact.
    const hash = (/"hash_of_routes":\s*(\d+)/.exec(text) || [])[1] || '0';
    const lu = Number(data.last_updated_time_ms) || 0;
    Object.assign(routes, data.vehicle_route_cache); // null when our hash still matched
    feeds[cat] = { lu, hash };
    updatedMs = Math.max(updatedMs, lu);
    // Report age is measured on our clock unless it is clearly wrong, then on the feed's.
    const refSec = (Math.abs(now - lu) < 600000 ? now : lu) / 1000;
    const b = bounds(), seen = new Set(), positions = data.vehicle_positions || {};

    Object.keys(positions).forEach(key => {
      const e = positions[key], p = e.position, routeId = e.trip && e.trip.route_id;
      // No trip = parked, deadheading, or the trailing car of a two-car train.
      if (!routeId || !p || !inside(p.latitude, p.longitude, b, MARGIN_DEG)) return;
      const cut = routeId.indexOf(':'), agency = routeId.slice(0, cut), info = routes[routeId];
      const vehicleId = String((e.vehicle && e.vehicle.id) || key);
      const id = agency + ':' + vehicleId, to = { lat: p.latitude, lon: p.longitude };
      const tag = (info && info.route_short_name) || routeId.slice(cut + 1);
      seen.add(id);

      const prev = fleet.get(id);
      let v = prev;
      if (!prev || prev.lat !== to.lat || prev.lon !== to.lon) {
        // A new position. Glide to it from wherever the marker is drawn right now, at
        // the faster of the reported speed and the average speed since the last change
        // (the feed repeats a vehicle's position for 15-60 s between real updates).
        let from = to, dur = 0;
        if (prev && now - prev.rx < RESUME_MS) {
          const at = drawn(prev, now), dist = metres(at, to);
          if (dist < SNAP_M) {
            const mps = clamp(Math.max(p.speed || 0, dist / ((now - prev.moved) / 1000)), MIN_MPS, MAX_MPS);
            from = at;
            dur = clamp(dist / mps * 1000, GLIDE_MIN_MS, GLIDE_MAX_MS);
          }
        }
        v = { fromLat: from.lat, fromLon: from.lon, lat: to.lat, lon: to.lon, t0: now, dur, moved: now,
          heading: metres(from, to) > 10 ? bearing(from, to) : (prev ? prev.heading : null) };
        fleet.set(id, v);
      } // else: same reported spot, so any glide in progress carries on undisturbed
      if (typeof p.bearing === 'number') v.heading = ((p.bearing % 360) + 360) % 360;
      v.cat = cat; v.route = agency === 'SF' ? tag : routeId; v.title = titleOf(agency, tag, info);
      v.kind = kindOf(agency, tag, e.route_type ?? info?.route_type, vehicleId);
      v.headsign = e.trip.trip_headsign || ''; v.dir = e.trip.direction_id ? 1 : 0;
      // Assigned to a trip but not yet at its first stop: pulling out of the yard or running empty to the terminal.
      v.toStart = e.current_stop_sequence === 1 && e.current_status !== 1;   // 1 = stopped at that stop
      v.rx = now; v.ageAtRx = e.timestamp ? Math.max(0, refSec - e.timestamp) : 0;
    });
    // Vehicles that ended their trip or left the area simply stop being listed.
    fleet.forEach((v, id) => {
      if (now - v.rx > (v.cat === cat && !seen.has(id) ? GONE_MS : STALE_SEC * 1000)) fleet.delete(id);
    });
  }

  function fetchCategory(cat) {
    const have = feeds[cat] || { lu: 0, hash: '0' };
    const ctl = new AbortController();
    const kill = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    return fetch(BASE + cat + '/' + have.lu + '/' + have.hash, { credentials: 'omit', signal: ctl.signal })
      .then(r => {
        if (r.status === 204) return ''; // nothing newer than what we hold
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(text => { if (text) ingest(cat, text, Date.now()); })
      .finally(() => clearTimeout(kill));
  }

  function schedule(delay) {
    clearTimeout(timer);
    timer = running && !document.hidden ? setTimeout(poll, delay) : null;
  }

  function poll() {
    if (!running || document.hidden || busy) return;
    busy = true;
    Promise.all(CATEGORIES.map(cat => fetchCategory(cat).then(() => null, err => err)))
      .then(errors => {
        const err = errors.find(Boolean);
        lastError = err ? String(err.message || err) : null;
        fails = err ? fails + 1 : 0;
        busy = false;
        schedule(Math.min(POLL_MS * Math.pow(2, fails), MAX_BACKOFF_MS)); // back off on errors
      });
  }

  // Pause while the tab is hidden; refresh at once when it comes back.
  function onVisibility() { schedule(0); }

  function vehicles(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now(); // same timeline as Date.now()
    const b = bounds(), out = [];
    fleet.forEach((v, id) => {
      const ageSec = v.ageAtRx + (now - v.rx) / 1000;
      if (ageSec > STALE_SEC) return; // too old to show; ingest() clears it out
      const at = drawn(v, now);
      if (!inside(at.lat, at.lon, b, 0)) return;
      out.push({ id, route: v.route, title: v.title, kind: v.kind, headsign: v.headsign, dir: v.dir, toStart: v.toStart,
        lat: at.lat, lon: at.lon, heading: v.heading, ageSec: Math.max(0, ageSec) });
    });
    return out;
  }

  window.SFTRANSIT = {
    start() {
      if (running) return;
      running = true;
      document.addEventListener('visibilitychange', onVisibility);
      schedule(0);
    },
    stop() {
      running = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    },
    vehicles,
    status() {
      const count = vehicles(Date.now()).length;
      return { ok: lastError === null && updatedMs > 0, count,
        updated: updatedMs ? new Date(updatedMs) : null, source: SOURCE, error: lastError };
    },
  };
})();
