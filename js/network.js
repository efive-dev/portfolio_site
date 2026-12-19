// The glowing neural network floating over the pedestal.
//
// The nodes and links are part of the baked model (static glow). This module adds the LIVE part on top of them:
// soft pulsing halos on every node and small signals that travel through the layers. When a section is opened,
// fire(target) sends a brighter signal through the network and out to that corner of the room.
//
//   const net = createNetwork({ scene, data: manifest.network });   // data: { nodes: [[x,y,z]], layers: [[ids]], links: [[a,b]] }
//   net.update(dt, nowMs, t)      // t: 0 = day (warm), 1 = night (violet glow)
//   net.fire(new THREE.Vector3(x, y, z))

import * as THREE from 'three';

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createNetwork({ scene, data }) {
  const nodes = data.nodes.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const next = new Map();
  for (const [a, b] of data.links) { if (!next.has(a)) next.set(a, []); next.get(a).push(b); }
  const inputs = data.layers[0], lastLayer = data.layers[data.layers.length - 1];

  const tex = glowTexture();
  const group = new THREE.Group();
  scene.add(group);
  const sprite = (hex, scale) => {
    const m = new THREE.SpriteMaterial({ map: tex, color: hex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const sp = new THREE.Sprite(m); sp.scale.setScalar(scale); group.add(sp); return sp;
  };

  const halos = nodes.map((p) => {
    const sp = sprite(0x9b6bff, 0.8); sp.position.copy(p);
    return { sp, phase: Math.random() * 6, flash: 0 };
  });
  const signals = [];
  const flashes = [];
  let idleIn = 0.8;

  function spawn(ids, targetPoint, speed, big) {
    const pts = ids.map((i) => nodes[i]);
    if (targetPoint) pts.push(targetPoint.clone());
    const sp = sprite(big ? 0xe4d6ff : 0xc4a6ff, big ? 0.7 : 0.38);
    sp.position.copy(pts[0]);
    signals.push({ sp, ids, pts, seg: 0, u: 0, speed, hasTarget: !!targetPoint, big });
  }
  function randomPath(endAtLastLayer) {
    const ids = [inputs[Math.floor(Math.random() * inputs.length)]];
    while (next.has(ids[ids.length - 1])) {
      const n = next.get(ids[ids.length - 1]);
      ids.push(n[Math.floor(Math.random() * n.length)]);
    }
    return ids;
  }

  function update(dt, now, t) {
    const k = 0.55 + 0.45 * t;
    idleIn -= dt;
    if (idleIn < 0) { spawn(randomPath(), null, 1.7, false); idleIn = 0.9 + Math.random() * 1.1; }

    for (let i = signals.length - 1; i >= 0; i--) {
      const s = signals[i];
      const a = s.pts[s.seg], b = s.pts[s.seg + 1];
      const len = Math.max(a.distanceTo(b), 0.001);
      s.u += (s.speed * dt) / len;
      if (s.u >= 1) {
        s.seg++; s.u = 0;
        const id = s.ids[s.seg];
        if (id !== undefined) halos[id].flash = 1;
        if (s.seg >= s.pts.length - 1) {
          if (s.hasTarget) { const f = sprite(0xe4d6ff, 0.5); f.position.copy(s.pts[s.pts.length - 1]); flashes.push({ sp: f, life: 0 }); }
          group.remove(s.sp); s.sp.material.dispose(); signals.splice(i, 1);
          continue;
        }
      }
      const p0 = s.pts[s.seg], p1 = s.pts[s.seg + 1];
      s.sp.position.lerpVectors(p0, p1, s.u);
      if (s.hasTarget && s.seg === s.pts.length - 2) s.sp.position.y += Math.sin(s.u * Math.PI) * 0.5;      // a little arc on the way out
      s.sp.material.opacity = Math.min(1, 0.9 * k + 0.2);
    }
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i]; f.life += dt;
      const u = f.life / 0.7;
      if (u >= 1) { group.remove(f.sp); f.sp.material.dispose(); flashes.splice(i, 1); continue; }
      f.sp.scale.setScalar(0.5 + u * 1.6); f.sp.material.opacity = (1 - u) * 0.9;
    }
    for (const h of halos) {
      h.flash = Math.max(0, h.flash - dt * 2.2);
      h.sp.material.opacity = (0.22 + 0.14 * Math.sin(now * 0.0018 + h.phase) + h.flash * 0.6) * k;
      h.sp.scale.setScalar(0.75 + 0.1 * Math.sin(now * 0.0018 + h.phase) + h.flash * 0.45);
    }
  }

  function fire(target) {
    const ids = randomPath();
    spawn(ids, target, 6.5, true);
    spawn(randomPath(), target, 5.5, true);
  }

  return { update, fire, group };
}
