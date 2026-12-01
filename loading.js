// A small pixel diorama. Each feed has a sprite, with a packet travelling to the city.
(() => {
  const panel = document.getElementById('startup');
  const canvas = document.getElementById('loadingArt');
  const ctx = canvas.getContext('2d');
  const detail = document.getElementById('loadingSource');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const colors = {
    k:'#233447', d:'#384b61', s:'#60758a', b:'#528da5', B:'#7ab8c7', l:'#b6e9e2', w:'#fff1cf',
    y:'#edbc69', o:'#cf874e', r:'#c86757', R:'#f39373', g:'#63998a', G:'#a6c69a', t:'#398b8b',
  };
  const sources = [
    ['Satellite imagery','NOAA GOES-18',[
      '.............kk....','..bbbb......kwwk...','..BlBlb....kwysk...','..bbbbbk..kysok....','...BlBlbbkyskk.....','....bbbkwwysk......','......kwwyskk......','.....kwwyookbb.....','.....ksysokBlBbb...','....kkskk..bbblbb..','...sk......BlBlbb..','..ls........bbbb...']],
    ['Weather radar','NOAA MRMS · NEXRAD via Iowa Environmental Mesonet',[
      '.....sssss.....','...swwwwwwss...','..swwwlwwwlBs..','..wwlwwwlwwBs..',
      '.swwwwlwwwlBBs.','.swwlwwwlwwwBs.','..swwwlwwwwBs..','...sBBBBBBBs...',
      '.....dsssd.....','.....swwBs.....','.....swkBs.....','....swwkBBs....','...ddddddddd...']],
    ['Airport weather','SFO & Oakland · National Weather Service',[
      '......w.........','....wwww........','...wwlwwl.......','....wBww........','......s.........','......s.RRR.....','......s.RwwRR...','......s.RRRwwRR.','......s.RwwRR...','......s.........','.....ksk........','....ksssk.......','...kkkkkkk......']],
    ['Tidal currents','NOAA Tides & Currents',[
      '.......y.......','......wyw......','.......k.......','......rRk......','......Rwk......','.....kwwsk.....','.....kRRrk.....','...kkwwwwskk...','..kRRRRRrrrrk..','...krrrrrrrk...','..lllttttlll...','.BBtttBBtttBB..']],
    ['Ocean swell','Scripps CDIP · San Francisco Bar Waverider 46237',[
      '.......s.......','.......w.......','.......s..y....','.......s.yy....','.......s.......',
      '.....yyyyy.....','...yywwyyyok...','..yywwyyyyook..','..oyyyyyoooos..','...ooooooooo...',
      '.lttBBtttBBtt..','...BBBtttBBB...']],
    ['Transit vehicles','511 SF Bay · Catenary Maps',[
      '....ssssssss....','...wwwwwwwwwk...','..kRRRRRRRRRrk..','..kllkllklllBk..','..kBlkBlkBBlBk..','..kBBkBBkBBBBk..','..kwwwwwwwwwwk..','..kRRRRRRRRRrk..','..kyrrrrrrrrwk..','..kskksrrskksk..','....ksk...ksk...']],
    ['Streets & terrain','OpenStreetMap · Mapzen elevation tiles',[
      '..........ww.......','.........wwws......','......G.wwsssk.....','.....GGGsssdsdk....','....GgGGsssdsddk...','...GggtGGsddsdssk..','..GggtggGGdsdddssk.','..ggggGGggGdddsdsk.','...wGGggggggGddsk..','....wGGyyGGGGssk...','.....wwGGyyGGsk....','.......wwGGwsk.....']],
    ['Observation archive','SF weather history · GitHub',[
      '....wwwwwwww....','...wywwwwwwyd...','...wybbbbbbwd...','...wywwwwwwwd...','..wwwwwwwwwdk...','..wyyyyyyyydk...','..wyykkkyyydk...','..wyyyyyyyydk...','..wyyyyyyyydk...','..wyykkkyyydk...','..woooooooodk...','...ddddddddd....']],
  ];
  function box(x,y,w,h,color) {
    ctx.fillStyle=color;
    ctx.fillRect(Math.round(x),Math.round(y),w,h);
  }
  // The same overview raster supplies the map renderer's citywide tiles.
  const overview = new Image();
  function city() {
    if (!overview.src && window.SFMAP) overview.src = window.SFMAP.base;
    if (overview.naturalWidth) ctx.drawImage(overview, 64, 26, 142, 80);
  }
  function sprite(rows,x,y) {
    const left=Math.round(x-rows[0].length/2),top=Math.round(y-rows.length/2);
    rows.forEach((row,j)=>{for(let i=0;i<row.length;i++) if(colors[row[i]]) box(left+i,top+j,1,1,colors[row[i]]);});
  }
  const cx=135,cy=67,rx=109,ry=51,turn=Math.PI*2;
  function orbit(angle) {return [cx+rx*Math.cos(angle),cy+ry*Math.sin(angle)];}
  const stars=Array.from({length:55},(_,i)=>[(17+i*61+i*i*13)%270,(11+i*31+i*i*7)%132]);
  let lastSource = -1;
  function draw(t) {
    ctx.clearRect(0,0,270,136);
    stars.forEach(([x,y],i)=>{box(x,y,1,1,i%5?'#445772':'#9da3a2');if(i%17===0){box(x-1,y,3,1,'#82909a');box(x,y-1,1,3,'#82909a');}});
    for(let i=0;i<126;i++) { const [x,y]=orbit(turn*i/126);box(x,y,1,1,'#54657a'); }
    // Each source takes a turn at the upper-left receiving position.
    const phase=t/2.4, active=Math.floor(phase)%sources.length, part=phase%1;
    const points=sources.map((source,i)=>{
      const [x,y]=orbit(-2.33+(i-(reduced.matches?0:phase))*turn/sources.length);
      return {source,i,x,y};
    });
    const focus=points[active];
    for(let i=1;i<15;i++) box(focus.x+(cx-focus.x)*i/15,focus.y+(cy-focus.y)*i/15,1,1,'#7e867e');
    const packet=(part*2)%1;
    if (!reduced.matches) box(focus.x+(cx-focus.x)*packet,focus.y+(cy-focus.y)*packet,2,2,'#ffd486');
    city();
    for(const {source,i,x,y} of points) {
      if(i===active) {
        for(const sign of [-1,1]) {
          box(x+sign*12,y-4,1,8,'#edbd78');
          box(x+(sign<0?-12:10),y-5,3,1,'#edbd78');
          box(x+(sign<0?-12:10),y+4,3,1,'#edbd78');
        }
      }
      sprite(source[2],x,y);
    }
    if (lastSource !== active) {
      detail.firstElementChild.textContent=focus.source[0];
      detail.lastElementChild.textContent=focus.source[1];
      lastSource=active;
    }
  }
  const start=performance.now();
  function tick() {
    if (panel.hidden) return;
    draw((performance.now()-start)/1000);
    setTimeout(tick, reduced.matches ? 2400 : 90);
  }
  tick();
})();
