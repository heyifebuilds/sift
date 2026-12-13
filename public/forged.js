/* heyife forged identity: the shapes and the melt engine, shared by the identity sheet and the page.
   Shapes: 100x100 box, bar width 14, blade-cut ends (9-unit rise across the bar), one bend. */
(function(){
var T={
 hi:{name:'the mark',d:'<path class="ink" d="M13 13L27 4V87L13 96Z"/><path class="ink" d="M13 62A25 25 0 0 1 63 62V77A5 5 0 0 0 73 77V50L87 41V77A19 19 0 0 1 49 77V62A11 11 0 0 0 27 62Z"/><path class="ink" d="M73 31L87 22V8L73 17Z"/>'},
 arrow:{name:'arrow',d:'<path class="ink" d="M19 43H64V57H10Z"/><path class="ink" d="M50 20L80 50L50 80L40 70L60 50L40 30Z"/>'},
 down:{name:'down',d:'<g transform="rotate(90 50 50)"><path class="ink" d="M19 43H64V57H10Z"/><path class="ink" d="M50 20L80 50L50 80L40 70L60 50L40 30Z"/></g>'},
 out:{name:'out',d:'<g transform="rotate(-45 50 50)"><path class="ink" d="M19 43H64V57H10Z"/><path class="ink" d="M50 20L80 50L50 80L40 70L60 50L40 30Z"/></g>'},
 check:{name:'check',d:'<path class="ink" d="M10 52L20 42L38 60L78 20L88 30L38 80Z"/>'},
 chart:{name:'chart',d:'<path class="ink" d="M10 65L24 56V90H10Z"/><path class="ink" d="M43 43L57 34V90H43Z"/><path class="ink" d="M76 19L90 10V90H76Z"/>'},
 plus:{name:'add',d:'<path class="ink" d="M43 19L57 10V81L43 90Z"/><path class="ink" d="M10 57L19 43H90L81 57Z"/>'},
 minus:{name:'minus',d:'<path class="ink" d="M10 57L19 43H90L81 57Z"/>'},
 replay:{name:'replay',d:'<path class="ink" d="M81.2 36A36 36 0 1 1 32 22.8L39 34.9A22 22 0 1 0 69.1 43Z"/><path class="ink" d="M27.5 15L51.1 19.9L43.5 42.8Z"/>'},
 bullet:{name:'bullet',d:'<path class="ink" d="M18 72L42 28H82L58 72Z"/>'},
 menu:{name:'menu',d:'<path class="ink" d="M10 30L19 16H90L81 30Z"/><path class="ink" d="M10 57L19 43H90L81 57Z"/><path class="ink" d="M10 84L19 70H64L55 84Z"/>'},
 close:{name:'close',d:'<g transform="rotate(45 50 50)"><path class="ink" d="M43 19L57 10V81L43 90Z"/><path class="ink" d="M10 57L19 43H90L81 57Z"/></g>'}
};
var NS='http://www.w3.org/2000/svg',mid=0;
function ease(x){return x<.5?4*x*x*x:1-Math.pow(-2*x+2,3)/2}

/* Melt engine. At rest: plain sharp shapes, no filter at all.
   While changing: the steel ripples, loses its form, a band of light runs across it, then it snaps back sharp.
   o: dur, max (how liquid), instant (start without melting), sheen (band colour: 'dark' for light metal, 'light' for dark metal) */
function melter(box,first,o){o=o||{};var id='mf'+(++mid),svg=document.createElementNS(NS,'svg');svg.setAttribute('viewBox','0 0 100 100');svg.setAttribute('aria-hidden','true');
  var band=o.sheen==='light'?'#ffffff':'#3a3e45',bo=o.sheen==='light'?.75:.9;
  svg.innerHTML='<defs>'+
   '<filter id="'+id+'" x="-60%" y="-60%" width="220%" height="220%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.028" numOctaves="2" seed="'+(mid*7)+'" result="n"/><feOffset in="n" dx="0" dy="0" result="no"/><feDisplacementMap in="SourceGraphic" in2="no" scale="0" xChannelSelector="R" yChannelSelector="G" result="d"/><feGaussianBlur in="d" stdDeviation="0"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11"/></filter>'+
   '<linearGradient id="'+id+'s" x1="0" y1="0" x2="1" y2="0" gradientTransform="rotate(20 .5 .5)"><stop offset="0" stop-color="'+band+'" stop-opacity="0"/><stop offset=".36" stop-color="'+band+'" stop-opacity="0"/><stop offset=".47" stop-color="'+band+'" stop-opacity="'+bo+'"/><stop offset=".53" stop-color="'+band+'" stop-opacity="'+bo+'"/><stop offset=".64" stop-color="'+band+'" stop-opacity="0"/><stop offset="1" stop-color="'+band+'" stop-opacity="0"/></linearGradient>'+
   '<mask id="'+id+'m" maskUnits="userSpaceOnUse" x="-60" y="-60" width="220" height="220" style="mask-type:alpha"><use href="#'+id+'g"/></mask>'+
   '</defs><g class="m" id="'+id+'g"></g><rect class="sh" x="-160" y="-30" width="220" height="160" fill="url(#'+id+'s)" mask="url(#'+id+'m)" opacity="0"/>';
  box.appendChild(svg);
  var g=svg.querySelector('.m'),bl=svg.querySelector('feGaussianBlur'),dm=svg.querySelector('feDisplacementMap'),off=svg.querySelector('feOffset'),cm=svg.querySelector('feColorMatrix'),sh=svg.querySelector('.sh'),cur=null;
  function grp(k,op){var e=document.createElementNS(NS,'g');e.innerHTML=T[k].d;e.setAttribute('opacity',op);g.appendChild(e);return e}
  var api={k:null,busy:false,svg:svg,to:function(k,done){if(k===api.k||api.busy){done&&done();return}api.busy=true;
    var from=cur,too=grp(k,from?0:1),D=o.dur||(from?900:1100),MX=o.max||9,t0=performance.now();g.setAttribute('filter','url(#'+id+')');
    (function f(now){var t=Math.min(1,(now-t0)/D),b;
      if(from){b=t<.34?ease(t/.34):(t<.64?1:1-ease((t-.64)/.36));var x=Math.max(0,Math.min(1,(t-.3)/.4));from.setAttribute('opacity',1-x);too.setAttribute('opacity',x)}
      else{b=1-ease(t);too.setAttribute('opacity',Math.min(1,t*3))}
      bl.setAttribute('stdDeviation',(b*MX).toFixed(2));dm.setAttribute('scale',(b*MX*3.2).toFixed(2));
      cm.setAttribute('values','1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 '+(-11+b*6.5).toFixed(2));
      off.setAttribute('dx',(Math.sin(t*5)*6).toFixed(2));off.setAttribute('dy',(-t*60).toFixed(2));
      /* the sheen: light running across the metal while it moves, gone when it lands */
      sh.setAttribute('x',(-170+ease(t)*230).toFixed(1));sh.setAttribute('opacity',Math.min(1,b*1.6).toFixed(2));
      var sq=Math.sin(t*Math.PI)*b*(from?1:0);g.setAttribute('transform','translate(50 50) scale('+(1+sq*.07)+' '+(1-sq*.09)+')'+(from?'':' scale('+(.82+.18*ease(t))+')')+' translate(-50 -50)');
      if(t<1)requestAnimationFrame(f);else{g.removeAttribute('filter');g.removeAttribute('transform');bl.setAttribute('stdDeviation',0);dm.setAttribute('scale',0);sh.setAttribute('opacity',0);if(from)from.remove();too.setAttribute('opacity',1);cur=too;api.k=k;api.busy=false;done&&done()}})(t0)}};
  if(o.instant||matchMedia('(prefers-reduced-motion: reduce)').matches){cur=grp(first,1);api.k=first}else api.to(first);
  return api;
}
/* Hover pair: melt to b while hovered or focused, back to a after; queues if a melt is running. */
function hoverPair(trigger,m,a,b){var want=a;
  function go(k){want=k;(function tryIt(){if(m.busy){setTimeout(tryIt,40);return}if(m.k!==want)m.to(want,function(){if(m.k!==want)go(want)})})()}
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  trigger.addEventListener('mouseenter',function(){go(b)});trigger.addEventListener('mouseleave',function(){go(a)});
  trigger.addEventListener('focus',function(){go(b)});trigger.addEventListener('blur',function(){go(a)});
}
window.FORGE={T:T,melter:melter,hoverPair:hoverPair,fill:function(svg,k){svg.innerHTML=T[k].d}};
})();
