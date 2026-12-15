// Physically grounded automotive glass fracture & debris system:
// - Laminated Windscreen: 512x256 Hertzian radial/concentric fracture & specular facet-glint maps,
//   crystal-clear uncracked glass, 3D PVB interlayer inward bowl-sag, and outer-ply spall bursts.
// - Tempered Side/Quarter/Rear Panes: 28 ms craze stress-wave flash, retained 3D jagged glass teeth
//   wedged inside the rubber window channel, distributed cuboidal safety-glass dice granules
//   sampled across the real 3D pane surface, and airborne glass micro-dust puffs.

export function createLaminatedFractureTextures(T) {
  if (typeof document === 'undefined') return null;
  const W = 512, H = 256;
  const crackCanvas = document.createElement('canvas');
  crackCanvas.width = W; crackCanvas.height = H;
  const ctx = crackCanvas.getContext('2d', {willReadFrequently: true});

  const glintCanvas = document.createElement('canvas');
  glintCanvas.width = W; glintCanvas.height = H;
  const gtx = glintCanvas.getContext('2d', {willReadFrequently: true});
  if (!ctx || !gtx) return null;

  const crackTex = new T.CanvasTexture(crackCanvas);
  crackTex.colorSpace = T.SRGBColorSpace;
  const glintTex = new T.CanvasTexture(glintCanvas);

  // Fresh canvases are already transparent. Avoid a second upload on the first intact snapshot.
  let lastSig = 'clear';
  let totalSeverity = 0;

  // Deterministic pseudo-random helper for repeatable stress-crack paths
  const prand = n => {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  };

  function drawFractureLocus(cx, cy, sev, seed) {
    const s = Math.max(0.22, Math.min(1.0, sev));

    // 1. Crushed Hertzian bullseye delamination core (white-frosted pulverized glass)
    const coreR = 11 + 26 * s;
    const grad = ctx.createRadialGradient(cx, cy, 1.5, cx, cy, coreR);
    grad.addColorStop(0.0, `rgba(252, 255, 255, ${(0.84 + 0.14 * s).toFixed(2)})`);
    grad.addColorStop(0.32, `rgba(232, 245, 252, ${(0.52 + 0.30 * s).toFixed(2)})`);
    grad.addColorStop(0.68, `rgba(206, 228, 242, ${(0.18 + 0.18 * s).toFixed(2)})`);
    grad.addColorStop(1.0, 'rgba(200, 224, 240, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // High specular facet glint in the crushed core
    const gGrad = gtx.createRadialGradient(cx, cy, 1, cx, cy, coreR * 1.4);
    gGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.95 * s).toFixed(2)})`);
    gGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    gtx.fillStyle = gGrad;
    gtx.beginPath();
    gtx.arc(cx, cy, coreR * 1.4, 0, Math.PI * 2);
    gtx.fill();

    // 2. Concentric stress-relief cobweb rings with irregular polygonal chord kinks
    const maxRing = 28 + 128 * s;
    let r = 6.5;
    let ringIdx = 0;
    while (r <= maxRing) {
      const frac = r / maxRing;
      const alpha = (1.0 - frac * 0.62) * (0.48 + 0.44 * s);
      const segs = Math.max(12, Math.round(14 + r * 0.22));
      ctx.strokeStyle = `rgba(240, 250, 255, ${alpha.toFixed(2)})`;
      ctx.lineWidth = r < 26 ? 1.55 : r < 68 ? 1.05 : 0.72;
      gtx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.95).toFixed(2)})`;
      gtx.lineWidth = ctx.lineWidth + 0.4;

      ctx.beginPath();
      gtx.beginPath();
      for (let k = 0; k <= segs; k++) {
        const a = (k / segs) * Math.PI * 2;
        const jit = 1.0 + (prand(seed * 73 + ringIdx * 31 + k) - 0.5) * 0.19;
        const px = cx + Math.cos(a) * r * jit;
        const py = cy + Math.sin(a) * r * 0.78 * jit;
        if (k === 0) { ctx.moveTo(px, py); gtx.moveTo(px, py); }
        else { ctx.lineTo(px, py); gtx.lineTo(px, py); }
      }
      ctx.closePath();
      gtx.closePath();
      ctx.stroke();
      gtx.stroke();

      r += (7.5 - 1.6 * s) + r * 0.16;
      ringIdx++;
    }

    // 3. Primary radial fracture rays + realistic secondary stress-bifurcation forks
    const rays = Math.round(16 + 18 * s);
    for (let k = 0; k < rays; k++) {
      const baseA = (k / rays) * Math.PI * 2 + (prand(seed * 41 + k) - 0.5) * 0.22;
      const maxLen = (42 + 158 * s) * (0.55 + prand(seed * 97 + k * 5) * 0.68);
      const major = k % 3 === 0;
      const alpha = major ? (0.78 + 0.20 * s) : (0.42 + 0.32 * s);
      ctx.strokeStyle = major
        ? `rgba(252, 255, 255, ${alpha.toFixed(2)})`
        : `rgba(218, 238, 250, ${alpha.toFixed(2)})`;
      ctx.lineWidth = major ? 1.45 : 0.82;
      gtx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.95).toFixed(2)})`;
      gtx.lineWidth = ctx.lineWidth + 0.5;

      let px = cx, py = cy;
      let curA = baseA;
      const steps = 7;
      ctx.beginPath(); gtx.beginPath();
      ctx.moveTo(px, py); gtx.moveTo(px, py);
      for (let st = 1; st <= steps; st++) {
        curA += (prand(seed * 131 + k * 17 + st) - 0.5) * 0.22;
        const stepLen = maxLen / steps;
        px += Math.cos(curA) * stepLen;
        py += Math.sin(curA) * stepLen * 0.78;
        ctx.lineTo(px, py);
        gtx.lineTo(px, py);

        // Secondary stress bifurcation branch mid-ray
        if (major && (st === 3 || st === 5) && prand(seed * 59 + k * 13 + st) > 0.35) {
          const forkSign = prand(seed * 19 + k + st) > 0.5 ? 1 : -1;
          const forkA = curA + forkSign * (0.28 + prand(k * 23 + st) * 0.34);
          const fLen = maxLen * 0.34;
          const fx1 = px + Math.cos(forkA) * fLen * 0.55;
          const fy1 = py + Math.sin(forkA) * fLen * 0.55 * 0.78;
          const fx2 = fx1 + Math.cos(forkA + forkSign * 0.14) * fLen * 0.55;
          const fy2 = fy1 + Math.sin(forkA + forkSign * 0.14) * fLen * 0.55 * 0.78;
          ctx.moveTo(px, py); ctx.lineTo(fx1, fy1); ctx.lineTo(fx2, fy2);
          gtx.moveTo(px, py); gtx.lineTo(fx1, fy1); gtx.lineTo(fx2, fy2);
          ctx.moveTo(px, py); gtx.moveTo(px, py);
        }
      }
      ctx.stroke();
      gtx.stroke();
    }
  }

  function redraw(cracksBuf, isCracked) {
    if (!isCracked) {
      if (lastSig === 'clear') return { changed: false, maxSeverity: 0, newLocus: null };
      lastSig = 'clear';
      totalSeverity = 0;
      ctx.clearRect(0, 0, W, H);
      gtx.clearRect(0, 0, W, H);
      crackTex.needsUpdate = true;
      glintTex.needsUpdate = true;
      return { changed: true, maxSeverity: 0, newLocus: null };
    }
    const count = cracksBuf ? Math.floor(cracksBuf.length / 3) : 0;
    let sig = count > 0 ? '' : 'fallback';
    let sumSev = 0;
    let maxSev = 0;
    let hottest = null;
    for (let i = 0; i < count; i++) {
      const b = i * 3;
      const u = cracksBuf[b], v = cracksBuf[b + 1], sev = cracksBuf[b + 2];
      sig += `${Math.round(u * 50)},${Math.round(v * 50)},${Math.round(sev * 25)};`;
      sumSev += sev;
      if (sev >= maxSev) { maxSev = sev; hottest = [u, v, sev]; }
    }
    if (sig === lastSig) return { changed: false, maxSeverity: maxSev, newLocus: null };
    const deepened = sumSev > totalSeverity + 0.08;
    totalSeverity = sumSev;
    lastSig = sig;

    // Leave uncracked areas 100% transparent & crystal clear (zero gray rectangle wash!)
    ctx.clearRect(0, 0, W, H);
    gtx.clearRect(0, 0, W, H);
    if (count > 0) {
      for (let i = 0; i < count; i++) {
        const b = i * 3;
        const cx = (1.0 - cracksBuf[b]) * W;
        const cy = (1.0 - cracksBuf[b + 1]) * H;
        drawFractureLocus(cx, cy, cracksBuf[b + 2], i + 1);
      }
    } else {
      drawFractureLocus(W * 0.5, H * 0.42, 0.58, 1);
      maxSev = 0.58;
      hottest = [0.5, 0.58, 0.58];
    }
    crackTex.needsUpdate = true;
    glintTex.needsUpdate = true;
    return { changed: true, maxSeverity: maxSev, newLocus: deepened ? hottest : null };
  }

  redraw(null, false);
  return {
    crackTex,
    glintTex,
    redraw,
    dispose() {
      crackTex.dispose();
      glintTex.dispose();
    },
  };
}

/**
 * Build a jagged ring of 3D retained crazed glass teeth wedged around the rubber channel of a
 * tempered window mesh, parented to the same node so door window teeth swing open with the door!
 */
export function createRetainedSealTeeth(T, paneMesh) {
  const geom = paneMesh?.geometry;
  const pos = geom?.attributes?.position;
  if (!pos || pos.count < 6 || !paneMesh.parent) return null;

  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return null;
  const center = new T.Vector3();
  bb.getCenter(center);
  const size = new T.Vector3();
  bb.getSize(size);
  const minDim = Math.min(size.x, size.y, size.z);
  // Identify plane tangent axes vs thin normal axis
  const normalAxis = size.x <= minDim + 1e-4 ? 0 : (size.y <= minDim + 1e-4 ? 1 : 2);

  // Pick vertices near the perimeter of the pane bounding box
  const edgePts = [];
  const v = new T.Vector3();
  const stride = Math.max(1, Math.floor(pos.count / 90));
  for (let i = 0; i < pos.count; i += stride) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const nx = (v.x - bb.min.x) / Math.max(1e-4, size.x);
    const ny = (v.y - bb.min.y) / Math.max(1e-4, size.y);
    const nz = (v.z - bb.min.z) / Math.max(1e-4, size.z);
    const coords = [nx, ny, nz];
    coords.splice(normalAxis, 1);
    const nearEdge = coords[0] < 0.14 || coords[0] > 0.86 || coords[1] < 0.14 || coords[1] > 0.86;
    if (nearEdge) edgePts.push(v.clone());
  }
  if (edgePts.length < 4) return null;

  const toothCount = Math.min(26, edgePts.length);
  const toothGeom = new T.ConeGeometry(0.022, 0.048, 3);
  toothGeom.scale(1.0, 1.0, 0.18);
  const toothMat = new T.MeshStandardMaterial({
    color: 0xdff2fa,
    roughness: 0.18,
    metalness: 0.12,
    transparent: true,
    opacity: 0.84,
  });
  const mesh = new T.InstancedMesh(toothGeom, toothMat, toothCount);
  mesh.position.copy(paneMesh.position);
  mesh.quaternion.copy(paneMesh.quaternion);
  mesh.scale.copy(paneMesh.scale);
  mesh.visible = false;

  const dummy = new T.Object3D();
  const up = new T.Vector3(0, 1, 0);
  const inward = new T.Vector3();
  const q = new T.Quaternion();
  for (let i = 0; i < toothCount; i++) {
    const p = edgePts[Math.floor((i * edgePts.length) / toothCount)];
    inward.copy(center).sub(p);
    if (inward.lengthSq() < 1e-6) inward.set(0, 1, 0);
    else inward.normalize();
    q.setFromUnitVectors(up, inward);
    dummy.position.copy(p).addScaledVector(inward, 0.014);
    dummy.quaternion.copy(q);
    const sc = 0.65 + ((i * 7) % 5) * 0.18;
    dummy.scale.set(sc, sc * (0.8 + ((i * 3) % 4) * 0.22), 1.0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  paneMesh.parent.add(mesh);
  return {
    mesh,
    setVisible(v) { mesh.visible = !!v; },
    dispose() {
      mesh.parent?.remove(mesh);
      mesh.dispose?.();
      toothGeom.dispose();
      toothMat.dispose();
    },
  };
}

/**
 * Pooled cuboidal safety-glass dice + airborne glass micro-dust particle system.
 */
export function createGlassDebrisSystem(T, worldScene) {
  const MAX_SHARDS = 320;
  const MAX_DUST = 24;
  let fxQuality = 'high';

  // Glossy cuboidal safety-glass dice (tempered glass fractures into blunt specular cubes!)
  const shardGeom = new T.BoxGeometry(0.017, 0.012, 0.015);
  const shardMat = new T.MeshStandardMaterial({
    color: 0xe6f6ff,
    roughness: 0.06,
    metalness: 0.18,
    envMapIntensity: 1.8,
    transparent: true,
    opacity: 0.86,
  });
  const shardMesh = worldScene ? new T.InstancedMesh(shardGeom, shardMat, MAX_SHARDS) : null;
  const shards = Array.from({ length: MAX_SHARDS }, () => ({
    alive: false,
    life: 0,
    maxLife: 4.0,
    pos: new T.Vector3(),
    vel: new T.Vector3(),
    rot: new T.Euler(),
    omega: new T.Vector3(),
    scale: 1,
  }));

  // Airborne silica / glass-powder flash sprites on impact
  let dustTex = null;
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const ctx = c.getContext('2d', {willReadFrequently: true});
    if (ctx) {
      const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
      g.addColorStop(0, 'rgba(242, 250, 255, 0.72)');
      g.addColorStop(0.5, 'rgba(220, 236, 248, 0.28)');
      g.addColorStop(1, 'rgba(210, 230, 245, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      dustTex = new T.CanvasTexture(c);
    }
  }
  const dustGroup = worldScene ? new T.Group() : null;
  const dustPool = Array.from({ length: MAX_DUST }, () => {
    const mat = dustTex
      ? new T.SpriteMaterial({ map: dustTex, transparent: true, opacity: 0, depthWrite: false })
      : null;
    const sprite = mat ? new T.Sprite(mat) : null;
    if (sprite && dustGroup) {
      sprite.visible = false;
      dustGroup.add(sprite);
    }
    return {
      alive: false,
      age: 0,
      life: 0.65,
      pos: new T.Vector3(),
      vel: new T.Vector3(),
      baseScale: 0.45,
      sprite,
      mat,
    };
  });

  const dummy = new T.Object3D();
  const tmpPt = new T.Vector3();
  const centerWorld = new T.Vector3();
  let shardCursor = 0;
  let dustCursor = 0;
  let activeShards = 0;
  let activeDust = 0;
  let lastMs = 0;

  if (shardMesh && worldScene) {
    shardMesh.frustumCulled = false;
    dummy.position.set(0, -100, 0);
    dummy.scale.setScalar(0.001);
    dummy.updateMatrix();
    shardMesh.setMatrixAt(0, dummy.matrix);
    shardMesh.count = 1;
    shardMesh.instanceMatrix.needsUpdate = true;
    worldScene.add(shardMesh);
    if (dustGroup) worldScene.add(dustGroup);
  }

  function spawnMicroDust(worldPos, carVelWorld, count = 4) {
    if (!dustTex || !dustGroup) return;
    for (let k = 0; k < count; k++) {
      const d = dustPool[dustCursor];
      dustCursor = (dustCursor + 1) % MAX_DUST;
      d.alive = true;
      d.age = 0;
      d.life = 0.48 + (k % 3) * 0.14;
      const a = k * 1.9 + worldPos.x * 3.1;
      d.pos.set(
        worldPos.x + Math.cos(a) * 0.16,
        Math.max(0.15, worldPos.y + (k % 3 - 1) * 0.08),
        worldPos.z + Math.sin(a) * 0.16,
      );
      d.vel.set(
        carVelWorld.x * 0.45 + Math.cos(a) * 0.85,
        0.45 + (k % 2) * 0.35,
        carVelWorld.z * 0.45 + Math.sin(a) * 0.85,
      );
      d.baseScale = 0.32 + (k % 3) * 0.14;
      if (d.sprite) d.sprite.visible = true;
    }
    activeDust = MAX_DUST;
  }

  function spawnTemperedShatter(mesh, carVelWorld, localCenter = null) {
    if (!shardMesh) return;
    mesh.updateWorldMatrix(true, false);
    const posAttr = mesh.geometry?.attributes?.position;
    if (localCenter) centerWorld.copy(localCenter).applyMatrix4(mesh.matrixWorld);
    else centerWorld.setFromMatrixPosition(mesh.matrixWorld);

    const count = fxQuality === 'low' ? 34 : 78;
    const vCount = posAttr ? posAttr.count : 0;

    for (let k = 0; k < count; k++) {
      const s = shards[shardCursor];
      shardCursor = (shardCursor + 1) % MAX_SHARDS;
      s.alive = true;
      s.maxLife = 4.2 + (k % 6) * 0.45;
      s.life = s.maxLife;

      if (vCount > 0) {
        const vi = (k * 37) % vCount;
        tmpPt.set(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi)).applyMatrix4(mesh.matrixWorld);
        s.pos.copy(tmpPt);
      } else {
        const a = k * 2.3999632;
        const r = 0.08 + ((k * 17) % 10) * 0.025;
        s.pos.set(centerWorld.x + Math.cos(a) * r, Math.max(0.12, centerWorld.y + ((k % 7) - 3) * 0.05), centerWorld.z + Math.sin(a) * r);
      }

      // Explosive radial strain-energy release velocity + car momentum
      const a = k * 2.3999632 + centerWorld.x;
      const burstSpd = 1.4 + ((k * 13) % 11) * 0.34;
      s.vel.set(
        carVelWorld.x * 0.82 + Math.cos(a) * burstSpd,
        carVelWorld.y + 0.85 + (k % 5) * 0.58,
        carVelWorld.z * 0.82 + Math.sin(a) * burstSpd,
      );
      s.rot.set(k * 0.7, k * 1.1, k * 0.4);
      s.omega.set(8 + (k % 5) * 3.5, -9 + (k % 7) * 3.0, 7 - (k % 4) * 3.5);
      s.scale = 0.55 + ((k * 7) % 10) * 0.095;
    }
    activeShards = MAX_SHARDS;
    spawnMicroDust(centerWorld, carVelWorld, fxQuality === 'low' ? 2 : 5);
  }

  function spawnWindscreenSpall(mesh, carVelWorld, localCenter = null, severity = 0.6) {
    if (!shardMesh || !mesh) return;
    mesh.updateWorldMatrix(true, false);
    if (localCenter) centerWorld.copy(localCenter).applyMatrix4(mesh.matrixWorld);
    else centerWorld.setFromMatrixPosition(mesh.matrixWorld);

    const count = Math.round((fxQuality === 'low' ? 8 : 20) * Math.max(0.35, severity));
    for (let k = 0; k < count; k++) {
      const s = shards[shardCursor];
      shardCursor = (shardCursor + 1) % MAX_SHARDS;
      s.alive = true;
      s.maxLife = 2.6 + (k % 4) * 0.35;
      s.life = s.maxLife;
      const a = k * 2.3999632 + severity * 5.0;
      s.pos.set(
        centerWorld.x + Math.cos(a) * 0.14,
        Math.max(0.35, centerWorld.y + ((k % 5) - 2) * 0.05),
        centerWorld.z + Math.sin(a) * 0.14,
      );
      const spd = 1.2 + (k % 5) * 0.45;
      s.vel.set(
        carVelWorld.x * 0.65 + Math.cos(a) * spd,
        1.1 + (k % 4) * 0.48,
        carVelWorld.z * 0.65 + Math.sin(a) * spd,
      );
      s.rot.set(k * 0.9, k * 1.3, k * 0.5);
      s.omega.set(11, -12, 9);
      s.scale = 0.36 + ((k * 5) % 6) * 0.07; // finer outer-ply splinters
    }
    activeShards = MAX_SHARDS;
    spawnMicroDust(centerWorld, carVelWorld, 2);
  }

  function clear() {
    for (const s of shards) s.alive = false;
    activeShards = 0;
    if (shardMesh) shardMesh.count = 0;
    for (const d of dustPool) {
      d.alive = false;
      if (d.sprite) d.sprite.visible = false;
    }
    activeDust = 0;
  }

  function step(nowMs) {
    const dt = lastMs > 0 ? Math.min(0.05, Math.max(0.0, (nowMs - lastMs) * 0.001)) : 0.016;
    lastMs = nowMs;

    if (shardMesh && activeShards > 0) {
      let visible = 0;
      for (let i = 0; i < MAX_SHARDS; i++) {
        const s = shards[i];
        if (!s.alive) continue;
        s.life -= dt;
        if (s.life <= 0) {
          s.alive = false;
          continue;
        }
        s.vel.y -= 9.81 * dt;
        s.pos.addScaledVector(s.vel, dt);
        if (s.pos.y < 0.012) {
          s.pos.y = 0.012;
          if (s.vel.y < -0.25) s.vel.y *= -0.32;
          else s.vel.y = 0;
          const drag = Math.exp(-5.2 * dt);
          s.vel.x *= drag;
          s.vel.z *= drag;
          s.omega.multiplyScalar(drag);
        }
        s.rot.x += s.omega.x * dt;
        s.rot.y += s.omega.y * dt;
        s.rot.z += s.omega.z * dt;
        const fade = Math.min(1, s.life * 1.4);
        dummy.position.copy(s.pos);
        dummy.rotation.copy(s.rot);
        dummy.scale.setScalar(s.scale * fade);
        dummy.updateMatrix();
        shardMesh.setMatrixAt(visible++, dummy.matrix);
      }
      shardMesh.count = visible;
      activeShards = visible;
      if (visible > 0) shardMesh.instanceMatrix.needsUpdate = true;
    }

    if (activeDust > 0) {
      let alive = 0;
      for (let i = 0; i < MAX_DUST; i++) {
        const d = dustPool[i];
        if (!d.alive) continue;
        d.age += dt;
        if (d.age >= d.life) {
          d.alive = false;
          if (d.sprite) d.sprite.visible = false;
          continue;
        }
        alive++;
        const frac = d.age / d.life;
        d.vel.multiplyScalar(Math.exp(-3.4 * dt));
        d.pos.addScaledVector(d.vel, dt);
        if (d.sprite && d.mat) {
          d.sprite.position.copy(d.pos);
          const sc = d.baseScale * (1.0 + frac * 2.1);
          d.sprite.scale.set(sc, sc, 1);
          d.mat.opacity = Math.max(0, (1 - frac) * (1 - frac) * 0.55);
        }
      }
      activeDust = alive;
    }
  }

  return {
    setFxQuality(q) { fxQuality = q === 'low' ? 'low' : 'high'; },
    spawnTemperedShatter,
    spawnWindscreenSpall,
    clear,
    step,
    prewarm(enable) {
      // Touch the shared dust texture during the covered render. All the
      // pooled sprites start hidden until the first windscreen impact.
      const dust = dustPool[0];
      if (dust?.sprite && !dust.alive) dust.sprite.visible = !!enable;
      if (!shardMesh) return;
      if (enable) {
        dummy.position.set(0, -100, 0);
        dummy.scale.setScalar(0.001);
        dummy.updateMatrix();
        shardMesh.setMatrixAt(0, dummy.matrix);
        shardMesh.count = 1;
        shardMesh.instanceMatrix.needsUpdate = true;
      } else {
        shardMesh.count = activeShards;
      }
    },
    dispose() {
      if (shardMesh && worldScene) {
        worldScene.remove(shardMesh);
        shardMesh.dispose?.();
      }
      if (dustGroup && worldScene) worldScene.remove(dustGroup);
      shardGeom.dispose();
      shardMat.dispose();
      dustTex?.dispose?.();
      for (const d of dustPool) d.mat?.dispose?.();
    },
  };
}
