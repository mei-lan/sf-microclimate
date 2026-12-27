"""Build the rolling SF observation archive. Keep only a compact crop of each source."""
import base64
import csv
import gzip
import io
import json
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor
from itertools import repeat
from datetime import datetime, timedelta, timezone
from pathlib import Path

import h5py
import numpy as np
from PIL import Image
from grib_mrms import unpack, values

GOES = 'https://noaa-goes18.s3.amazonaws.com/'
MRMS = 'https://noaa-mrms-pds.s3.amazonaws.com/'
W, E, S, N = -122.62, -121.98, 37.37261111111111, 37.8775
GRID = 128
UTC = timezone.utc
STEP = timedelta(minutes=5)
def iso(t):
    return t.isoformat(timespec='seconds').replace('+00:00', 'Z')

def request(url, headers=None):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'SF-microclimate/1.0', **(headers or {})})
            with urllib.request.urlopen(req, timeout=45) as response:
                if headers and 'Range' in headers and response.status != 206:
                    raise ValueError('Range request was not honored')
                return response.read()
        except OSError:
            if attempt == 2:
                raise
            time.sleep(1 + attempt)

def objects(bucket, prefix):
    query = {'list-type': '2', 'prefix': prefix}
    while True:
        root = ET.fromstring(request(bucket + '?' + urllib.parse.urlencode(query)))
        for item in root.findall('{*}Contents'):
            yield item.findtext('{*}Key'), int(item.findtext('{*}Size'))
        token = root.findtext('{*}NextContinuationToken')
        if not token:
            return
        query['continuation-token'] = token

class RemoteFile(io.RawIOBase):
    """h5py reads only the headers and chunks intersecting SF from each ABI file."""
    def __init__(self, url, size):
        self.url, self.size, self.pos = url, size, 0
        self.blocks = {}

    def seek(self, offset, whence=0):
        self.pos = (0, self.pos, self.size)[whence] + offset
        return self.pos

    def tell(self):
        return self.pos

    def read(self, size=-1):
        end = self.size if size < 0 else min(self.pos + size, self.size)
        data = bytearray()
        blocksize = 131072
        while self.pos < end:
            block, offset = divmod(self.pos, blocksize)
            if block not in self.blocks:
                lo = block * blocksize
                hi = min(self.size, lo + blocksize) - 1
                self.blocks[block] = request(self.url, {'Range': f'bytes={lo}-{hi}'})
            take = min(end - self.pos, blocksize - offset)
            data.extend(self.blocks[block][offset:offset + take])
            self.pos += take
        return bytes(data)

    def readinto(self, buf):
        data = self.read(len(buf))
        buf[:len(data)] = data
        return len(data)

class OutsideMap(ValueError):
    """This scan does not cover the entire map."""


def satellite_band(key, size, channel, field="CMI"):
    # Native GOES fixed-grid coordinates at the centers of the SF display pixels.
    fobj = RemoteFile(GOES + key, size)
    with h5py.File(fobj, 'r') as f:
        p = f['goes_imager_projection'].attrs
        a, b, height, origin = (p[k].item() for k in ('semi_major_axis','semi_minor_axis',
                                     'perspective_point_height','longitude_of_projection_origin'))
        width = GRID * 5 if field == "CMI" else GRID
        frac = (np.arange(width) + 0.5) / width
        lat = np.radians(N - frac[:, None] * (N - S))
        delta = np.radians(W + frac[None, :] * (E - W) - origin)
        phi = np.arctan((b/a)**2 * np.tan(lat))
        radius = b / np.sqrt(1 - (1 - (b/a)**2) * np.cos(phi)**2)
        sx = height + a - radius * np.cos(phi) * np.cos(delta)
        sy = -radius * np.cos(phi) * np.sin(delta)
        sz = radius * np.sin(phi)
        angles = (np.arcsin(-sy / np.sqrt(sx*sx + sy*sy + sz*sz)), np.arctan(sz/sx))
        x, y = (np.rint((v - f[k].attrs['add_offset'].item()) /
                        f[k].attrs['scale_factor'].item()).astype(int) for k,v in zip('xy', angles))
        d = f[field]
        if x.min() < 0 or y.min() < 0 or x.max() >= d.shape[1] or y.max() >= d.shape[0]:
            raise OutsideMap(key)
        def crop(dataset):
            return dataset[y.min():y.max()+1,x.min():x.max()+1][y-y.min(),x-x.min()]

        cropped = crop(d)
        missing = cropped == d.attrs['_FillValue'].item()
        if field == 'CMI' and np.any(missing):
            raise ValueError('Missing CMI samples')
        if field != 'CMI':
            quality = crop(f['DQF'])
            missing |= (quality & 1 != 0) if field == 'Phase' else (quality != 0)
        scale = d.attrs['scale_factor'].item() if 'scale_factor' in d.attrs else 1
        offset = d.attrs['add_offset'].item() if 'add_offset' in d.attrs else 0
        return np.where(missing, np.nan, cropped * scale + offset).astype('<f4')


def cloud_properties(c13):
    # The prefix includes satellite, sector and the full scan start (tenths).
    # Never take a product from another minute when one is late.
    fields = []
    keys = []
    try:
        for product, field in [('ACTP','Phase'), ('ACHA','HT')]:
            prefix = c13.split('_e',1)[0].replace('CMIP',product).replace('M6C13_', 'M6_') + '_e'
            files = list(objects(GOES, prefix))
            if not files:
                return {}
            key, size = files[-1]
            fields.append(satellite_band(key,size,None,field))
            keys.append(key)
    except (OSError, ValueError, KeyError) as exc:
        print('Cloud properties unavailable:', c13, str(exc), flush=True)
        return {}
    packed = np.empty(fields[0].shape, dtype=[('phase','u1'),('height','<f4')])
    packed['phase'] = np.nan_to_num(fields[0],nan=255)
    packed['height'] = fields[1]
    return dict(cloudKeys=keys, cloudTop=base64.b64encode(gzip.compress(packed.tobytes(),mtime=0)).decode())


def encode_bands(channels):
    visible, shortwave, longwave = channels
    # Retain the display PNG for existing clients. Classification needs the
    # original precision: adjacent nighttime thresholds are only 1 K apart.
    ir = [np.where(t >= 242, (330-t)*2, 418-t) for t in (shortwave,longwave)]
    rgb = np.stack([np.sqrt(np.clip(visible,0,1))*255, *ir],axis=-1)
    buf = io.BytesIO()
    Image.fromarray(np.rint(np.clip(rgb,0,255)).astype('uint8')).save(buf,format='PNG')
    raw = np.stack([shortwave,longwave]).astype('<f4',copy=False).tobytes()
    return dict(grid=GRID, bands=base64.b64encode(buf.getvalue()).decode(),
                thermal=base64.b64encode(gzip.compress(raw,compresslevel=6,mtime=0)).decode())


def radar_crop(key):
    # This MRMS product is a 0.01-degree grid. Keep a one-cell margin for the
    # same center-based interpolation used by the live WMS decoder.
    g = unpack(gzip.decompress(request(MRMS + key)))
    assert g['ni'] == 7000 and g['nj'] == 3500 and abs(g['di']-.01)<1e-6
    image, decode = values(g)
    w, n, nx, ny = -12263, 3789, 66, 53
    i = round((w/100+.005 - (g['lo1']-360 if g['lo1']>180 else g['lo1']))/g['di'])
    j = round((g['la1'] - (n/100-.005))/g['dj'])
    z = decode(np.asarray(image.crop((i,j,i+nx,j+ny))).astype(float))
    coded = np.where(z < -32, 0, np.rint(2*np.clip(z,-32,90)) + 65).astype('uint8')
    return base64.b64encode(coded.tobytes()).decode()

def station_observations(start,end):
    query = [('station','SFO'),('station','OAK'),('data','tmpc'),('tz','Etc/UTC'),
             ('format','onlycomma'),('report_type','3'),('report_type','4')]
    for i,t in enumerate([start-timedelta(hours=3),end+timedelta(minutes=1)],1):
        query.extend((k+str(i),getattr(t,k)) for k in ['year','month','day','hour','minute'])
    url = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?' + urllib.parse.urlencode(query)
    rows = csv.DictReader(io.StringIO(request(url).decode()))
    return sorted((row['station'],datetime.fromisoformat(row['valid']).replace(tzinfo=UTC),float(row['tmpc']))
                  for row in rows if row['tmpc'] not in ('','M','null'))

def frame(t, stations, radar):
    # ABI CONUS starts at :01, :06, ... UTC. Match bands by actual scan start.
    before = t-timedelta(minutes=5)
    prefix = before.strftime('ABI-L2-CMIPC/%Y/%j/%H/OR_ABI-L2-CMIPC-M6C')
    scan = before.strftime('%Y%j%H') + f'{before.minute+1:02}'
    bands,urls = [],[]
    for ch in (2,7,13):
        files = list(objects(GOES, prefix+f'{ch:02}_G18_s'+scan))
        if not files:
            raise ValueError(f'no GOES channel {ch} for {scan}')
        key,size = files[-1]
        urls.append(key)
        bands.append(satellite_band(key,size,ch))
    if len({key.rsplit('_s',1)[1].split('_',1)[0] for key in urls}) != 1:
        raise ValueError('Mismatched NOAA band acquisition times')
    ts = datetime.strptime(urls[-1].split('_s')[-1][:13],'%Y%j%H%M%S').replace(tzinfo=UTC)
    tr = max(r for r in radar if t-timedelta(minutes=6) <= r <= t)
    station = None
    for name in ['SFO','OAK']:
        reports = [r for r in stations if r[0]==name and t-timedelta(hours=2)<=r[1]<=t]
        if reports:
            st,dt,temp=reports[-1]
            station={'id':'K'+st,'time':iso(dt),'c':temp}
            break
    return dict(slot=iso(t),sat=iso(ts),radar=iso(tr),station=station,goes=urls,mrms=radar[tr],
                **encode_bands(bands),**cloud_properties(urls[-1]),echo=radar_crop(radar[tr]))
def attempt(t, stations, radar):
    try:
        return frame(t, stations, radar)
    except Exception as exc:
        print(iso(t),str(exc),flush=True)
        return None


def build(path):
    now = datetime.now(UTC) - timedelta(minutes=2)
    stop = now.replace(minute=now.minute // 5 * 5, second=0, microsecond=0)
    slots = [stop - i*STEP for i in range(288,-1,-1)]
    old = json.loads(path.read_text())['frames'] if path.exists() else []
    frames = {r['slot']:r for r in old if r.get('grid') == GRID and iso(slots[0]) <= r['slot'] <= iso(stop)}
    missing = [t for t in slots if iso(t) not in frames]
    if not missing:
        return
    try:
        stations = station_observations(missing[0],stop)
    except OSError as exc:
        print('Station observations unavailable:', exc, flush=True)
        stations = []
    # Metars can be missing. The browser then uses the same warmest-pixel rule as live.
    radar = {}
    for day in {t.date() for t in missing} | {(t-timedelta(minutes=6)).date() for t in missing}:
        for key,_ in objects(MRMS, 'CONUS/MergedBaseReflectivityQC_00.50/'+day.strftime('%Y%m%d')+'/'):
            date = datetime.strptime(key.split('_')[-1].split('.')[0], '%Y%m%d-%H%M%S').replace(tzinfo=UTC)
            radar[date] = key
    with ProcessPoolExecutor(max_workers=6) as pool:
        for item in pool.map(attempt, missing, repeat(stations), repeat(radar)):
            if item:
                frames[item['slot']]=item
                print(item['slot'],'OK',flush=True)
    if not frames or not any(iso(t) in frames for t in missing):
        raise ValueError('No usable new observations')
    path.write_text(json.dumps({'version':2,'stepMinutes':5,'frames':[frames[k] for k in sorted(frames)]},separators=(',',':')))
    print(len(frames),'frames;',path.stat().st_size,'bytes',flush=True)

if __name__ == '__main__':
    build(Path(sys.argv[1]))
