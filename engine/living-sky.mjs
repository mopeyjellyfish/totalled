// TOTALLED Unified Engine Living Sky (Map-Agnostic — Runs on ALL Maps Automatically!).
//
// Photorealistic living Sierra Nevada sky cues with physical sun/cloud lighting interaction:
//   1. Two staggered High-Altitude Twin-Jet Airliners (sculpted fuselage, swept wings + winglets,
//      under-wing turbofan nacelles, tail livery, port/starboard nav + double-flash strobes + belly beacon)
//      leaving FBM-turbulent sunlit twin condensation trails (contrails) that curl, widen & catch golden-hour
//      forward scatter + cloud dimming!
//   2. Low-Altitude Sierra Valley High-Wing Prop Plane (`FOOTHILLS_PROP_PLANE`) banking smoothly along curved
//      valley patrol passes with spinning blurred 2-blade prop, nav strobes & subtle wingtip/exhaust shimmer!
//   3. Articulated 2-Segment Flapping Birds with independent per-bird phase (zero robotic lockstep!):
//      - 6 Soaring Red-Tailed Hawks thermal-circling slowly over the Sierra pines & ridge
//      - 16 Low-Skimming Arena Barn Swallows (`ARENA_BARN_SWALLOWS`) darting & banking over the pond/meadow
//      - 13-Bird Migrating V-Formation Flock sweeping across the treeline & sunlit clouds!

import { mulberry32, createTslCommon, UNIFIED_WIND_DIR } from './tsl-common.mjs';

const CONTRAIL_SEGS = 64;
// Keep jet routes in cloud metres and project them inside the 2.2 km dome.
const SKY_SCALE = 1 / 6;
const JET_SCALE = 5;
const ENGINE_OFFSET = 2.55 * JET_SCALE;
const WAKE_SECONDS = 22;

export function writeJetWake(points, jet, side, windX, windZ) {
  const nx = Math.cos(jet.heading), nz = -Math.sin(jet.heading);
  for (let i = 0; i <= CONTRAIL_SEGS; i++) {
    const t = i / CONTRAIL_SEGS;
    const age = WAKE_SECONDS * t;
    const shedTime = jet.age - age;
    const curl = (Math.sin(shedTime * 1.7) + 0.44 * Math.sin(shedTime * 3.9)) * t * 10;
    const offset = side * ENGINE_OFFSET + curl;
    const p = points[i] ??= {};
    p.x = jet.x + nx * offset + (windX - jet.vx) * age;
    p.z = jet.z + nz * offset + (windZ - jet.vz) * age;
    p.y = jet.y - 2.2 - t * (22 + 7 * Math.sin(shedTime * 1.2));
    p.w = 8 + t * (30 + 54 * t);
  }
}

function buildAirlinerGeometry(T, tailAccentRgb = [0.12, 0.28, 0.56]) {
  const pos = [];
  const col = [];
  const pushTri = (a, b, c, rgb) => {
    pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) col.push(rgb[0], rgb[1], rgb[2]);
  };
  const pushQuad = (a, b, c, d, rgb) => {
    pushTri(a, b, c, rgb);
    pushTri(a, c, d, rgb);
  };
  const pushBox = (cx, cy, cz, sx, sy, sz, rgb) => {
    const x0 = cx - sx * 0.5, x1 = cx + sx * 0.5;
    const y0 = cy - sy * 0.5, y1 = cy + sy * 0.5;
    const z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;
    pushQuad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], rgb);
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0], rgb);
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], rgb);
    pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], rgb);
    pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], rgb);
    pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], rgb);
  };

  const WHITE = [0.92, 0.94, 0.97];
  const BELLY = [0.34, 0.39, 0.48];
  const WING = [0.84, 0.87, 0.91];
  const DARK = [0.16, 0.19, 0.24];

  // Sculpted cylindrical-tapered fuselage (+Z nose -> -Z tail, ~11.2 m visual scale readable at 220..360 m)
  const rings = [
    { z: 5.8, rx: 0.05, ry: 0.05, yc: -0.04 },
    { z: 4.8, rx: 0.42, ry: 0.40, yc: 0.02 },
    { z: 3.4, rx: 0.62, ry: 0.64, yc: 0.08 },
    { z: -2.4, rx: 0.62, ry: 0.64, yc: 0.08 },
    { z: -4.6, rx: 0.34, ry: 0.38, yc: 0.18 },
    { z: -5.8, rx: 0.06, ry: 0.08, yc: 0.24 },
  ];
  const SIDES = 8;
  for (let r = 0; r < rings.length - 1; r++) {
    const a = rings[r], b = rings[r + 1];
    for (let s = 0; s < SIDES; s++) {
      const th0 = (s / SIDES) * Math.PI * 2;
      const th1 = ((s + 1) / SIDES) * Math.PI * 2;
      const p00 = [Math.cos(th0) * a.rx, a.yc + Math.sin(th0) * a.ry, a.z];
      const p01 = [Math.cos(th1) * a.rx, a.yc + Math.sin(th1) * a.ry, a.z];
      const p11 = [Math.cos(th1) * b.rx, b.yc + Math.sin(th1) * b.ry, b.z];
      const p10 = [Math.cos(th0) * b.rx, b.yc + Math.sin(th0) * b.ry, b.z];
      const avgY = (p00[1] + p01[1] + p10[1] + p11[1]) * 0.25;
      const isCockpit = r === 1 && avgY > 0.12;
      const c = isCockpit ? DARK : (avgY < 0.0 ? BELLY : WHITE);
      pushQuad(p00, p01, p11, p10, c);
    }
  }

  // Swept main wings + upturned blended winglets (15.6 m full span)
  for (const side of [-1, 1]) {
    const rF = [side * 0.52, -0.06, 1.55];
    const rB = [side * 0.52, -0.08, -1.15];
    const tF = [side * 7.6, 0.34, -2.05];
    const tB = [side * 7.6, 0.32, -2.95];
    if (side > 0) {
      pushQuad(rF, tF, tB, rB, WING);
      pushQuad(rB, tB, tF, rF, BELLY);
    } else {
      pushQuad(tF, rF, rB, tB, WING);
      pushQuad(tB, rB, rF, tF, BELLY);
    }
    // Upturned blended winglet
    const wTopF = [side * 8.15, 1.15, -2.55];
    const wTopB = [side * 8.15, 1.10, -3.10];
    pushQuad(tF, wTopF, wTopB, tB, tailAccentRgb);
    pushQuad(tB, wTopB, wTopF, tF, tailAccentRgb);

    // Under-wing twin turbofan engine nacelle + pylon
    pushBox(side * 2.55, -0.44, 0.35, 0.68, 0.68, 1.75, WHITE);
    pushBox(side * 2.55, -0.44, 1.24, 0.56, 0.56, 0.12, DARK);
    pushBox(side * 2.55, -0.14, 0.20, 0.18, 0.42, 1.10, BELLY);

    // Swept horizontal stabilizer
    const hRF = [side * 0.25, 0.24, -3.85];
    const hRB = [side * 0.25, 0.24, -5.25];
    const hTF = [side * 2.85, 0.38, -5.15];
    const hTB = [side * 2.85, 0.38, -5.75];
    pushQuad(hRF, hTF, hTB, hRB, WING);
    pushQuad(hRB, hTB, hTF, hRF, BELLY);
  }

  // Swept vertical tailfin with airline livery accent
  pushQuad([0, 0.35, -3.45], [0, 2.65, -5.25], [0, 2.65, -5.95], [0, 0.35, -5.45], tailAccentRgb);
  pushQuad([0, 0.35, -5.45], [0, 2.65, -5.95], [0, 2.65, -5.25], [0, 0.35, -3.45], tailAccentRgb);

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function buildCessnaGeometry(T) {
  // Real-scale high-wing general-aviation Sierra spotter plane (~8.6 m long, ~11.4 m span, classic white/crimson livery)
  const pos = [];
  const col = [];
  const pushTri = (a, b, c, rgb) => {
    pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) col.push(rgb[0], rgb[1], rgb[2]);
  };
  const pushQuad = (a, b, c, d, rgb) => {
    pushTri(a, b, c, rgb);
    pushTri(a, c, d, rgb);
  };
  const pushBox = (cx, cy, cz, sx, sy, sz, rgb) => {
    const x0 = cx - sx * 0.5, x1 = cx + sx * 0.5;
    const y0 = cy - sy * 0.5, y1 = cy + sy * 0.5;
    const z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;
    pushQuad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], rgb);
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0], rgb);
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], rgb);
    pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], rgb);
    pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], rgb);
    pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], rgb);
  };
  const WHITE = [0.84, 0.84, 0.82];
  const RED = [0.64, 0.08, 0.06];
  const GOLD = [0.88, 0.64, 0.16];
  const GLASS = [0.06, 0.10, 0.14];
  const DARK = [0.06, 0.065, 0.075];

  // Tapered nose cowling, cabin, and tail cone (+Z forward)
  pushBox(0, 0.02, 0.9, 1.16, 1.14, 3.1, WHITE);
  pushBox(0, 0.14, 2.95, 0.82, 0.70, 1.25, WHITE);
  pushBox(0, 0.14, 3.62, 0.34, 0.34, 0.24, RED); // spinner nose cone
  pushBox(0, 0.30, 1.52, 1.20, 0.44, 1.55, GLASS); // wrap windscreen & side cabin glass
  pushBox(0, -0.04, 0.15, 1.20, 0.22, 4.5, RED);  // crimson stripe
  pushBox(0, 0.08, 0.15, 1.21, 0.07, 4.3, GOLD);  // gold accent pinstripe
  // Tapered tail boom (2 segments)
  pushBox(0, 0.06, -1.65, 0.72, 0.68, 2.2, WHITE);
  pushBox(0, 0.14, -3.35, 0.40, 0.44, 1.8, WHITE);
  // High main wing (~11.4 m span) with slight dihedral + crimson wingtips
  pushBox(0, 0.64, 0.75, 9.6, 0.15, 1.50, WHITE);
  pushBox(-5.25, 0.66, 0.75, 0.95, 0.14, 1.32, RED);
  pushBox(5.25, 0.66, 0.75, 0.95, 0.14, 1.32, RED);
  // Wing struts
  pushBox(-1.85, 0.18, 0.80, 2.45, 0.07, 0.08, DARK);
  pushBox(1.85, 0.18, 0.80, 2.45, 0.07, 0.08, DARK);
  // Horizontal stabilizer & swept vertical fin
  pushBox(0, 0.24, -3.95, 3.55, 0.10, 0.86, WHITE);
  pushBox(0, 1.02, -3.88, 0.12, 1.54, 1.08, RED);
  // Wheel pants + struts
  pushBox(-0.98, -0.68, 0.88, 0.26, 0.38, 0.76, WHITE);
  pushBox(0.98, -0.68, 0.88, 0.26, 0.38, 0.76, WHITE);
  pushBox(0, -0.62, 2.85, 0.22, 0.34, 0.62, WHITE);

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function buildArticulatedBirdGeometry(T) {
  // 2-segment articulated gull/raptor wings (shoulder + angled primary wingtips + sculpted torso + fanned tail)
  // `aWing`: inner-wing flex factor [0..1]; `aTip`: outer primary feather delayed-phase flex factor [0..1]!
  const pos = [];
  const wing = [];
  const tip = [];
  const pushTri = (a, b, c, wa, wb, wc, ta, tb, tc) => {
    pos.push(...a, ...b, ...c);
    wing.push(wa, wb, wc);
    tip.push(ta, tb, tc);
  };
  // Slim tapered bird torso
  pushTri([0, 0.02, 0.40], [-0.09, 0.0, 0.05], [0.09, 0.0, 0.05], 0, 0.1, 0.1, 0, 0, 0);
  pushTri([-0.09, 0.0, 0.05], [0, 0.0, -0.24], [0.09, 0.0, 0.05], 0.1, 0, 0.1, 0, 0, 0);
  // Left & Right 2-segment articulated wings (shoulder -> mid elbow -> swept primary tips)
  for (const s of [-1, 1]) {
    const shF = [s * 0.06, 0.01, 0.18];
    const shB = [s * 0.06, 0.0, -0.10];
    const midF = [s * 0.44, 0.05, 0.10];
    const midB = [s * 0.42, 0.04, -0.12];
    const tipF = [s * 0.88, 0.03, -0.06];
    const tipB = [s * 0.78, 0.02, -0.20];
    if (s > 0) {
      pushTri(shF, shB, midF, 0.05, 0.05, 0.55, 0, 0, 0.12);
      pushTri(shB, midB, midF, 0.05, 0.55, 0.55, 0, 0.12, 0.12);
      pushTri(midF, midB, tipF, 0.55, 0.55, 1.0, 0.12, 0.12, 1.0);
      pushTri(midB, tipB, tipF, 0.55, 0.92, 1.0, 0.12, 0.88, 1.0);
    } else {
      pushTri(shF, midF, shB, 0.05, 0.55, 0.05, 0, 0.12, 0);
      pushTri(shB, midF, midB, 0.05, 0.55, 0.55, 0, 0.12, 0.12);
      pushTri(midF, tipF, midB, 0.55, 1.0, 0.55, 0.12, 1.0, 0.12);
      pushTri(midB, tipF, tipB, 0.55, 1.0, 0.92, 0.12, 1.0, 0.88);
    }
  }
  // Fanned tail feathers
  pushTri([0, 0.0, -0.16], [-0.20, 0.01, -0.46], [0, 0.01, -0.40], 0, 0, 0, 0, 0, 0);
  pushTri([0, 0.0, -0.16], [0, 0.01, -0.40], [0.20, 0.01, -0.46], 0, 0, 0, 0, 0, 0);

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWing', new T.Float32BufferAttribute(wing, 1));
  g.setAttribute('aTip', new T.Float32BufferAttribute(tip, 1));
  g.computeVertexNormals();
  return g;
}

export function createLivingSky(T, TSL, scene, aircraftVisibility) {
  const group = new T.Group();
  group.name = 'ENGINE_LIVING_SKY';

  const rng = mulberry32(0x5CA1E5);
  const { fbm2 } = createTslCommon(TSL);
  const {
    float, vec2, vec3, positionLocal, positionWorld, cameraPosition, uv, attribute,
    sin, cos, clamp, mix, smoothstep, abs, max, dot, normalize, pow,
  } = TSL;

  const uTime = TSL.uniform(0.0);
  const uSunColor = TSL.uniform(new T.Color(1.0, 0.94, 0.84));
  const uSunDir = TSL.uniform(new T.Vector3(0.45, 0.52, 0.52).normalize());
  const uSkyBright = TSL.uniform(1.0);
  const uSunsetGlow = TSL.uniform(0.35);

  // =========================================================================
  // 1. TWO STAGGERED HIGH-ALTITUDE TWIN-JET AIRLINERS + FBM SUNLIT CONTRAILS
  // =========================================================================
  const airTraffic = new T.Group();
  airTraffic.scale.setScalar(SKY_SCALE);
  group.add(airTraffic);
  const distance = TSL.length(positionWorld.sub(cameraPosition)).div(SKY_SCALE);
  const visibility = aircraftVisibility ? aircraftVisibility(distance) : float(1);
  // Both ribbons use the same ice, sunlight and cloud transmittance.
  // Keep the moving vertex streams separate and one fade per aircraft.
  const contrailMaterial = (name, fade) => {
    const mat = new T.MeshBasicNodeMaterial();
    mat.name = `${name}_TSL`;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.fog = false;
    mat.side = T.DoubleSide;
    const uCoord = uv().x;
    const vCoord = uv().y;
    // FBM turbulent ice-crystal shear breakup: razor-crisp tight twin cores right behind engines ->
    // naturally widened (up to 18 m), softened & feathered wispy cirrus breakup across the trailing half!
    const fbmMacro = fbm2(vec2(uCoord.mul(2.4), vCoord.mul(16.0).sub(uTime.mul(0.035))));
    const fbmWarp = fbm2(vec2(uCoord.mul(3.6).add(fbmMacro.mul(0.85)), vCoord.mul(28.0).sub(uTime.mul(0.05))));
    const fbmFine = fbm2(vec2(uCoord.mul(7.5).add(fbmWarp.mul(0.90)), vCoord.mul(58.0)));
    const trailSoft = smoothstep(0.08, 0.68, vCoord);
    const uTurbulent = clamp(uCoord.add(fbmWarp.sub(0.5).mul(trailSoft).mul(0.42)), 0.0, 1.0);
    const distCenter = abs(uTurbulent.sub(0.5)).mul(2.0);
    const coreProfile = smoothstep(0.10, 0.96, distCenter).oneMinus();
    const softProfile = pow(max(float(1e-4), smoothstep(0.0, 1.0, distCenter).oneMinus()), float(1.45));
    const acrossBase = mix(coreProfile, softProfile, trailSoft);
    const wispNoise = fbmMacro.mul(0.45).add(fbmWarp.mul(0.35)).add(fbmFine.mul(0.20));
    const wispBreak = smoothstep(0.22, 0.78, wispNoise);
    const acrossWispy = acrossBase.mul(mix(float(1.0), float(0.18).add(wispBreak.mul(0.95)), trailSoft.mul(0.88)));
    const headFade = smoothstep(0.0, 0.022, vCoord);
    const tailFade = smoothstep(0.22, 1.0, vCoord).oneMinus();
    const densityDilute = mix(0.70, 0.29, trailSoft).mul(mix(0.66, 1.05, wispBreak));

    // True solar forward-scatter & golden-hour rose/peach illumination on high ice-crystal contrails!
    const viewDir = normalize(positionWorld.sub(cameraPosition));
    const cosSun = max(dot(viewDir, normalize(uSunDir)), float(1e-4));
    const fwdGlow = pow(cosSun, float(6.0)).mul(0.52);
    const baseTrailCol = mix(vec3(0.95, 0.97, 1.00), uSunColor.mul(1.18), float(0.46).add(uSunsetGlow.mul(0.44)));
    const sunsetPink = vec3(1.16, 0.64, 0.46).mul(uSunsetGlow).mul(0.32);
    mat.colorNode = baseTrailCol.add(uSunColor.mul(fwdGlow)).add(sunsetPink);
    mat.opacityNode = clamp(acrossWispy.mul(headFade).mul(tailFade).mul(densityDilute).mul(uSkyBright), 0.0, 0.78);

    if (fade) {
      mat.opacityNode = mat.opacityNode.mul(visibility).mul(fade);
      mat.forceSinglePass = true;
    }
    return mat;
  };

  const buildContrailRibbon = (name, mat, parent) => {
    const posArr = new Float32Array((CONTRAIL_SEGS + 1) * 2 * 3);
    const uvArr = new Float32Array((CONTRAIL_SEGS + 1) * 2 * 2);
    const idx = [];
    for (let i = 0; i <= CONTRAIL_SEGS; i++) {
      const t = i / CONTRAIL_SEGS; // 0 = tight twin core behind engines -> 1 = sheared wispy tail
      uvArr[i * 4 + 0] = 0;
      uvArr[i * 4 + 1] = t;
      uvArr[i * 4 + 2] = 1;
      uvArr[i * 4 + 3] = t;
      if (i < CONTRAIL_SEGS) {
        const a = i * 2;
        idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const geo = new T.BufferGeometry();
    const posAttr = new T.BufferAttribute(posArr, 3);
    posAttr.setUsage(T.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('uv', new T.BufferAttribute(uvArr, 2));
    geo.setIndex(idx);

    const mesh = new T.Mesh(geo, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    parent.add(mesh);
    return { mesh, geo, posAttr, posArr };
  };

  const makeAirlinerSlot = (idx, accentRgb, initialCfg) => {
    const planeMat = new T.MeshStandardNodeMaterial({
      color: 0xb6c0d1,
      vertexColors: true,
      roughness: 0.30,
      metalness: 0.42,
      side: T.DoubleSide,
    });
    const planeMesh = new T.Mesh(buildAirlinerGeometry(T, accentRgb), planeMat);
    planeMesh.name = idx === 0 ? 'HIGH_ALTITUDE_AIRLINER' : `HIGH_ALTITUDE_AIRLINER_${idx}`;
    planeMesh.frustumCulled = false;

    const portNav = new T.Mesh(new T.SphereGeometry(0.32, 6, 4), new T.MeshBasicNodeMaterial({ color: 0xff3024 }));
    portNav.position.set(-7.8, 0.36, -2.2);
    const stbdNav = new T.Mesh(new T.SphereGeometry(0.32, 6, 4), new T.MeshBasicNodeMaterial({ color: 0x24f070 }));
    stbdNav.position.set(7.8, 0.36, -2.2);
    const strobeL = new T.Mesh(new T.SphereGeometry(0.42, 6, 4), new T.MeshBasicNodeMaterial({ color: 0xffffff }));
    strobeL.position.set(-8.0, 0.55, -2.5);
    const strobeR = new T.Mesh(new T.SphereGeometry(0.42, 6, 4), new T.MeshBasicNodeMaterial({ color: 0xffffff }));
    strobeR.position.set(8.0, 0.55, -2.5);
    const bellyBeacon = new T.Mesh(new T.SphereGeometry(0.36, 6, 4), new T.MeshBasicNodeMaterial({ color: 0xff2818 }));
    bellyBeacon.position.set(0, -0.58, 0.2);
    planeMesh.add(portNav, stbdNav, strobeL, strobeR, bellyBeacon);
    const fade = TSL.uniform(1);
    // Share the expression, preserving each lamp's material colour and
    // evaluating optical depth at each fragment's world position.
    const opacity = visibility.mul(fade);
    planeMesh.scale.setScalar(JET_SCALE);
    planeMesh.traverse(part => {
      // Valley fog is much too dense at altitude. Use the optical depth to
      // each fragment, with a gentle aerial fade on distant approaches.
      const mat = part.material;
      mat.fog = false;
      mat.transparent = true;
      mat.depthWrite = false;
      mat.forceSinglePass = true;
      mat.opacityNode = opacity;
      part.renderOrder = 3;
    });
    airTraffic.add(planeMesh);

    const prefix = idx === 0 ? 'AIRLINER_CONTRAIL' : `AIRLINER_${idx}_CONTRAIL`;
    const ice = contrailMaterial(prefix, fade);
    const contrailL = buildContrailRibbon(prefix + '_L', ice, airTraffic);
    const contrailR = buildContrailRibbon(prefix + '_R', ice, airTraffic);

    const st = {
      mesh: planeMesh, fade,
      portNav, stbdNav, strobeL, strobeR, bellyBeacon,
      contrailL, contrailR,
      active: true,
      cooldown: 0,
      x: 0, y: initialCfg.alt, z: 0,
      vx: 24, vz: -16,
      heading: 0,
      age: 0,
      maxAge: 62,
      trailL: [],
      trailR: [],
      strobeOffset: idx * 0.63,
    };

    st.spawn = (initialPrewarm = false) => {
      const az = initialPrewarm ? initialCfg.az : (rng() * Math.PI * 2);
      const speed = 148 + rng() * 40;
      const alt = initialPrewarm ? initialCfg.alt : (1180 + rng() * 615);
      const span = 7200;
      const offsetPerp = initialPrewarm ? initialCfg.offsetPerp : ((rng() - 0.5) * 5400);
      const dx = Math.cos(az), dz = Math.sin(az);
      const px = -dz, pz = dx;
      st.vx = dx * speed;
      st.vz = dz * speed;
      st.heading = Math.atan2(dx, dz);
      st.y = alt;
      st.maxAge = (span * 2.0) / speed;
      const startFrac = initialPrewarm ? initialCfg.startFrac : 0.0;
      st.age = startFrac * st.maxAge;
      st.x = -dx * span + px * offsetPerp + st.vx * st.age;
      st.z = -dz * span + pz * offsetPerp + st.vz * st.age;
      st.active = true;
    };
    st.spawn(true);
    return st;
  };

  // Two crossing Sierra Nevada jet corridors visible above the northern & eastern foothills!
  const airliners = [
    makeAirlinerSlot(0, [0.12, 0.28, 0.58], { az: 0.14, alt: 1280, offsetPerp: -2220, startFrac: 0.42 }),
    makeAirlinerSlot(1, [0.64, 0.14, 0.14], { az: 2.94, alt: 1810, offsetPerp: -2600, startFrac: 0.29 }),
  ];

  const syncContrailMesh = (ribbon, pts, heading, eye = null) => {
    const arr = ribbon.posArr;
    const n = pts.length;
    if (n < 2) {
      ribbon.mesh.visible = false;
      return;
    }
    ribbon.mesh.visible = true;
    const fallbackRx = Math.cos(heading);
    const fallbackRz = -Math.sin(heading);
    for (let i = 0; i <= CONTRAIL_SEGS; i++) {
      const idxF = (i / CONTRAIL_SEGS) * (n - 1);
      const i0 = Math.floor(idxF);
      const i1 = Math.min(n - 1, i0 + 1);
      const frac = idxF - i0;
      const p0 = pts[i0];
      const p1 = pts[i1];
      const px = p0.x + (p1.x - p0.x) * frac;
      const py = p0.y + (p1.y - p0.y) * frac;
      const pz = p0.z + (p1.z - p0.z) * frac;
      const hw = (p0.w + (p1.w - p0.w) * frac) * 0.5;
      // Local ribbon tangent normal (works cleanly for both straight jet contrails & curved Cessna turns!)
      const pPrev = pts[Math.max(0, i0 - 1)];
      const pNext = pts[Math.min(n - 1, i1 + 1)];
      const tx = pPrev.x - pNext.x;
      const tz = pPrev.z - pNext.z;
      const tLen = Math.hypot(tx, tz);
      const rx = tLen > 1e-3 ? (tz / tLen) : fallbackRx;
      const rz = tLen > 1e-3 ? (-tx / tLen) : fallbackRz;
      // Face the camera around the tangent, keeping both ice ribbons
      // readable even at grazing angles.
      const cross = eye ? rx * (px - eye.x) + rz * (pz - eye.z) : 0;
      const height = eye ? py - eye.y : 1;
      const inv = hw / Math.max(1e-4, Math.hypot(cross, height));
      const halfWidth = height * inv;
      const o = i * 6;
      arr[o + 0] = px - rx * halfWidth;
      arr[o + 1] = py + cross * inv;
      arr[o + 2] = pz - rz * halfWidth;
      arr[o + 3] = px + rx * halfWidth;
      arr[o + 4] = py - cross * inv;
      arr[o + 5] = pz + rz * halfWidth;
    }
    ribbon.posAttr.needsUpdate = true;
  };

  // =========================================================================
  // 1b. LOW-ALTITUDE SIERRA FOOTHILLS HIGH-WING PROP PLANE (CESSNA SPOTTER)
  // =========================================================================
  const cessnaMat = new T.MeshStandardNodeMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.28,
  });
  const cessnaMesh = new T.Mesh(buildCessnaGeometry(T), cessnaMat);
  cessnaMesh.name = 'FOOTHILLS_PROP_PLANE';
  cessnaMesh.frustumCulled = false;

  // Translucent blurred spinning propeller disc + subtle blade glint
  const propDisc = new T.Mesh(
    new T.CircleGeometry(0.96, 14),
    new T.MeshBasicMaterial({ color: 0x2c3036, transparent: true, opacity: 0.28, side: T.DoubleSide, depthWrite: false }),
  );
  propDisc.position.set(0, 0.14, 3.74);
  const propBlade = new T.Mesh(
    new T.PlaneGeometry(1.88, 0.14),
    new T.MeshBasicMaterial({ color: 0xd8dce4, transparent: true, opacity: 0.42, side: T.DoubleSide, depthWrite: false }),
  );
  propBlade.position.set(0, 0.14, 3.75);
  cessnaMesh.add(propDisc, propBlade);

  const cessnaStrobeL = new T.Mesh(new T.SphereGeometry(0.20, 5, 4), new T.MeshBasicMaterial({ color: 0xff3428 }));
  cessnaStrobeL.position.set(-5.7, 0.66, 0.8);
  const cessnaStrobeR = new T.Mesh(new T.SphereGeometry(0.20, 5, 4), new T.MeshBasicMaterial({ color: 0x22ee68 }));
  cessnaStrobeR.position.set(5.7, 0.66, 0.8);
  const cessnaTailStrobe = new T.Mesh(new T.SphereGeometry(0.22, 5, 4), new T.MeshBasicMaterial({ color: 0xfff4e0 }));
  cessnaTailStrobe.position.set(0, 1.82, -4.1);
  cessnaMesh.add(cessnaStrobeL, cessnaStrobeR, cessnaTailStrobe);
  group.add(cessnaMesh);

  // Subtle translucent exhaust/wingtip shimmer ribbon behind the prop plane
  const cessnaTrail = buildContrailRibbon('FOOTHILLS_PROP_TRAIL', contrailMaterial('FOOTHILLS_PROP_TRAIL'), group);
  cessnaTrail.mesh.material.opacityNode = clamp(
    smoothstep(0.0, 0.45, uv().x).mul(smoothstep(0.55, 1.0, uv().x).oneMinus())
      .mul(smoothstep(0.0, 0.08, uv().y))
      .mul(smoothstep(0.10, 1.0, uv().y).oneMinus())
      .mul(uSkyBright)
      .mul(0.18),
    0.0,
    0.22,
  );

  // Smooth wide banked valley patrol ellipse around the Sierra foothills (zero abrupt spawns!)
  const cessna = {
    active: true,
    ang: -0.62,
    cx: 24,
    cz: -95,
    rx: 265,
    rz: 175,
    alt: 92,
    angSpeed: 0.095,
    x: 0, y: 92, z: 0,
    heading: 0,
    trail: [],
    sampleAccum: 0,
  };
  {
    // Pre-seed graceful curved trail behind initial Cessna position
    for (let i = 0; i < 20; i++) {
      const a = cessna.ang - i * cessna.angSpeed * 0.25;
      const bx = cessna.cx + Math.cos(a) * cessna.rx;
      const bz = cessna.cz + Math.sin(a) * cessna.rz;
      const by = cessna.alt + Math.sin(a * 2.0) * 8.0;
      cessna.trail.push({ x: bx, y: by - 0.15, z: bz, w: 0.45 + i * 0.12 });
    }
  }

  // =========================================================================
  // 2. ARTICULATED BIRDS WITH INDEPENDENT PER-BIRD FLAP PHASE (ZERO LOCKSTEP!)
  // =========================================================================
  const birdGeo = buildArticulatedBirdGeometry(T);
  const aWing = attribute('aWing', 'float');
  const aTip = attribute('aTip', 'float');
  const aPhase = attribute('aPhase', 'float');

  const makeInstancedBirdMat = (darkHex, wingHex, {
    flapFreq = 7.2,
    flapAmp = 0.24,
    tipAmp = 0.16,
    glideDuty = 0.35, // higher = more soaring glides between flap bursts
  } = {}) => {
    const m = new T.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.0, side: T.DoubleSide });
    // Independent per-bird bursty flap-and-glide cadence (no two birds beat in sync!)
    const cycle = sin(uTime.mul(0.55).add(aPhase.mul(2.7)));
    const glideGate = smoothstep(glideDuty, glideDuty + 0.32, cycle);
    const beatArg = uTime.mul(flapFreq).add(aPhase.mul(6.28318));
    // Primary wingtip flex lags behind inner shoulder by ~0.75 rad for authentic organic avian downstroke!
    const innerLift = sin(beatArg).mul(flapAmp).mul(aWing);
    const tipFlex = sin(beatArg.sub(0.75)).mul(tipAmp).mul(aTip);
    const dihedral = float(0.055).mul(aWing); // slight upward soaring dihedral during glides!
    const yOff = dihedral.add(innerLift.add(tipFlex).mul(float(0.18).add(glideGate.mul(0.82))));
    m.positionNode = vec3(positionLocal.x, positionLocal.y.add(yOff), positionLocal.z);

    // Subtle sunlit warm rim glint on banking wings against clouds
    const cA = new T.Color(darkHex);
    const cB = new T.Color(wingHex);
    const baseCol = mix(vec3(cA.r, cA.g, cA.b), vec3(cB.r, cB.g, cB.b), aWing);
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const rimSun = pow(max(dot(viewDir.negate(), normalize(uSunDir)), float(1e-4)), float(3.0)).mul(0.32).mul(uSkyBright);
    m.colorNode = baseCol.add(uSunColor.mul(rimSun).mul(aWing));
    return m;
  };

  const attachInstancePhases = (instMesh, phases) => {
    instMesh.geometry = birdGeo.clone();
    instMesh.geometry.setAttribute('aPhase', new T.InstancedBufferAttribute(new Float32Array(phases), 1));
  };

  // 2a. 6 Thermal-Soaring Sierra Red-Tailed Hawks (broad wings, mostly gliding with lazy strokes)
  const HAWK_N = 6;
  const hawkMat = makeInstancedBirdMat(0x281d14, 0x5c422c, { flapFreq: 4.8, flapAmp: 0.16, tipAmp: 0.12, glideDuty: 0.52 });
  const hawkInst = new T.InstancedMesh(birdGeo, hawkMat, HAWK_N);
  hawkInst.name = 'SOARING_HAWKS';
  hawkInst.frustumCulled = false;
  const hawks = Array.from({ length: HAWK_N }, (_, i) => ({
    cx: (rng() - 0.5) * 260,
    cz: (rng() - 0.5) * 210 - 30,
    alt: 34 + rng() * 36,
    rx: 52 + rng() * 72,
    rz: 42 + rng() * 58,
    speed: (i % 2 === 0 ? 1 : -1) * (0.048 + rng() * 0.028),
    ang: rng() * Math.PI * 2,
    phase: rng() * 10.0,
    scale: 1.05 + rng() * 0.32,
  }));
  attachInstancePhases(hawkInst, hawks.map(h => h.phase));
  group.add(hawkInst);

  // 2b. 16 Low-Skimming Arena Barn Swallows darting & banking over the pond, grass & catch fence
  const SWALLOW_N = 16;
  const swallowMat = makeInstancedBirdMat(0x16202e, 0x3b4d62, { flapFreq: 13.5, flapAmp: 0.28, tipAmp: 0.20, glideDuty: 0.12 });
  const swallowInst = new T.InstancedMesh(birdGeo, swallowMat, SWALLOW_N);
  swallowInst.name = 'ARENA_BARN_SWALLOWS';
  swallowInst.frustumCulled = false;
  const swallows = Array.from({ length: SWALLOW_N }, (_, i) => ({
    cx: (rng() - 0.5) * 115,
    cz: (rng() - 0.5) * 58,
    rx: 16 + rng() * 28,
    rz: 10 + rng() * 18,
    alt: 4.8 + rng() * 9.5,
    speed: (i % 2 === 0 ? 1 : -1) * (0.26 + rng() * 0.22),
    ang: rng() * Math.PI * 2,
    phase: rng() * 10.0,
    scale: 0.29 + rng() * 0.10,
  }));
  attachInstancePhases(swallowInst, swallows.map(s => s.phase));
  group.add(swallowInst);

  // 2c. 13-Bird Migrating V-Formation Flock sweeping smoothly across the Sierra treeline & sunlit clouds
  const FLOCK_N = 13;
  const flockMat = makeInstancedBirdMat(0x1d2128, 0x454c57, { flapFreq: 7.4, flapAmp: 0.26, tipAmp: 0.18, glideDuty: 0.18 });
  const flockInst = new T.InstancedMesh(birdGeo, flockMat, FLOCK_N);
  flockInst.name = 'DISTANT_BIRD_FLOCK';
  flockInst.frustumCulled = false;
  const flockOffsets = [
    [0, 0, 0],
    [-2.5, 0.32, -2.3], [2.7, -0.22, -2.5],
    [-5.2, 0.65, -4.8], [5.5, -0.42, -5.0],
    [-8.0, 0.96, -7.3], [8.4, -0.64, -7.6],
    [-10.8, 1.24, -9.9], [11.2, -0.84, -10.3],
    [-13.5, 1.48, -12.6], [14.0, -1.04, -13.0],
    [-16.2, 1.72, -15.2], [16.8, -1.24, -15.6],
  ];
  const flockPhases = Array.from({ length: FLOCK_N }, (_, i) => i * 0.73 + rng() * 1.6);
  attachInstancePhases(flockInst, flockPhases);
  group.add(flockInst);

  const birdDummy = new T.Object3D();

  const flock = {
    active: false,
    cooldown: 0.0,
    x: 0, y: 28, z: 0,
    vx: 11, vz: 6,
    heading: 0,
    age: 0,
    maxAge: 34,
  };

  const spawnFlockPass = (initialPrewarm = false) => {
    const az = initialPrewarm ? 0.34 : (rng() * Math.PI * 2);
    const speed = 12.5 + rng() * 4.0;
    const span = 290;
    const off = initialPrewarm ? -48 : ((rng() - 0.5) * 160);
    const dx = Math.cos(az), dz = Math.sin(az);
    const px = -dz, pz = dx;
    flock.vx = dx * speed;
    flock.vz = dz * speed;
    flock.heading = Math.atan2(dx, dz);
    flock.y = initialPrewarm ? 27 : (22 + rng() * 22);
    flock.maxAge = (span * 2.0) / speed;
    flock.age = initialPrewarm ? flock.maxAge * 0.38 : 0;
    flock.x = -dx * span + px * off + flock.vx * flock.age;
    flock.z = -dz * span + pz * off + flock.vz * flock.age;
    flock.active = true;
    flockInst.visible = true;
  };
  spawnFlockPass(true);

  scene.add(group);

  let elapsed = 0;
  let wakeWindX = 0, wakeWindZ = 0;

  function update(dtSec, {
    sunColor = null,
    sunDir = null,
    sunElevationDeg = 30,
    cloudDarkness = 0,
    windStrength = 1.0,
    rainIntensity = 0,
    cameraPosition: eye = { x: 0, y: 0, z: 0 },
    windX = UNIFIED_WIND_DIR[0] * windStrength * 3,
    windZ = UNIFIED_WIND_DIR[1] * windStrength * 3,
  } = {}) {
    const dt = Math.min(0.05, Math.max(0.001, dtSec || 0.016));
    elapsed += dt;
    uTime.value = elapsed;

    if (Array.isArray(sunColor)) {
      uSunColor.value.setRGB(sunColor[0], sunColor[1], sunColor[2]);
    } else if (sunColor && Number.isFinite(sunColor.r)) {
      uSunColor.value.copy(sunColor);
    }
    if (sunDir) {
      const sx = Array.isArray(sunDir) ? sunDir[0] : sunDir.x;
      const sy = Array.isArray(sunDir) ? sunDir[1] : sunDir.y;
      const sz = Array.isArray(sunDir) ? sunDir[2] : sunDir.z;
      if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz)) {
        uSunDir.value.set(sx, sy, sz).normalize();
      }
    }

    const dayVis = Math.max(0.08, Math.min(1.0, (sunElevationDeg + 7) / 22));
    uSunsetGlow.value = Math.max(0.0, Math.min(1.0, (18.0 - Math.max(-4.0, sunElevationDeg)) / 20.0)) * dayVis;
    // Contrails are most crisp in clear/partly-cloudy skies and fade naturally behind thick overcast
    uSkyBright.value = dayVis * (1.0 - cloudDarkness * 0.58);

    // 1. Step Both High-Altitude Twin-Jet Airliners + Twin Sunlit FBM Contrails
    airTraffic.position.copy(eye).multiplyScalar(1 - SKY_SCALE);
    const windBlend = 1 - Math.exp(-dt * 0.32);
    wakeWindX += (windX - wakeWindX) * windBlend;
    wakeWindZ += (windZ - wakeWindZ) * windBlend;
    const duskNav = sunElevationDeg < 18 || cloudDarkness > 0.42;
    for (let ai = 0; ai < airliners.length; ai++) {
      const st = airliners[ai];
      if (st.active) {
        st.age += dt;
        st.x += st.vx * dt;
        st.z += st.vz * dt;
        st.mesh.visible = true;
        st.mesh.position.set(st.x, st.y, st.z);
        st.mesh.rotation.set(0, st.heading, 0);

        // Realistic double-flash white wingtip strobes + steady red/green nav + pulsing red belly beacon
        const cycle = (elapsed + st.strobeOffset) % 1.45;
        const doubleFlash = (cycle < 0.07) || (cycle > 0.18 && cycle < 0.25);
        const beaconOn = ((elapsed + st.strobeOffset * 1.7) % 1.15) < 0.14;
        st.portNav.visible = duskNav;
        st.stbdNav.visible = duskNav;
        st.strobeL.visible = doubleFlash;
        st.strobeR.visible = doubleFlash;
        st.bellyBeacon.visible = beaconOn && duskNav;

        const edge = Math.min(1, st.age / 5, (st.maxAge - st.age) / 5);
        st.fade.value = Math.max(0, edge) * (1 - 0.38 * Math.abs(2 * st.age / st.maxAge - 1));
        writeJetWake(st.trailL, st, -1, wakeWindX, wakeWindZ);
        writeJetWake(st.trailR, st, 1, wakeWindX, wakeWindZ);
        syncContrailMesh(st.contrailL, st.trailL, st.heading, eye);
        syncContrailMesh(st.contrailR, st.trailR, st.heading, eye);

        if (st.age >= st.maxAge) {
          st.active = false;
          st.cooldown = 14 + rng() * 20;
          st.mesh.visible = false;
          st.contrailL.mesh.visible = false;
          st.contrailR.mesh.visible = false;
        }
      } else {
        st.cooldown -= dt;
        if (st.cooldown <= 0) st.spawn(false);
      }
    }

    // 1b. Step Smooth Curved-Orbit Sierra Foothills Prop Plane (hides during heavy rainstorm)
    const propAllowed = rainIntensity < 0.55;
    cessnaMesh.visible = propAllowed;
    if (propAllowed) {
      cessna.ang += cessna.angSpeed * dt;
      cessna.x = cessna.cx + Math.cos(cessna.ang) * cessna.rx;
      cessna.z = cessna.cz + Math.sin(cessna.ang) * cessna.rz;
      cessna.y = cessna.alt + Math.sin(cessna.ang * 2.0) * 8.0;
      const tx = -Math.sin(cessna.ang) * cessna.rx;
      const tz = Math.cos(cessna.ang) * cessna.rz;
      cessna.heading = Math.atan2(tx, tz);
      // Natural inward coordinated turn bank (~14 deg) + subtle pitch along gentle climb/descent
      const pitch = Math.cos(cessna.ang * 2.0) * 0.045;
      const bank = -0.24 + Math.sin(elapsed * 0.42) * 0.03;
      cessnaMesh.position.set(cessna.x, cessna.y, cessna.z);
      cessnaMesh.rotation.set(pitch, cessna.heading, bank, 'YXZ');
      propDisc.rotation.z += dt * 44.0;
      propBlade.rotation.z += dt * 78.0;

      const cCycle = (elapsed + 0.31) % 1.2;
      const cFlash = cCycle < 0.08;
      cessnaStrobeL.visible = duskNav || cFlash;
      cessnaStrobeR.visible = duskNav || cFlash;
      cessnaTailStrobe.visible = cFlash;

      const cDriftX = UNIFIED_WIND_DIR[0] * 0.24 * windStrength * dt;
      const cDriftZ = UNIFIED_WIND_DIR[1] * 0.24 * windStrength * dt;
      for (const p of cessna.trail) { p.x += cDriftX; p.z += cDriftZ; p.w = Math.min(3.8, p.w + 0.14 * dt); }
      cessna.sampleAccum += dt;
      if (cessna.sampleAccum >= 0.24) {
        cessna.sampleAccum = 0;
        cessna.trail.unshift({ x: cessna.x, y: cessna.y - 0.15, z: cessna.z, w: 0.45 });
        if (cessna.trail.length > 26) cessna.trail.pop();
      }
      syncContrailMesh(cessnaTrail, cessna.trail, cessna.heading);
    } else {
      cessnaTrail.mesh.visible = false;
    }

    // 2. Step Articulated Thermal Hawks, Low Barn Swallows & 13-Bird V-Flock
    const birdsAllowed = sunElevationDeg > -2.5 && rainIntensity < 0.45;
    swallowInst.visible = birdsAllowed;
    hawkInst.visible = birdsAllowed;

    if (birdsAllowed) {
      for (let i = 0; i < SWALLOW_N; i++) {
        const s = swallows[i];
        s.ang += s.speed * dt;
        const sx = s.cx + Math.cos(s.ang) * s.rx + Math.sin(s.ang * 2.0 + s.phase) * 5.0;
        const sz = s.cz + Math.sin(s.ang) * s.rz + Math.cos(s.ang * 1.7 + s.phase) * 3.5;
        const sy = s.alt + Math.sin(s.ang * 2.3 + s.phase) * 1.8;
        const tx = -Math.sin(s.ang) * s.rx + Math.cos(s.ang * 2.0 + s.phase) * 10.0;
        const tz = Math.cos(s.ang) * s.rz - Math.sin(s.ang * 1.7 + s.phase) * 6.0;
        birdDummy.position.set(sx, sy, sz);
        birdDummy.rotation.set(0, Math.atan2(tx, tz), (s.speed > 0 ? -0.36 : 0.36));
        birdDummy.scale.setScalar(s.scale);
        birdDummy.updateMatrix();
        swallowInst.setMatrixAt(i, birdDummy.matrix);
      }
      swallowInst.instanceMatrix.needsUpdate = true;

      for (let i = 0; i < HAWK_N; i++) {
        const h = hawks[i];
        h.ang += h.speed * dt;
        const hx = h.cx + Math.cos(h.ang) * h.rx;
        const hz = h.cz + Math.sin(h.ang) * h.rz;
        const hy = h.alt + Math.sin(h.ang * 1.5 + i) * 3.5;
        const tx = -Math.sin(h.ang) * h.rx;
        const tz = Math.cos(h.ang) * h.rz;
        birdDummy.position.set(hx, hy, hz);
        birdDummy.rotation.set(0, Math.atan2(tx, tz), h.speed > 0 ? -0.22 : 0.22);
        birdDummy.scale.setScalar(h.scale);
        birdDummy.updateMatrix();
        hawkInst.setMatrixAt(i, birdDummy.matrix);
      }
      hawkInst.instanceMatrix.needsUpdate = true;
    }

    if (flock.active) {
      flock.age += dt;
      flock.x += flock.vx * dt;
      flock.z += flock.vz * dt;
      flockInst.visible = birdsAllowed;
      if (birdsAllowed) {
        const rx = Math.cos(flock.heading);
        const rz = -Math.sin(flock.heading);
        const fx = Math.sin(flock.heading);
        const fz = Math.cos(flock.heading);
        for (let i = 0; i < FLOCK_N; i++) {
          const [ox, oy, oz] = flockOffsets[i];
          const bob = Math.sin(elapsed * 2.2 + i * 1.45) * 0.34;
          const sway = Math.cos(elapsed * 1.1 + i * 0.9) * 0.25;
          birdDummy.position.set(
            flock.x + rx * (ox + sway) + fx * oz,
            flock.y + oy + bob,
            flock.z + rz * (ox + sway) + fz * oz,
          );
          birdDummy.rotation.set(0, flock.heading, Math.sin(elapsed * 1.6 + i) * 0.08);
          birdDummy.scale.setScalar(0.86 + (i % 3) * 0.09);
          birdDummy.updateMatrix();
          flockInst.setMatrixAt(i, birdDummy.matrix);
        }
        flockInst.instanceMatrix.needsUpdate = true;
      }
      if (flock.age >= flock.maxAge) {
        flock.active = false;
        flock.cooldown = 14 + rng() * 16;
        flockInst.visible = false;
      }
    } else if (birdsAllowed) {
      flock.cooldown -= dt;
      if (flock.cooldown <= 0) spawnFlockPass(false);
    }
  }

  function getStats() {
    return {
      airlinersActive: airliners.filter(a => a.active).length,
      jets: airliners.filter(a => a.active).map(({ x, y, z }) => [x, y, z]),
      planeActive: airliners[0].active,
      planeAltM: Number(airliners[0].y.toFixed(0)),
      contrailSamples: airliners[0].trailL.length,
      propPlaneActive: cessnaMesh.visible,
      soaringHawks: HAWK_N,
      swallows: SWALLOW_N,
      flockActive: flock.active,
      flockBirds: FLOCK_N,
    };
  }

  function getCessnaState() {
    return {
      visible: !!cessnaMesh.visible,
      x: cessnaMesh.position.x,
      y: cessnaMesh.position.y,
      z: cessnaMesh.position.z,
    };
  }

  return { group, update, getStats, getCessnaState };
}
