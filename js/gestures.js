// 只识别从内容区开始的单指横滑，给系统返回手势和纵向阅读留出空间。
export function swipe(root, move) {
  let start;
  root.addEventListener('touchstart', e => {
    const t=e.touches[0];
    start = e.touches.length===1 && t.clientX>24 && t.clientX<innerWidth-24 &&
      !e.target.closest('button,input,select,textarea,a,video,audio,[data-zoomed]') ? t : null;
  },{passive:true});
  root.addEventListener('touchcancel',()=>{ start=null; });
  root.addEventListener('touchend',e=>{
    if (!start || e.touches.length) return;
    const t=e.changedTouches[0], dx=t.clientX-start.clientX, dy=t.clientY-start.clientY;
    start=null;
    if (Math.abs(dx)>64 && Math.abs(dx)>Math.abs(dy)*2 && !window.getSelection()?.toString()) move(dx<0?1:-1);
  },{passive:true});
}

export function zoomImage(img) {
  let scale=1, base=1, distance=0, x=0, y=0, drag, lastTap=0;
  const gap = touches=>Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY);
  const clamp = (v,max) => Math.min(max,Math.max(-max,v));
  function draw() {
    scale=Math.max(1,Math.min(4,scale));
    x=clamp(x,(scale-1)*img.clientWidth/2);
    y=clamp(y,(scale-1)*img.clientHeight/2);
    img.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';
    img.toggleAttribute('data-zoomed',scale>1);
  }
  img.onclick = () => {
    const now=Date.now();
    if (now-lastTap<330) { scale=scale===1?2.5:1; draw(); lastTap=0; }
    else lastTap=now;
  };
  img.ontouchstart=e=>{
    const t=e.touches;
    drag=[t[0].clientX-x,t[0].clientY-y];
    if (t.length===2) { base=scale; distance=gap(t); }
  };
  img.ontouchmove=e=>{
    const t=e.touches;
    if (t.length===2 && distance) scale=base*gap(t)/distance;
    else if (drag && scale>1) { x=t[0].clientX-drag[0]; y=t[0].clientY-drag[1]; }
    draw();
  };
  img.ontouchend=()=>{ drag=null; distance=0; };
}
