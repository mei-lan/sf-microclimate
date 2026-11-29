// Decode NOAA GOES ABI NetCDF in a worker. The numerical conversion and crop
// match archive/build.py so fresh and published observations share one renderer.
importScripts('vendor/h5wasm-0.10.3.js');
const SIZE = 270;
const offsets = new Map();
function grid(file, bounds) {
  const attr = (obj,key) => Number(obj.attrs[key].value);
  const proj = file.get('goes_imager_projection'), ax = file.get('x'), ay = file.get('y');
  const a=attr(proj,'semi_major_axis'), b=attr(proj,'semi_minor_axis');
  const h=a+attr(proj,'perspective_point_height'), origin=attr(proj,'longitude_of_projection_origin');
  const xs=attr(ax,'scale_factor'), xo=attr(ax,'add_offset'), ys=attr(ay,'scale_factor'), yo=attr(ay,'add_offset');
  const [ny,nx]=file.get('CMI').shape;
  const signature=[a,b,h,origin,xs,xo,ys,yo,nx,ny,...bounds].join('/');
  if (offsets.has(signature)) return offsets.get(signature);
  let x0=nx,y0=ny,x1=-1,y1=-1;
  const ix=new Int32Array(SIZE*SIZE), iy=new Int32Array(ix.length), rad=Math.PI/180;
  const [west,east,south,north]=bounds;
  for (let j=0; j<SIZE; j++) {
    const lat=(north-(j+0.5)/SIZE*(north-south))*rad;
    const phi=Math.atan((b/a)**2*Math.tan(lat));
    const r=b/Math.sqrt(1-(1-(b/a)**2)*Math.cos(phi)**2), z=r*Math.sin(phi);
    for (let i=0; i<SIZE; i++) {
      const delta=(west+(i+0.5)/SIZE*(east-west)-origin)*rad;
      const px=h-r*Math.cos(phi)*Math.cos(delta), py=-r*Math.cos(phi)*Math.sin(delta);
      const x=Math.round((Math.asin(-py/Math.hypot(px,py,z))-xo)/xs), y=Math.round((Math.atan2(z,px)-yo)/ys);
      if (x<0 || y<0 || x>=nx || y>=ny) throw Error('Scan outside the map');
      const k=j*SIZE+i; ix[k]=x; iy[k]=y;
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
function rangeFile(FS,name,url,size) {
  FS.writeFile(name,new Uint8Array(0));
  const node=FS.lookupPath(name).node;
  node.usedBytes=size;
  const blocks=new Map(), blockSize=131072;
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
async function crop(keys,bounds,id,sizes) {
  const {FS}=await h5wasm.ready;
  const pixels=new Uint8ClampedArray(SIZE*SIZE*4);
  for (const channel of [2,0,1]) {
    const key=keys[channel], url='https://noaa-goes18.s3.amazonaws.com/'+key;
    const name='/scan-'+id+'.nc';
    let file;
    try {
      if (key.includes('CMIPC/') && sizes?.[channel]) rangeFile(FS,name,url,sizes[channel]);
      else {
        const r=await fetch(url,{signal:AbortSignal.timeout(18000)});
        if (!r.ok) throw Error('NOAA scan HTTP '+r.status);
        FS.writeFile(name,new Uint8Array(await r.arrayBuffer()));
      }
      file=new h5wasm.File(name,'r');
      const {map,slice}=grid(file,bounds), cmi=file.get('CMI'), raw=cmi.slice(slice), attrs=cmi.attrs;
      const scale=Number(attrs.scale_factor.value), offset=Number(attrs.add_offset.value), fill=Number(attrs._FillValue.value);
      for (let k=0;k<map.length;k++) {
        const v=raw[map[k]];
        if (v===fill) throw Error('Incomplete map coverage');
        const t=v*scale+offset;
        pixels[4*k+channel]=channel===0 ? Math.sqrt(Math.max(0,t))*255 : t>=242 ? (330-t)*2 : 418-t;
        pixels[4*k+3]=255;
      }
    } finally { try { file?.close(); } finally { if (FS.analyzePath(name).exists) FS.unlink(name); } }
  }
  return pixels;
}
onmessage=async ({data})=>{
  try {
    if (data.header) {
      postMessage({id:data.id,covered:await coversMap(data.header,data.bounds,data.id)});
      return;
    }
    const pixels=await crop(data.keys,data.bounds,data.id,data.sizes);
    postMessage({id:data.id,pixels},[pixels.buffer]);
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
