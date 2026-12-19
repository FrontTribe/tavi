// The browser handles drawing, controls and time. Flight rules stay in flight.tavi.
(() => {
  const ui = id => document.getElementById(id);
  const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
  ctx.scale(2, 2);
  const advance = compile(flightSource);
  ui('rules').textContent = flightSource;
  let mode = 'ready', last = 0, pending = 0, target = -1, pointer = false;
  const keys = new Set();
  const initial = () => [480, 0, 3, 0, 0, [], 56781];
  let state = initial(), best = 0;
  try { best = Number(localStorage.getItem('tavi.dusk')) || 0; } catch {}
  const surface = document.createElement('canvas');
  surface.width = canvas.width; surface.height = canvas.height;
  const bg = surface.getContext('2d');
  bg.scale(2, 2);
  function polygon(g, points, fill, stroke) {
    g.beginPath();
    for (const [x,y] of points) g.lineTo(x,y);
    g.closePath();
    if (fill) {g.fillStyle = fill; g.fill();}
    if (stroke) {g.strokeStyle = stroke; g.stroke();}
  }
  function dot(g,x,y,r,color) {
    g.beginPath(); g.arc(x,y,r,0,Math.PI*2); g.fillStyle = color; g.fill();
  }
  const sky = bg.createLinearGradient(0,0,100,500);
  sky.addColorStop(0,'#10132e'); sky.addColorStop(.63,'#343765'); sky.addColorStop(1,'#794970');
  bg.fillStyle = sky; bg.fillRect(0,0,960,500);
  for (let i=0;i<240;i++) dot(bg, (i*637)%967,(i*i*73)%503,i%10===0?1.4:.75,'#fff0dd99');
  bg.save(); bg.translate(753,191); bg.rotate(-.27);
  const sun = bg.createLinearGradient(0,-134,0,134);
  sun.addColorStop(0,'#fff2b0');sun.addColorStop(.43,'#ffb56b');sun.addColorStop(1,'#c64962');
  bg.shadowBlur = 125; bg.shadowColor = '#f4796288'; dot(bg,0,0,136,sun); bg.shadowBlur = 0;
  bg.save(); bg.clip();
  for(let i=0;i<9;i++){
    bg.fillStyle = i%2 ? '#ee706f44' : '#f79b7955'; bg.fillRect(-145,-25+i*18,290,5+i);
  }
  bg.restore();
  for(let i=0;i<4;i++) {
    bg.beginPath();bg.ellipse(0,0,227+i*11,34+i*3,0,-.38,Math.PI+.39);
    bg.lineWidth = i===1?10:2;bg.strokeStyle = i===1?'#ffc38c':'#fef4bdad';bg.stroke();
  }
  bg.restore();
  dot(bg,567,66,21,'#82759c');dot(bg,561,62,18,'#b3a5bd');
  for(let j=0;j<3;j++){
    const ridge=[[0,500]];
    for(let i=0;i<=26;i++) ridge.push([i*39,361+j*48+Math.sin(i*1.04+j)*29+Math.sin(i*4.1)*12]);
    polygon(bg,[...ridge,[960,500]],['#4d3e64','#332f52','#1a203b'][j]);
  }
  function object([x,y,gem],t){
    ctx.save();ctx.translate(x,y);ctx.rotate(t*.007+x);
    if(gem){
      ctx.shadowColor='#69ffdb';ctx.shadowBlur=28;
      polygon(ctx,[[0,-18],[13,0],[0,18],[-13,0]],'#49eac7','#b2fff2');
      polygon(ctx,[[0,-18],[0,6],[-13,0]],'#dbfff0');
      polygon(ctx,[[0,18],[0,6],[13,0]],'#168e91');
    }else{
      polygon(ctx,[[-20,-9],[-8,-21],[10,-18],[21,-4],[15,14],[-4,20],[-19,10]],'#b05349','#ff9965');
      polygon(ctx,[[-20,-9],[-8,-21],[10,-18],[4,-9],[-11,1]],'#ffa46d');
      polygon(ctx,[[-19,10],[-11,1],[4,-9],[15,14],[-4,20]],'#773e4e');
      dot(ctx,9,-3,5,'#88404a');dot(ctx,-6,9,4,'#592e48');
    }
    ctx.restore();
  }
  function ship(x,y,t){
    ctx.save();ctx.translate(x,y);
    if(state[4]>0){ctx.strokeStyle='#87fff9';ctx.lineWidth=2;ctx.beginPath();ctx.arc(0,0,30,0,7);ctx.stroke();}
    const plume=36+7*Math.sin(t*.8);
    polygon(ctx,[[-7,12],[0,plume],[7,12]],'#4ce7e4');
    polygon(ctx,[[-4,12],[0,plume-8],[4,12]],'#f7ffef');
    polygon(ctx,[[0,-29],[10,-4],[25,15],[24,22],[6,14],[-6,14],[-24,22],[-25,15],[-10,-4]],'#fff6de');
    polygon(ctx,[[0,-29],[10,-4],[25,15],[24,22],[5,11]],'#a8b1ce');
    polygon(ctx,[[-6,0],[0,-17],[6,0],[0,5]],'#1b3761');
    for(const i of [-1,1]) polygon(ctx,[[i*12,2],[i*21,12],[i*21,19],[i*12,14]],'#ff6036');
    ctx.restore();
  }
  function draw(){
    ctx.drawImage(surface,0,0,960,500);
    const [x,t,hp,score,,objects] = state;
    for(let i=0;i<65;i++)dot(ctx,(i*631)%961,(i*151+t*(1+i%3)*.65)%501,1,'#f8f6e297');
    for(const item of objects)object(item,t);
    if(mode==='ready'){
      object([616,231,true],0);object([789,347,true],0);object([875,124,false],0);object([544,342,false],0);
      ship(668,365,t);
    }else if(hp>0)ship(x,420,t);
    ui('points').textContent=score;
    ui('hull').textContent='◆ '.repeat(Math.max(0,hp))||'—';
    ui('best').textContent=Math.max(best,score);
  }
  function setMode(next){
    mode=next;keys.clear();pointer=false;target=-1;pending=0;last=0;
    ui('card').hidden=mode==='running';ui('pause').disabled=mode!=='running';
    if(mode==='over'){
      best=Math.max(best,state[3]);
      try{localStorage.setItem('tavi.dusk',String(best));}catch{}
      ui('title').textContent='Flight over.';
      ui('caption').textContent='Score '+state[3]+' · Best '+best;
      ui('play').textContent='Fly again →';
    }
    if(mode==='paused'){
      ui('title').textContent='Paused';ui('caption').textContent='Your ship is holding position.';
      ui('play').textContent='Resume →';
    }
    draw();
  }
  function toggle(){
    if(mode==='ready'||mode==='over')state=initial();
    setMode(mode==='running'?'paused':'running');
  }
  ui('play').onclick=ui('pause').onclick=toggle;
  window.addEventListener('keydown',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||e.target.tagName==='SUMMARY')return;
    if(e.code==='Space'){e.preventDefault();if(!e.repeat)toggle();}
    if(['ArrowLeft','ArrowRight','KeyA','KeyD'].includes(e.code)){
      e.preventDefault();keys.add(e.code);target=-1;
    }
  });
  window.addEventListener('keyup',e=>keys.delete(e.code));
  window.addEventListener('blur',()=>{if(mode==='running')setMode('paused');});
  const aim=e=>{const box=canvas.getBoundingClientRect();target=960*(e.clientX-box.left)/box.width;};
  canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);pointer=true;aim(e);};
  canvas.onpointermove=e=>{if(pointer)aim(e);};
  canvas.onlostpointercapture=()=>{pointer=false;target=-1;};
  function render(now){
    if(mode==='running'){
      pending+=last?Math.min(now-last,100):0; last=now;
      const dx=Number(keys.has('ArrowRight')||keys.has('KeyD'))-Number(keys.has('ArrowLeft')||keys.has('KeyA'));
      while(pending>=1000/60){
        state=advance({input:[state,dx,target]}).value;
        pending-=1000/60;
        if(!state[2]){setMode('over');break;}
      }
      draw();
    }
    requestAnimationFrame(render);
  }
  draw();requestAnimationFrame(render);
})();
