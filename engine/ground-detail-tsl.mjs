// Ecology-driven organic ground micro-detail for terrain fragment shaders (pure TSL, WebGPU only).
//
// One sample of the baked ecology mask (see ground-ecology-mask.mjs) decides where four procedural
// layers show up: leaf litter + humus, moss cushions + clover, pine-needle mats, and cracked clay
// crust with pebble grit. Everything else is procedural, so this adds exactly ONE texture binding
// to the host material (the ecology mask) and stays inside WebGPU's 16-sampler budget.
//
// Up close (< closeFadeDist) the layers resolve into individual leaves, needles, cracks and pebbles
// and contribute a micro-normal. Further out each layer collapses to its mean tone so the ground
// keeps the same average colour and nothing pops at the fade ring.

import { createTslCommon } from './tsl-common.mjs';

const TAU = 6.2831853;

/**
 * @param {object} TSL  three/tsl namespace
 * @param {object} o
 * @param {Node} o.col          base albedo (vec3), already lit-agnostic
 * @param {Node} o.rough        base roughness (float)
 * @param {Node} o.worldXZ      three.js world (x, z) of the fragment (vec2, metres)
 * @param {Node} [o.worldNrm]   geometric world normal (vec3); litter/needles slide off steep slopes
 * @param {Node} [o.camDist]    camera distance (float, metres); defaults to |cameraPosition - positionWorld|
 * @param {Texture} o.ecologyMaskTex  RGBA8 mask: R litter, G moss, B needles, A crust
 * @param {Node|{minX:number,maxX:number,minY:number,maxY:number}} o.worldBounds
 *   Plain Blender-XY bounds, or a vec4 node packed as (minX, minY, maxX - minX, maxY - minY)
 *   (same packing as grass-field-gpu's `uBounds`).
 * @param {Node} [o.trackMask]  1 on the racing surface (organic layers scraped off), 0 elsewhere
 * @param {Node} [o.wetness]    0..1 rain wetness; darkens porously (no blue tint) and smooths roughness
 * @param {number} [o.closeFadeDist=28]
 * @returns {{ col:Node, rough:Node, normalDeltaXZ:Node, ecology:Node }}
 *   `normalDeltaXZ` is the negative height gradient (-dH/dx, -dH/dz) in three.js world X/Z, the
 *   same convention gatorback-terrain-tsl.mjs uses for `detailX/detailZ` (e.g. `detailX.sub(dHdx)`),
 *   so callers add `.x` to their detailX and `.y` to their detailZ before `perturbWorldNormalRNM`.
 *   `ecology` is the raw mask sample (vec4), exposed so callers can reuse it instead of resampling.
 */
export function applyOrganicGroundMicroDetail(TSL, {
  col,
  rough,
  worldXZ,
  worldNrm = null,
  camDist = null,
  ecologyMaskTex,
  worldBounds,
  trackMask = null,
  wetness = null,
  closeFadeDist = 28.0,
} = {}) {
  if (!col || !rough || !worldXZ) throw new Error('applyOrganicGroundMicroDetail: col, rough and worldXZ are required');
  if (!ecologyMaskTex || !worldBounds) throw new Error('applyOrganicGroundMicroDetail: ecologyMaskTex and worldBounds are required');
  if (!(closeFadeDist > 0)) throw new Error('applyOrganicGroundMicroDetail: closeFadeDist must be > 0');

  const {
    float, vec2, vec3, vec4, texture, cameraPosition, positionWorld,
    floor, fract, sin, cos, abs, min, max, clamp, mix, smoothstep, length, pow, select,
  } = TSL;
  const { hash21, hash22, noise2, fbm2 } = createTslCommon(TSL);

  // --- mask lookup (u = bx, v = by = -z; matches ground-ecology-mask.mjs) ---
  const bounds = worldBounds.isNode
    ? worldBounds
    : vec4(worldBounds.minX, worldBounds.minY, worldBounds.maxX - worldBounds.minX, worldBounds.maxY - worldBounds.minY);
  const uv = vec2(
    worldXZ.x.sub(bounds.x).div(bounds.z),
    worldXZ.y.negate().sub(bounds.y).div(bounds.w),
  );
  const eco = texture(ecologyMaskTex, uv);
  const litterM = eco.x;
  const mossM = eco.y;
  const needlesM = eco.z;
  const crustM = eco.w;

  const wet = wetness ? clamp(wetness, 0.0, 1.0) : float(0.0);
  const onTrack = trackMask ? clamp(trackMask, 0.0, 1.0) : float(0.0);
  const nY = worldNrm ? worldNrm.y : float(1.0);
  const dist = camDist ?? length(cameraPosition.sub(positionWorld));

  // Micro features resolve inside closeFadeDist; beyond it only mean tones remain
  const fade = smoothstep(float(closeFadeDist * 0.55), float(closeFadeDist), dist).oneMinus();

  const offTrack = onTrack.oneMinus();
  const flatLitter = smoothstep(0.55, 0.85, nY);   // leaves and needles slide off steep banks
  const flatMoss = smoothstep(0.25, 0.55, nY);     // moss happily climbs banks

  const wL = litterM.mul(offTrack).mul(flatLitter);
  const wM = mossM.mul(offTrack).mul(flatMoss);
  const wN = needlesM.mul(offTrack).mul(flatLitter);
  const wC = crustM.mul(offTrack);

  // Porous wet darkening: deeper chroma and lower value, never a blue shift
  const wetDarken = c => mix(c, pow(max(c, vec3(0.002)), vec3(wet.mul(0.30).add(1.0))).mul(0.80), wet.mul(0.9));

  const p = worldXZ;
  let outCol = col;
  let outRough = rough;
  let nd = vec2(0.0, 0.0);

  // ===========================================================================================
  // 1. Dry clay crust: organic warped fine desiccation cracks, soil grit, pebbles and clods
  // ===========================================================================================
  {
    const warp = vec2(fbm2(p.mul(1.3).add(3.1)), fbm2(p.mul(1.3).add(17.3))).sub(0.5).mul(0.62);
    const dryPatch = smoothstep(0.38, 0.78, fbm2(p.mul(0.55).add(vec2(19.0, 7.0))));
    const g = p.mul(4.2).add(warp);
    const cell = floor(g);
    const f = fract(g);
    let f1 = float(8.0);
    let f2 = float(8.0);
    let nearVec = vec2(0.0, 0.0);
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const o = vec2(i, j);
        const pt = o.add(hash22(cell.add(o)).mul(0.75).add(0.12));
        const dv = pt.sub(f);
        const d = length(dv);
        nearVec = select(d.lessThan(f1), dv, nearVec);
        f2 = min(f2, max(f1, d));
        f1 = min(f1, d);
      }
    }
    // Swelling clay closes its cracks as it wets; dryPatch breaks up uniform tiling organically
    const crackW = mix(float(0.055), float(0.025), wet);
    const crack = smoothstep(float(0.010), crackW, f2.sub(f1)).oneMinus().mul(dryPatch);

    // Fine secondary micro-crack net (F2 - F1 only)
    const g2 = p.mul(10.5).add(vec2(41.7, 9.2)).add(warp.mul(0.5));
    const cell2 = floor(g2);
    const fr2 = fract(g2);
    let e1 = float(8.0);
    let e2 = float(8.0);
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const o = vec2(i, j);
        const d = length(o.add(hash22(cell2.add(o).add(57.0)).mul(0.8).add(0.1)).sub(fr2));
        e2 = min(e2, max(e1, d));
        e1 = min(e1, d);
      }
    }
    const fineCrack = smoothstep(0.008, 0.042, e2.sub(e1)).oneMinus().mul(0.38).mul(dryPatch);

    // Pebbles and soil clods: one per 11 cm cell where the hash rolls under the crust weight
    const pg = p.mul(9.0).add(vec2(7.7, 23.1));
    const pc = floor(pg);
    const pf = fract(pg);
    const pr = hash22(pc.add(91.0));
    const pr2 = hash22(pc.add(13.0));
    const pCenter = pr.mul(0.5).add(0.25);
    const pRad = pr2.x.mul(0.16).add(0.08);
    const pOff = pf.sub(pCenter);
    const pd = length(pOff);
    const pebbleGate = smoothstep(pr2.y, pr2.y.add(0.1), wC.mul(0.95));
    const pebble = smoothstep(pRad.mul(0.55), pRad, pd).oneMinus().mul(pebbleGate);
    const isClod = smoothstep(0.55, 0.75, pr.x);

    const plateTone = smoothstep(0.05, 0.45, f1).oneMinus();
    // Tint subtly relative to host soil color instead of hard-replacing with pale orange tiles
    let crustCol = mix(outCol.mul(0.94), outCol.mul(1.06).add(vec3(0.025, 0.018, 0.010)), plateTone.mul(0.45).mul(dryPatch));
    crustCol = crustCol.mul(noise2(p.mul(13.0)).mul(0.18).add(0.91));
    const crackDark = outCol.mul(0.56);
    crustCol = mix(crustCol, crackDark, max(crack, fineCrack).mul(0.72).mul(wet.mul(0.50).oneMinus()));
    const pebbleCol = mix(
      mix(vec3(0.40, 0.38, 0.35), vec3(0.42, 0.33, 0.21), pr.y),
      vec3(0.56, 0.54, 0.50),
      smoothstep(0.82, 0.95, pr2.x),
    );
    const stoneCol = mix(pebbleCol, vec3(0.26, 0.17, 0.11), isClod);
    const crustDetail = mix(crustCol, stoneCol.mul(sin(pd.mul(9.0)).mul(0.08).add(0.95)), pebble);
    const crustMean = outCol.mul(0.98);

    const cov = smoothstep(0.15, 0.75, wC).mul(0.68);
    outCol = mix(outCol, wetDarken(mix(crustMean, crustDetail, fade)), cov);
    const crustRough = mix(float(0.93), float(0.62), pebble.mul(isClod.oneMinus()));
    outRough = mix(outRough, crustRough.mul(wet.mul(0.42).oneMinus()), cov);

    // Subtle curled soil plates + pebbles (restrained normal strength so it never looks tiled)
    const plateCurl = nearVec.mul(smoothstep(0.15, 0.5, f1)).mul(0.18).mul(dryPatch).mul(wet.mul(0.6).oneMinus());
    const crackGroove = nearVec.mul(crack).mul(-0.14);
    const pebbleSlope = pOff.div(pRad.mul(pRad)).mul(pebble).mul(0.032);
    nd = nd.add(plateCurl.add(crackGroove).add(pebbleSlope).mul(cov));
  }

  // ===========================================================================================
  // 2. Moss cushions and clover pockets
  // ===========================================================================================
  {
    const mossH = q => noise2(q.mul(7.0)).mul(0.6).add(noise2(q.mul(16.0).add(5.3)).mul(0.4));
    const h0 = mossH(p);
    const eps = 0.03;
    const hx = mossH(p.add(vec2(eps, 0.0)));
    const hz = mossH(p.add(vec2(0.0, eps)));
    const cushions = smoothstep(0.35, 0.72, fbm2(p.mul(2.6).add(vec2(13.0, 2.0))));
    let mossCol = mix(vec3(0.115, 0.135, 0.040), vec3(0.050, 0.110, 0.030), cushions);
    mossCol = mix(mossCol, vec3(0.16, 0.19, 0.055), smoothstep(0.55, 0.85, h0).mul(0.6)); // sunlit sporophyte tips
    mossCol = mossCol.mul(h0.mul(0.35).add(0.80));

    // Trefoil clover: three lobes at 120 degrees around a random point in a 16 cm cell
    const cg = p.mul(6.2).add(vec2(3.3, 71.0));
    const cc = floor(cg);
    const cf = fract(cg);
    const cr = hash22(cc.add(211.0));
    const cCenter = cr.mul(0.4).add(0.3);
    const rot = hash21(cc.add(5.0)).mul(TAU);
    let clover = float(0.0);
    for (let k = 0; k < 3; k++) {
      const a = rot.add(k * (TAU / 3));
      const lobeC = cCenter.add(vec2(cos(a), sin(a)).mul(0.085));
      clover = max(clover, smoothstep(0.045, 0.08, length(cf.sub(lobeC))).oneMinus());
    }
    const cloverGate = smoothstep(cr.y, cr.y.add(0.12), wM.mul(0.8));
    clover = clover.mul(cloverGate);
    const mossDetail = mix(mossCol, vec3(0.075, 0.19, 0.055), clover);
    const mossMean = vec3(0.085, 0.125, 0.036);

    const cov = smoothstep(0.1, 0.7, wM).mul(cushions.mul(0.45).add(0.55));
    outCol = mix(outCol, wetDarken(mix(mossMean, mossDetail, fade)), cov);
    outRough = mix(outRough, mix(float(0.97), float(0.78), wet), cov);
    const mossGrad = vec2(hx.sub(h0), hz.sub(h0)).div(eps).mul(-0.012).mul(cushions.mul(0.6).add(0.4));
    nd = nd.add(mossGrad.mul(cov));
  }

  // ===========================================================================================
  // 3. Pine-needle mat: three criss-crossing stretched noise layers over dark duff
  // ===========================================================================================
  {
    const warp = vec2(noise2(p.mul(0.9).add(31.0)), noise2(p.mul(0.9).add(63.0))).sub(0.5).mul(0.6);
    let needleH = float(0.0);
    let needleGrad = vec2(0.0, 0.0);
    const angles = [0.31, 1.37, 2.43];
    angles.forEach((ang, k) => {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const pw = p.add(warp.mul(0.25 * (k + 1)));
      // Along-needle axis is stretched 2.2/m, across 42/m (~2.4 cm wide strands)
      const along = pw.x.mul(ca).add(pw.y.mul(sa));
      const across = pw.x.mul(-sa).add(pw.y.mul(ca));
      const st = vec2(along.mul(2.2).add(k * 17.0), across.mul(42.0).add(k * 5.0));
      const n0 = noise2(st);
      const n1 = noise2(st.add(vec2(0.0, 0.35)));
      const strand = smoothstep(0.56, 0.78, n0);
      needleH = max(needleH, strand);
      // d(height)/d(across) in metres, rotated back to world X/Z
      const dAcross = n1.sub(n0).mul(42.0 / 0.35).mul(0.0022).mul(strand);
      needleGrad = needleGrad.sub(vec2(-sa, ca).mul(dAcross));
    });
    const tone = noise2(p.mul(3.3).add(9.0));
    const needleCol = mix(vec3(0.40, 0.22, 0.10), vec3(0.50, 0.36, 0.16), tone)
      .mul(mix(float(1.0), float(0.72), smoothstep(0.65, 0.9, noise2(p.mul(11.0))))); // old grey-brown needles
    const duff = vec3(0.17, 0.10, 0.055);
    const needleDetail = mix(duff, needleCol, needleH);
    const needleMean = vec3(0.30, 0.18, 0.085);

    const cov = smoothstep(0.08, 0.55, wN);
    outCol = mix(outCol, wetDarken(mix(needleMean, needleDetail, fade)), cov);
    outRough = mix(outRough, mix(float(0.82), float(0.48), wet), cov);
    nd = nd.add(needleGrad.mul(cov));
  }

  // ===========================================================================================
  // 4. Leaf litter: humus bed plus two layers of curled russet / amber / umber leaves on top
  // ===========================================================================================
  {
    const humusN = noise2(p.mul(7.0));
    let humus = mix(vec3(0.10, 0.065, 0.040), vec3(0.17, 0.11, 0.060), humusN);
    const flecks = smoothstep(0.72, 0.86, noise2(p.mul(23.0).add(4.0)));
    humus = mix(humus, vec3(0.30, 0.20, 0.11), flecks.mul(0.5)); // woody fragments
    const humusMean = vec3(0.14, 0.09, 0.05);
    const humusCov = smoothstep(0.08, 0.6, wL).mul(0.85);
    outCol = mix(outCol, wetDarken(mix(humusMean, humus, fade)), humusCov);
    outRough = mix(outRough, mix(float(0.93), float(0.60), wet), humusCov);

    const leafLayer = (freq, off) => {
      const g = p.mul(freq).add(off);
      const cell = floor(g);
      const f = fract(g);
      const r = hash22(cell);
      const r2 = hash22(cell.add(19.7));
      const c = r.mul(0.4).add(0.3);
      const ang = r2.x.mul(TAU);
      const ca = cos(ang);
      const sa = sin(ang);
      const d = f.sub(c);
      const q = vec2(d.x.mul(ca).add(d.y.mul(sa)), d.x.mul(sa).negate().add(d.y.mul(ca)));
      const a = r2.y.mul(0.10).add(0.18);
      const b = a.mul(0.52);
      const e = q.x.div(a).mul(q.x.div(a)).add(q.y.div(b).mul(q.y.div(b)));
      const gate = smoothstep(r.x, r.x.add(0.08), wL.mul(1.15));
      const shape = smoothstep(0.55, 1.0, e).oneMinus().mul(gate);
      const midrib = smoothstep(float(0.0), b.mul(0.14), abs(q.y)).oneMinus().mul(smoothstep(0.6, 1.0, e).oneMinus());
      // Curl: rims lift, h ~ e * shape -> grad_q = 2 (qx / a^2, qy / b^2), rotated back to cell space
      const gq = vec2(q.x.div(a.mul(a)), q.y.div(b.mul(b))).mul(2.0);
      const gCell = vec2(gq.x.mul(ca).sub(gq.y.mul(sa)), gq.x.mul(sa).add(gq.y.mul(ca)));
      const slope = gCell.mul(freq * 0.0045).mul(shape).negate();
      const tone = hash21(cell.add(3.3));
      let lc = mix(vec3(0.30, 0.12, 0.05), vec3(0.42, 0.25, 0.08), smoothstep(0.25, 0.7, tone)); // russet -> amber
      lc = mix(lc, vec3(0.17, 0.10, 0.05), smoothstep(0.78, 0.95, tone));                          // umber, rotting
      lc = lc.mul(mix(float(1.0), float(0.62), midrib)).mul(e.mul(0.18).add(0.88));
      return { shape, col: lc, slope };
    };
    const leafB = leafLayer(4.7, vec2(17.0, 3.0));
    const leafA = leafLayer(3.1, vec2(0.0, 0.0));
    const leafCov = max(leafA.shape, leafB.shape);
    const leafCol = mix(leafB.col, leafA.col, leafA.shape);
    const leafMean = vec3(0.30, 0.17, 0.07);
    // Leaves only resolve up close; far away the mean tone stands in at a reduced coverage
    const cov = mix(smoothstep(0.1, 0.7, wL).mul(0.55), leafCov, fade);
    outCol = mix(outCol, wetDarken(mix(leafMean, leafCol, fade)), cov);
    outRough = mix(outRough, mix(float(0.88), float(0.42), wet), cov);
    nd = nd.add(leafA.slope.add(leafB.slope.mul(leafA.shape.oneMinus())));
  }

  const normalDeltaXZ = clamp(nd.mul(fade), vec2(-0.6, -0.6), vec2(0.6, 0.6));
  return {
    col: outCol,
    rough: clamp(outRough, 0.04, 1.0),
    normalDeltaXZ,
    ecology: eco,
  };
}
