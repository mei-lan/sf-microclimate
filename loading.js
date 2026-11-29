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
    ['Airport weather','SFO & Oakland · NWS & Iowa Environmental Mesonet',[
      '......w.........','....wwww........','...wwlwwl.......','....wBww........','......s.........','......s.RRR.....','......s.RwwRR...','......s.RRRwwRR.','......s.RwwRR...','......s.........','.....ksk........','....ksssk.......','...kkkkkkk......']],
    ['Tidal currents','NOAA Tides & Currents',[
      '.......y.......','......wyw......','.......k.......','......rRk......','......Rwk......','.....kwwsk.....','.....kRRrk.....','...kkwwwwskk...','..kRRRRRrrrrk..','...krrrrrrrk...','..lllttttlll...','.BBtttBBtttBB..']],
    ['Ocean swell','Scripps CDIP · San Francisco Bar Waverider 46237',[
      '.......s.......','.......w.......','.......s..y....','.......s.yy....','.......s.......',
      '.....yyyyy.....','...yywwyyyok...','..yywwyyyyook..','..oyyyyyoooos..','...ooooooooo...',
      '.lttBBtttBBtt..','...BBBtttBBB...']],
    ['Transit vehicles & stops','511 SF Bay · Catenary Maps · GTFS via Mobility Database',[
      '....ssssssss....','...wwwwwwwwwk...','..kRRRRRRRRRrk..','..kllkllklllBk..','..kBlkBlkBBlBk..','..kBBkBBkBBBBk..','..kwwwwwwwwwwk..','..kRRRRRRRRRrk..','..kyrrrrrrrrwk..','..kskksrrskksk..','....ksk...ksk...']],
    ['Streets & terrain','OpenStreetMap · Mapzen elevation tiles',[
      '..........ww.......','.........wwws......','......G.wwsssk.....','.....GGGsssdsdk....','....GgGGsssdsddk...','...GggtGGsddsdssk..','..GggtggGGdsdddssk.','..ggggGGggGdddsdsk.','...wGGggggggGddsk..','....wGGyyGGGGssk...','.....wwGGyyGGsk....','.......wwGGwsk.....']],
    ['Street addresses','DataSF · U.S. Census Geocoder',[
      '......ddd.......','....ddRRRdd.....','...dRRRwwRRd....','...dRRwkkwRd....','...dRRwkkwrd....','...drRRwwrrd....','....drRRrrd.....','.....dRRrd......','......drd.......','.......d........','....GGyyGGG.....','..GGyyGGGGww....','....wwGGww......']],
    ['Street-level imagery','Panoramax · Google Street View',[
      '.......dddd......','......dwwwwd.....','....kkwwwwwwkk...','..ddRRRrrrrrrrdd.','..dwwwwwdddwwwsd.','..dwwwdslllsswsd.','..dwwdsBlkklsssd.','..dwwdsBlkkBsssd.','..dsssdslBBssssd.','..ddssssdssdssdd.','....dddddddddd...']],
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
    polygon([[83,77],[132,56],[187,77],[138,101]],'#2d3d50');
    polygon([[84,74],[132,54],[186,74],[138,97]],'#4c869d');
    polygon([[84,72],[132,51],[186,72],[138,94]],'#77bcc1');
    polygon([[99,68],[122,58],[134,57],[139,63],[149,64],[152,69],[169,72],[148,83],[137,85],[123,79],[111,78]],'#c6d398');
    polygon([[114,69],[125,59],[132,58],[136,62],[130,70]],'#83ac82');
    polygon([[115,71],[124,65],[129,67],[124,73]],'#5c9981');
    for(let i=0;i<4;i++) {
      line(133+i*5,66+i,120+i*5,73+i,'#f5dbac');
      line(125+i*4,70-i,140+i*4,77-i,'#f5dbac');
    }
    house(138,61,10,'#eee0b9','#d2b98d');
    house(150,56,14,'#e7c5a3','#c39582');
    polygon([[145,65],[149,44],[153,65],[149,68]],'#f9e6ba');
    polygon([[149,44],[153,65],[149,68]],'#a4a3a0');
    for(let i=0;i<3;i++) house(131+i*5,72+i*2,4,['#a96761','#618b94','#b28d57'][i],'#f5d4ab');
    // Golden Gate: decks, stepped suspension cables and two open-frame towers.
    line(89,68,119,55,'#673e4a');line(89,67,119,54,'#eb9872');
    for(const [x,y] of [[96,65],[112,58]]) {
      box(x,y-15,2,19,'#b8564c');box(x+4,y-14,2,18,'#914b49');
      box(x,y-14,6,2,'#eb8e67');box(x,y-8,6,2,'#d87258');
    }
    for(let i=0;i<=16;i++) {
      const x=97+i,y=51-i*7/16+Math.sin(Math.PI*i/16)*6;
      box(x,y,1,1,'#ffb189');
      if(i%4===2) line(x,Math.round(y),x,Math.round(64-i*7/16),'#c97865');
    }
    line(89,66,96,51,'#efa183');line(117,44,121,54,'#efa183');
    for(const [x,y] of [[111,78],[119,82],[154,81],[161,78],[106,74],[136,88]]) box(x,y,4,1,'#bfe4d5');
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
