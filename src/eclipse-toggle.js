// 日食昼夜切换按钮（0.1.47）
// 参照 Sergi Zal 的 dark/light toggle 创意与 wans 分享版同架构重新实现：
// 按钮本体由 WebGL 片元着色器逐像素算光照（月面噪声+环形山、日食遮挡、钻石环），
// 粒子漩涡用全屏 Canvas 2D（切深色向外扩散变色、切亮先涌后回吸，中心在太阳中心）。
// 动画结束停帧，不常驻耗电。

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;
const FRAG = `
precision highp float;
uniform vec2 uRes;      // 画布像素尺寸
uniform float uMoonX;   // 月亮中心 x（-1 左 .. 1 右，轨道坐标）
uniform float uDark;    // 0 浅色 .. 1 深色
float hash(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.17,0.13)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 p){
  vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float sdCapsule(vec2 p, vec2 a, vec2 b, float r){
  vec2 pa = p-a, ba = b-a;
  float h = clamp(dot(pa,ba)/dot(ba,ba), 0.0, 1.0);
  return length(pa-ba*h)-r;
}
void main(){
  vec2 uv = (gl_FragCoord.xy*2.0 - uRes) / uRes.y;   // y in [-1,1]
  float aspect = uRes.x/uRes.y;
  // 轨道胶囊：半长 A、半径 RT（按 422x198 等比，月球半径88/太阳83/滑动±112）
  float A = 0.56, RT = 0.92;
  float track = sdCapsule(uv, vec2(-A,0.0), vec2(A,0.0), RT);
  vec3 col = vec3(0.0); float alpha = 0.0;
  // 轨道凹槽
  vec3 trackLight = vec3(0.93,0.915,0.885) - 0.05*smoothstep(0.6,-0.9,uv.y);
  vec3 trackDark  = vec3(0.045,0.047,0.058);
  vec3 trackCol = mix(trackLight, trackDark, uDark);
  float inTrack = smoothstep(0.012,-0.012,track);
  // 内阴影（上缘暗、下缘高光）
  float shadow = smoothstep(0.0,0.55,track+RT) * 0.0;
  trackCol *= 1.0 - 0.16*smoothstep(0.35,0.95,uv.y)*(1.0-uDark*0.6);
  trackCol += 0.05*smoothstep(-0.55,-0.95,uv.y)*(1.0-uDark);
  col = trackCol; alpha = inTrack;
  // 太阳（固定右侧，灯）
  vec2 sunC = vec2(A, 0.0); float RS = 0.78;
  float dSun = length(uv-sunC);
  vec3 sunCol = mix(vec3(1.0,0.99,0.94), vec3(1.0,0.85,0.32), smoothstep(0.0,RS,dSun));
  sunCol = mix(sunCol, vec3(0.97,0.66,0.17), smoothstep(RS*0.72,RS,dSun));
  float sunDisc = smoothstep(RS,RS-0.02,dSun);
  float glow = exp(-max(dSun-RS,0.0)*3.2) * (1.0-uDark*0.92);
  col += vec3(1.0,0.82,0.38)*glow*0.55;
  alpha = max(alpha, clamp(glow,0.0,1.0)*0.85);
  col = mix(col, sunCol, sunDisc); alpha = max(alpha, sunDisc);
  // 月亮（滑动，半径略大于太阳、探出轨道）
  vec2 moonC = vec2(mix(-A,A,uMoonX*0.5+0.5), 0.0); float RK = 0.83;
  vec2 mp = (uv-moonC)/RK; float r2 = dot(mp,mp);
  if (r2 < 1.0) {
    float z = sqrt(1.0-r2);
    vec3 n = vec3(mp, z);
    // 滚动：随滑动位置旋转采样坐标
    float rot = uMoonX*1.4;
    vec3 sp = vec3(n.x*cos(rot)-n.z*sin(rot), n.y, n.x*sin(rot)+n.z*cos(rot));
    float maria = noise(sp*2.6)*0.6 + noise(sp*6.0)*0.28 + noise(sp*14.0)*0.12;
    float craters = 0.0;
    for (int i=0;i<14;i++){
      float fi = float(i);
      vec3 c = normalize(vec3(hash(vec3(fi,1.0,0.0))*2.0-1.0, hash(vec3(fi,2.0,0.0))*2.0-1.0, 0.55+hash(vec3(fi,3.0,0.0))*0.6));
      float d = distance(sp, c);
      float cr = 0.10+hash(vec3(fi,4.0,0.0))*0.13;
      craters += smoothstep(cr,cr*0.35,d)*0.5 - smoothstep(cr*1.25,cr,d)*0.22;
    }
    vec3 albedo = vec3(0.82) - maria*0.34 - craters*0.30;
    // 光照：太阳在右侧，逐像素算遮挡/月相
    vec3 L = normalize(vec3(sunC-moonC, 0.85));
    float diff = clamp(dot(n,L), 0.0, 1.0);
    float eclipse = smoothstep(0.25,0.95,uDark) * smoothstep(0.55,0.98,uMoonX*0.5+0.5);
    vec3 moonCol = albedo*(0.16+0.95*diff);
    moonCol = mix(moonCol, vec3(0.012,0.012,0.016), eclipse);
    // 日冕环 + 钻石环亮珠
    float rim = smoothstep(0.86,0.995,sqrt(r2));
    float bead = pow(clamp(dot(normalize(mp+vec2(1e-4)), normalize(vec2(-0.55,0.84))),0.0,1.0), 18.0);
    moonCol += (vec3(1.0,0.97,0.90)*rim*0.9 + vec3(1.0,0.99,0.95)*bead*1.6)*eclipse;
    float edge = smoothstep(1.0,0.985,r2);
    col = mix(col, moonCol, edge); alpha = max(alpha, edge);
  }
  // 日食外辉光
  float corona = exp(-abs(dSun-RS)*7.0)*uDark*smoothstep(0.6,1.0,uMoonX*0.5+0.5);
  col += vec3(0.92,0.94,1.0)*corona*0.35;
  alpha = max(alpha, clamp(corona,0.0,1.0)*0.6);
  gl_FragColor = vec4(col, alpha);
}`;

// ---------- 粒子漩涡（全屏 Canvas） ----------
let fxCanvas = null, fxCtx = null, parts = [], fxRaf = 0, fxMode = 'out', fxT0 = 0;
function ensureFx() {
  if (fxCanvas) return;
  fxCanvas = document.createElement('canvas');
  fxCanvas.className = 'eclipse-fx';
  document.body.appendChild(fxCanvas);
  fxCtx = fxCanvas.getContext('2d');
}
function fxResize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  fxCanvas.width = innerWidth * dpr; fxCanvas.height = innerHeight * dpr;
  return dpr;
}
function burst(cx, cy, dark) {
  ensureFx();
  const dpr = fxResize();
  fxMode = dark ? 'out' : 'in'; fxT0 = performance.now();
  const lowEnd = (navigator.hardwareConcurrency || 4) <= 4;
  const N = lowEnd ? 700 : 1500;
  const X = cx * dpr, Y = cy * dpr;
  for (let i = 0; i < N; i++) {
    const a = Math.random() * Math.PI * 2;
    parts.push({
      cx: X, cy: Y, a,
      r: dark ? (6 + Math.random() * 26) * dpr : (120 + Math.random() * 300) * dpr,
      vr: dark ? (1.0 + Math.random() * 3.4) * dpr : -(1.3 + Math.random() * 3.0) * dpr,
      va: 0.02 + Math.random() * 0.045,
      life: 1, decay: dark ? 0.0035 + Math.random() * 0.005 : 0.006 + Math.random() * 0.007,
      seed: Math.random(),
    });
  }
  if (!fxRaf) fxTick(dpr);
}
function partColor(p) {
  const t = 1 - p.life;
  if (fxMode === 'out') {
    if (t < 0.18) return '255,214,92'; if (t < 0.42) return '255,150,64';
    if (t < 0.66) return '244,114,182'; if (t < 0.86) return '167,139,250';
    return '190,215,255';
  }
  if (t < 0.35) return '255,170,70'; if (t < 0.7) return '255,214,92';
  return '255,250,225';
}
function fxTick(dpr) {
  const ctx = fxCtx;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0,0,0,0.14)';
  ctx.fillRect(0, 0, fxCanvas.width, fxCanvas.height);
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round';
  const elapsed = (performance.now() - fxT0) / 1000;
  parts = parts.filter((p) => p.life > 0 && p.r > 3);
  for (const p of parts) {
    const px = p.cx + Math.cos(p.a) * p.r, py = p.cy + Math.sin(p.a) * p.r;
    let vr = p.vr;
    if (fxMode === 'in' && elapsed < 0.35) vr = Math.abs(vr) * 0.55; // 先涌后吸
    p.a += p.va * (fxMode === 'out' ? 1 : 1.25);
    p.r += vr; p.life -= p.decay;
    const x = p.cx + Math.cos(p.a) * p.r, y = p.cy + Math.sin(p.a) * p.r;
    ctx.strokeStyle = `rgba(${partColor(p)},${Math.max(0, p.life) * 0.9})`;
    ctx.lineWidth = (1.0 + p.seed * 1.4) * dpr;
    ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(x, y); ctx.stroke();
  }
  if (parts.length) fxRaf = requestAnimationFrame(() => fxTick(dpr));
  else { ctx.clearRect(0, 0, fxCanvas.width, fxCanvas.height); fxRaf = 0; }
}

// ---------- 按钮本体 ----------
export function eclipseToggleHtml(dark) {
  return `<button class="eclipse-toggle" id="eclipseToggle" role="switch" aria-checked="${dark}" aria-label="切换深色/浅色" title="深色 / 浅色"><canvas width="228" height="108"></canvas></button>`;
}

export function mountEclipseToggle(root, dark, onToggle) {
  const btn = root.querySelector('#eclipseToggle') || root;
  const canvas = btn.querySelector('canvas');
  if (!canvas) return;
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true });
  let moonX = dark ? 1 : -1, darkMix = dark ? 1 : 0;
  let target = dark ? 1 : -1, vel = 0, raf = 0, last = 0, isDark = dark;
  let uni = null;
  if (gl) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog); gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    uni = {
      res: gl.getUniformLocation(prog, 'uRes'),
      moon: gl.getUniformLocation(prog, 'uMoonX'),
      dark: gl.getUniformLocation(prog, 'uDark'),
    };
    gl.viewport(0, 0, canvas.width, canvas.height);
  } else {
    canvas.classList.add('eclipse-fallback'); // 无 WebGL 时 CSS 兜底圆点
  }
  const draw = () => {
    if (!gl) { canvas.style.setProperty('--mx', `${(moonX * 0.5 + 0.5) * 100}%`); return; }
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uni.res, canvas.width, canvas.height);
    gl.uniform1f(uni.moon, moonX);
    gl.uniform1f(uni.dark, darkMix);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  const step = (t) => {
    const dt = Math.min((t - last) / 1000, 0.05); last = t;
    // 解析弹簧近似：阻尼振子积分（w≈7, z≈0.985 点击态）
    const w = 7, z = 0.985;
    const acc = w * w * (target - moonX) - 2 * z * w * vel;
    vel += acc * dt; moonX += vel * dt;
    darkMix += ((isDark ? 1 : 0) - darkMix) * Math.min(1, dt * 2.6);
    draw();
    if (Math.abs(target - moonX) > 0.001 || Math.abs(vel) > 0.01 || Math.abs((isDark ? 1 : 0) - darkMix) > 0.005) {
      raf = requestAnimationFrame(step);
    } else { moonX = target; darkMix = isDark ? 1 : 0; draw(); raf = 0; }
  };
  const animate = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(step); } };
  draw();
  let drag = null;
  btn.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, moved: false }; btn.setPointerCapture?.(e.pointerId); });
  btn.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (Math.abs(dx) > 6) drag.moved = true;
    if (drag.moved) { moonX = Math.max(-1, Math.min(1, (isDark ? 1 : -1) + dx / 26)); vel = 0; draw(); }
  });
  btn.addEventListener('pointerup', (e) => {
    const wasDrag = drag?.moved;
    const endX = wasDrag ? moonX : null;
    drag = null;
    const next = wasDrag ? endX > 0 : !isDark;
    if (next === isDark && wasDrag) { target = isDark ? 1 : -1; animate(); return; }
    isDark = next; target = isDark ? 1 : -1;
    btn.setAttribute('aria-checked', String(isDark));
    const r = canvas.getBoundingClientRect();
    // 太阳中心：轨道右端（画布宽 76 中太阳心约 x=63/76）
    const sx = r.left + r.width * (63 / 76), sy = r.top + r.height / 2;
    setTimeout(() => burst(sx, sy, isDark), isDark ? 520 : 300);
    animate();
    onToggle(isDark);
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); btn.dispatchEvent(new PointerEvent('pointerup')); }
  });
}
