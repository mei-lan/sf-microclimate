// Decode NOAA GOES ABI NetCDF in a worker. The numerical conversion and crop
// match archive/build.py so fresh and published observations share one renderer.
importScripts('vendor/h5wasm-0.10.3.js');
const SIZE = 270;
const offsets = new Map();
// NOAA acquisition filenames are immutable. Keep only this and the previous UTC
// hour of city crops, so reloading the map doesn't redownload whole satellite files.
const cachePrefix = 'sf-microclimate-crops-v1-';
const hourCaches = new Map();
let currentHour;
function hourTag(ms) {
  const d = new Date(ms), year = d.getUTCFullYear();
  const day = Math.floor((ms - Date.UTC(year, 0, 1)) / 86400000) + 1;
  return [year, String(day).padStart(3, '0'), String(d.getUTCHours()).padStart(2, '0')].join('-');
}
async function cropCache(key) {
  const now = Date.now(), hour = hourTag(now), previous = hourTag(now - 3600000);
  const acquisition = key.split('/').slice(1, 4).join('-');
  if (acquisition !== hour && acquisition !== previous) return null;
  if (currentHour !== hour) {
    currentHour = hour;
    hourCaches.clear();
    caches.keys().then(names => Promise.all(names.filter(name => name.startsWith(cachePrefix) &&
      name !== cachePrefix + hour && name !== cachePrefix + previous).map(name => caches.delete(name)))).catch(() => {});
  }
  if (!hourCaches.has(acquisition)) hourCaches.set(acquisition, caches.open(cachePrefix + acquisition));
  return hourCaches.get(acquisition);
}
async function cachedCrop(key, bounds, field, ArrayType, length, read) {
  const url = new URL(key, 'https://noaa-goes18.s3.amazonaws.com/');
  url.searchParams.set('crop', field + '/' + bounds.join(','));
  let cache;
  try {
    cache = await cropCache(key);
    const hit = await cache?.match(url.href);
    if (hit) {
      const bytes = await new Response(hit.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      if (bytes.byteLength === length * ArrayType.BYTES_PER_ELEMENT) return new ArrayType(bytes);
    }
  } catch (_) { /* Storage unavailable. Read the source file. */ }
  const values = await read();
  if (cache) {
    try {
      const packed = new Blob([values]).stream().pipeThrough(new CompressionStream('gzip'));
      cache.put(url.href, new Response(packed)).catch(() => {});
    } catch (_) { /* The live result is usable even when storage is full. */ }
  }
  return values;
}
function grid(file, bounds, field = 'CMI', size = SIZE) {
  const attr = (obj,key) => Number(obj.attrs[key].value);
  const proj = file.get('goes_imager_projection'), ax = file.get('x'), ay = file.get('y');
  const a=attr(proj,'semi_major_axis'), b=attr(proj,'semi_minor_axis');
  const h=a+attr(proj,'perspective_point_height'), origin=attr(proj,'longitude_of_projection_origin');
  const xs=attr(ax,'scale_factor'), xo=attr(ax,'add_offset'), ys=attr(ay,'scale_factor'), yo=attr(ay,'add_offset');
  const [ny,nx]=file.get(field).shape;
  const signature=[a,b,h,origin,xs,xo,ys,yo,nx,ny,size,...bounds].join('/');
  if (offsets.has(signature)) return offsets.get(signature);
  let x0=nx,y0=ny,x1=-1,y1=-1;
  const ix=new Int32Array(size*size), iy=new Int32Array(ix.length), rad=Math.PI/180;
  const [west,east,south,north]=bounds;
  for (let j=0; j<size; j++) {
    const lat=(north-(j+0.5)/size*(north-south))*rad;
    const phi=Math.atan((b/a)**2*Math.tan(lat));
    const r=b/Math.sqrt(1-(1-(b/a)**2)*Math.cos(phi)**2), z=r*Math.sin(phi);
    for (let i=0; i<size; i++) {
      const delta=(west+(i+0.5)/size*(east-west)-origin)*rad;
      const px=h-r*Math.cos(phi)*Math.cos(delta), py=-r*Math.cos(phi)*Math.sin(delta);
      const x=Math.round((Math.asin(-py/Math.hypot(px,py,z))-xo)/xs), y=Math.round((Math.atan2(z,px)-yo)/ys);
      if (x<0 || y<0 || x>=nx || y>=ny) throw Error('Scan outside the map');
      const k=j*size+i; ix[k]=x; iy[k]=y;
      x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
    }
  }
  const map=ix.map((x,k)=>(iy[k]-y0)*(x1-x0+1)+x-x0);
  const result={map,slice:[[y0,y1+1],[x0,x1+1]]};
  if (offsets.size>=12) offsets.delete(offsets.keys().next().value);
  offsets.set(signature,result);
  return result;
}
// Single-range GETs are CORS-enabled by NOAA. Use the catalog's byte count
// instead of HEAD (the bucket permits GET from browsers). h5wasm then reads
// only the HDF5 blocks that intersect the city in a large regional product.
async function rangeFile(FS,name,url,size) {
  // Every file needs its header. Fetch the first blocks concurrently before
  // h5wasm starts issuing synchronous reads for the individual city slices.
  const blockSize=131072;
  const header=await fetch(url,{
    headers:{Range:'bytes=0-'+Math.min(size-1,blockSize-1)},signal:AbortSignal.timeout(12000)
  });
  if (header.status!==206) throw Error('NOAA range HTTP '+header.status);
  const blocks=new Map([[0,new Uint8Array(await header.arrayBuffer())]]);
  FS.writeFile(name,new Uint8Array(0));
  const node=FS.lookupPath(name).node;
  node.usedBytes=size;
  node.stream_ops={...node.stream_ops,read(stream,out,offset,length,position) {
    const count=Math.min(length,Math.max(0,size-position));
    for(let n=0;n<count;) {
      const pos=position+n, index=Math.floor(pos/blockSize), base=index*blockSize;
      if(!blocks.has(index)) {
        const xhr=new XMLHttpRequest();xhr.open('GET',url,false);
        xhr.setRequestHeader('Range','bytes='+base+'-'+Math.min(size-1,base+blockSize-1));
        xhr.responseType='arraybuffer';xhr.send();
        if(xhr.status!==206) throw Error('NOAA range HTTP '+xhr.status);
        blocks.set(index,new Uint8Array(xhr.response));
      }
      const block=blocks.get(index), start=pos-base, len=Math.min(count-n,block.length-start);
      if(len<=0) throw Error('Truncated NOAA range');
      out.set(block.subarray(start,start+len),offset+n);n+=len;
    }
    return count;
  }};
}
async function readField(key, bytes, bounds, id, field) {
  const {FS}=await h5wasm.ready, name='/scan-'+id+'.nc';
  const url='https://noaa-goes18.s3.amazonaws.com/'+key;
  let file;
  try {
    if (key.split('/')[0].endsWith('C') && bytes) await rangeFile(FS,name,url,bytes);
    else {
      const r=await fetch(url,{signal:AbortSignal.timeout(18000)});
      if (!r.ok) throw Error('NOAA scan HTTP '+r.status);
      FS.writeFile(name,new Uint8Array(await r.arrayBuffer()));
    }
    file=new h5wasm.File(name,'r');
    const cloudProduct = field !== 'CMI';
    const {map,slice}=grid(file,bounds,field,cloudProduct ? 54 : SIZE);
    const data=file.get(field), raw=data.slice(slice), attrs=data.attrs;
    const scale=Number(attrs.scale_factor?.value ?? 1), offset=Number(attrs.add_offset?.value ?? 0);
    const fill=Number(attrs._FillValue.value);
    const quality=cloudProduct ? file.get('DQF').slice(slice) : null;
    const values=new Float32Array(map.length);
    for (let k=0; k<map.length; k++) {
      const i=map[k], v=raw[i];
      if (!cloudProduct && v===fill) throw Error('Incomplete map coverage');
      // ACTP bit 0 is overall quality; ACHA flag 0 is a good height retrieval.
      const bad=quality && (field==='Phase' ? quality[i]&1 : quality[i]!==0);
      values[k]=v===fill || bad ? NaN : v*scale+offset;
    }
    return values;
  } finally { try { file?.close(); } finally { if (FS.analyzePath(name).exists) FS.unlink(name); } }
}
onmessage=async ({data})=>{
  try {
    if (data.header) {
      const flag = await cachedCrop(data.header.key, data.bounds, 'coverage', Uint8Array, 1,
        async () => Uint8Array.of(await coversMap(data.header, data.bounds, data.id)));
      postMessage({id:data.id,covered:!!flag[0]});
      return;
    }
    const fields=data.cloudTop ? ['Phase','HT'] : ['CMI','CMI','CMI'];
    const size = data.cloudTop ? 54 : SIZE;
    const bands = await Promise.all(fields.map((field, i) =>
      cachedCrop(data.keys[i], data.bounds, field, Float32Array, size * size,
        () => readField(data.keys[i], data.sizes?.[i], data.bounds, data.id + '-' + i, field))));
    postMessage({id:data.id,bands},bands.map(band=>band.buffer));
  } catch (err) { postMessage({id:data.id,error:String(err.message||err)}); }
};

async function coversMap(file,bounds,id) {
  const r=await fetch('https://noaa-goes18.s3.amazonaws.com/'+file.key,{
    headers:{Range:'bytes=0-65535'},signal:AbortSignal.timeout(10000)
  });
  if (!r.ok) throw Error('NOAA header HTTP '+r.status);
  const {FS}=await h5wasm.ready, name='/header-'+id+'.nc';
  FS.writeFile(name,new Uint8Array(await r.arrayBuffer()));
  let h;
  try {
    FS.truncate(name,file.size);
    h=new h5wasm.File(name,'r');
    grid(h,bounds);
    return true;
  } catch (e) { if (e.message==='Scan outside the map') return false; throw e; }
  finally { h?.close(); FS.unlink(name); }
}
