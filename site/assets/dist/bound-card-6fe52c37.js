const e={final:!0,total:2150,days:[[`11.30`,25],[`12.01`,13],[`12.02`,4],[`12.03`,46],[`12.04`,97],[`12.05`,103],[`12.06`,85],[`12.07`,101],[`12.08`,75],[`12.09`,80],[`12.10`,66],[`12.11`,59],[`12.12`,80],[`12.13`,79],[`12.14`,87],[`12.15`,83],[`12.16`,74],[`12.17`,64],[`12.18`,44],[`12.19`,74],[`12.20`,54],[`12.21`,73],[`12.22`,65],[`12.23`,61],[`12.24`,75],[`12.25`,69],[`12.26`,67],[`12.27`,70],[`12.28`,70],[`12.29`,80],[`12.30`,61],[`12.31`,66]],step:5,stars:[1,3,6,8,10,16,18,21,23,33,63,103,123,151,153,193,198,218,231,233,235,248,258,323,338,346,348,383,398,408,411,413,443,446,448,468,498,536,538,558,578,633,668,713,743,788,838,883,988,993,1018,1033,1073,1183,1253,1328,1343,1433,1453,1473,1493,1503,1558,1563,1578,1598,1618,1628,1653,1668,1688,1693,1748,1768,1778,1818,1828,1868,1873,1888,1938,2043,2128],works:694,weeks:[[`06.08`,10],[`06.15`,0],[`06.22`,0],[`06.29`,0],[`07.06`,0],[`07.13`,1],[`07.20`,3],[`07.27`,0],[`08.03`,6],[`08.10`,6],[`08.17`,9],[`08.24`,20],[`08.31`,13],[`09.07`,10],[`09.14`,7],[`09.21`,10],[`09.28`,5],[`10.05`,4],[`10.12`,6],[`10.19`,7],[`10.26`,8],[`11.02`,7],[`11.09`,13],[`11.16`,14],[`11.23`,7],[`11.30`,31],[`12.07`,116],[`12.14`,121],[`12.21`,164],[`12.28`,96]],months:[[`6 月`,10],[`7 月`,4],[`8 月`,43],[`9 月`,38],[`10 月`,28],[`11 月`,44],[`12 月`,527]],featured:[70,126,147,180,181,189,194,197,217,224,232,233,247,272,281,296,301,305,332,337,355,357,368,403,407,413,445,452,481,482,553,575,578,579,580,590,597,598,599,600,643,659,691,692]},t=1e3,n=1400,r={reader:{seed:20261231,groups:e.days,total:e.total,stars:e.stars,gap:22,line:1},author:{seed:20260611,groups:e.weeks,total:e.works,stars:e.featured,gap:5,line:1.35}},i=`"Outfit","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`,a=e=>()=>{e=e+0x6d2b79f5|0;let t=Math.imul(e^e>>>15,1|e);return t=t+Math.imul(t^t>>>7,61|t)^t,((t^t>>>14)>>>0)/4294967296},o=89*Math.PI/180;function s({seed:e,groups:t,total:n,stars:r,gap:i},o){let s=a(e),c=[],l=n+i*(t.length-1),u=0;t.forEach(([e,t],n)=>{for(let r=0;r<t;r++){let i=t>1?r/(t-1):.5,a=(u+r+.5)/l*2-1,o=1-.26*Math.abs(2*i-1)**1.8;c.push({s:a,row:n,date:e,k:r,len:(.46+.5*s()**1.9)*o,seed:s()})}u+=t+i});for(let e of r){if(e===o)continue;let t=c[e-1];t.star=!0,t.len=Math.min(1,t.len+.16+t.seed*.2)}return c}const c=e=>e.kind===`author`,l=t=>Math.floor((t-1)/e.step),u={};function d(t){let n=t.starred&&e.stars.find(e=>l(e)===l(t.no))||0;return u[t.kind]?.skip!==n&&(u[t.kind]={skip:n,list:s(r[t.kind],n)}),u[t.kind].list}const f=(e,t=e.no)=>{let n=d(e);return n[Math.min(t,n.length)-1]},p=e=>Math.max(r[e.kind].total,e.no),m=e=>c(e)?e.works.filter(t=>t!==e.no).map(t=>f(e,t)):[];function h(e,t=e.len){let n=e.s*o,r=Math.sin(n),i=Math.cos(n),a=t/Math.hypot(r/418,i/700),s=500+e.s*15,c=912-(1-e.s*e.s)*7,l=a*(.16+.2*Math.abs(e.s));return[s,c,s+r*a*.06,c-l,s+r*a*.56,c-i*a*.56-l*.62,s+r*a,c-i*a]}const g=(e,t)=>{let n=1-t,r=n*n*n,i=3*n*n*t,a=3*n*t*t,o=t*t*t;return[r*e[0]+i*e[2]+a*e[4]+o*e[6],r*e[1]+i*e[3]+a*e[5]+o*e[7]]};function _(e,t){e.moveTo(t[0],t[1]),e.bezierCurveTo(t[2],t[3],t[4],t[5],t[6],t[7])}function v(e,t,n,r,i=.16){e.beginPath();for(let a=0;a<4;a++){let o=a*Math.PI/2-Math.PI/2,s=o+Math.PI/4,c=o+Math.PI/2;a||e.moveTo(t+Math.cos(o)*r,n+Math.sin(o)*r),e.quadraticCurveTo(t+Math.cos(s)*r*i,n+Math.sin(s)*r*i,t+Math.cos(c)*r,n+Math.sin(c)*r)}e.closePath(),e.fill()}function y(e,r=`#000`){let i=document.createElement(`canvas`);i.width=t*e,i.height=n*e;let a=i.getContext(`2d`,{willReadFrequently:!1});return a.fillStyle=r,a.fillRect(0,0,i.width,i.height),a.scale(e,e),[i,a]}const b=`#f00`,x=`#0f0`,S=`#00f`,C=`rgb(168,0,0)`;function w(e){let[t,n]=y(e),r=[64,286,530,752],i={0:(e,t)=>{n.ellipse(e+69,t+63,69,63,0,0,7)},2:(e,t)=>{n.moveTo(e,t+49.68),n.bezierCurveTo(e+138*.02,t-16.56,e+138,t-16.56,e+138,t+45.54),n.bezierCurveTo(e+138,t+126*.66,e+13.8,t+78.12,e,t+126),n.lineTo(e+138+23,t+126)},6:(e,t)=>{let r=39.69,i=t+126-r;n.moveTo(e+113.16,t-23*.1),n.bezierCurveTo(e+41.4,t+126*.1,e,t+45.36,e,i),n.ellipse(e+69,i,69,r,0,Math.PI,-Math.PI,!0)}};return[2,0,2,6].forEach((e,t)=>{[[46,1],[39.5,0],[29,1],[22.5,0],[12,1],[5.5,0]].forEach(([a,o])=>{n.beginPath(),i[e](r[t]+23,1033),n.lineWidth=a,n.lineJoin=`miter`,n.miterLimit=8,n.strokeStyle=o?x:`#000`,n.stroke()})}),t}function T(e,t,n,r){e.save(),e.translate(t,n),e.scale(r/64,r/64),e.save(),e.translate(32,36),e.scale(1.3,1.3),e.translate(-33,-32),e.fill(new Path2D(`M30.7 21.4C27 18.6 21.6 17.4 16.8 18.2c-.95.16-1.65 1-1.65 1.95v22.8c0 1.2 1.07 2.1 2.25 1.9 4.3-.72 9.55-.2 13.25 2.05zM33.3 21.4C37 18.6 42.4 17.4 47.2 18.2c.95.16 1.65 1 1.65 1.95v22.8c0 1.2-1.07 2.1-2.25 1.9-4.3-.72-9.55-.2-13.25 2.05z`)),e.restore(),e.restore()}function E(e,t,n,r,a,o=500,s=`left`,c=0){e.font=`${o} ${a}px ${i}`,e.textAlign=s,e.letterSpacing=c+`px`,e.fillText(t,n,r)}function D(e,t,n,r,a,o){e.letterSpacing=`0px`,e.textAlign=`left`;let s=(t,n)=>(e.font=`600 ${n}px ${i}`,e.measureText(t).width);e.font=`500 30px ${i}`;let c=n?e.measureText(n).width+14:0,l=(e,n,r)=>{let i=e;for(;i>n&&s(t,i)>r;)i--;return s(t,i)<=r&&i},u=(t,n,i=0)=>{let o=s(t,n);return e.fillText(t,r,a+i),o+14},d=l(48,n?36:34,o-c),f=!d&&n&&l(44,34,o),p=0;if(d)p=u(t,d);else if(f)u(t,f,-42);else{let e=[...t],n=e.length;for(;n>1&&s(e.slice(0,n).join(``),34)>o;)n--;let r=e.slice(n);if(s(r.join(``),34)+c>o){for(;r.length&&s(r.join(``)+`…`,34)+c>o;)r.pop();r.push(`…`)}u(e.slice(0,n).join(``),34,-42),p=u(r.join(``).trim(),34)}e.fillStyle=C,E(e,n,r+p,a,30,500)}function O(e,t,n,r){e.font=`500 29px ${i}`,e.letterSpacing=`0px`;let a=[...t],o=t=>e.measureText(t).width<=r;if(o(n(t)))return n(t);for(;a.length>1&&!o(n(a.join(``)+`…`));)a.pop();return n(a.join(``)+`…`)}const k=[1,.7,.86,.58];function A(e,t,n,r,i){let o=k.length*5,s=a(i*977+5),c=s()*Math.PI,l=Array.from({length:o},(e,i)=>{let a=k[i%k.length],l=c+(i+(s()-.5)*.32)/o*Math.PI*2,u=r*a*(1-s()*.16);return[t+Math.cos(l)*u,n+Math.sin(l)*u,a]}),u=(r,i)=>l.forEach(([a,o,s])=>{e.strokeStyle=i,e.lineWidth=r*(.7+.3*s),e.beginPath(),e.moveTo(t,n),e.lineTo(a,o),e.stroke()});e.fillStyle=`#000`,e.beginPath(),e.arc(t,n,15,0,7),e.fill(),u(4.6,`#000`),u(2,S),e.fillStyle=S,l.forEach(([t,n,r])=>{e.beginPath(),e.arc(t,n,r>.95?4.4:2+r*1.4,0,7),e.fill()}),v(e,t,n,Math.min(36,r*.5))}const j=[`NovelAI V5`,`Anima`,`SDXL`,`MOSS-Image`,`NovelAI V3`,`Illustrious`,`Flux`,`NovelAI V4.5`,`Krea2`,`NoobAI`,`NovelAI V4`,`Qwen-Image`,`NewBie`];function M(e){let[t,n]=y(e);n.fillStyle=x,n.textBaseline=`middle`,n.textAlign=`center`,n.letterSpacing=`0px`,n.font=`600 21px ${i}`;for(let e=0,t=224;t<1060;e++,t+=37){let r=-Math.PI*t+e*61,i=e*5,a=(e,i)=>{let a=(r+e/2)/t;r+=e;let o=500+Math.sin(a)*t,s=912-Math.cos(a)*t;o<-20||o>1020||s<-20||s>1010||(n.save(),n.translate(o,s),n.rotate(a),i(),n.restore())};for(;r<Math.PI*t;){let e=j[i++%j.length];for(let t of e)a(n.measureText(t).width+4.5,()=>n.fillText(t,0,0));a(46,()=>v(n,0,0,6.5))}}return t}function N(e,i){let[a,o]=y(i);o.lineCap=`round`;let s=d(e),{line:l}=r[e.kind];for(let e of[...s].sort((e,t)=>e.seed-t.seed)){let t=e.star?255:58*l+(e.seed*7.13%1)**1.5*185/l;o.lineWidth=(e.star?1.5:.85)*l,o.strokeStyle=`rgb(${t},0,0)`,o.beginPath(),_(o,h(e)),o.stroke()}for(let e of s){let t=h(e);e.star?(o.fillStyle=x,v(o,t[6],t[7],9+e.seed*7)):(o.fillStyle=b,o.beginPath(),o.arc(t[6],t[7],(1+e.seed*1.5)*l,0,7),o.fill())}o.globalCompositeOperation=`lighter`,o.drawImage(w(i),0,0,t,n),o.globalCompositeOperation=`source-over`,o.fillStyle=x,o.fillRect(498.9,908,2.2,492);let[u,f]=y(i/2,`rgb(255,128,128)`);f.lineCap=`round`,f.lineWidth=9;for(let t=0;t<s.length;t+=c(e)?1:3){let e=h(s[t],Math.min(1.03,s[t].len+.1)),n=g(e,0);for(let r=1;r<=12;r++){let i=g(e,r/12),a=Math.atan2(i[1]-n[1],i[0]-n[0])*2;f.strokeStyle=`rgb(${128+127*Math.cos(a)},${128+127*Math.sin(a)},${(s[t].s*.5+.5)*255})`,f.beginPath(),f.moveTo(n[0],n[1]),f.lineTo(i[0],i[1]),f.stroke(),n=i}}return{lines:a,flow:u}}function P(e,r){let{lines:i,flow:a}=N(e,r),o=i.getContext(`2d`),s=f(e),l=c(e),u=l?112:30,d=l?.93:1,g=h(s,d);if(l)for(u=Math.min(u,40+Math.max(0,1002-g[7])*.5);d>.5&&(g[6]<40+u||g[6]>960-u);)g=h(s,d-=.01);o.globalCompositeOperation=`source-over`,o.lineCap=`round`;for(let t of m(e)){let e=h(t,Math.max(t.len,.7));o.strokeStyle=`#000`,o.lineWidth=6,o.beginPath(),_(o,e),o.stroke(),o.strokeStyle=S,o.lineWidth=2.2,o.beginPath(),_(o,e),o.stroke(),o.fillStyle=`#000`,v(o,e[6],e[7],22,.3),o.fillStyle=S,v(o,e[6],e[7],15)}o.strokeStyle=`#000`,o.lineWidth=9,o.beginPath(),_(o,g),o.stroke(),o.strokeStyle=S,o.lineWidth=3.6,o.beginPath(),_(o,g),o.stroke();let[x,w]=[g[6],g[7]];l?A(o,x,w,u,e.no):(o.fillStyle=`#000`,v(o,x,w,40,.3),o.fillStyle=S,v(o,x,w,30));let[O,k]=y(r);k.drawImage(M(r),0,0,t,n),k.fillStyle=b,T(k,58,58,52),E(k,`法典图鉴`,122,98,31,600,`left`,1),E(k,`合订本`,936,98,31,500,`right`,1);let j=e.uid?`#${e.uid}`:``;D(k,j&&e.name.endsWith(` `+j)?e.name.slice(0,-j.length-1):e.name,j,64,1292,408),k.fillStyle=b;let P=l?`篇`:`页`;return E(k,`第 ${e.no} ${P}`,936,1292,48,600,`right`),k.fillStyle=C,E(k,l?`作者 · 投稿 ${e.works.length} 篇`:`读者 · ${+s.date.slice(0,2)} 月 ${+s.date.slice(3)} 日加入`,64,1338,27,500),E(k,`共 ${p(e)} ${P}`,936,1338,27,500,`right`),{mask:i,ink:O,flow:a}}function F(t,n){let[i,a]=y(n),[o,s]=y(n),[l]=y(n/2,`rgb(1,128,128)`),u=d(t),h=f(t),g=m(t),_=/* @__PURE__ */ new Set([h,...g]),w=c(t)?e.months.flatMap(([e,t])=>Array.from({length:Math.ceil(t/36)},(n,r)=>[r?``:e,Math.min(36,t-r*36)])):e.days,D=Math.min(40,915/w.length),k=D/28.6,A=768/Math.max(...w.map(([,e])=>e)),j=/* @__PURE__ */ new Map,M=0,N=``,P;w.forEach(([e,t],n)=>{let r=176+n*D,i=M;for(e&&(N=[e,r],P=!1);M<i+t;M++)j.set(u[M],[168+(M-i+.5)*A,r+10*k]),P||=_.has(u[M]);w[n+1]?.[0]!==``&&(s.fillStyle=P?b:`rgb(150,0,0)`,E(s,N[0],64,N[1]+10*k+7,20,P?700:500))});for(let e of u){if(_.has(e))continue;let[t,n]=j.get(e);if(e.star)a.fillStyle=x,v(a,t,n,10.5*k);else{a.fillStyle=`rgb(${165+e.seed*90},0,0)`;let r=(13+e.seed*7)*k;a.fillRect(t-.9*k,n-r/2,1.8*k,r)}}for(let e of g){let[t,n]=j.get(e);a.fillStyle=`#000`,v(a,t,n,19*k,.4),a.fillStyle=S,v(a,t,n,14*k)}let[F,I]=j.get(h);a.fillStyle=`#000`,a.beginPath(),a.arc(F,I,23,0,7),a.fill(),a.fillStyle=S,a.fillRect(F-1.8,I-27,3.6,54),v(a,F,I,21),s.fillStyle=b,T(s,58,58,52),E(s,`法典图鉴`,122,98,31,600,`left`,1),E(s,`2026 合订本`,936,98,31,500,`right`,1);let L=c(t),R=L?g.length?`${t.works.length} 篇`:`第 ${t.no} 篇`:`第 ${t.no} 页`;a.fillStyle=S,a.fillRect(74.4,1134,3.2,48),v(a,76,1158,18),E(s,O(s,t.name,e=>`${e} · ${R}`,828),108,1168,29,500),a.fillStyle=b,[22,28,20].forEach((e,t)=>a.fillRect(66+t*9,1210-e/2,2.4,e));let z=L?`${p(t)} 篇投稿`:`${p(t)} 位读者`;E(s,z,108,1220,29,500);let B=108+s.measureText(z).width+48;return a.fillStyle=x,v(a,B+12,1210,15),E(s,`${r[t.kind].stars.length} ${L?`篇精选`:`位作者`}`,B+44,1220,29,500),a.fillStyle=x,a.fillRect(64,1260,872,2),s.fillStyle=C,E(s,`2026 年 12 月 31 日 24:00 装订`,64,1308,25,500),E(s,`naitag.com · novelai.quicktagcloud.com`,64,1344,25,500),{mask:i,ink:o,flow:l}}var I=class{constructor(e){this.canvas=e;let t=this.gl=e.getContext(`webgl2`,{alpha:!0,premultipliedAlpha:!0,antialias:!1,preserveDrawingBuffer:!0});if(!t)throw Error(`webgl2 unavailable`);let n=this.prog=t.createProgram();for(let[e,r]of[[t.VERTEX_SHADER,`#version 300 es
in vec2 p; out vec2 v; void main(){ v=p*.5+.5; gl_Position=vec4(p,0.,1.); }`],[t.FRAGMENT_SHADER,`#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D uMask,uInk,uFlow;
uniform vec2 uTilt; uniform float uDark,uOpen,uGold,uBack;
const vec2 S=vec2(1000.,1400.);
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
vec3 spectrum(float x){ return .5+.5*cos(6.28318*(x+vec3(0.,.33,.67))); }
vec3 ramp(vec3 a,vec3 b,vec3 c,vec3 d,vec3 e,float x){
  x=abs(mod(x+1.,2.)-1.)*4.;            // 到头折返，倾斜时颜色来回流动，不会跳
  return x<1.?mix(a,b,x):x<2.?mix(b,c,x-1.):x<3.?mix(c,d,x-2.):mix(d,e,x-3.); }
vec3 night(float x){ return ramp(vec3(1.,.74,.56),vec3(1.,.55,.68),vec3(.74,.54,1.),vec3(.48,.60,1.),vec3(.62,.93,.98),x); }
vec3 day(float x){ return ramp(vec3(.93,.38,.27),vec3(.86,.20,.47),vec3(.50,.24,.86),vec3(.23,.28,.88),vec3(.05,.55,.76),x); }
float rbox(vec2 p,vec2 b,float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
void main(){
  vec2 uv=vec2(v.x,1.-v.y), P=uv*S;
  float edge=rbox(P-S*.5,S*.5,46.), aa=fwidth(edge);
  float alpha=1.-smoothstep(-aa,aa*.2,edge);
  if(alpha<=0.){ o=vec4(0.); return; }

  // 视线和灯的半角在卡面上的投影：倾斜、位置都会改变它，反光由此滑动
  vec2 Hx=uTilt*1.15+(uv-vec2(.5,.42))*vec2(.62,.8)+vec2(.10,-.16);
  vec2 Lx=normalize(uTilt*1.4+vec2(-.55,-.85));

  vec3 m=texture(uMask,uv).rgb;
  float ink=texture(uInk,uv).r;
  vec3 fl=texture(uFlow,uv).rgb;
  float ang=atan(fl.g*2.-1.004,fl.r*2.-1.004)*.5;
  vec2 T=vec2(cos(ang),sin(ang)), N=vec2(-T.y,T.x);
  float t=fl.b;

  // 展开：从书脊往外长
  vec2 q=(P-vec2(500.,905.)); q.y*=.62;
  float rad=length(q)/440.;
  float below=smoothstep(960.,1000.,P.y)*(1.-uBack);
  float reach=mix(rad,(P.x+P.y*.25)/1350.*.9+.25,max(below,uBack));
  reach=mix(reach,.80+uv.x*.32,smoothstep(170.,130.,P.y)*(1.-uBack));
  float front=uOpen*1.35;
  float shown=uOpen>.995?1.:smoothstep(front,front-.16,reach);
  float lead=smoothstep(.2,0.,abs(front-.08-reach))*step(uOpen,.995)*step(.001,uOpen);
  m.rg*=shown;
  float goldShown=uBack>.5?smoothstep(0.,.4,uGold):smoothstep(uGold*1.3,uGold*1.3-.12,rad);
  m.b*=goldShown;

  // ---- 卡纸 ----
  float grain=noise(P*1.7)*.5+noise(P*.8+7.)*.5-.5;
  float heart=exp(-dot((P-vec2(500.,870.))/vec2(300.,250.),(P-vec2(500.,870.))/vec2(300.,250.)))*(1.-uBack);
  vec3 stock;
  float sheenA=dot(uv-.5,vec2(.55,.85))+dot(uTilt,vec2(.9,1.1));
  if(uDark>.5){
    vec3 a=vec3(.034,.038,.092), b=vec3(.096,.068,.190), c=vec3(.026,.024,.060);
    stock=mix(a,b,smoothstep(.05,.66,uv.y)); stock=mix(stock,c,smoothstep(.66,1.,uv.y));
    stock+=heart*mix(vec3(.13,.09,.32),vec3(.36,.19,.34),smoothstep(.3,1.,heart))*uOpen;
    stock+=.05*exp(-pow((sheenA-.12)*3.4,2.))*vec3(.62,.66,1.);
    stock*=1.+grain*.16;
  }else{
    vec3 a=vec3(.945,.950,.995), b=vec3(.992,.955,.955), c=vec3(.965,.950,.992);
    stock=mix(a,b,smoothstep(.0,.62,uv.y+.18*(uv.x-.5))); stock=mix(stock,c,smoothstep(.6,1.,uv.y));
    vec3 pearl=night(sheenA*.85+.45+noise(P*.0035)*.35);
    stock*=mix(vec3(1.),.72+.30*pearl,.50);
    stock+=.05*exp(-pow((sheenA-.12)*3.,2.));
    stock=mix(stock,vec3(1.,.985,.97),heart*.55*uOpen);
    stock*=1.+grain*.035;
  }

  // 星屑 / 珠光粉
  vec3 dust=vec3(0.);
  for(int i=0;i<2;i++){
    vec2 cs=i==0?vec2(5.5):vec2(9.), id=floor(P/cs), c=fract(P/cs)-.5;
    float h=hash(id+float(i)*17.3);
    if(h>.86){
      float a=h*917.; vec2 nd=vec2(cos(a),sin(a))*(.15+.75*fract(h*77.7));
      float g=exp(-dot(Hx*1.25-nd,Hx*1.25-nd)*26.);
      float d=smoothstep(.34,.0,length(c-(vec2(fract(h*31.),fract(h*57.))-.5)*.5));
      dust+=g*d*mix(vec3(1.),spectrum(h*41.),.45);
    }
  }
  // 背面左侧是日期，星尘落在旁边会看成小数点
  if(uBack>.5) dust*=smoothstep(.155,.175,uv.x);
  stock+=dust*(uDark>.5?.62:.0);
  stock+=dust*(1.-uDark)*.05;

  // ---- 暗纹：和卡纸同色的光油，斜着看才亮 ----
  float pat=texture(uInk,uv).g*(1.-uBack);
  if(pat>.003){
    vec2 pe=1.2/S;
    float bevel=dot(vec2(texture(uInk,uv+vec2(pe.x,0.)).g-texture(uInk,uv-vec2(pe.x,0.)).g,texture(uInk,uv+vec2(0.,pe.y)).g-texture(uInk,uv-vec2(0.,pe.y)).g),Lx);
    float sweep=exp(-pow((dot(uv-.5,vec2(.75,.95))+dot(uTilt,vec2(1.5,1.7))-.05)*2.6,2.));
    // 避开文字、数字和书页，下半张留干净；金星落定时一圈圈荡出去
    vec3 near5=textureLod(uMask,uv,5.).rgb;
    float quiet=(1.-smoothstep(900.,985.,P.y))*(1.-clamp(textureLod(uInk,uv,5.2).r*9.,0.,1.))*(1.-clamp((near5.r*1.6+near5.g*2.+near5.b*2.)*2.2,0.,.92));
    quiet*=uGold>.995?1.:smoothstep(rad*.55-.05,rad*.55+.12,uGold);
    vec3 pc=uDark>.5?night(uv.x*.92+.04+dot(uTilt,vec2(.3,.2))):day(uv.x*.92+.04+dot(uTilt,vec2(.3,.2)));
    if(uDark>.5) stock+=pat*quiet*(pc*(.045+.200*sweep)+bevel*(.04+.12*sweep));
    else stock=mix(stock,pc,pat*quiet*(.065+.22*sweep))+bevel*pat*quiet*.07;
  }

  // ---- 浮雕：箔压进纸里 ----
  vec2 e=1.6/S;
  #define HH(d) dot(textureLod(uMask,uv+d,1.2).rgb,vec3(.25,1.,1.))
  vec2 gr=vec2(HH(vec2(e.x,0.))-HH(vec2(-e.x,0.)),HH(vec2(0.,e.y))-HH(vec2(0.,-e.y)));
  float relief=dot(gr,Lx);
  float near=clamp(HH(vec2(0.)),0.,1.)*max(shown,m.b);
  stock*=1.-clamp(relief,-1.,1.)*(uDark>.5?.5:.10)*near;

  // ---- 细线箔：垂直于灯的线最亮，角度一变亮带就扫过去 ----
  float along=dot(T,Hx), across=dot(N,Hx);
  float band=mix(exp(-along*along*13.),.55+.45*exp(-along*along*8.),uBack);
  float phase=mix(t*.92+.04+across*.34+rad*.06,uv.x*.92+.04+dot(uTilt,vec2(.22,.16)),uBack);
  float root=max(uBack,smoothstep(.02,.42,rad));
  vec3 foil;
  if(uDark>.5){
    vec3 c0=night(phase);
    foil=c0*(.66+.56*band)*mix(.60,1.,root)+mix(c0,spectrum(across*2.2+t*1.4),.35)*pow(band,3.)*.34;
    foil+=vec3(1.,.93,.9)*pow(band,9.)*.30*root;
    foil+=lead*vec3(1.,.86,.72)*1.2;
  }else{
    vec3 c0=day(phase);
    foil=mix(c0*.74,c0*1.06+.07,band);
    foil=mix(foil,vec3(.95,.42,.52),lead*.8);
  }
  // ---- 平箔：数字、书脊、别人的星，颜色和上面的书页左右对齐 ----
  float fb=exp(-pow(dot(uv-.5,vec2(.9,.5))*1.5+dot(uTilt,vec2(1.6,1.2)),2.)*5.);
  float fx=uv.x*.92+.04+dot(uTilt,vec2(.22,.16));
  vec3 flat_=uDark>.5? mix(night(fx),vec3(.94,.94,1.),.34)*(.74+.42*fb)+relief*.45
                     : mix(day(fx)*.78,day(fx)*1.05+.06,fb)+relief*.22;
  // ---- 金：我的那一页 ----
  float gb=exp(-pow(dot(uv-.5,vec2(.4,1.1))+dot(uTilt,vec2(1.3,1.7)),2.)*7.);
  vec3 gold=mix(uDark>.5?vec3(.93,.66,.26):vec3(.80,.50,.10),uDark>.5?vec3(1.,.93,.74):vec3(.98,.78,.38),clamp(gb+relief*.6,0.,1.));

  vec3 col=stock;
  if(uDark>.5){
    // 金页的微光
    float halo=textureLod(uMask,uv,4.5).b*goldShown+textureLod(uMask,uv,6.).b*goldShown*.8;
    col+=halo*vec3(.95,.55,.20)*.55;
  }
  col=mix(col,foil,clamp(m.r*(uDark>.5?1.:1.05),0.,1.));
  col=mix(col,flat_,m.g);
  col=mix(col,gold,m.b);
  vec3 inkCol=uDark>.5?vec3(.93,.93,.985):vec3(.150,.125,.300);
  col=mix(col,inkCol,ink*shown);

  // ---- 卡边 ----
  float rim=smoothstep(-5.,-2.2,edge);
  vec3 rimCol=uDark>.5?mix(vec3(.50,.40,.30),vec3(1.,.86,.62),fb):mix(vec3(.93,.86,.90),vec3(1.),fb);
  col=mix(col,rimCol,rim*.85);
  o=vec4(col*alpha,alpha);
}`]]){let i=t.createShader(e);if(t.shaderSource(i,r),t.compileShader(i),!t.getShaderParameter(i,t.COMPILE_STATUS))throw Error(t.getShaderInfoLog(i));t.attachShader(n,i)}t.linkProgram(n),t.useProgram(n),t.bindBuffer(t.ARRAY_BUFFER,t.createBuffer()),t.bufferData(t.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),t.STATIC_DRAW);let r=t.getAttribLocation(n,`p`);t.enableVertexAttribArray(r),t.vertexAttribPointer(r,2,t.FLOAT,!1,0,0),this.u={},[`uMask`,`uInk`,`uFlow`,`uTilt`,`uDark`,`uOpen`,`uGold`,`uBack`].forEach(e=>this.u[e]=t.getUniformLocation(n,e)),this.tex=[`uMask`,`uInk`,`uFlow`].map((e,n)=>(t.uniform1i(this.u[e],n),t.createTexture())),this.aniso=t.getExtension(`EXT_texture_filter_anisotropic`)}load({mask:e,ink:t,flow:n}){let r=this.gl;[e,t,n].forEach((e,t)=>{r.activeTexture(r.TEXTURE0+t),r.bindTexture(r.TEXTURE_2D,this.tex[t]),r.texImage2D(r.TEXTURE_2D,0,r.RGBA,r.RGBA,r.UNSIGNED_BYTE,e),r.generateMipmap(r.TEXTURE_2D),r.texParameteri(r.TEXTURE_2D,r.TEXTURE_MIN_FILTER,r.LINEAR_MIPMAP_LINEAR),r.texParameteri(r.TEXTURE_2D,r.TEXTURE_WRAP_S,r.CLAMP_TO_EDGE),r.texParameteri(r.TEXTURE_2D,r.TEXTURE_WRAP_T,r.CLAMP_TO_EDGE),this.aniso&&r.texParameterf(r.TEXTURE_2D,this.aniso.TEXTURE_MAX_ANISOTROPY_EXT,8)})}render({tilt:e=[0,0],dark:t,open:n=1,gold:r=1,back:i=0}){let{gl:a,u:o,canvas:s}=this;a.viewport(0,0,s.width,s.height),a.uniform2f(o.uTilt,e[0],e[1]),a.uniform1f(o.uDark,+!!t),a.uniform1f(o.uOpen,n),a.uniform1f(o.uGold,r),a.uniform1f(o.uBack,+!!i),a.clearColor(0,0,0,0),a.clear(a.COLOR_BUFFER_BIT),a.drawArrays(a.TRIANGLES,0,3)}release(){this.gl.getExtension(`WEBGL_lose_context`)?.loseContext()}};const L=[[1,.74,.56],[1,.55,.68],[.74,.54,1],[.48,.6,1],[.62,.93,.98]],R=[[.93,.38,.27],[.86,.2,.47],[.5,.24,.86],[.23,.28,.88],[.05,.55,.76]],z=(e,t,n)=>e+(t-e)*n;var B=class{constructor(e){this.canvas=e}load({mask:e,ink:t}){this.art=[e,t]}render({dark:e,back:t=0}){if(!this.art)return;let{width:n,height:r}=this.canvas,i=this.canvas.getContext(`2d`),[a,o]=this.art.map(e=>{let t=document.createElement(`canvas`);t.width=n,t.height=r;let i=t.getContext(`2d`,{willReadFrequently:!0});return i.drawImage(e,0,0,n,r),i.getImageData(0,0,n,r).data});this.art=null;let s=i.createImageData(n,r),c=s.data,l=e?L:R,[u,d,f]=e?[[.034,.038,.092],[.096,.068,.19],[.026,.024,.06]]:[[.945,.95,.995],[.992,.955,.955],[.965,.95,.992]],p=e?[.97,.8,.5]:[.89,.64,.24],m=e?[.93,.93,.985]:[.15,.125,.3];for(let e=0,i=0;e<r;e++){let s=e/r,h=s<.64?u:d,g=s<.64?d:f,_=s<.64?s/.64:(s-.64)/.36;for(let e=0;e<n;e++,i+=4){let r=Math.min(3.999,e/n*3.7+.15),u=r|0,d=t?0:o[i+1]/255*.1*Math.max(0,1-Math.max(0,s-.64)*16);for(let e=0;e<3;e++){let t=z(l[u][e],l[u+1][e],r-u),n=z(z(h[e],g[e],_),t,d);n=z(n,t,a[i]/255),n=z(n,t,a[i+1]/255),n=z(n,p[e],a[i+2]/255),c[i+e]=z(n,m[e],o[i]/255)*255}c[i+3]=255}}i.putImageData(s,0,0),i.globalCompositeOperation=`destination-in`,i.fillStyle=`#000`,i.beginPath(),i.roundRect(0,0,n,r,n*.046),i.fill(),i.globalCompositeOperation=`source-over`}release(){}};function V(e){try{return new I(e)}catch{let t=e.cloneNode();return e.replaceWith(t),new B(t)}}function H(e){let t=`法典图鉴合订本第页共位读者作投稿篇精选年月日加入装订2026 V.-·:#…0123456789`+j.join(``)+e,n=[500,600,700].flatMap(e=>[`Outfit`,`Noto Sans SC`].map(n=>document.fonts.load(`${e} 40px "${n}"`,t))),r=Promise.allSettled(n);return Promise.race([r.then(()=>({})),new Promise(e=>setTimeout(e,2500,{late:r}))])}function U(e,{back:r=!1,width:i=1500,scale:a=1.5,tilt:o=[.12,-.05]}={}){let s=document.createElement(`div`),l=document.createElement(`canvas`);l.width=i,l.height=i*n/t,s.append(l);let u=V(l);u.load((r?F:P)(e,a)),u.render({tilt:o,dark:c(e),back:r});let d=document.createElement(`canvas`);return d.width=l.width,d.height=l.height,d.getContext(`2d`).drawImage(u.canvas,0,0),u.release(),d}function W(e){let t=e.length===1,n=e.map(({card:e,back:n})=>U(e,{back:n,width:t?1500:1200}));if(t)return n[0];let r=document.createElement(`canvas`);r.width=n.reduce((e,t)=>e+t.width,80*(n.length-1)),r.height=n[0].height;let i=r.getContext(`2d`);return n.reduce((e,t)=>(i.drawImage(t,e,0),e+t.width+80),0),r}export{B as FlatFace,n as H,t as W,V as createFace,F as drawBack,P as drawFront,c as isAuthor,H as loadCardFonts,U as renderCard,W as renderSheet};
