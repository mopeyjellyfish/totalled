// TOTALLED Unified AAA GPU-Driven Living Micro-Ecosystem Engine (Pure Three.js r187 WebGPU + TSL).
//
// Brings plants, wildflowers, sunlit clearings, waterbanks, and twilight undergrowth alive in ONLY
// 4 instanced draw calls (zero per-frame CPU particle loops!):
//   1. Butterflies (140 sculpted 3D double-wing instances) fluttering lazily around real wildflower
//      clusters & sunny glades — active in calm daylight/golden hour, tucked away in rain/snow/night.
//   2. Pollinating Bees & Sunbeam Pollen Motes (420 instances) darting tight loops above flower
//      beds + drifting backlit golden pollen catching grazing sunlight.
//   3. Waterbank Dragonflies (48 metallic iridescent 4-wing instances) skimming & hovering above
//      riverbanks, sloughs, and pond reeds.
//   4. Bioluminescent Dusk/Night Fireflies (`Photinus pyralis`, 260 HDR instances) pulsing warmly
//      over tall grass & bushes at twilight/night, triggering soft Karis HDR bloom halos!

import { mulberry32 } from './tsl-common.mjs';

function buildButterflyGeom(T) {
  // Sculpted 3D double-wing butterfly (left fore+hind wing, right fore+hind wing, slender body)
  // `aWingSign` = -1 left wing, +1 right wing, 0 body; `aWingSpan` = distance from hinge for realistic flex!
  const pos = [
    // Left forewing (2 tris)
    0.0, 0.0,  0.025,   -0.068, 0.014,  0.048,   -0.062, 0.008, -0.006,
    0.0, 0.0,  0.025,   -0.062, 0.008, -0.006,    0.0,   0.0,   -0.012,
    // Left hindwing
    0.0, 0.0, -0.005,   -0.052, 0.004, -0.014,   -0.036, 0.0,   -0.046,
    0.0, 0.0, -0.005,   -0.036, 0.0,   -0.046,    0.0,   0.0,   -0.032,
    // Right forewing (2 tris)
    0.0, 0.0,  0.025,    0.062, 0.008, -0.006,    0.068, 0.014,  0.048,
    0.0, 0.0,  0.025,    0.0,   0.0,   -0.012,    0.062, 0.008, -0.006,
    // Right hindwing
    0.0, 0.0, -0.005,    0.036, 0.0,   -0.046,    0.052, 0.004, -0.014,
    0.0, 0.0, -0.005,    0.0,   0.0,   -0.032,    0.036, 0.0,   -0.046,
    // Slender dark thorax/abdomen
    -0.005, 0.0, 0.032,  0.005, 0.0, 0.032,  0.0, 0.0, -0.038,
  ];
  const wingSign = [
    0, -1, -1,  0, -1, 0,
    0, -1, -1,  0, -1, 0,
    0,  1,  1,  0,  0, 1,
    0,  1,  1,  0,  0, 1,
    0,  0,  0,
  ];
  const wingTip = [
    0, 1, 0.9,  0, 0.9, 0,
    0, 0.85, 0.8, 0, 0.8, 0,
    0, 0.9, 1,  0, 0, 0.9,
    0, 0.8, 0.85, 0, 0, 0.8,
    0, 0, 0,
  ];
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWingSign', new T.Float32BufferAttribute(wingSign, 1));
  g.setAttribute('aWingTip', new T.Float32BufferAttribute(wingTip, 1));
  g.computeVertexNormals();
  return g;
}

function buildDragonflyGeom(T) {
  // Slender elongated iridescent body + 4 narrow outstretched translucent wings
  const pos = [
    // Slender body
    -0.007, 0.0, 0.075,   0.007, 0.0, 0.075,   0.0, 0.0, -0.095,
    // Left fore+hind wings
    0.0, 0.004, 0.036,   -0.095, 0.012, 0.042,  -0.092, 0.010, 0.018,
    0.0, 0.004, 0.010,   -0.088, 0.008, 0.012,  -0.084, 0.006, -0.014,
    // Right fore+hind wings
    0.0, 0.004, 0.036,    0.092, 0.010, 0.018,   0.095, 0.012, 0.042,
    0.0, 0.004, 0.010,    0.084, 0.006, -0.014,  0.088, 0.008, 0.012,
  ];
  const wingSign = [
    0, 0, 0,
    0, -1, -1,
    0, -1, -1,
    0,  1,  1,
    0,  1,  1,
  ];
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWingSign', new T.Float32BufferAttribute(wingSign, 1));
  g.computeVertexNormals();
  return g;
}

function buildTinyDiamondGeom(T, radius = 0.018) {
  // Lightweight 2-triangle cross-diamond for bees, pollen motes & glowing fireflies (zero overdraw!)
  const r = radius;
  const pos = [
    -r, 0, 0,   r, 0, 0,   0, r * 1.15, 0,
    -r, 0, 0,   0, -r * 1.15, 0,   r, 0, 0,
     0, 0, -r,  0, 0, r,   0, r * 1.15, 0,
     0, 0, -r,  0, -r * 1.15, 0,   0, 0, r,
  ];
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Create a unified GPU-animated micro-ecosystem for any map!
 * Anchors:
 *   - `flowerAnchors`: array of `[threeX, threeY, threeZ]` wildflower/bush positions (for butterflies, bees, fireflies)
 *   - `waterAnchors`: array of `[threeX, threeY, threeZ]` riverbank/pond reed positions (for dragonflies)
 */
export function insectActivity(sunElevationDeg,rain,snow,airC,wind) {
  const unit=x=>Math.min(1,Math.max(0,x));
  const sky=unit(1-1.36*rain-1.55*snow);
  const calm=1-unit((wind-3)/8);
  const warmth=unit((airC-5)/11);
  return {
    day:unit((sunElevationDeg-2)/14)*sky*warmth*calm,
    night:unit((10-sunElevationDeg)/14)*sky*unit((airC-10)/8)*calm,
  };
}

export function createLivingInsectsSystem(T, TSL, {
  name = 'ENGINE_LIVING_INSECTS',
  flowerAnchors = [],
  waterAnchors = [],
  logAnchors = [],
  butterflyCount = 140,
  beePollenCount = 420,
  dragonflyCount = 48,
  fireflyCount = 260,
  gnatSwarmCount = 640,
  seed = 77101,
} = {}) {
  const {
    float, vec2, vec3, uniform,
    positionLocal, positionWorld, cameraPosition, attribute, instancedBufferAttribute, varying,
    sin, cos, clamp, mix, smoothstep, max, abs, dot, length, normalize, pow,
  } = TSL;

  const group = new T.Group();
  group.name = name;

  const rng = mulberry32(seed);
  const uTime = uniform(0.0);
  const uDayActivity = uniform(1.0);    // 1 in calm warm daylight, 0 at night or during heavy rain/snow
  const uNightFirefly = uniform(0.0);   // 1 at twilight/night in calm/light weather, 0 in bright midday
  const uWind = uniform(new T.Vector2());
  const cars=Array.from({length:7},()=>new T.Vector3(0,0,0));
  const uCars=TSL.uniformArray(cars,'vec3');
  // Lift ahead of the nose and drift downwind. This runs on vertices,
  // never reading the insect positions back to the CPU.
  const startle=TSL.Fn(([point])=>{
    const rise=float(0).toVar();
    TSL.Loop(7,({i})=>{
      const car=uCars.element(i);
      const delta=point.sub(car.xy);
      rise.assign(max(rise,smoothstep(2,16,dot(delta,delta)).oneMinus().mul(car.z)));
    });
    return rise;
  });
  const uSunDir = uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());

  const fallbackAnchors = flowerAnchors.length ? flowerAnchors : [[0, 1.0, 0]];
  const pickAnchor = (arr) => arr[Math.floor(rng() * arr.length)];
  const idMat = new T.Matrix4();

  // =========================================================================
  // 1. BUTTERFLIES (140 3D animated wing-flapping pollinators orbiting wildflower beds!)
  // =========================================================================
  let butterflyInst = null;
  if (butterflyCount > 0 && fallbackAnchors.length) {
    const bGeo = buildButterflyGeom(T);
    const bOrig = new Float32Array(butterflyCount * 4);  // [x, y, z, orbitR]
    const bMeta = new Float32Array(butterflyCount * 4);  // [speed, phase, flapHz, scale]
    const bCol = new Float32Array(butterflyCount * 3);   // species wing palette

    // Authentic natural butterfly species palettes (Monarch orange, Cloudless Sulphur yellow,
    // Eastern Tiger cream-gold, Gulf Fritillary copper, Spicebush Swallowtail muted blue-black)
    const palettes = [
      [0.95, 0.44, 0.08], // Monarch orange
      [0.96, 0.84, 0.16], // Cloudless Sulphur yellow
      [0.94, 0.90, 0.72], // White/cream Cabbage & Wood Nymph
      [0.92, 0.56, 0.14], // Gulf Fritillary warm amber
      [0.34, 0.56, 0.82], // Swallowtail iridescent blue-slate
    ];

    for (let i = 0; i < butterflyCount; i++) {
      const a = pickAnchor(fallbackAnchors);
      const o = i * 4;
      bOrig[o]     = a[0] + (rng() - 0.5) * .55;
      bOrig[o + 1] = a[1] + 0.08 + rng() * .38;
      bOrig[o + 2] = a[2] + (rng() - 0.5) * .55;
      bOrig[o + 3] = .45 + rng() * 1.65;

      bMeta[o]     = (0.32 + rng() * 0.44) * (rng() < 0.5 ? 1 : -1);
      bMeta[o + 1] = rng() * Math.PI * 2;
      bMeta[o + 2] = 13.0 + rng() * 8.5; // realistic ~2–3.5 wingbeats/sec (rad/s)
      bMeta[o + 3] = 0.85 + rng() * 0.65;

      const pal = palettes[Math.floor(rng() * palettes.length)];
      bCol[i * 3]     = pal[0];
      bCol[i * 3 + 1] = pal[1];
      bCol[i * 3 + 2] = pal[2];
    }

    const origAttr = new T.InstancedBufferAttribute(bOrig, 4);
    const metaAttr = new T.InstancedBufferAttribute(bMeta, 4);
    const colAttr  = new T.InstancedBufferAttribute(bCol, 3);

    const mat = new T.MeshStandardNodeMaterial();
    mat.name = `${name}_BUTTERFLIES_MAT`;
    mat.side = T.DoubleSide;
    mat.roughness = 0.62;
    mat.metalness = 0.04;

    const aOrig = instancedBufferAttribute(origAttr);
    const aMeta = instancedBufferAttribute(metaAttr);
    const aCol  = instancedBufferAttribute(colAttr);
    const aWS   = attribute('aWingSign', 'float');
    const aWT   = attribute('aWingTip', 'float');

    const tBase = uTime.mul(aMeta.x).add(aMeta.y);
    // Organic stop-and-go time warp: butterflies pause & hover briefly over flowers, then dart unpredictably!
    const t = tBase.add(sin(tBase.mul(1.37).add(aMeta.y.mul(2.1))).mul(0.58)).add(cos(tBase.mul(2.63)).mul(0.18));
    const r = aOrig.w;
    const roam=smoothstep(-.94,.16,sin(tBase.mul(.87).add(aMeta.y)));
    const rise=startle(aOrig.xz);
    const flight=max(roam,rise);
    const drift=sin(t.mul(.94)).mul(.04).add(.072).mul(flight);
    const px=aOrig.x.add(sin(t).mul(r).mul(flight)).add(uWind.x.mul(drift));
    const pz=aOrig.z.add(sin(t.mul(.71).add(1.3)).mul(r).mul(flight)).add(uWind.y.mul(drift));
    const py=aOrig.y.add(sin(t.mul(1.83)).mul(.34).add(.35).mul(flight)).add(rise.mul(1.12));

    // Analytical tangent heading so the butterfly always faces its direction of flight!
    const vx = cos(t).mul(r);
    const vz = cos(t.mul(.71).add(1.3)).mul(r.mul(.71));
    const vLen = max(float(0.05), length(vec2(vx, vz)));
    const fwdX = vx.div(vLen), fwdZ = vz.div(vLen);
    const sideX = fwdZ.negate(), sideZ = fwdX;

    // Wingbeat with brief natural glide pauses!
    const glideGate = smoothstep(-0.35, 0.45, sin(uTime.mul(1.1).add(aMeta.y.mul(2.7))));
    const flapAng = mix(float(.92),float(0),flight).add(flight.mul(sin(uTime.mul(aMeta.z).add(aMeta.y.mul(4.0))).mul(1.05).mul(float(0.32).add(glideGate.mul(0.68)))));
    const wCos = cos(flapAng), wSin = sin(flapAng);

    // Hide cleanly by collapsing scale to 0 when inactive (night / storm) or far from camera (> 55 m)
    const camD = length(cameraPosition.sub(vec3(px, py, pz)));
    const visScale = aMeta.w.mul(uDayActivity).mul(smoothstep(34.0, 58.0, camD).oneMinus());
    const lx = positionLocal.x.mul(visScale);
    const ly = positionLocal.y.mul(visScale);
    const lz = positionLocal.z.mul(visScale);

    // Fold left/right wings around spine hinge
    const absX = abs(lx);
    const flappedX = mix(lx, aWS.mul(absX.mul(wCos)), abs(aWS));
    const flappedY = mix(ly, absX.mul(wSin).add(ly), abs(aWS));

    mat.positionNode = vec3(
      px.add(sideX.mul(flappedX)).add(fwdX.mul(lz)),
      py.add(flappedY),
      pz.add(sideZ.mul(flappedX)).add(fwdZ.mul(lz)),
    );

    // Natural wing markings: dark charcoal wing margins + luminous backlit translucent wing membranes!
    const wingCol = mix(vec3(0.07, 0.06, 0.05), aCol, smoothstep(0.05, 0.35, aWT).mul(smoothstep(0.82, 1.02, aWT).oneMinus()));
    const vWingCol = varying(wingCol, 'vBflyCol');
    const viewToBug = normalize(positionWorld.sub(cameraPosition));
    const sss = pow(max(float(1e-4), clamp(dot(viewToBug, uSunDir), 0.0, 1.0)), 2.4).mul(clamp(uSunDir.y.mul(3.0), 0.0, 1.0));
    mat.colorNode = vWingCol;
    mat.emissiveNode = vWingCol.mul(sss.mul(0.85).add(0.12));

    butterflyInst = new T.InstancedMesh(bGeo, mat, butterflyCount);
    butterflyInst.name = `${name}_BUTTERFLIES`;
    butterflyInst.frustumCulled = false;
    butterflyInst.castShadow = false;
    butterflyInst.receiveShadow = false;
    for (let i = 0; i < butterflyCount; i++) butterflyInst.setMatrixAt(i, idMat);
    butterflyInst.instanceMatrix.needsUpdate = true;
    group.add(butterflyInst);
  }

  // =========================================================================
  // 2. POLLINATING BEES & SUNBEAM POLLEN / GNAT MOTES (420 instances, 1 draw call!)
  // =========================================================================
  let beeInst = null;
  if (beePollenCount > 0 && fallbackAnchors.length) {
    const pGeo = buildTinyDiamondGeom(T, 0.017);
    const pOrig = new Float32Array(beePollenCount * 4);
    const pMeta = new Float32Array(beePollenCount * 4); // [speed, phase, isPollen, scale]

    for (let i = 0; i < beePollenCount; i++) {
      const a = pickAnchor(fallbackAnchors);
      const isPollen = i >= Math.floor(beePollenCount * 0.42);
      const o = i * 4;
      pOrig[o]     = a[0] + (rng() - 0.5) * (isPollen ? 8 : .33);
      pOrig[o + 1] = a[1] + (isPollen ? (0.65 + rng() * 3.8) : (.075 + rng() * .29));
      pOrig[o + 2] = a[2] + (rng() - 0.5) * (isPollen ? 8 : .33);
      pOrig[o + 3] = isPollen ? (0.8 + rng() * 2.2) : (.09 + rng() * .46);

      pMeta[o]     = isPollen ? (0.18 + rng() * 0.25) : (1.6 + rng() * 2.4);
      pMeta[o + 1] = rng() * Math.PI * 2;
      pMeta[o + 2] = isPollen ? 1.0 : 0.0;
      pMeta[o + 3] = isPollen ? (0.65 + rng() * 0.75) : (0.95 + rng() * 0.55);
    }

    const origAttr = new T.InstancedBufferAttribute(pOrig, 4);
    const metaAttr = new T.InstancedBufferAttribute(pMeta, 4);
    const mat = new T.MeshBasicNodeMaterial();
    mat.name = `${name}_BEES_AND_POLLEN_MAT`;
    mat.side = T.DoubleSide;

    const aOrig = instancedBufferAttribute(origAttr);
    const aMeta = instancedBufferAttribute(metaAttr);
    const t = uTime.mul(aMeta.x).add(aMeta.y);
    const r = aOrig.w;
    const isPol = aMeta.z;

    // Bees buzz tightly in lively zig-zags over flowers; golden pollen motes drift softly in the breeze!
    const driftX = sin(t).mul(r).add(cos(t.mul(2.7).add(aMeta.y)).mul(r.mul(0.35)));
    const driftZ = cos(t.mul(0.87).add(0.9)).mul(r).add(sin(t.mul(2.3)).mul(r.mul(0.35)));
    const driftY = sin(t.mul(1.85).add(aMeta.y)).mul(mix(float(0.22), float(0.65), isPol));
    const visit=mix(smoothstep(-.9,.02,sin(t.mul(.28))),float(1),isPol);
    const breeze=uWind.mul(visit).mul(isPol.mul(.41).add(.032)).mul(sin(t.mul(.49)).mul(.42).add(.55));
    const rise=startle(aOrig.xz);
    const wp=vec3(aOrig.x.add(driftX.mul(visit)).add(breeze.x),
      aOrig.y.add(driftY.mul(visit)).add(rise),aOrig.z.add(driftZ.mul(visit)).add(breeze.y));

    const camD = length(cameraPosition.sub(wp));
    const vis = aMeta.w.mul(uDayActivity).mul(smoothstep(18.0, 38.0, camD).oneMinus());
    mat.positionNode = wp.add(positionLocal.mul(vis));

    // Bees: warm dark amber-black; Pollen motes: sun-catching golden backlit motes!
    const viewDir = normalize(wp.sub(cameraPosition));
    const glint = pow(clamp(dot(viewDir, uSunDir), 0.0, 1.0), 3.0).mul(clamp(uSunDir.y.mul(3.0), 0.0, 1.0));
    const beeCol = vec3(0.45, 0.32, 0.08).add(vec3(0.22, 0.16, 0.04).mul(glint));
    const pollenCol = vec3(0.78, 0.72, 0.44).mul(float(0.45).add(glint.mul(1.65)));
    mat.colorNode = varying(mix(beeCol, pollenCol, isPol), 'vBeePolCol');

    beeInst = new T.InstancedMesh(pGeo, mat, beePollenCount);
    beeInst.name = `${name}_BEES_AND_POLLEN`;
    beeInst.frustumCulled = false;
    for (let i = 0; i < beePollenCount; i++) beeInst.setMatrixAt(i, idMat);
    beeInst.instanceMatrix.needsUpdate = true;
    group.add(beeInst);
  }

  // =========================================================================
  // 3. WATERBANK IRIDESCENT DRAGONFLIES (48 instances hovering & darting over water!)
  // =========================================================================
  let dragonflyInst = null;
  if (dragonflyCount > 0 && waterAnchors.length) {
    const dGeo = buildDragonflyGeom(T);
    const dOrig = new Float32Array(dragonflyCount * 4);
    const dMeta = new Float32Array(dragonflyCount * 4);

    for (let i = 0; i < dragonflyCount; i++) {
      const a = pickAnchor(waterAnchors);
      const o = i * 4;
      dOrig[o]     = a[0] + (rng() - 0.5) * 7.5;
      dOrig[o + 1] = a[1] + 0.42 + rng() * 1.35;
      dOrig[o + 2] = a[2] + (rng() - 0.5) * 7.5;
      dOrig[o + 3] = 2.2 + rng() * 4.8;

      dMeta[o]     = (0.55 + rng() * 0.65) * (rng() < 0.5 ? 1 : -1);
      dMeta[o + 1] = rng() * Math.PI * 2;
      dMeta[o + 2] = 36.0 + rng() * 14.0;
      dMeta[o + 3] = 0.90 + rng() * 0.55;
    }

    const origAttr = new T.InstancedBufferAttribute(dOrig, 4);
    const metaAttr = new T.InstancedBufferAttribute(dMeta, 4);
    const mat = new T.MeshStandardNodeMaterial();
    mat.name = `${name}_DRAGONFLIES_MAT`;
    mat.side = T.DoubleSide;
    mat.roughness = 0.25;
    mat.metalness = 0.65;

    const aOrig = instancedBufferAttribute(origAttr);
    const aMeta = instancedBufferAttribute(metaAttr);
    const aWS   = attribute('aWingSign', 'float');

    // Characteristic dragonfly "hover-then-dart" stepped motion using smooth warped phase!
    const rawT = uTime.mul(aMeta.x).add(aMeta.y);
    const t = rawT.add(sin(rawT.mul(2.0)).mul(0.38));
    const r = aOrig.w;
    const px = aOrig.x.add(cos(t).mul(r));
    const pz = aOrig.z.add(sin(t.mul(1.35)).mul(r.mul(0.75)));
    const py = aOrig.y.add(sin(rawT.mul(2.4)).mul(0.24));

    const vx = sin(t).negate().mul(r);
    const vz = cos(t.mul(1.35)).mul(r.mul(1.01));
    const vLen = max(float(0.05), length(vec2(vx, vz)));
    const fwdX = vx.div(vLen), fwdZ = vz.div(vLen);
    const sideX = fwdZ.negate(), sideZ = fwdX;

    const camD = length(cameraPosition.sub(vec3(px, py, pz)));
    const vis = aMeta.w.mul(uDayActivity).mul(smoothstep(32.0, 60.0, camD).oneMinus());
    const buzz = sin(uTime.mul(aMeta.z).add(aMeta.y)).mul(0.018).mul(abs(aWS)).mul(vis);
    const lx = positionLocal.x.mul(vis);
    const ly = positionLocal.y.mul(vis).add(buzz);
    const lz = positionLocal.z.mul(vis);

    mat.positionNode = vec3(
      px.add(sideX.mul(lx)).add(fwdX.mul(lz)),
      py.add(ly),
      pz.add(sideZ.mul(lx)).add(fwdZ.mul(lz)),
    );
    // Metallic iridescent teal-blue body + pale silver translucent wings
    mat.colorNode = mix(vec3(0.10, 0.52, 0.56), vec3(0.76, 0.84, 0.86), abs(aWS));

    dragonflyInst = new T.InstancedMesh(dGeo, mat, dragonflyCount);
    dragonflyInst.name = `${name}_DRAGONFLIES`;
    dragonflyInst.frustumCulled = false;
    for (let i = 0; i < dragonflyCount; i++) dragonflyInst.setMatrixAt(i, idMat);
    dragonflyInst.instanceMatrix.needsUpdate = true;
    group.add(dragonflyInst);
  }

  // =========================================================================
  // 4. BIOLUMINESCENT DUSK & NIGHT FIREFLIES (260 pulsing HDR fireflies in 1 draw call!)
  // =========================================================================
  let fireflyInst = null;
  if (fireflyCount > 0 && fallbackAnchors.length) {
    const fGeo = buildTinyDiamondGeom(T, 0.048);
    const fOrig = new Float32Array(fireflyCount * 4);
    const fMeta = new Float32Array(fireflyCount * 4); // [speed, phase, pulsePeriod, scale]

    for (let i = 0; i < fireflyCount; i++) {
      const a = pickAnchor(fallbackAnchors);
      const o = i * 4;
      fOrig[o]     = a[0] + (rng() - 0.5) * 9.5;
      fOrig[o + 1] = a[1] + 0.45 + rng() * 2.2;
      fOrig[o + 2] = a[2] + (rng() - 0.5) * 9.5;
      fOrig[o + 3] = 1.0 + rng() * 2.8;

      fMeta[o]     = 0.16 + rng() * 0.24;
      fMeta[o + 1] = rng() * Math.PI * 2;
      fMeta[o + 2] = 0.85 + rng() * 1.45; // asynchronous blink cadence
      fMeta[o + 3] = 0.80 + rng() * 0.70;
    }

    const origAttr = new T.InstancedBufferAttribute(fOrig, 4);
    const metaAttr = new T.InstancedBufferAttribute(fMeta, 4);
    const mat = new T.MeshBasicNodeMaterial();
    mat.name = `${name}_FIREFLIES_MAT`;
    mat.side = T.DoubleSide;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.blending = T.AdditiveBlending;

    const aOrig = instancedBufferAttribute(origAttr);
    const aMeta = instancedBufferAttribute(metaAttr);
    const t = uTime.mul(aMeta.x).add(aMeta.y);
    const r = aOrig.w;
    const wp = vec3(
      aOrig.x.add(sin(t).mul(r)),
      aOrig.y.add(sin(t.mul(1.4).add(aMeta.y)).mul(0.55)),
      aOrig.z.add(cos(t.mul(0.83).add(1.1)).mul(r)),
    );

    // Authentic `Photinus` firefly bioluminescent flash pulse (bright 0.4s lantern pulse, then dark rest!)
    const flashWave = sin(uTime.mul(aMeta.z).add(aMeta.y.mul(5.3)));
    const flash = pow(max(float(1e-4), smoothstep(0.18, 0.96, flashWave)), 2.2);
    const camD = length(cameraPosition.sub(wp));
    const vis = aMeta.w.mul(uNightFirefly).mul(smoothstep(42.0, 95.0, camD).oneMinus()).mul(float(0.15).add(flash.mul(0.85)));

    mat.positionNode = wp.add(positionLocal.mul(vis));
    // HDR warm chartreuse-gold glow (> 2.0 luminance so Karis HDR Bloom gives unmistakable night firefly lanterns!)
    const glow = vec3(3.2, 4.2, 0.55).mul(flash.mul(uNightFirefly));
    mat.colorNode = varying(glow, 'vFireflyGlow');

    fireflyInst = new T.InstancedMesh(fGeo, mat, fireflyCount);
    fireflyInst.name = `${name}_FIREFLIES`;
    fireflyInst.frustumCulled = false;
    for (let i = 0; i < fireflyCount; i++) fireflyInst.setMatrixAt(i, idMat);
    fireflyInst.instanceMatrix.needsUpdate = true;
    group.add(fireflyInst);
  }

  // =========================================================================
  // 5. WOODLAND FLIES, MOSQUITOES & HOVERING MIDGE/GNAT SWARMS (640 instances, 1 draw call!)
  //    Swarm erratically over damp fallen mossy logs, shady woodland hollows & marsh waterbanks!
  // =========================================================================
  let gnatInst = null;
  const swarmAnchors = logAnchors.length ? logAnchors : (waterAnchors.length ? waterAnchors : fallbackAnchors);
  if (gnatSwarmCount > 0 && swarmAnchors.length) {
    const gGeo = buildTinyDiamondGeom(T, 0.012);
    const gOrig = new Float32Array(gnatSwarmCount * 4); // [x, y, z, swarmRadius]
    const gMeta = new Float32Array(gnatSwarmCount * 4); // [freq, phase, heightAmp, scale]

    for (let i = 0; i < gnatSwarmCount; i++) {
      // Cluster 16-24 insects per distinct swarm pocket around mossy logs, shady woods & swamp mud!
      const anchor = swarmAnchors[Math.floor((i / 20) % swarmAnchors.length)];
      const o = i * 4;
      gOrig[o]     = anchor[0] + (rng() - 0.5) * 2.4;
      gOrig[o + 1] = anchor[1] + 0.55 + rng() * 1.65;
      gOrig[o + 2] = anchor[2] + (rng() - 0.5) * 2.4;
      gOrig[o + 3] = 0.25 + rng() * 0.95;

      gMeta[o]     = 2.8 + rng() * 4.2; // rapid jittery mosquito/fly darting cadence
      gMeta[o + 1] = rng() * Math.PI * 2;
      gMeta[o + 2] = 0.14 + rng() * 0.34;
      gMeta[o + 3] = 0.72 + rng() * 0.65;
    }

    const origAttr = new T.InstancedBufferAttribute(gOrig, 4);
    const metaAttr = new T.InstancedBufferAttribute(gMeta, 4);
    const mat = new T.MeshBasicNodeMaterial();
    mat.name = `${name}_FLIES_MOSQUITOES_MAT`;
    mat.side = T.DoubleSide;

    const aOrig = instancedBufferAttribute(origAttr);
    const aMeta = instancedBufferAttribute(metaAttr);
    const t = uTime.mul(aMeta.x).add(aMeta.y);
    const r = aOrig.w;
    // Frantic erratic figure-8 & jittery darting motion typical of real forest gnats/mosquitoes/flies
    const jx = sin(t).mul(r).add(cos(t.mul(2.83).add(aMeta.y)).mul(r.mul(0.38)));
    const jz = cos(t.mul(1.19).add(1.4)).mul(r).add(sin(t.mul(3.11)).mul(r.mul(0.34)));
    const jy = sin(t.mul(2.17).add(aMeta.y.mul(2.0))).mul(aMeta.z);
    const drift=uWind.mul(.12).mul(sin(t.mul(.24)).mul(.31).add(.72));
    const wp=vec3(aOrig.x.add(jx).add(drift.x),aOrig.y.add(jy).add(startle(aOrig.xz)),aOrig.z.add(jz).add(drift.y));

    // Active during warm day, dusk & humid twilight (hide in heavy rain/snow or > 34 m from camera)
    const camD = length(cameraPosition.sub(wp));
    const humidActive = clamp(uDayActivity.add(uNightFirefly.mul(0.55)), 0.0, 1.0);
    const vis = aMeta.w.mul(humidActive).mul(smoothstep(14.0, 34.0, camD).oneMinus());
    mat.positionNode = wp.add(positionLocal.mul(vis));

    // Tiny dark buzzing bodies catching subtle sunlit wing glints when passing through sunbeams!
    const viewDir = normalize(wp.sub(cameraPosition));
    const wingGlint = pow(clamp(dot(viewDir, uSunDir), 0.0, 1.0), 4.0).mul(clamp(uSunDir.y.mul(3.0), 0.0, 1.0));
    mat.colorNode = varying(vec3(0.08, 0.08, 0.07).add(vec3(0.68, 0.64, 0.48).mul(wingGlint)), 'vGnatCol');

    gnatInst = new T.InstancedMesh(gGeo, mat, gnatSwarmCount);
    gnatInst.name = `${name}_FLIES_AND_MOSQUITOES`;
    gnatInst.frustumCulled = false;
    for (let i = 0; i < gnatSwarmCount; i++) gnatInst.setMatrixAt(i, idMat);
    gnatInst.instanceMatrix.needsUpdate = true;
    group.add(gnatInst);
  }

  return {
    group,
    update({time=0,sunElevationDeg=35,rainIntensity=0,snowCover=0,airC=18,wind=null,sunDir=null,vehicles=null}={}) {
      uTime.value=time;
      uWind.value.set(wind?.x??0,wind?.y??0);
      if(sunDir)uSunDir.value.copy(sunDir).normalize();
      for(let i=0;i<cars.length;i++){
        const v=vehicles?.[i];
        if(v)cars[i].set(v.x+v.vx*.14,v.z+v.vz*.14,Math.min(1,v.speed/8));
        else cars[i].z=0;
      }
      const activity=insectActivity(sunElevationDeg,rainIntensity,snowCover,airC,uWind.value.length());
      uDayActivity.value=activity.day;
      uNightFirefly.value=activity.night;
      group.visible=activity.day+activity.night>.005;
    },
    getStats() {
      return {
        day:uDayActivity.value,night:uNightFirefly.value,anchors:flowerAnchors.length,
        butterflies: butterflyInst ? butterflyCount : 0,
        beesAndPollen: beeInst ? beePollenCount : 0,
        dragonflies: dragonflyInst ? dragonflyCount : 0,
        fireflies: fireflyInst ? fireflyCount : 0,
        fliesAndMosquitoes: gnatInst ? gnatSwarmCount : 0,
      };
    },
    dispose() {
      for (const m of [butterflyInst, beeInst, dragonflyInst, fireflyInst, gnatInst]) {
        if (!m) continue;
        m.geometry?.dispose?.();
        m.material?.dispose?.();
      }
    },
  };
}
