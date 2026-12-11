// TomTom relative-flow vector tiles. Set this to a domain-restricted browser key
// for shared access, or enter a key for this visit using the Traffic control.
const SF_TRAFFIC_PUBLIC_KEY = '';
window.SFTraffic = (() => {
  const styles = [
    {name: 'Free flow'},
    {name: 'Slower', color: [247, 177, 48], dash: 2},
    {name: 'Heavy', color: [226, 94, 28], dash: 0},
    {name: 'Crawling', color: [155, 39, 61], dash: 0},
    {name: 'Closed', color: [96, 45, 108], dash: 2}
  ];
  function level(speed, closed) {
    if (closed === true) return 4;
    if (!Number.isFinite(speed) || speed < 0 || speed > 1) return null;
    return speed >= 0.75 ? 0 : speed >= 0.35 ? 1 : speed >= 0.15 ? 2 : 3;
  }
  function decode(bytes, x, y, z) {
    const tile = new SFVectorTile.VectorTile(new SFVectorTile.Pbf(new Uint8Array(bytes)));
    const layer = tile.layers['Traffic flow'], lines = [];
    for (let i = 0; i < (layer?.length || 0); i++) {
      const feature = layer.feature(i), p = feature.properties;
      const severity = level(p.traffic_level, p.road_closure);
      if (!severity || feature.type !== 2) continue;
      const geometry = feature.toGeoJSON(x, y, z).geometry;
      const paths = geometry.type === 'MultiLineString' ? geometry.coordinates : [geometry.coordinates];
      for (const path of paths) {
        lines.push({severity, uv: new Float32Array(path.flatMap(([lon, lat]) => window.SFRENDER.llToUV(lat, lon)))});
      }
    }
    return lines;
  }
  function tiles(bounds, z) {
    const n = 2 ** z;
    const col = lon => Math.floor((lon + 180) / 360 * n);
    const row = lat => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n);
    const ids = [];
    if (bounds.west > bounds.east || bounds.north < bounds.south) return ids;
    for (let x = col(bounds.west); x <= col(bounds.east); x++)
      for (let y = row(bounds.north); y <= row(bounds.south); y++) ids.push([z,x,y]);
    return ids;
  }
  let key = SF_TRAFFIC_PUBLIC_KEY, active = '', generation = 0, controller, next = 0;
  let lines = [], status = '', keyRejected = false;
  const cache = new Map(), refreshMs = 120000;
  function stop() {
    generation++; controller?.abort(); controller = null;
    active = ''; lines = []; status = ''; next = 0;
  }
  async function update(bounds, zoom) {
    if (!key || keyRejected) return;
    const ids = tiles(bounds, zoom), id = ids.map(t => t.join('/')).join(';'), now = Date.now();
    if (id === active && now < next) return;
    stop();
    const version = generation;
    active = id; next = now + refreshMs;
    controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    for (const [k, entry] of cache) if (entry.until <= now) cache.delete(k);
    status = 'Loading traffic…';
    const results = await Promise.allSettled(ids.map(async ([z,x,y]) => {
      const tileId = [z,x,y].join('/');
      if (cache.has(tileId)) return cache.get(tileId).lines;
      const url = new URL('https://api.tomtom.com/traffic/map/4/tile/flow/relative/' + tileId + '.pbf');
      url.search = new URLSearchParams({key, margin: '0', tags: '[traffic_level,road_closure]'});
      const response = await fetch(url, {signal});
      if (!response.ok) throw Error(String(response.status));
      const data = decode(await response.arrayBuffer(), x, y, z);
      if (version === generation) cache.set(tileId, {lines:data, until:now + refreshMs});
      return data;
    }));
    if (version !== generation) return;
    const errors = results.filter(r => r.status === 'rejected');
    lines = results.filter(r => r.status === 'fulfilled').flatMap(r => r.value).sort((a,b) => a.severity-b.severity);
    const denied = errors.some(r => ['401','403'].includes(r.reason?.message));
    status = denied ? 'Traffic key rejected. Check its domain and Traffic API access.' :
      errors.length === ids.length && errors.length ? 'Traffic unavailable · retrying' :
      errors.length ? 'Partial traffic coverage' : !ids.length ? 'Outside traffic area' : 'Traffic © TomTom';
    if (denied) { keyRejected = true; next = Infinity; }
  }
  return {styles, level, decode, update, stop, get lines(){return lines;}, get status(){return status;},
    get hasKey(){return !!key;}, get keyRejected(){return keyRejected;}, setKey(value){stop(); cache.clear(); keyRejected = false; key = value.trim();}};
})();
