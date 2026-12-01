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
  function line(x,y,x2,y2,color) {
    const n=Math.max(Math.abs(x2-x),Math.abs(y2-y),1);
    for(let i=0;i<=n;i++) box(x+(x2-x)*i/n,y+(y2-y)*i/n,1,1,color);
  }
  // Integer scanlines give diagonals the same staircase edges as the map tiles.
  function polygon(points,color) {
    const ys=points.map(p=>p[1]);
    for(let y=Math.min(...ys);y<Math.max(...ys);y++) {
      const xs=[];
      points.forEach(([x1,y1],i)=>{
        const [x2,y2]=points[(i+1)%points.length];
        if ((y1<=y && y2>y)||(y2<=y && y1>y)) xs.push(x1+(y-y1)*(x2-x1)/(y2-y1));
      });
      xs.sort((a,b)=>a-b);
      for(let i=0;i<xs.length;i+=2) box(Math.ceil(xs[i]),y,Math.ceil(xs[i+1])-Math.ceil(xs[i]),1,color);
    }
  }
  function house(x,y,h,roof,wall) {
    polygon([[x,y],[x+4,y-2],[x+8,y],[x+4,y+2]],roof);
    polygon([[x,y],[x+4,y+2],[x+4,y+h+2],[x,y+h]],wall);
    polygon([[x+4,y+2],[x+8,y],[x+8,y+h],[x+4,y+h+2]],'#887e78');
    for(let i=3;i<h;i+=3) {box(x+1,y+i,1,1,'#fff0a6');box(x+5,y+i,1,1,'#43576a');}
  }
  function city() {
    // Same isometric axes as the map: Pacific on the left, Marin across the strait.
    polygon([[60,74],[135,38],[210,74],[135,110]],'#2d3d50');
    polygon([[60,72],[135,36],[210,72],[135,108]],'#4c869d');
    polygon([[60,70],[135,34],[210,70],[135,106]],'#77bcc1');

    // Headlands, peninsula, and islands, simplified from the overview shoreline.
    polygon([[140,37],[166,49],[164,52],[168,56],[162,59],[157,61],
      [151,59],[146,57],[141,53],[143,48],[140,46],[138,41]],'#83ac82');
    polygon([[140,39],[153,45],[160,50],[155,53],[149,50],[143,52]],'#a6c69a');
    polygon([[146,51],[151,48],[157,51],[163,52],[158,56],[154,57]],'#5c9981');
    polygon([[95,86],[112,76],[126,66],[137,64],[143,67],[149,64],
      [155,68],[163,71],[171,74],[170,80],[162,83],[156,89],[152,90],
      [155,94],[150,94],[146,91],[135,95],[130,100],[126,102]],'#c6d398');
    polygon([[126,66],[136,65],[143,67],[149,65],[148,69],[137,71]],'#83ac82');
    polygon([[111,83],[123,75],[129,76],[136,81],[131,84],[118,87]],'#83ac82');
    polygon([[119,82],[126,77],[130,79],[125,84]],'#5c9981');
    polygon([[125,68],[129,67],[145,74],[141,76]],'#63998a');
    polygon([[176,61],[182,59],[187,62],[183,64],[178,63]],'#a6c69a');
    polygon([[169,69],[173,67],[176,69],[172,71]],'#c6d398');
    polygon([[181,76],[185,74],[190,76],[186,78]],'#c6d398');

    for(let i=0;i<4;i++) {
      line(135+i*4,73+i,122+i*4,80+i,'#f5dbac');
      line(126+i*3,77-i,141+i*3,84-i,'#f5dbac');
    }
    for(const [x,y] of [[83,69],[96,64],[111,60],[124,50],[135,57],
                        [162,65],[177,74],[191,69],[152,96],[140,99]]) box(x,y,4,1,'#bfe4d5');

    // Center the enlarged bridge sprite on the real crossing (154,63 at this scale).
    // The south landing is in the Presidio; the north landing is up and to the right.
    line(146,67,163,58,'#673e4a'); line(146,66,163,57,'#eb9872');
    for(const [x,y] of [[158,60],[149,65]]) {
      box(x,y-11,1,13,'#b8564c'); box(x+3,y-10,1,12,'#914b49');
      box(x,y-11,4,2,'#eb8e67'); box(x,y-6,4,1,'#d87258');
    }
    line(146,66,149,54,'#efa183'); line(161,50,164,57,'#efa183');
    for(let i=0;i<=9;i++) {
      const x=150+i, y=54-i*5/9+Math.sin(Math.PI*i/9)*4;
      box(x,y,1,1,'#ffb189');
      if(i===3 || i===6) line(x,Math.round(y),x,Math.round(63-i*5/9),'#c97865');
    }

    // Downtown faces the bay, southeast of the bridge; the low houses are inland.
    house(155,68,9,'#eee0b9','#d2b98d');
    house(164,65,13,'#e7c5a3','#c39582');
    polygon([[158,75],[162,56],[166,75],[162,78]],'#f9e6ba');
    polygon([[162,56],[166,75],[162,78]],'#a4a3a0');
    for(let i=0;i<3;i++) house(137+i*5,77+i*2,4,['#a96761','#618b94','#b28d57'][i],'#f5d4ab');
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
