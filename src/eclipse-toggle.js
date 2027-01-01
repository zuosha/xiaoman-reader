// 日食昼夜切换按钮（0.1.48）
// 参照 Sergi Zal 的 dark/light toggle 原作，核心实现一比一移植自 wans 分享的
// 《黑白切换按钮副本》完整源码：WebGL 片元着色器逐像素算光照（月面 3D 噪声月海 +
// 60 个程序环形山、滑动滚动、日食遮挡/月相/日冕/钻石环），2600 颗星粒子着色器
// 旋涡（切深色从太阳向外扩散变色、切亮回吸），解析弹簧物理、可拖拽落位、悬停躲/探头。
// 阅读器适配改动：画布为全屏透明层（轨道外只保留溢出光晕/日冕/星粒子，背景透出
// 阅读器界面）；按钮轨道 76×36（手机 68×32）放书架右上角；音效默认关；
// 动画落定后停帧（不常驻耗电），低端机星粒子降档 1300；WebGL 不可用 CSS 兜底。

let current = null;

export function eclipseToggleHtml(dark) {
  return `<button class="eclipse-toggle" id="eclipseToggle" role="switch" aria-checked="${dark}" aria-label="切换深色/浅色" title="深色 / 浅色"><span class="fb-sun"></span><span class="fb-moon"></span></button>`;
}

export function mountEclipseToggle(root, initialDark, onToggle) {
  const btn = root.querySelector('#eclipseToggle') || root;
  if (current) current.destroy();


  /* ============ 常量（原站设计单位） ============ */
  var A = 112, RT = 99, RK = 88, RS = 83, OVER = 11, NCRATER = 48;
  var NSTARS = ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4) ? 1300 : 2600, NBRIGHT = 150;
  var LIGHT = [224, 221, 217], DARK = [18, 19, 23];

  var canvas = document.createElement("canvas");
  canvas.className = "eclipse-gl";
  canvas.setAttribute("aria-hidden", "true");
  document.body.appendChild(canvas);
  var clamp = function (v, lo, hi) { return Math.min(hi === undefined ? 1 : hi, Math.max(lo === undefined ? 0 : lo, v)); };
  var smooth = function (a, b, x) { var t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  function rng(seed) {
    return function () {
      seed = seed + 0x6d2b79f5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  /* 太阳未被月球遮挡的面积比例（两圆交叠解析解） */
  function openFraction(d) {
    if (d >= RK + RS) return 1;
    if (d <= RK - RS) return 0;
    var t1 = RS * RS * Math.acos((d * d + RS * RS - RK * RK) / (2 * d * RS));
    var t2 = RK * RK * Math.acos((d * d + RK * RK - RS * RS) / (2 * d * RK));
    var t3 = 0.5 * Math.sqrt((RK + RS - d) * (d + RS - RK) * (d - RS + RK) * (d + RS + RK));
    return 1 - (t1 + t2 - t3) / (Math.PI * RS * RS);
  }
  function spring(x, v, target, w, z, dt) {
    var a = z * w, b = w * Math.sqrt(1 - z * z), c = x - target, d = (v + a * c) / b;
    var e = Math.exp(-a * dt), cos = Math.cos(b * dt), sin = Math.sin(b * dt);
    return [target + e * (c * cos + d * sin), e * (v * cos - (a * v + w * w * c) / b * sin)];
  }

  /* ============ 着色器 ============ */
  var VERT = "attribute vec2 p; void main(){ gl_Position = vec4(p,0.0,1.0); }";
  var FRAG = [
    "precision highp float;",
    "uniform vec2 uRes, uK, uDir, uOrigin;",
    "uniform float uU, uOpen, uThick, uCor, uBead, uT, uEv, uAda, uGlow, uFull;",
    "uniform mat3 uRot;",
    "uniform vec4 uC[" + NCRATER + "];",
    "const float A=112.0, RT=99.0, RK=88.0, RS=83.0;",
    "const vec2 S=vec2(A,0.0);",
    "const vec3 KEY=vec3(-0.40,0.72,0.567);",
    "float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }",
    "float hash3(vec3 p){ p=fract(p*vec3(0.1031,0.1130,0.1370)); p+=dot(p,p.yzx+33.33); return fract((p.x+p.y)*p.z); }",
    "float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.0-15.0)+10.0);",
    "  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }",
    "float fbm(vec2 p){ float a=0.5,s=0.0; for(int i=0;i<4;i++){ s+=a*noise(p); p=p*2.03+7.1; a*=0.5; } return s; }",
    "float noise3(vec3 x){ vec3 i=floor(x),f=fract(x); vec3 u=f*f*f*(f*(f*6.0-15.0)+10.0);",
    "  return mix(mix(mix(hash3(i),hash3(i+vec3(1,0,0)),u.x),mix(hash3(i+vec3(0,1,0)),hash3(i+vec3(1,1,0)),u.x),u.y),",
    "             mix(mix(hash3(i+vec3(0,0,1)),hash3(i+vec3(1,0,1)),u.x),mix(hash3(i+vec3(0,1,1)),hash3(i+vec3(1,1,1)),u.x),u.y),u.z); }",
    // 像素 p 能看到多少太阳：向太阳中心连线，月球挡住多少
    "float flood(vec2 p){",
    "  if(uOpen*uFull<=0.0) return 0.0;",
    "  vec2 sp=S-p; float ds=length(sp); vec2 dn=sp/max(ds,1e-3);",
    "  float all=asin(min(RS/max(ds,1.0),1.0))*0.63662;",
    "  vec2 kp=uK-p; float along=dot(kp,dn);",
    "  float perp=abs(kp.x*dn.y-kp.y*dn.x);",
    "  float soft=clamp(26.0*length(kp)/max(ds,1.0),6.0,34.0);",
    // 遮挡随月球退到太阳之后平滑消失；用硬 step 会在太阳右侧切出一束锥形亮光
    "  float occ=smoothstep(RK+soft,RK-soft,perp)*smoothstep(-10.0,30.0,along)*smoothstep(ds+RK,ds-RS,along);",
    "  return all*(1.0-occ*0.55);",
    "}",
    "float slot(vec2 p){ p.x-=clamp(p.x,-A,A); return length(p)-RT; }",
    "float shoulder(float c){ return c/pow(1.0+pow(c,3.2),1.0/3.2); }",
    "void main(){",
    "  vec2 p=(gl_FragCoord.xy-uOrigin)/uU;",
    "  float px=1.0/uU, day=smoothstep(0.0,1.0,uOpen);",
    "  vec3 sky=mix(vec3(0.36,0.50,1.0),vec3(0.985,0.99,1.0),day)*(1.0-pow(1.0-uOpen,1.6))*0.90;",
    "  vec3 sun=mix(vec3(1.0,0.40,0.12),vec3(1.0,0.68,0.30),smoothstep(0.0,0.6,uOpen))",
    "          *mix(2.7,1.45,smoothstep(0.0,0.55,uOpen))*uFull;",
    "  float sd=slot(p), inT=smoothstep(px,-px,sd);",
    "  float rs=length(p-S), rk=length(p-uK), x=rk/RK, E=flood(p);",
    "  vec2 kd=(p-uK)/max(rk,1e-3);",
    // 页面与凹槽
    "  float gr=noise(p*0.16)*0.6+noise(p*0.38)*0.4-0.5;",
    "  vec3 alb=vec3(0.875,0.862,0.842)*(1.0+gr*0.018);",
    "  vec2 gd=p-vec2(clamp(p.x,-A,A),0.0); gd/=max(length(gd),1e-3);",
    "  float wall=smoothstep(-15.0,-0.5,sd)*smoothstep(1.6,0.0,sd);",
    "  vec3 n=normalize(vec3(-gd*wall*1.7,1.0));",
    "  float kl=0.60+0.40*max(dot(n,KEY),0.0)/KEY.z;",
    "  float brow=smoothstep(-16.0,5.0,slot(p+KEY.xy*24.0))*inT*smoothstep(0.0,-7.0,sd);",
    "  float under=smoothstep(RK+26.0,RK-22.0,length(p-uK+KEY.xy*30.0));",
    "  float ao=kl*(1.0-0.26*brow)*(1.0-0.05*inT)*(1.0-0.30*under)",
    "          *(1.0-0.38*exp(-max(rk-RK,0.0)/11.0)*inT);",
    "  float low=mix(0.80,0.60,inT*smoothstep(90.0,0.0,rs-RS));",
    "  vec3 col=alb*(sky*ao+sun*E*(low*(1.0+gr*0.10)+wall*max(dot(n.xy,normalize(S-p)),0.0)*0.95));",
    "  vec3 spill=vec3(0.0); float spillA=0.0;",
    // 日冕
    "  vec3 cc=mix(vec3(1.0,0.965,0.92),vec3(0.40,0.54,1.0),smoothstep(1.0,2.2,x));",
    "  float far=0.05+0.60*uGlow, strm=0.0;",
    "  if(uCor>0.0){",
    "    float a=0.10*sin(uT*0.13+x*1.3)*(x-1.0);",
    "    vec2 kr=vec2(kd.x*cos(a)-kd.y*sin(a),kd.x*sin(a)+kd.y*cos(a));",
    "    float ray=fbm(kr*2.4+vec2(uT*0.045,x*0.42-uT*0.08));",
    "    float fine=noise(kr*13.0+vec2(uT*0.09,x*1.1));",
    "    strm=0.55+0.85*smoothstep(0.25,0.8,ray)+0.18*fine*smoothstep(1.0,1.6,x);",
    "    float cor=(0.26+0.60*uGlow)*exp(-(x-1.0)*mix(46.0,20.0,uGlow))",
    "      +(0.30*exp(-(x-1.0)*6.5)*strm+0.035*pow(max(x,1.0),-2.2)*(0.55+strm*0.5))*far;",
    "    vec3 corCol=alb*cc*cor*uCor*mix(0.80,0.88,inT)*(1.0+gr*0.12)*(1.0+wall*(dot(n.xy,-kd)*0.55-0.42));",
    "    col+=corCol; spill+=corCol; spillA=max(spillA,clamp(cor*uCor*1.6,0.0,1.0));",
    "  }",
    // 太阳灯盘
    "  float inS=smoothstep(px,-px,rs-RS)*inT, off=max(rs-RS,0.0);",
    "  vec3 sf=mix(vec3(1.42,0.60,0.10),vec3(2.7,2.10,1.02),pow(max(1.0-rs*rs/(RS*RS),0.0),0.36));",
    "  sf*=mix(vec3(3.2,2.0,1.1),vec3(1.0),smoothstep(0.0,0.35,uOpen))",
    "     *mix(vec3(0.050,0.020,0.012),vec3(1.0),pow(uFull,1.6));",
    "  col*=1.0-0.30*exp(-abs(rs-RS-1.6)/1.5)*inT*day*(1.0-inS);",
    "  col=mix(col,sf,inS);",
    "  float seen=clamp(E/max(asin(min(RS/max(rs,1.0),1.0))*0.63662,1e-3),0.0,1.0);",
    "  vec3 halo=vec3(1.0,0.56,0.20)*(exp(-off/24.0)*0.22+exp(-off/95.0)*0.12)",
    "      *seen*(1.0-inS)*smoothstep(0.0,0.2,uOpen)*uFull;",
    "  col+=halo; spill+=halo; spillA=max(spillA,clamp((halo.r+halo.g)*1.4,0.0,1.0));",
    // 月球
    "  float inK=smoothstep(px,-px,rk-RK);",
    "  if(inK>0.0){",
    "    vec2 q=(p-uK)/RK; float r2=dot(q,q), z=sqrt(max(1.0-r2,0.0004));",
    "    vec3 nw=normalize(vec3(q,z)), nl=uRot*nw;",
    "    float n1=noise3(nl*2.1+11.0), n2=noise3(nl*5.3+3.0), n3=noise3(nl*13.0);",
    "    float mare=smoothstep(0.42,0.62,n1*0.70+n2*0.30), al=1.0;",
    "    vec3 g=vec3(0.0);",
    "    for(int i=0;i<" + NCRATER + ";i++){",
    "      vec3 v=nw-uC[i].xyz; float d2=dot(v,v), r=uC[i].w;",
    "      if(d2<r*r*4.0){",
    "        float d=sqrt(d2)/r, aa=(d-0.70)/0.30, bb=(d-1.16)/0.22;",
    "        g+=v/(d*r+1e-4)*(exp(-aa*aa)-0.20*exp(-bb*bb))*clamp(r*2.6,0.25,0.8);",
    "        al*=1.0-0.17*smoothstep(1.02,0.62,d)*clamp(r*2.6,0.25,0.8);",
    "      }",
    "    }",
    "    g-=nw*dot(g,nw);",
    "    vec3 nn=normalize(nw-g*smoothstep(0.0,0.30,z));",
    "    vec3 ma=vec3(0.79,0.778,0.762)*mix(1.0,0.68,mare)*al*(0.92+0.16*n3);",
    "    float hemi=0.5+0.5*dot(nn,normalize(vec3(-0.15,0.50,0.85)));",
    "    vec3 m=ma*sky*(0.17+0.42*hemi*hemi+0.34*max(dot(nn,KEY),0.0)+vec3(0.17,0.15,0.13)*max(-nn.y,0.0));",
    "    float ds=length(S-uK), mid=0.5*(max(ds-RS,RK)+ds+RS);",
    "    vec3 L=vec3(uDir*mid/RK,mix(-0.34,0.40,smoothstep(105.0,224.0,ds)))-nw;",
    "    float dl=length(L); L/=dl;",
    "    float lam=smoothstep(-0.10,1.05,dot(nn,L))*smoothstep(-0.22,0.20,dot(nw,L));",
    "    m+=ma*mix(sun,vec3(dot(sun,vec3(0.34))),0.30*day)*lam",
    "      *(1.0-exp(-uThick/14.0))*4.6/(0.55+dl*dl*0.34);",
    "    m+=ma*vec3(0.0098,0.0118,0.0180)",
    "      *(0.08+1.10*max(dot(nn,normalize(vec3(-0.50,0.62,0.60))),0.0))*(1.0-uAda)*uCor;",
    "    float ed=1.0-sqrt(r2);",
    "    m+=cc*(exp(-ed*60.0)*(0.10+0.40*uGlow)+exp(-ed*9.0)*0.022*far)*uCor*strm;",
    "    col=mix(col,m,inK);",
    "  }",
    // 钻石环亮珠
    "  if(uBead*uFull>0.0){",
    "    vec2 b=p-(uK+uDir*(RK+0.8)); float bd2=dot(b,b);",
    "    float core=exp(-bd2/380.0)*4.0+1.1/pow(1.0+bd2/1700.0,1.4)+0.30/pow(1.0+bd2/13000.0,1.5);",
    "    float arc=exp(-abs(rk-RK-0.4)/5.0)*exp(-max(1.0-dot(kd,uDir),0.0)*10.0);",
    "    vec3 beadCol=(vec3(1.0,0.80,0.56)*core+vec3(1.0,0.24,0.03)*(arc*1.6+0.30/pow(1.0+bd2/38000.0,1.5)))*uBead*uFull;",
    "    col+=beadCol; spill+=beadCol; spillA=max(spillA,clamp(core*uBead*uFull,0.0,1.0));",
    "  }",
    "  col+=alb*vec3(0.0030,0.0035,0.0056)*mix(1.0,0.50,inT*(1.0-wall))*pow(kl,2.2)*(1.0-inK)*(1.0-0.5*uAda);",
    "  col*=uEv;",
    "  float alpha=max(max(inT,inK),spillA);",
    "  col=mix(spill,col,clamp(max(inT,inK)+spillA*0.0,0.0,1.0));",
    "  col=pow(vec3(shoulder(col.r),shoulder(col.g),shoulder(col.b)),vec3(1.0/2.2));",
    "  gl_FragColor=vec4(col*alpha+(hash(gl_FragCoord.xy+fract(uT)*61.0)+hash(gl_FragCoord.xy*1.7+9.1)-1.0)/255.0*alpha,alpha);",
    "}"
  ].join("\n");

  var STAR_VERT = [
    "precision highp float;",
    "attribute vec4 a; attribute float f;",
    "uniform vec2 uRes, uOff; uniform float uU, uT;",
    "varying vec3 vC; varying vec4 vS; varying vec4 vP; varying vec3 vG;",
    "const vec2 S=vec2(112.0,0.0);",
    "vec2 path(float f){",
    "  vec2 d=(a.xy*0.5*uRes-uOff)/uU-S;",
    "  float k=1.0-clamp(f,0.0,1.0), e=1.0-pow(k,2.7);",
    "  float w=atan(d.y,d.x)-(2.45+0.22*a.z)*pow(k,1.8);",
    "  w+=0.10*sin(w*3.0+e*4.0)*k;",
    "  return S+mix(78.0,length(d),e)*vec2(cos(w),sin(w));",
    "}",
    "vec3 hue(float t){",
    "  vec3 c=mix(vec3(1.0,0.80,0.36),vec3(1.0,0.40,0.06),smoothstep(0.0,0.22,t));",
    "  c=mix(c,vec3(1.0,0.13,0.30),smoothstep(0.18,0.44,t));",
    "  c=mix(c,vec3(0.42,0.30,1.0),smoothstep(0.42,0.68,t));",
    "  return mix(c,mix(vec3(0.72,0.84,1.0),vec3(1.0,0.90,0.76),step(0.6,fract(a.z*7.0))),smoothstep(0.66,0.94,t));",
    "}",
    "void main(){",
    "  vec2 q=path(f), v=q-path(f-0.016);",
    "  vec2 h=(a.xy*0.5*uRes-uOff)/uU; h.x-=clamp(h.x,-112.0,112.0);",
    "  float own=fract(a.z*13.0), star=smoothstep(0.60,1.0,f);",
    "  float still=smoothstep(0.84,1.0,f);",
    "  float arrive=smoothstep(0.82,0.95,f)*(1.0-smoothstep(0.95,1.0,f));",
    "  float beat=0.5+0.5*sin(uT*(1.1+2.6*own)+a.z*90.0)*sin(uT*(0.5+1.3*a.z)+own*40.0);",
    "  float gleam=still*pow(max(0.0,sin(uT*(0.24+0.2*own)+a.z*50.0)),70.0);",
    "  float l=length(v), len=min(l*(0.7+0.7*a.z),170.0)*(1.0-smoothstep(0.74,0.95,f));",
    "  float fine=0.95/uU, wid=mix(0.72+0.62*own,0.60+0.92*a.w,star)*0.9/uU;",
    "  float thin=min(1.0,wid/fine); wid=max(wid,fine);",
    "  float power=pow(a.w,0.68)*(1.0-0.46*beat*(1.25-a.w))*(1.0+1.3*arrive+0.7*gleam)",
    "             *thin*thin*smoothstep(99.0,115.0,length(h));",
    "  vG=vec3(16.0+36.0*a.w,0.38*still*smoothstep(0.22,0.85,a.w),",
    "          still*smoothstep(0.72,1.0,a.w)*(0.52+0.34*beat+0.9*gleam));",
    "  float z=2.0*max(len+wid*3.6,still*max(vG.x*2.6*step(0.22,a.w),150.0*step(0.01,vG.z)));",
    "  vec2 n=l>1e-3?v/l:vec2(1.0,0.0);",
    "  q-=n*len;",
    "  gl_Position=vec4(2.0*(q*uU+uOff)/uRes,0.0,1.0);",
    "  gl_PointSize=max(z*uU,2.0);",
    "  vC=hue(clamp(f*1.04+(a.z-0.5)*0.16,0.0,1.0));",
    "  vS=vec4(n,len,wid);",
    "  vP=vec4(q,z,smoothstep(0.0,0.05,f)*mix(0.25+0.75*fract(a.z*29.0),power,star));",
    "}"
  ].join("\n");
  var STAR_FRAG = [
    "precision highp float;",
    "uniform vec2 uK; uniform float uOpen;",
    "varying vec3 vC; varying vec4 vS; varying vec4 vP; varying vec3 vG;",
    "void main(){",
    "  vec2 u=(gl_PointCoord-0.5)*vec2(1.0,-1.0)*vP.z, k=abs(u);",
    "  float x=dot(u,vS.xy), y=dot(u,vec2(-vS.y,vS.x));",
    "  float fast=smoothstep(0.2,2.6,vS.z/vS.w);",
    "  float t=smoothstep(-1.0,0.95,x/max(vS.z,0.01));",
    "  float w=vS.w*mix(1.0,0.40+0.72*t,fast);",
    "  float e=max(abs(x)-vS.z,0.0), d=(e*e+y*y)/(w*w);",
    "  float i=exp(-d*1.35)*mix(1.0,t,fast), r=length(u);",
    "  float far=1.0-smoothstep(0.36,0.5,r/vP.z);",
    "  float halo=vG.y*(0.55*exp(-r/(0.22*vG.x))+0.16*exp(-r/(0.62*vG.x)));",
    "  float rays=vG.z*0.62*(exp(-k.y*2.6-k.x*0.17)+exp(-k.x*2.6-k.y*0.17))",
    "            *smoothstep(150.0,27.0,k.x+k.y);",
    "  i=(i+(halo+rays)*far)*vP.w;",
    "  i*=smoothstep(87.5,90.5,length(vP.xy+u-uK))",
    "    *smoothstep(82.0,90.0,length(vP.xy+u-vec2(112.0,0.0)));",
    "  vec3 c=mix(vC,vec3(1.0),mix(0.45,0.85,step(vS.z,0.01))",
    "            *exp(-d*mix(5.0,1.6,step(vS.z,0.01)))*(1.0-uOpen));",
    "  float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-0.5;",
    "  gl_FragColor=vec4(max(c*i+grain/255.0*smoothstep(0.0,0.004,i),0.0),",
    "                    clamp(i,0.0,1.0));",
    "}"
  ].join("\n");

  /* ============ 状态 ============ */
  var reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var dark = initialDark, soundOn = false; // 阅读器内音效默认关，避免阅读时吵
  var O = {
    night: false, x: -A, y: 0, vx: 0, vy: 0, lx: 0, ly: 0, go: 9, still: true,
    hand: null, dragged: false, moved: -9, dir: [1, 0], ada: 1, glow: 0, full: 1,
    loose: false, t: 4, out: false, u: 76 / 422, uu: 1, scale: 1, slow: 0.012, cx: 0, cy: 0, ox: 0, oy: 0
  };

  /* 环形山：球面上拒绝采样 */
  var craters = (function () {
    var rand = rng(7), list = [];
    for (var tries = 0; list.length < 120 && tries < 20000; tries++) {
      var idx = list.length, zz = 1 - 2 * rand(), th = rand() * 6.2832, rr = Math.sqrt(1 - zz * zz);
      var c = [rr * Math.cos(th), rr * Math.sin(th), zz,
               Math.max(0.022, 0.23 * Math.pow(idx + 1, -0.47) * (0.8 + 0.4 * rand()))];
      var ok = list.every(function (e) {
        return Math.hypot(e[0] - c[0], e[1] - c[1], e[2] - c[2]) >
               Math.max(e[3], c[3]) * 1.25 + Math.min(e[3], c[3]) * 0.2;
      });
      if (ok) list.push(c);
    }
    return list;
  })();

  /* 星星的家与每颗的进度 */
  var starHome = (function () {
    var rand = rng(11), arr = new Float32Array(NSTARS * 4);
    for (var i = 0; i < NSTARS; i++) {
      var bx = 0, by = 0, best = -1, tries = i < NBRIGHT ? 14 : 1;
      for (var k = 0; k < tries; k++) {
        var cx = 2.08 * rand() - 1.04, cy = 2.08 * rand() - 1.04, mind = 9;
        for (var j = 0; j < Math.min(i, NBRIGHT); j++)
          mind = Math.min(mind, Math.hypot(1.5 * (arr[j * 4] - cx), arr[j * 4 + 1] - cy));
        if (mind > best) { best = mind; bx = cx; by = cy; }
      }
      arr.set([bx, by, rand(),
        i < NBRIGHT ? 0.24 + 0.76 * Math.pow(rand(), 3)
        : i < 640 ? 0.06 + 0.16 * (i * 0.618 % 1) : 0], i * 4);
    }
    return arr;
  })();
  var starF = new Float32Array(NSTARS); /* 0=在太阳里(白天) 1=星空就位 */
  var starThresh, starOutSpeed, starHomeSpeed;
  (function () {
    var rand = rng(23);
    var mk = function (fn) {
      return Float32Array.from({ length: NSTARS }, function (_, i) {
        var ang = Math.atan2(starHome[i * 4 + 1], starHome[i * 4]);
        return fn(0.5 + 0.25 * Math.sin(3 * ang + 1) + 0.25 * Math.sin(7 * ang + 4));
      });
    };
    starThresh = mk(function (e) { return 0.3 + 0.4 * Math.pow(rand(), 0.8) + 0.26 * e; });
    starOutSpeed = mk(function (e) { return 1 / (1.5 + e + 0.6 * rand()); });
    starHomeSpeed = mk(function (e) { return 1 / (0.8 + 0.4 * e + 0.25 * rand()); });
  })();

  /* ============ WebGL 初始化 ============ */
  var gl = null, prog = null, starProg = null, uni = {}, starUni = {};
  var triBuf, homeBuf, fBuf;
  function compile(type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    return sh;
  }
  function program(vs, fs, attribs) {
    var pr = gl.createProgram();
    gl.attachShader(pr, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(pr, compile(gl.FRAGMENT_SHADER, fs));
    attribs.forEach(function (name, i) { gl.bindAttribLocation(pr, i, name); });
    gl.linkProgram(pr);
    return gl.getProgramParameter(pr, gl.LINK_STATUS) ? pr : null;
  }
  function initGL() {
    gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" });
    if (!gl) return false;
    prog = program(VERT, FRAG, ["p"]);
    starProg = program(STAR_VERT, STAR_FRAG, ["f", "a"]);
    if (!prog || !starProg) return false;
    function buf(data, usage) {
      var b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      return b;
    }
    triBuf = buf(new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    homeBuf = buf(starHome, gl.STATIC_DRAW);
    fBuf = buf(starF, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.bindBuffer(gl.ARRAY_BUFFER, homeBuf);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    ["uRes", "uU", "uK", "uDir", "uOrigin", "uOpen", "uThick", "uCor", "uBead", "uT", "uEv", "uAda", "uGlow", "uFull", "uRot", "uC"]
      .forEach(function (n) { uni[n] = gl.getUniformLocation(prog, n); });
    ["uRes", "uU", "uT", "uK", "uOpen", "uOff"]
      .forEach(function (n) { starUni[n] = gl.getUniformLocation(starProg, n); });
    return true;
  }

  /* ============ 声音（WebAudio 程序合成） ============ */
  var AC = null, audio = null;
  function ensureAudio() {
    if (audio || !soundOn) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try { AC = new Ctx({ latencyHint: "interactive" }); } catch (e) { return; }
    var comp = AC.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    var bus = AC.createGain(); bus.gain.value = 0.85;
    bus.connect(comp); comp.connect(AC.destination);
    /* 滚动噪声：带通滤波的循环噪声，增益随月球速度 */
    var len = AC.sampleRate * 2, noiseBuf = AC.createBuffer(1, len, AC.sampleRate);
    var ch = noiseBuf.getChannelData(0), rand = rng(7), lp = 0;
    for (var i = 0; i < len; i++) { lp += (rand() * 2 - 1 - lp) * 0.08; ch[i] = lp * 2.2; }
    var src = AC.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    var bp = AC.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 420; bp.Q.value = 0.7;
    var roll = AC.createGain(); roll.gain.value = 0;
    src.connect(bp); bp.connect(roll); roll.connect(bus); src.start();
    audio = { bus: bus, roll: roll, src: src };
    if (AC.state !== "running") AC.resume().catch(function () {});
  }
  function tone(freq, t0, dur, gain, type) {
    if (!audio || !soundOn || AC.state !== "running") return;
    var o = AC.createOscillator(), g = AC.createGain();
    o.type = type || "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.4, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(audio.bus);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function chord(freqs, dur, gain) {
    if (!audio) return;
    var t0 = AC.currentTime;
    freqs.forEach(function (f, i) { tone(f, t0 + i * 0.06, dur, gain / (1 + i * 0.5)); });
  }
  function knock() {
    if (!audio || !soundOn || AC.state !== "running") return;
    tone(150, AC.currentTime, 0.35, 0.22);
    tone(312, AC.currentTime, 0.2, 0.1);
    tone(780, AC.currentTime, 0.08, 0.04);
  }
  function sparkles(toNight) {
    if (!audio || !soundOn || AC.state !== "running") return;
    var rand = rng(toNight ? 4 : 9), t0 = AC.currentTime, span = toNight ? 2.2 : 1.5;
    for (var i = 0; i < 90; i++) {
      var e = Math.pow(rand(), 1.9) * (span - 0.12);
      var at = toNight ? e : span - 0.12 - e;
      var c = toNight ? e / span : 1 - e / span;
      var freq = (toNight ? 5200 - 2600 * c : 1900 + 3200 * c) * (0.7 + 0.6 * rand());
      tone(freq, t0 + at, 0.25 + 0.3 * rand(), 0.012 + 0.03 * rand() * rand());
    }
  }

  /* ============ 绘制 ============ */
  var rotM = new Float32Array(9), craterPack = new Float32Array(NCRATER * 4);
  var lastBg = "";
  function setBodyBg(ada) { /* 阅读器主题由 body.light-ui 切换，画布保持透明 */ }
  function draw() {
    if (!gl) return;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, triBuf);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    var dx = A - O.x, dy = -O.y, dist = Math.hypot(dx, dy);
    var open = openFraction(dist), openEff = open * Math.pow(O.full, 2.4);
    var thick = clamp(dist + RS - RK, 0, 166);
    if (dist > 0.01) O.dir = [dx / dist, dy / dist];
    gl.uniform2f(uni.uK, O.x, O.y);
    gl.uniform2f(uni.uDir, O.dir[0], O.dir[1]);
    gl.uniform1f(uni.uOpen, openEff);
    gl.uniform1f(uni.uFull, O.full);
    gl.uniform1f(uni.uThick, thick);
    gl.uniform1f(uni.uCor, 1 - smooth(0, 0.16, open));
    gl.uniform1f(uni.uBead, smooth(0, 2.2, thick) * (1 - smooth(4, 26, thick)));
    gl.uniform1f(uni.uT, O.t);
    gl.uniform1f(uni.uEv, 1 + 0.12 * (1 - O.ada) * smooth(0.02, 0.6, openEff));
    gl.uniform1f(uni.uAda, O.ada);
    gl.uniform1f(uni.uGlow, O.glow);
    /* 月球滚动：绕 Y 轴随 x 转，绕 X 轴随 y 倾 */
    var ry = (O.x + A) / RK + 2.4, rx = 0.5 - O.y / RK;
    var cy = Math.cos(ry), sy = Math.sin(ry), cx = Math.cos(rx), sx = Math.sin(rx);
    /* uRot 把世界法线转到月面坐标（列主序） */
    rotM.set([cy, 0, sy, -sy * sx, cx, cy * sx, -sy * cx, -sx, cy * cx]);
    gl.uniformMatrix3fv(uni.uRot, false, rotM);
    /* 环形山转到世界坐标，只传朝向观者的一批 */
    var n = 0;
    for (var i = 0; i < craters.length && n < NCRATER; i++) {
      var c = craters[i];
      var wx = cy * c[0] + sy * c[2];
      var wy = -sy * sx * c[0] + cx * c[1] + cy * sx * c[2];
      var wz = -sy * cx * c[0] - sx * c[1] + cy * cx * c[2];
      if (wz > -c[3] * 1.6) craterPack.set([wx, wy, wz, c[3]], n++ * 4);
    }
    for (; n < NCRATER; n++) craterPack.set([0, 0, 9, 0.01], n * 4);
    gl.uniform4fv(uni.uC, craterPack);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    setBodyBg(O.ada);
    if (O.full < 1) {
      gl.useProgram(starProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, fBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, starF);
      gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
      gl.uniform2f(starUni.uRes, canvas.width, canvas.height);
      gl.uniform1f(starUni.uU, O.uu);
      gl.uniform1f(starUni.uT, O.t);
      gl.uniform2f(starUni.uK, O.x, O.y);
      gl.uniform2f(starUni.uOff, O.ox - canvas.width / 2, O.oy - canvas.height / 2);
      gl.uniform1f(starUni.uOpen, openEff);
      gl.enable(gl.BLEND);
      gl.drawArrays(gl.POINTS, 0, NSTARS);
      gl.disable(gl.BLEND);
      /* 恢复主程序的属性绑定 */
      gl.bindBuffer(gl.ARRAY_BUFFER, homeBuf);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    }
  }

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    if (!w || !h) return;
    var br = btn.getBoundingClientRect();
    if (!br.width) return;
    O.u = br.width / 422; /* 轨道 422 设计单位 -> 按钮宽（76px，手机 68px） */
    O.cx = br.left + br.width / 2;
    O.cy = br.top + br.height / 2;
    var dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(900000 / (w * h))) * O.scale;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    if (gl) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      O.uu = O.u * canvas.width / w;
      gl.useProgram(prog);
      gl.uniform2f(uni.uRes, canvas.width, canvas.height);
      gl.uniform1f(uni.uU, O.uu);
      O.ox = O.cx * canvas.width / w;
      O.oy = canvas.height - O.cy * canvas.height / h; /* GL 坐标原点在左下 */
      gl.uniform2f(uni.uOrigin, O.ox, O.oy);
    }
    draw();
  }

  /* ============ 物理步进 ============ */
  function now() { return performance.now() / 1000; }
  function step(dt) {
    var hand = O.hand, tx = (O.night ? A : -A) + O.lx, ty = O.ly;
    if (hand && hand.drag) {
      var cxp = clamp(hand.x + hand.ox, -A, A);
      var ox = hand.x + hand.ox - cxp, oy = hand.y + hand.oy;
      var od = Math.hypot(ox, oy), s = od > OVER ? OVER / od : 1;
      tx = cxp + ox * s; ty = oy * s;
    } else if (O.night && (O.lx || O.ly) && now() - O.moved > 1.4) {
      O.lx = O.ly = 0;
    }
    O.go += dt;
    var w = hand && hand.drag ? 48 : O.still ? 12 : 2.6 + 4.4 * smooth(0, 0.45, O.go);
    var z = hand && hand.drag ? 0.95 : 0.985;
    var rx = spring(O.x, O.vx, tx, w, z, dt); O.x = rx[0]; O.vx = rx[1];
    var ry2 = spring(O.y, O.vy, ty, w, z, dt); O.y = ry2[0]; O.vy = ry2[1];
    var distT = Math.hypot(O.x - tx, O.y - ty), speed = Math.hypot(O.vx, O.vy);
    if (!O.still && !(hand && hand.drag) && distT < 1.2 && speed < 12) {
      O.still = true; knock();
    }
    var settled = distT < 0.01 && speed < 0.05 && !(hand && hand.drag);
    if (settled) { O.x = tx; O.y = ty; O.vx = O.vy = 0; }
    /* 星星进度 */
    var open = openFraction(Math.hypot(A - O.x, O.y));
    var sum = 0, moving = 0;
    for (var i = 0; i < NSTARS; i++) {
      var f = starF[i], want = (1 - open > starThresh[i]) ? 1 : 0;
      if (f !== want) {
        f = want ? Math.min(1, f + dt * starOutSpeed[i])
                 : Math.max(0, f - dt * starHomeSpeed[i]);
        starF[i] = f;
      }
      sum += f; moving += f * (1 - f);
    }
    O.full = 1 - sum / NSTARS;
    O.glow = Math.min(1, 5 * moving / NSTARS);
    /* 眼睛适应 */
    var target = smooth(0, 0.3, open * Math.pow(O.full, 2.4));
    O.ada += (target - O.ada) * (1 - Math.exp(-dt / (target < O.ada ? 0.95 : 0.26)));
    var adaDone = Math.abs(O.ada - target) < 0.003;
    if (adaDone) O.ada = target;
    if (open < 0.16) O.t += dt;
    if (O.loose !== (open < (O.loose ? 0.6 : 0.4))) {
      O.loose = !O.loose; sparkles(O.loose);
    }
    if (!O.out && open < 0.002) { O.out = true; chord([110, 164.81, 220, 329.63, 493.88], 4.5, 0.16); }
    else if (O.out && open > 0.03) { O.out = false; chord([220, 329.63, 440, 554.37, 880], 2.6, 0.1); }
    if (audio && AC) {
      var e = clamp(speed / 620);
      audio.roll.gain.setTargetAtTime(soundOn ? 0.5 * Math.pow(e, 0.9) : 0, AC.currentTime, 0.03);
      audio.src.playbackRate.setTargetAtTime(0.62 + 0.75 * e, AC.currentTime, 0.04);
    }
    return !settled || !adaDone || moving > 0 || (O.night && !!(O.lx || O.ly));
  }

  var raf = 0, lastT = 0, lastDraw = 0, visible = true;
  function frame(ts) {
    raf = 0;
    var dt = Math.min((ts - lastT) / 1000, 0.05);
    var active = step(dt);
    lastT = ts;
    if (active) {
      O.slow += (dt - O.slow) * 0.06;
      if (O.slow > 0.026 && O.scale > 0.5) { O.scale *= 0.8; O.slow = 0.012; resize(); }
    }
    if (active || ts - lastDraw > 31) { draw(); lastDraw = ts; }
    if (active && visible) raf = requestAnimationFrame(frame);
  }
  function kick() {
    if (!raf && visible) { lastT = performance.now(); raf = requestAnimationFrame(frame); }
  }

  function place(night) { /* 瞬间到位（减少动态效果 / 初始化） */
    O.night = night; O.x = night ? A : -A; O.y = 0; O.vx = O.vy = 0;
    O.lx = O.ly = 0; O.still = true; O.ada = night ? 0 : 1;
    O.out = night; O.loose = night; O.glow = 0; O.full = night ? 0 : 1;
    starF.fill(night ? 1 : 0);
    draw(); kick();
  }
  function turn(night) {
    if (reduced) { place(night); return; }
    O.night = night; O.lx = O.ly = 0; O.go = 0; O.still = false;
    kick();
  }
  function setDark(night) {
    dark = night;
    btn.setAttribute("aria-checked", String(night));
    onToggle(night);
    ensureAudio();
    if (AC && AC.state !== "running") AC.resume().catch(function () {});
    turn(night);
  }
  function toggle() { setDark(!dark); }

  /* ============ 交互 ============ */
  function toDesign(e) {
    return [(e.clientX - O.cx) / O.u, (O.cy - e.clientY) / O.u];
  }
  btn.addEventListener("pointerdown", function (e) {
    ensureAudio();
    var p = toDesign(e);
    O.dragged = false;
    O.hand = { id: e.pointerId, x: p[0], y: p[1], x0: p[0], y0: p[1],
               ox: O.x - p[0], oy: O.y - p[1],
               on: Math.hypot(O.x - p[0], O.y - p[1]) < 94, drag: false };
    try { btn.setPointerCapture(e.pointerId); } catch (err) {}
  });
  var onPointerMove = function (e) {
    var p = toDesign(e), hand = O.hand;
    if (hand) {
      if (hand.id !== e.pointerId) return;
      hand.x = p[0]; hand.y = p[1];
      if (!hand.drag && hand.on && !reduced &&
          Math.hypot(p[0] - hand.x0, p[1] - hand.y0) > 26 /* 约 4.7px */) {
        hand.drag = O.dragged = true; O.still = false; O.lx = O.ly = 0;
      }
      if (hand.drag) kick();
    } else if (e.pointerType !== "touch" && !reduced && O.still && visible &&
               Math.hypot(e.clientX - O.cx, e.clientY - O.cy) < 160) {
      if (O.night) { /* 深色：月球躲开鼠标 */
        var ex = p[0] - A, ey = p[1], d = Math.hypot(ex, ey) || 1;
        var amt = 12 * smooth(0.2 * RK, 0.65 * RK, d) * (1 - smooth(1.3 * RK, 1.8 * RK, d));
        O.lx = -ex / d * amt; O.ly = -ey / d * amt; O.moved = now();
      } else { /* 浅色：在轨道内悬停时探头 */
        var sd = Math.hypot(p[0] - clamp(p[0], -A, A), p[1]) - RT;
        O.lx = sd < 0 ? 10 : 0;
      }
      kick();
    }
  };
  window.addEventListener("pointermove", onPointerMove);
  function pointerUp(e) {
    var hand = O.hand;
    if (!hand || hand.id !== e.pointerId) return;
    O.hand = null;
    if (!hand.drag) return;
    setDark(O.x + O.vx * 0.14 > 0);
  }
  btn.addEventListener("pointerup", pointerUp);
  btn.addEventListener("pointercancel", pointerUp);
  btn.addEventListener("click", function () { if (!O.dragged) toggle(); });
  var onPointerLeave = function () { O.lx = O.ly = 0; kick(); };
  document.addEventListener("pointerleave", onPointerLeave);

  /* ============ 启动（阅读器适配） ============ */
  const onResize = () => { resize(); };
  let io = null;
  function destroy() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerleave', onPointerLeave);
    if (io) io.disconnect();
    canvas.remove();
    if (current && current.btn === btn) current = null;
  }
  current = { btn, destroy };
  if (initGL()) {
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => { initGL(); resize(); kick(); });
    btn.setAttribute('aria-checked', String(initialDark));
    place(initialDark);
    resize();
    window.addEventListener('resize', onResize);
    if (window.IntersectionObserver) {
      io = new IntersectionObserver((entries) => {
        visible = entries[0].isIntersecting && document.body.contains(btn);
        canvas.style.display = visible ? '' : 'none';
        if (visible) { resize(); kick(); }
      });
      io.observe(btn);
    }
    draw();
  } else {
    canvas.remove();
    btn.classList.add('fallback');
    btn.setAttribute('aria-checked', String(initialDark));
    dark = initialDark;
    // 兜底：CSS 月亮滑动（style.css .eclipse-toggle.fallback）
    btn.addEventListener('click', () => {
      dark = !dark;
      btn.setAttribute('aria-checked', String(dark));
      btn.classList.toggle('is-dark', dark);
      onToggle(dark);
    });
    btn.classList.toggle('is-dark', initialDark);
  }
  return destroy;
}
