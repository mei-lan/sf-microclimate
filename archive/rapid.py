"""Archive full-coverage GOES-West mesoscale scans, in independently readable UTC hours."""
import base64
import bisect
import hashlib
import io
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from PIL import Image
from build import GOES, MRMS, UTC, OutsideMap, iso, objects, radar_crop, satellite_band, station_observations

MIN = timedelta(minutes=1)
HOUR = timedelta(hours=1)
BANDS = (2, 7, 13)


def catalog(prefix):
    return list(objects(GOES, prefix))


def scan_time(key):
    return datetime.strptime(key.rsplit('_s', 1)[1][:13], '%Y%j%H%M%S').replace(tzinfo=UTC)


def scan_minute(job):
    minute, candidates = job
    error = False
    for sector, files in candidates:
        try:
            key, size = files[13]
            infrared = satellite_band(key, size, 13)
            if not all(b in files for b in BANDS):
                error = True
                continue
            keys = [files[b][0] for b in BANDS]
            stamp = scan_time(key)
            if any(abs(scan_time(k) - stamp) > timedelta(seconds=5) for k in keys):
                error = True
                continue
            channels = [satellite_band(*files[b], b) for b in (2, 7)] + [infrared]
            buf = io.BytesIO()
            Image.fromarray(np.stack(channels, axis=-1)).save(buf, format='PNG')
            return minute, True, dict(slot=iso(stamp), sat=iso(stamp), sector=f'mesoscale-{sector}',
                                      goes=keys, bands=base64.b64encode(buf.getvalue()).decode())
        except OutsideMap:
            continue
        except (ValueError, OSError, KeyError) as exc:
            print(minute, sector, str(exc)[:150], flush=True)
            error = True
    return minute, not error and len(candidates) == 2, None


def save_json(path, value):
    data = json.dumps(value, separators=(',', ':')).encode()
    tmp = path.with_suffix('.tmp')
    tmp.write_bytes(data)
    tmp.replace(path)
    return hashlib.sha256(data).hexdigest()[:12]


def archive(root, regional):
    root.mkdir(exist_ok=True, parents=True)
    stop = (datetime.now(UTC) - 2*MIN).replace(second=0, microsecond=0)
    start = stop - 24*HOUR
    hours = [start.replace(minute=0) + i*HOUR for i in range(25)]
    legacy = json.loads(regional.read_text())['frames'] if regional.exists() else []
    echoes = {r['mrms']: r['echo'] for r in legacy}
    radar = {}
    for day in {start.date(), (start-6*MIN).date(), stop.date()}:
        for key, _ in objects(MRMS, 'CONUS/MergedBaseReflectivityQC_00.50/' + day.strftime('%Y%m%d') + '/'):
            t = datetime.strptime(key.rsplit('_',1)[1].split('.')[0], '%Y%m%d-%H%M%S').replace(tzinfo=UTC)
            radar[t] = key
    radar_times = sorted(radar)
    try:
        stations = station_observations(start, stop)
    except OSError:
        stations = []
    manifest = []
    with ThreadPoolExecutor(max_workers=6) as listing, ProcessPoolExecutor(max_workers=int(os.environ.get('SF_ARCHIVE_WORKERS','6'))) as pool:
        for hour in hours:
            name = hour.strftime('%Y%m%dT%H')
            path = root / (name + '.json')
            original = path.read_bytes() if path.exists() else b''
            data = json.loads(original) if original else {}
            frames = data.get('frames', {})
            checked = set(data.get('checked', []))
            pending = {m for m in range(60) if start <= hour + m*MIN <= stop and m not in checked}
            if pending:
                kinds = [(sector,b) for sector in (1,2) for b in BANDS]
                prefixes = [hour.strftime(f'ABI-L2-CMIPM/%Y/%j/%H/OR_ABI-L2-CMIPM{s}-M6C{b:02}_G18_s%Y%j%H') for s,b in kinds]
                candidates = {}
                for (sector,band), group in zip(kinds,listing.map(catalog,prefixes)):
                    for key,size in group:
                        m = scan_time(key).minute
                        if m in pending:
                            candidates.setdefault(m,{}).setdefault(sector,{})[band] = (key,size)
                jobs = [(m,[(s,files) for s,files in sorted(by_sector.items()) if 13 in files]) for m,by_sector in sorted(candidates.items())]
                for m, complete, frame in pool.map(scan_minute,jobs):
                    if frame:
                        frames[str(m)] = frame
                    if complete:
                        checked.add(m)
            # Match each satellite scan to the latest radar at or before its actual timestamp.
            hour_echo = data.get('echoes', {})
            for frame in frames.values():
                t = datetime.fromisoformat(frame['sat'])
                pos = bisect.bisect_right(radar_times,t)
                tr = radar_times[pos-1] if pos else None
                if tr and t-tr <= 6*MIN:
                    frame.update(radar=iso(tr), mrms=radar[tr])
                if not frame.get('station'):
                    for station in ['SFO','OAK']:
                        reports = [r for r in stations if r[0]==station and t-2*HOUR <= r[1] <= t]
                        if reports:
                            _,dt,temp = reports[-1]
                            frame['station'] = dict(id='K'+station,time=iso(dt),c=temp)
                            break
            keys = sorted({f['mrms'] for f in frames.values() if f.get('mrms')})
            needed = [k for k in keys if k not in hour_echo and k not in echoes]
            for key, crop in zip(needed,pool.map(radar_crop,needed)):
                echoes[key] = crop
            for key in keys:
                if key not in hour_echo:
                    hour_echo[key] = echoes[key]
            payload = dict(checked=sorted(checked),frames=frames,echoes=hour_echo)
            encoded = json.dumps(payload, separators=(',', ':')).encode()
            digest = hashlib.sha256(encoded).hexdigest()[:12]
            if encoded != original:
                path.write_bytes(encoded)
            slots = sorted(f['slot'] for f in frames.values() if start <= datetime.fromisoformat(f['slot']) < stop+MIN)
            if slots:
                manifest.append(dict(hour=name,version=digest,slots=slots))
            print(name, len(slots),'rapid scans;',len(checked),'minutes checked',flush=True)
    save_json(root/'index.json',dict(version=1,hours=manifest))
    retained = {h.strftime('%Y%m%dT%H.json') for h in hours}
    for path in root.glob('????????T??.json'):
        if path.name not in retained:
            path.unlink()


if __name__ == '__main__':
    archive(Path(sys.argv[1]),Path(sys.argv[2]))
