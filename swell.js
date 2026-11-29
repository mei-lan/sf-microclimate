// Directional spectra from the Scripps/CDIP San Francisco Bar Waverider (NDBC 46237).
(function () {
  'use strict';
  const base='https://thredds.cdip.ucsd.edu/thredds/dodsC/cdip/realtime/142p1_rt.nc';
  const hour=3600000;
  let samples=[], pending=false, nextFetch=0;

  async function read(query) {
    const res=await fetch(base+'.ascii?'+query,{cache:'no-cache',signal:AbortSignal.timeout(18000)});
    if (!res.ok) throw Error('Buoy HTTP '+res.status);
    const data=(await res.text()).split(/^-{10,}\s*$/m)[1];
    if (!data) throw Error('Missing spectral data');
    const blocks={};
    for (const section of data.trim().split(/\n\s*\n/)) {
      const [header,...lines]=section.trim().split('\n');
      const name=header.split('[')[0];
      blocks[name]=lines.map(line=>line.replace(/^\[\d+\],\s*/,'').split(',').map(Number));
    }
    return blocks;
  }

  function summarize(freq, widths, good, energy, directions) {
    let peak=-1, variance=0;
    for (let i=0;i<freq.length;i++) {
      // CDIP sea/swell split at 10 seconds. Account for float32 bin centers.
      if (good[i]!==1 || freq[i]<=0 || freq[i]>=0.1-1e-7 || !(widths[i]>0) || !(energy[i]>=0)) continue;
      variance+=energy[i]*widths[i];
      if (peak<0 || energy[i]>energy[peak]) peak=i;
    }
    if (peak<0 || !(variance>0) || !(directions[peak]>=0 && directions[peak]<=360)) return null;
    const from=directions[peak], period=1/freq[peak], height=4*Math.sqrt(variance);
    // Compass bearings describe where swell comes FROM. Refract the incident
    // direction toward the beach normal as crests enter shallow water.
    const toward=from*Math.PI/180+Math.PI;
    const along=0.5*Math.cos(toward);
    return {from,period,height,along,across:Math.sin(toward)>0.001 ? Math.sqrt(1-along*along) : 0};
  }

  async function refresh() {
    pending=true;
    try {
      const axes=await read('waveTime,waveFrequency');
      const times=axes.waveTime[0], allFreq=axes.waveFrequency[0];
      const last=times.length-1, first=Math.max(0,last-143); // three days of half-hour spectra
      const lastBand=allFreq.findLastIndex(f=>f<0.1-1e-7);
      if (last<0 || lastBand<0) throw Error('No swell bands');
      const t='['+first+':1:'+last+']', f='[0:1:'+lastBand+']';
      const data=await read('waveTimeBounds'+t+'[0:1:1],waveFlagPrimary'+t+',waveFrequencyFlagPrimary'+f+
        ',waveBandwidth'+f+',waveEnergyDensity'+t+f+',waveMeanDirection'+t+f);
      const freq=data['waveEnergyDensity.waveFrequency'][0], rows=[];
      for (let i=0;i<=last-first;i++) {
        const [start,end]=data.waveTimeBounds[i];
        if (start!==times[first+i] || !(end>start)) throw Error('Buoy time axis changed');
        const obs=data.waveFlagPrimary[0][i]===1 ? summarize(freq,data.waveBandwidth[0],data.waveFrequencyFlagPrimary[0],
          data['waveEnergyDensity.waveEnergyDensity'][i],data['waveMeanDirection.waveMeanDirection'][i]) : null;
        rows.push({end:end*1000,obs:obs && {...obs,start:start*1000,end:end*1000}});
      }
      samples=rows;
      nextFetch=Date.now()+5*60000;
    } catch { nextFetch=Date.now()+60000; }
    finally { pending=false; }
  }

  function at(time) {
    if (!pending && Date.now()>=nextFetch) refresh();
    // Only use a sample after its measurement window ends. Stop across long gaps.
    const ms=+time;
    let lo=0, hi=samples.length;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (samples[mid].end<=ms) lo=mid+1; else hi=mid;
    }
    const row=samples[lo-1];
    return row && ms-row.end<1.5*hour ? row.obs : null;
  }

  // Trace the map's Pacific water/land boundary between Fort Funston and the Cliff House.
  function beach(map,isWater) {
    const {N,S,E,W,NC}=map, vNorth=(N-37.779)/ (N-S)*NC, vSouth=(N-37.727)/(N-S)*NC;
    const west=(-122.535-W)/(E-W)*NC, east=(-122.494-W)/(E-W)*NC;
    const metersU=(E-W)/NC*111320*Math.cos(37.755*Math.PI/180), metersV=(N-S)/NC*111130;
    const steps=Math.ceil((vSouth-vNorth)*4)+1, raw=[];
    for (let i=0;i<steps;i++) {
      const v=vNorth+i/4;
      let u=west;
      while (u<east && isWater(u,v)) u+=0.125;
      raw.push(u);
    }
    const shore=raw.map((_,i)=>(raw[Math.max(0,i-2)]+2*raw[Math.max(0,i-1)]+3*raw[i]+
      2*raw[Math.min(steps-1,i+1)]+raw[Math.min(steps-1,i+2)])/9);
    return function surfAt(u,v,clock,obs,level) {
      if (v<=vNorth || v>=vSouth || u<west || u>east || !obs.across) return -1;
      const index=(v-vNorth)*4, i=Math.floor(index);
      const distance=(shore[i]+(shore[i+1]-shore[i])*(index-i)-u)*metersU;
      if (distance < -100 || distance>740) return -1;
      const north=(vSouth-v)*metersV;
      // Widen crest spacing at map scale; keep the buoy's actual period in seconds.
      const wavelength=Math.max(190,Math.min(430,1.75*obs.period*obs.period));
      const phase=(-distance*obs.across+north*obs.along)/wavelength-clock/obs.period+
        0.088*Math.sin(north/190+distance/440)+0.045*Math.sin(north/77);
      const rel=phase-Math.round(phase);
      const width=0.16+0.05/level;
      if (Math.abs(rel)>width) return 0;
      const crest=1-Math.abs(rel)/width;
      const patch=Math.sin(north/102+0.9*Math.round(phase))+0.65*Math.sin(north/57-0.7*Math.round(phase));
      const endFade=Math.min(1,north/160,(v-vNorth)*metersV/160);
      const shoreFade=Math.min(1,(740-distance)/350);
      return crest*endFade*shoreFade*Math.max(0,Math.min(1,0.66+0.46*patch))*Math.min(1,obs.height*0.75);
    };
  }
  window.SFSwell={at,beach};
})();
