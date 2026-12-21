// Permitted closures belong on the city artwork. Waze supplies live congestion
// in its own interactive view, loaded only while Traffic is on.
window.SFTraffic = (() => {
  const $ = id => document.getElementById(id);
  const styles = {
    'all-lanes-closed': {color:[185,37,79], dash:0},
    'some-lanes-closed': {color:[253,153,21], dash:3},
  };
  const dock = $('trafficDock'), frame = $('trafficFlow'), status = $('trafficStatus');
  let lines = [], active = false, request, timer;

  function closures(records, now) {
    const paths = [];
    for (const row of records) {
      // DataSF's UTC fields are floating timestamps, without a trailing Z.
      const start = Date.parse(row.start_utc + 'Z'), end = Date.parse(row.end_utc + 'Z');
      const severity = row.veh_imp, points = row.shape?.coordinates;
      if (row.status !== 'Permitted' || !(start <= now && now < end) ||
          !Object.hasOwn(styles, severity) || row.shape?.type !== 'LineString' ||
          !Array.isArray(points) || points.length < 2 || !points.every(p =>
            Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) continue;
      const uv = new Float32Array(points.flatMap(([lon,lat]) => window.SFRENDER.llToUV(lat,lon)));
      paths.push({severity,uv});
    }
    return paths.sort((a,b) => styles[b.severity].dash - styles[a.severity].dash);
  }

  async function refresh() {
    if (!active || document.hidden || request) return;
    const controller = request = new AbortController();
    const now = new Date().toISOString().slice(0,19);
    const query = new URLSearchParams({
      $where: "status='Permitted' AND start_utc <= '" + now + "' AND end_utc > '" + now + "'",
      $select: 'status,start_utc,end_utc,veh_imp,shape', $limit:'5000'
    });
    try {
      const r = await fetch('https://data.sf.gov/resource/8x25-yybr.json?' + query, {
        signal:AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
      });
      if (!r.ok) throw Error('DataSF HTTP ' + r.status);
      const data = await r.json();
      if (controller !== request) return;
      lines = closures(data, Date.now());
      status.textContent = lines.length ? 'SFMTA permits' : 'No current SFMTA closures listed';
    } catch (_) {
      if (controller !== request) return;
      lines = [];
      status.textContent = 'Closures unavailable · retrying';
    } finally {
      if (controller === request) request = null;
    }
  }

  function center() {
    const map = window.SFRENDER, stage = $('stage');
    const zoom = Math.max(11, Math.min(17, 11 + Math.round(Math.log2(map.cam.z / map.fitZoom()))));
    const point = zoom === 11 ? null : map.landingAt(stage.clientWidth/2, stage.clientHeight/2, '');
    const lat = (point?.lat ?? 37.77).toFixed(4), lon = (point?.lon ?? -122.44).toFixed(4);
    const params = new URLSearchParams({lat,lon,zoom});
    frame.src = 'https://embed.waze.com/iframe?' + params;
    $('trafficLink').href = 'https://www.waze.com/live-map?ll=' + lat + '%2C' + lon + '&zoom=' + zoom;
  }
  $('trafficCenter').onclick = () => { dock.open = true; center(); };
  function start() {
    active = true;
    center();
    dock.hidden = false;
    dock.open = true;
    status.textContent = 'Loading closures…';
    refresh();
    timer = setInterval(refresh, 5*60000);
  }
  function stop() {
    active = false;
    clearInterval(timer);
    request?.abort();
    request = null;
    lines = [];
    dock.hidden = true;
    frame.removeAttribute('src');
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  return {start,stop,styles,closures,get lines(){return lines;}};
})();
