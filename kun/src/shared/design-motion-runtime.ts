/**
 * Lightweight, zero-dependency offline motion runtime (`window.KunMotion`)
 * injected on demand into Kun design HTML boards and component prototypes.
 *
 * Combines physical spring transitions (Motion-style), WAAPI stagger & SVG
 * stroke-draw / counter helpers (Anime.js-style), and smooth damped numeric
 * interpolation (Ola-style) while staying 100% CSP-safe (`'unsafe-inline'`).
 */

const MOTION_RUNTIME_MARKER = 'data-kun-motion-runtime'
const MOTION_USAGE_RE = /\bKunMotion\b|data-kun-motion\b/

export const KUN_MOTION_RUNTIME_SCRIPT = `(function(g){
if(g.KunMotion)return;
var rm=function(){return !!(g.matchMedia&&g.matchMedia('(prefers-reduced-motion: reduce)').matches);};
var toList=function(t){
  if(!t)return[];
  if(typeof t==='string')return Array.prototype.slice.call(document.querySelectorAll(t));
  if(t instanceof Element)return[t];
  return Array.prototype.slice.call(t);
};
function spring(target,props,opts){
  opts=opts||{};
  var els=toList(target);
  if(!els.length)return{stop:function(){}};
  var stiffness=opts.stiffness||260,damping=opts.damping||24,mass=opts.mass||1;
  var unitMap={x:'px',y:'px',scale:'',opacity:'',rotate:'deg'};
  if(rm()){
    els.forEach(function(el){
      var tr=[];
      if(props.x!=null||props.y!=null)tr.push('translate3d('+(props.x||0)+'px,'+(props.y||0)+'px,0)');
      if(props.scale!=null)tr.push('scale('+props.scale+')');
      if(props.rotate!=null)tr.push('rotate('+props.rotate+'deg)');
      if(tr.length)el.style.transform=tr.join(' ');
      if(props.opacity!=null)el.style.opacity=String(props.opacity);
    });
    if(opts.onComplete)opts.onComplete();
    return{stop:function(){}};
  }
  var keys=Object.keys(props);
  var states=els.map(function(el){
    var s={el:el,vals:{},vels:{}};
    keys.forEach(function(k){
      var from=opts.from&&opts.from[k]!=null?opts.from[k]:(k==='scale'||k==='opacity'?1:0);
      s.vals[k]=from;s.vels[k]=0;
    });
    return s;
  });
  var rafId=0,last=performance.now(),stopped=false;
  function tick(now){
    if(stopped)return;
    var dt=Math.min(0.032,Math.max(0.001,(now-last)/1000));
    last=now;
    var done=true;
    for(var i=0;i<states.length;i++){
      var s=states[i];
      for(var j=0;j<keys.length;j++){
        var k=keys[j],to=props[k],cur=s.vals[k],v=s.vels[k];
        var acc=(-stiffness*(cur-to)-damping*v)/mass;
        v+=acc*dt;cur+=v*dt;
        if(Math.abs(v)>0.05||Math.abs(cur-to)>0.05){done=false;}else{cur=to;v=0;}
        s.vals[k]=cur;s.vels[k]=v;
      }
      var tr=[];
      if(s.vals.x!=null||s.vals.y!=null)tr.push('translate3d('+(s.vals.x||0).toFixed(2)+'px,'+(s.vals.y||0).toFixed(2)+'px,0)');
      if(s.vals.scale!=null)tr.push('scale('+s.vals.scale.toFixed(4)+')');
      if(s.vals.rotate!=null)tr.push('rotate('+s.vals.rotate.toFixed(2)+'deg)');
      if(tr.length)s.el.style.transform=tr.join(' ');
      if(s.vals.opacity!=null)s.el.style.opacity=String(Math.max(0,Math.min(1,s.vals.opacity)));
    }
    if(!done){rafId=requestAnimationFrame(tick);}else if(opts.onComplete){opts.onComplete();}
  }
  rafId=requestAnimationFrame(tick);
  return{stop:function(){stopped=true;cancelAnimationFrame(rafId);}};
}
function stagger(target,keyframes,opts){
  opts=opts||{};
  var els=toList(target);
  if(rm()||!els.length)return[];
  var step=opts.staggerMs!=null?opts.staggerMs:45;
  var baseDelay=opts.delay||0;
  var duration=opts.duration||360;
  var easing=opts.easing||'cubic-bezier(0.22, 1, 0.36, 1)';
  return els.map(function(el,idx){
    if(typeof el.animate!=='function')return null;
    return el.animate(keyframes,{duration:duration,delay:baseDelay+idx*step,easing:easing,fill:opts.fill||'both'});
  });
}
function ola(initial,timeMs){
  var cur=typeof initial==='number'?initial:0,target=cur,vel=0,last=performance.now();
  var tau=Math.max(16,timeMs||240)/1000;
  function step(){
    var now=performance.now(),dt=Math.min(0.05,Math.max(0.001,(now-last)/1000));
    last=now;
    if(rm()){cur=target;vel=0;return cur;}
    var omega=2/tau,x=omega*dt,exp=1/(1+x+0.48*x*x+0.235*x*x*x);
    var change=cur-target,temp=(vel+omega*change)*dt;
    vel=(vel-omega*temp)*exp;
    cur=target+(change+temp)*exp;
    return cur;
  }
  return{
    get value(){return step();},
    set value(v){step();target=Number(v);},
    set:function(v){step();target=Number(v);return this;},
    get:function(){return step();}
  };
}
function drawSvg(target,opts){
  opts=opts||{};
  var els=toList(target);
  return els.map(function(el,idx){
    if(typeof el.getTotalLength!=='function')return null;
    var len=el.getTotalLength();
    el.style.strokeDasharray=String(len);
    if(rm()){el.style.strokeDashoffset='0';return null;}
    el.style.strokeDashoffset=String(len);
    if(typeof el.animate!=='function'){el.style.strokeDashoffset='0';return null;}
    return el.animate([{strokeDashoffset:len},{strokeDashoffset:0}],{
      duration:opts.duration||650,
      delay:(opts.delay||0)+idx*(opts.staggerMs||80),
      easing:opts.easing||'cubic-bezier(0.22, 1, 0.36, 1)',
      fill:'forwards'
    });
  });
}
function countTo(target,to,opts){
  opts=opts||{};
  var el=toList(target)[0];
  if(!el)return{stop:function(){}};
  var from=opts.from!=null?opts.from:0,dur=opts.duration||600,fmt=opts.format||function(n){return Math.round(n).toLocaleString();};
  if(rm()){el.textContent=fmt(to);return{stop:function(){}};}
  var start=performance.now(),rafId=0,stopped=false;
  function frame(now){
    if(stopped)return;
    var p=Math.min(1,(now-start)/dur),eased=1-Math.pow(1-p,3);
    el.textContent=fmt(from+(to-from)*eased);
    if(p<1)rafId=requestAnimationFrame(frame);
  }
  rafId=requestAnimationFrame(frame);
  return{stop:function(){stopped=true;cancelAnimationFrame(rafId);}};
}
g.KunMotion={spring:spring,stagger:stagger,ola:ola,drawSvg:drawSvg,countTo:countTo,prefersReducedMotion:rm};
})(window);`

export function usesDesignMotionRuntime(html: string): boolean {
  return MOTION_USAGE_RE.test(html)
}

/**
 * Injects the inline offline `window.KunMotion` runtime into an HTML document
 * only when the document references `KunMotion` or `data-kun-motion` and does
 * not already include the runtime tag.
 */
export function injectDesignMotionRuntime(html: string): string {
  if (!usesDesignMotionRuntime(html) || html.includes(MOTION_RUNTIME_MARKER)) {
    return html
  }
  const tag = `<script ${MOTION_RUNTIME_MARKER}>${KUN_MOTION_RUNTIME_SCRIPT}</script>`
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `  ${tag}\n</head>`)
  }
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `  ${tag}\n</body>`)
  }
  return `${tag}\n${html}`
}
