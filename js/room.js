// The interactive 3D room (three.js).  Used by app.js:
//
//   const room = await startRoom({ canvas, base, terminal, terminalTitle, robotText, theme, onProgress, onHover, onPick, onFrame });
//   room.focus('projects'); room.overview(); room.setTheme('day'); room.setHover('blog'); room.setViewShift(260);
//
// Two ways to show the room (picked automatically):
//  * BAKED (the real look): assets/room/hotspots.json lists baked_day / baked_night. Blender's Cycles already computed
//    lighting, shadows, ambient occlusion and glow into one texture atlas per theme, so the room is drawn UNLIT from
//    that texture and matches the Blender render. Day <-> night cross-fades between the two atlases.
//  * LIVE (preview only): no baked files -> simple real-time lights + shadows.
// Live (animated) parts: the three screens (terminal, training dashboard, robot face) and the neural network overlay (js/network.js).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createNetwork } from './network.js';

// ---------------------------------------------------------------- config
const HFOV = 48;                                   // horizontal field of view (deg): keeps the room framed on phones too
const EXPOSURE_STOPS = -0.1;                       // match EXPOSURE in blender/blender_room.py
const BAKED_TWEAK = { day: 1.8, night: 1.0 };      // multiply brightness per theme if a baked atlas looks too dark / bright
const GRADE = { contrast: 1.14, saturation: 1.06 };
const DAY_EXPOSURE = 0.5;                            // extra stops of exposure in day (light) mode only
const DAY_CONTRAST = 1.0;                            // contrast in day mode (1 = none): contrast > 1 crushes dark rooms
const BLOOM = { strength: 0.14, radius: 0.5, threshold: 1.3 };
const ROOM_LIFT = 0.02;                            // moves the room up a little (fraction of the screen height)
const ACCENT = '#9B6BFF';                          // violet, the accent of the room
const ACCENT_GLOW = '#C4A6FF';                      // lighter tint for things that emit light
const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
const LOW_POWER = matchMedia('(pointer: coarse)').matches || (navigator.hardwareConcurrency || 8) <= 4;

// ---------------------------------------------------------------- helpers
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const mixColor = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);

const DEFAULT_MANIFEST = {
  overview: { target: [0.2, 2, 0], camera: [19.9, 17.7, 19.7] },
  sections: {},
  network: null,
  lights: { desk_lamp: [-2.35, 2.4, -3.25], screen_glow: [-1, 2.5, -3], reading_lamp: [-3.5, 1.5, -0.75], network: [0.6, 2.7, 0.4], robot: [0.95, 2.5, -2.8] },
  themes: {
    day: { sun_position: [-23.7, 18.5, -4.1], sun_color: [1, 0.98, 0.95] },
    night: { sun_position: [-24.6, 17.2, -3.4], sun_color: [0.6, 0.7, 1] },
  },
  baked: null,
};

// ---------------------------------------------------------------- shared state
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, 1, 220);   // near/far kept tight: depth precision = no flicker on close surfaces
let renderer, composer = null, bloomPass = null, gradePass = null, controls, canvas;
let manifest = DEFAULT_MANIFEST;
let baked = false;
let themeT = 1, themeTarget = 1;                    // 0 = day, 1 = night (animated)
let tween = null, viewShift = 0, viewShiftTarget = 0, paused = false;
let focusedKey = null, hoverKey = null;
let terminal = null, dashboard = null, robot = null, network = null;
let cfg = {};
const hot = {};                 // section -> { meshes: [], hover: 0, anchor: Vector3 }
const hotMeshes = [];
const liveMats = [];
const hotAmount = new Map();
const bakeUniforms = { uMap2: { value: null }, uMix: { value: 0 } };
const bakedBySection = {};
let bakedShared = null, bakedGain = 2.5;
let shadowT = -1;

// ---------------------------------------------------------------- canvas textures (live mode + animated screens)
function noiseSpeckle(ctx, w, h, n, a) {
  for (let i = 0; i < n; i++) {
    const v = Math.random() < 0.5 ? 255 : 0;
    ctx.fillStyle = `rgba(${v},${v},${v},${Math.random() * a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2);
  }
}

function makeWall() {
  const S = 480;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#efeee9'; ctx.fillRect(0, 0, S, S);
  noiseSpeckle(ctx, S, S, 6000, 0.05);
  ctx.fillStyle = 'rgba(120,118,110,0.5)';
  for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) { ctx.beginPath(); ctx.arc((i + 0.5) * 30, (j + 0.5) * 30, 3.2, 0, Math.PI * 2); ctx.fill(); }
  ctx.strokeStyle = 'rgba(95,93,86,0.55)'; ctx.lineWidth = 3; ctx.beginPath();
  for (const p of [0, S / 2]) { ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.moveTo(0, p); ctx.lineTo(S, p); }
  ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / 2.4, 1 / 2.4);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.flipY = false;
  return t;
}

function makeTile() {
  const S = 320;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#d8d7d2'; ctx.fillRect(0, 0, S, S);
  noiseSpeckle(ctx, S, S, 5000, 0.05);
  ctx.strokeStyle = 'rgba(120,118,110,0.6)'; ctx.lineWidth = 3; ctx.beginPath();
  for (const p of [0, S / 2]) { ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.moveTo(0, p); ctx.lineTo(S, p); }
  ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / 1.6, 1 / 1.6);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.flipY = false;
  return t;
}

// ---------------------------------------------------------------- monitor terminal
function makeTerminal() {
  const W = 1024, H = 578;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.anisotropy = 8;
  const lines = cfg.terminal || ['$ hello'];
  const title = (cfg.terminalTitle || 'tty0').toUpperCase();
  const FONT = '30px ui-monospace, Menlo, Consolas, monospace';
  let line = 0, ch = 0, hold = 0, last = 0, dirty = true, blink = true, lastBlink = 0;

  function draw() {
    ctx.fillStyle = '#0f0f0f'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ACCENT; ctx.fillRect(28, 24, 22, 22);
    ctx.fillStyle = '#8a8985'; ctx.font = '22px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(title, 66, 43);
    ctx.fillStyle = '#2a2a2a'; ctx.fillRect(28, 62, W - 56, 2);
    ctx.font = FONT;
    const shown = Math.max(0, line - 11);
    for (let i = shown; i <= line && i < lines.length; i++) {
      const full = i < line ? lines[i] : lines[i].slice(0, ch);
      const y = 112 + (i - shown) * 38;
      const src = lines[i];
      if (src.startsWith('$')) {
        ctx.fillStyle = ACCENT; ctx.fillText('$', 28, y);
        ctx.fillStyle = '#f3f2ee'; ctx.fillText(full.slice(1), 50, y);
      } else {
        ctx.fillStyle = /^(\/\/|#)/.test(src) ? '#6f6e6a' : /(error|fail|panic)/i.test(src) ? '#e0876b' : '#bdbcb7';
        ctx.fillText(full, 28, y);
      }
      if (i === line && blink) {
        const off = src.startsWith('$') ? 22 : 0;
        ctx.fillStyle = ACCENT;
        ctx.fillRect(28 + off + ctx.measureText(src.startsWith('$') ? full.slice(1) : full).width + 6, y - 26, 16, 32);
      }
    }
    tex.needsUpdate = true;
  }
  return {
    texture: tex,
    update(now) {
      if (now - lastBlink > 520) { blink = !blink; lastBlink = now; dirty = true; }
      if (now - last > (REDUCED_MOTION ? 5 : 38)) {
        last = now;
        if (hold > 0) { hold -= 1; if (hold === 0) { line = 0; ch = 0; } dirty = true; }
        else if (line < lines.length) {
          ch += lines[line].startsWith('$') ? 1 : 5;
          if (ch >= lines[line].length) { line += 1; ch = 0; if (line >= lines.length) hold = 110; else if (!lines[line].startsWith('$')) ch = lines[line].length; }
          dirty = true;
        }
      }
      if (dirty) { draw(); dirty = false; }
    },
  };
}

// ---------------------------------------------------------------- second monitor: a "training run" dashboard (no maths, just a curve going down)
function makeDashboard() {
  const W = 1024, H = 594;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.anisotropy = 8;
  const N = 70;
  let loss = [], last = 0, step = 0, epoch = 1;
  const mono = (px, w = '') => `${w} ${px}px ui-monospace, Menlo, Consolas, monospace`;
  function lossAt(i) { return 0.12 + 0.78 * Math.exp(-i / 22) + (Math.random() - 0.5) * 0.05; }
  function reset() { loss = []; step = 0; epoch++; }

  function draw() {
    ctx.fillStyle = '#0d0b16'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ACCENT; ctx.fillRect(28, 24, 22, 22);
    ctx.fillStyle = '#8a83a6'; ctx.font = mono(22);
    ctx.fillText('TRAINING RUN', 66, 43); ctx.fillText('epoch ' + String(epoch).padStart(2, '0'), W - 190, 43);
    ctx.fillStyle = '#241f3a'; ctx.fillRect(28, 62, W - 56, 2);
    ctx.strokeStyle = '#241f3a'; ctx.lineWidth = 1;                              // chart frame
    for (let g = 0; g < 5; g++) { ctx.beginPath(); ctx.moveTo(28, 110 + g * 70); ctx.lineTo(W - 28, 110 + g * 70); ctx.stroke(); }
    ctx.strokeStyle = ACCENT; ctx.lineWidth = 4; ctx.shadowColor = ACCENT; ctx.shadowBlur = 12; ctx.beginPath();
    loss.forEach((v, i) => { const x = 28 + (i / (N - 1)) * (W - 56), y = 110 + (1 - v) * 266; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke(); ctx.shadowBlur = 0;
    const pct = Math.min(1, loss.length / N);
    ctx.fillStyle = '#8a83a6'; ctx.font = mono(20); ctx.fillText('loss', 28, 98);
    ctx.fillStyle = '#e9e4ff'; ctx.font = mono(54, '600'); ctx.fillText((loss.length ? loss[loss.length - 1] : 0.9).toFixed(2), 28, 470);
    ctx.fillStyle = '#8a83a6'; ctx.font = mono(20); ctx.fillText('progress', 330, 440);
    ctx.fillStyle = '#1b1730'; ctx.fillRect(330, 458, 400, 16);
    ctx.fillStyle = ACCENT; ctx.fillRect(330, 458, 400 * pct, 16);
    for (let i = 0; i < 12; i++) { ctx.fillStyle = i / 12 < pct ? ACCENT_GLOW : '#1b1730'; ctx.fillRect(28 + i * 36, 520, 26, 36); }   // tiny "gpu" blocks
    tex.needsUpdate = true;
  }
  return {
    texture: tex,
    update(now) {
      if (now - last < (REDUCED_MOTION ? 700 : 150)) return;
      last = now;
      loss.push(lossAt(step++));
      if (loss.length > N) reset();
      draw();
    },
  };
}

// ---------------------------------------------------------------- the desk robot's screen face (contact)
function makeRobotFace() {
  const W = 512, H = 352;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.anisotropy = 8;
  const text = String(cfg.robotText || 'HELLO!').toUpperCase();
  let last = 0, t = 0, blink = 0, lookX = 0, lookTarget = 0, nextLook = 2;
  function draw() {
    ctx.fillStyle = '#0c0a18'; ctx.fillRect(0, 0, W, H);
    const open = blink > 0 ? 0.1 : 1;
    ctx.fillStyle = ACCENT; ctx.shadowColor = ACCENT; ctx.shadowBlur = 24;
    for (const ex of [150, 362]) {                                           // two eyes
      const h = 120 * open, w = 90;
      ctx.beginPath(); ctx.roundRect(ex - w / 2 + lookX * 22, 110 - h / 2, w, Math.max(h, 8), 28); ctx.fill();
    }
    ctx.shadowBlur = 0;
    ctx.strokeStyle = ACCENT; ctx.lineWidth = 10; ctx.lineCap = 'round'; ctx.beginPath();   // smile
    ctx.arc(256 + lookX * 10, 190, 60, 0.25, Math.PI - 0.25); ctx.stroke();
    ctx.fillStyle = '#8a83a6'; ctx.font = '600 30px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center'; ctx.fillText((Math.floor(t * 1.4) % 2 ? text + ' _' : text), 256, 316); ctx.textAlign = 'left';
    tex.needsUpdate = true;
  }
  return {
    texture: tex,
    update(now) {
      if (now - last < (REDUCED_MOTION ? 700 : 70)) return;
      const dt = (now - last) / 1000; last = now; t += dt; nextLook -= dt;
      blink = blink > 0 ? blink - dt : (Math.random() < 0.025 ? 0.14 : 0);
      if (nextLook < 0) { lookTarget = [-1, 0, 1, 0][Math.floor(Math.random() * 4)]; nextLook = 1.5 + Math.random() * 2.5; }
      lookX += (lookTarget - lookX) * 0.25;
      draw();
    },
  };
}

// ---------------------------------------------------------------- materials
const SCREEN_MATS = new Set(['screen_tex', 'screen_dash', 'screen_robot']);

function styleScreen(m) {
  let maker;
  if (m.name === 'screen_tex') { terminal = terminal || makeTerminal(); maker = terminal; m.userData.emissive = { day: 0.9, night: 1.7 }; }
  else if (m.name === 'screen_dash') { dashboard = dashboard || makeDashboard(); maker = dashboard; m.userData.emissive = { day: 0.9, night: 1.7 }; }
  else { robot = robot || makeRobotFace(); maker = robot; m.userData.emissive = { day: 1.0, night: 1.9 }; }
  m.color.set(0x000000); m.emissive.set(0xffffff); m.emissiveMap = maker.texture;
  m.userData.noHighlight = true;
  m.envMapIntensity = 0;
  m.polygonOffset = true;                // screens are decals on their housing: pull them slightly towards the camera
  m.polygonOffsetFactor = -2;
  m.polygonOffsetUnits = -2;
}

function styleLiveMaterial(m) {          // live (unbaked) preview only: base colours come from the glTF, set the finish + glow by name
  const n = m.name;
  const glow = (hex, day, night, base = 0x101010) => { m.color.set(base); m.emissive.set(hex); m.userData.noHighlight = true; m.userData.emissive = { day, night }; };
  if (n === 'neon_violet' || n === 'led_violet') glow(0xc4a6ff, 1.5, 3.0);
  else if (n === 'net_node') glow(0xe4d6ff, 2.0, 3.5);
  else if (n === 'net_link') glow(0x9b6bff, 1.0, 2.0);
  else if (n.startsWith('ckpt')) glow(0xc4a6ff, 1.2, 2.5);
  else if (n === 'led_warm') glow(0xffb45e, 0.8, 3.0);
  else if (n === 'paper_lamp') glow(0xffc27a, 0.6, 2.0, 0x403020);
  else if (n.startsWith('wood') || n.startsWith('floor')) { m.roughness = 0.55; m.metalness = 0; }
  else if (n === 'metal') { m.metalness = 0.8; m.roughness = 0.4; m.userData.env = 0.8; }
  else { m.roughness = Math.max(m.roughness, 0.6); m.metalness = 0; }
}

function makeBakedMaterial(dayTex) {
  const mat = new THREE.MeshBasicMaterial({ map: dayTex });
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = 1;
  mat.polygonOffsetUnits = 1;
  mat.color.setScalar(bakedGain);                                // the atlas was baked at reduced light so it does not clip
  mat.onBeforeCompile = (shader) => {                            // cross-fade between the day and the night atlas
    shader.uniforms.uMap2 = bakeUniforms.uMap2;
    shader.uniforms.uMix = bakeUniforms.uMix;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uMap2;\nuniform float uMix;')
      .replace('#include <map_fragment>', '#ifdef USE_MAP\n vec4 bakeA = texture2D( map, vMapUv );\n vec4 bakeB = texture2D( uMap2, vMapUv );\n diffuseColor *= mix( bakeA, bakeB, uMix );\n#endif');
  };
  mat.customProgramCacheKey = () => 'baked-mix';
  return mat;
}

// ---------------------------------------------------------------- live-mode lights
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 110 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 2.5;
const hemi = new THREE.HemisphereLight(0xffffff, 0x9a978f, 0.65);
const lamp = new THREE.PointLight(0xffd0a0, 0, 9, 2);
const glow = new THREE.PointLight(0xdfe6f5, 0, 7, 2);
const accentLight = new THREE.PointLight(0x9b6bff, 0, 9, 2);       // the neural network glow
const lantern = new THREE.PointLight(0xffb870, 0, 10, 2);          // reading lamp
const LIVE = {
  day: { sun: 0.0, hemi: 0.2, lamp: 26, glow: 5, accentLight: 8, lantern: 24, hemiSky: 0xffd9b0, hemiGround: 0x2a1f18 },
  night: { sun: 0.0, hemi: 0.05, lamp: 10, glow: 9, accentLight: 20, lantern: 8, hemiSky: 0x2b2466, hemiGround: 0x0c0a14 },
};

function makeGround() {
  if (baked) {                                   // soft contact shadow under the plinth (the room's own shadows are baked in)
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(128, 128, 20, 128, 128, 126);
    g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(0.6, 'rgba(0,0,0,0.25)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, opacity: 0.5 }));
    m.material.fog = false;
    m.rotation.x = -Math.PI / 2; m.position.set(0.2, -0.52, 0.2); m.scale.set(14.5, 14.5, 1);
    return m;
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({ opacity: 0.35 }));
  m.rotation.x = -Math.PI / 2; m.position.y = -0.505; m.receiveShadow = true;
  return m;
}

// ---------------------------------------------------------------- loading
async function loadTexture(url) {
  const t = await new THREE.TextureLoader().loadAsync(url);
  t.flipY = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

async function loadAll(base, onProgress) {
  const dir = `${base}/assets/room/`;
  try { manifest = { ...DEFAULT_MANIFEST, ...(await (await fetch(dir + 'hotspots.json')).json()) }; }
  catch { console.warn('hotspots.json not found - using defaults'); }

  const gltf = await new GLTFLoader().loadAsync(dir + 'room.glb', (e) => { if (e.lengthComputable) onProgress((e.loaded / e.total) * 0.6); });
  const root = gltf.scene;

  let bakedTex = null;
  if (manifest.baked && manifest.baked.day && manifest.baked.night) {
    try {
      bakedTex = { day: await loadTexture(dir + manifest.baked.day), night: await loadTexture(dir + manifest.baked.night) };
      baked = true;
      bakedGain = manifest.baked.gain ?? 2.5;
    } catch (e) { console.warn('baked atlases could not be loaded - falling back to live lights', e); baked = false; }
  }
  onProgress(0.85);

  root.traverse((o) => {                                     // hotspot groups: custom property "hotspot" on the glTF node
    const sec = o.userData?.hotspot;
    if (!sec) return;
    hot[sec] = hot[sec] || { meshes: [], hover: 0, anchor: new THREE.Vector3() };
    const add = (m) => { if (m.isMesh) { m.userData.section = sec; hot[sec].meshes.push(m); hotMeshes.push(m); } };
    add(o); o.traverse(add);
  });

  if (baked) {
    bakeUniforms.uMap2.value = bakedTex.night;
    bakedShared = makeBakedMaterial(bakedTex.day);
    for (const sec of Object.keys(hot)) bakedBySection[sec] = makeBakedMaterial(bakedTex.day);
    const seen = new Set();
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = false;
      const mats = [].concat(o.material);
      if (mats.some((m) => SCREEN_MATS.has(m.name))) {         // animated screens stay live
        const m = mats[0];
        if (!seen.has(m)) { seen.add(m); styleScreen(m); liveMats.push(m); }
        o.renderOrder = 2;
        return;
      }
      o.material = bakedBySection[o.userData.section] || bakedShared;
    });
    sun.visible = hemi.visible = lamp.visible = glow.visible = accentLight.visible = lantern.visible = false;
    renderer.shadowMap.enabled = false;
  } else {
    const seen = new Set();
    root.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) if (!seen.has(m)) { seen.add(m); SCREEN_MATS.has(m.name) ? styleScreen(m) : styleLiveMaterial(m); }
    });
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      const own = o.userData.section;
      const arr = [].concat(o.material).map((m) => {
        const mm = own ? m.clone() : m;
        mm.userData = { ...m.userData };
        liveMats.push(mm);
        return mm;
      });
      o.material = Array.isArray(o.material) ? arr : arr[0];
    });
  }

  scene.add(root);
  if (manifest.network) network = createNetwork({ scene, data: manifest.network });
  scene.add(sun, sun.target, hemi, lamp, glow, accentLight, lantern);
  scene.add(makeGround());

  for (const [k, s] of Object.entries(manifest.sections)) if (hot[k]) hot[k].anchor.copy(v3(s.anchor));
  lamp.position.copy(v3(manifest.lights.desk_lamp));
  glow.position.copy(v3(manifest.lights.screen_glow));
  accentLight.position.copy(v3(manifest.lights.network || [0.6, 2.7, 0.4]));
  lantern.position.copy(v3(manifest.lights.reading_lamp || [-3.5, 1.5, -0.75]));
  renderer.shadowMap.needsUpdate = true;
  onProgress(1);
}

// ---------------------------------------------------------------- theme
function applyThemeFrame() {
  const t = themeT;
  const d = manifest.themes.day, n = manifest.themes.night;
  renderer.toneMappingExposure = Math.pow(2, EXPOSURE_STOPS + DAY_EXPOSURE * (1 - t));
  if (gradePass) gradePass.uniforms.contrast.value = lerp(DAY_CONTRAST, GRADE.contrast, t);

  if (baked) {
    bakeUniforms.uMix.value = t;
    const tweak = lerp(BAKED_TWEAK.day, BAKED_TWEAK.night, t);
    for (const mat of [bakedShared, ...Object.values(bakedBySection)]) {
      const h = mat === bakedShared ? 0 : (hotAmount.get(mat) || 0);
      mat.color.setScalar(bakedGain * tweak * (1 + 0.16 * h));
    }
    if (bloomPass) bloomPass.strength = lerp(BLOOM.strength, BLOOM.strength * 1.6, t);
  } else {
    const L = LIVE;
    sun.intensity = lerp(L.day.sun, L.night.sun, t);
    sun.color.setRGB(...d.sun_color).lerp(new THREE.Color(...n.sun_color), t);
    sun.position.copy(v3(d.sun_position).lerp(v3(n.sun_position), t));
    sun.target.position.set(0, 1, -2);
    hemi.intensity = lerp(L.day.hemi, L.night.hemi, t);
    hemi.color.copy(mixColor(L.day.hemiSky, L.night.hemiSky, t));
    hemi.groundColor.copy(mixColor(L.day.hemiGround, L.night.hemiGround, t));
    lamp.intensity = lerp(L.day.lamp, L.night.lamp, t);
    glow.intensity = lerp(L.day.glow, L.night.glow, t);
    accentLight.intensity = lerp(L.day.accentLight, L.night.accentLight, t);
    lantern.intensity = lerp(L.day.lantern, L.night.lantern, t);
    if (Math.abs(t - shadowT) > 0.0005) { renderer.shadowMap.needsUpdate = true; shadowT = t; }
  }
  for (const m of liveMats) {
    const e = m.userData?.emissive;
    if (e) m.emissiveIntensity = lerp(e.day, e.night, t);
    if (m.userData?.env !== undefined) m.envMapIntensity = m.userData.env * lerp(1, 0.4, t);
  }
}

// ---------------------------------------------------------------- camera
function moveCamera(toPos, toTarget, ms = 1100) {
  tween = { t: 0, ms: REDUCED_MOTION ? 1 : ms, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), toPos, toTarget };
  controls.enabled = false;
}

function resize() {
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height)), aspect = w / h;
  renderer.setSize(w, h, false);
  if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); }
  const vfov = (2 * Math.atan(Math.tan((HFOV * Math.PI) / 360) / aspect) * 180) / Math.PI;
  camera.fov = Math.min(70, Math.max(26, vfov));
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------- start
export async function startRoom(opts) {
  cfg = opts;
  canvas = opts.canvas;
  const base = opts.base || '';
  const onProgress = opts.onProgress || (() => {});
  const onHover = opts.onHover || (() => {});
  const onPick = opts.onPick || (() => {});
  const onFrame = opts.onFrame || (() => {});
  themeT = themeTarget = opts.theme === 'day' ? 0 : 1;

  renderer = new THREE.WebGLRenderer({ canvas, antialias: LOW_POWER, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;     // Blender 4.x uses AgX as well
  renderer.toneMappingExposure = Math.pow(2, EXPOSURE_STOPS);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 4;
  controls.maxDistance = 70;

  if (!LOW_POWER) {
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });   // MSAA on the HDR target
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
    gradePass = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, contrast: { value: GRADE.contrast }, saturation: { value: GRADE.saturation } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D tDiffuse; uniform float contrast; uniform float saturation; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tDiffuse, vUv); float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
          c.rgb = mix(vec3(l), c.rgb, saturation); c.rgb = (c.rgb - 0.5) * contrast + 0.5; gl_FragColor = c; }`,
    });
    composer.addPass(gradePass);
  }
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;   // live mode: reflections on metals

  await loadAll(base, onProgress);
  new ResizeObserver(resize).observe(canvas);
  resize();

  // initial camera + limits
  camera.position.copy(v3(manifest.overview.camera));
  controls.target.copy(v3(manifest.overview.target));
  const off = camera.position.clone().sub(controls.target);
  const az = Math.atan2(off.x, off.z);
  controls.minAzimuthAngle = az - 0.75;
  controls.maxAzimuthAngle = az + 0.75;
  controls.update();

  // picking / hover
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(hotMeshes, false)[0];
    return hit ? hit.object.userData.section : null;
  }
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) { const k = pick(e); if (k) onPick(k); }
    down = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || e.buttons) return;
    const k = pick(e);
    if (k !== hoverKey) { hoverKey = k; canvas.style.cursor = k ? 'pointer' : 'grab'; onHover(k, e); }
    else if (k) onHover(k, e);
  });
  canvas.addEventListener('pointerleave', () => { if (hoverKey) { hoverKey = null; onHover(null); } });

  // loop
  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const now = performance.now();

    if (tween) {
      tween.t += (dt * 1000) / tween.ms;
      const k = ease(Math.min(tween.t, 1));
      camera.position.lerpVectors(tween.fromPos, tween.toPos, k);
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, k);
      if (tween.t >= 1) { tween = null; controls.enabled = true; }
    }
    controls.update();

    const w = canvas.clientWidth, h = canvas.clientHeight;
    viewShift = lerp(viewShift, viewShiftTarget, REDUCED_MOTION ? 1 : 0.1);
    camera.setViewOffset(w, h, viewShift, ROOM_LIFT * h, w, h);

    themeT += Math.sign(themeTarget - themeT) * Math.min(Math.abs(themeTarget - themeT), dt * 1.4);

    for (const [key, hs] of Object.entries(hot)) {
      hs.hover = lerp(hs.hover, hoverKey === key || focusedKey === key ? 1 : 0, 0.15);
      if (baked) hotAmount.set(bakedBySection[key], hs.hover);
      else for (const m of hs.meshes) for (const mat of [].concat(m.material)) {
        if (!mat.userData.noHighlight) mat.emissive.setScalar(hs.hover * 0.16);
      }
    }
    applyThemeFrame();
    if (terminal) terminal.update(now);
    if (dashboard) dashboard.update(now);
    if (robot) robot.update(now);
    if (network) network.update(dt, now, themeT);

    onFrame((key) => {                                   // screen position of a hotspot anchor (CSS px)
      const hs = hot[key];
      if (!hs) return null;
      tmp.copy(hs.anchor).project(camera);
      const r = canvas.getBoundingClientRect();
      return { x: r.left + ((tmp.x * 0.5 + 0.5) * w - viewShift), y: r.top + ((-tmp.y * 0.5 + 0.5) * h - ROOM_LIFT * h), visible: tmp.z < 1 };
    });

    if (!paused) { if (composer) composer.render(); else renderer.render(scene, camera); }
  }
  animate();

  return {
    baked,
    sections: () => Object.keys(hot),
    focus(key) {
      if (network && hot[key]) network.fire(hot[key].anchor);
      const s = manifest.sections[key];
      focusedKey = key;
      if (s) moveCamera(v3(s.camera), v3(s.target));
    },
    overview() {
      focusedKey = null;
      moveCamera(v3(manifest.overview.camera), v3(manifest.overview.target));
    },
    setTheme(name, instant = false) {
      themeTarget = name === 'day' ? 0 : 1;
      if (instant || REDUCED_MOTION) themeT = themeTarget;
    },
    setHover(key) { hoverKey = key; canvas.style.cursor = key ? 'pointer' : 'grab'; },
    setViewShift(px) { viewShiftTarget = px; },
    setPaused(p) { paused = !!p; },
  };
}
