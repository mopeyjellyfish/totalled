// Pure Three.js r187 WebGPU / TSL NodeMaterial deformation & glass-fracture builders.
// Compiles 100% natively to WGSL with ZERO WebGL GLSL / onBeforeCompile fallback.
// Guardrail compliant: every per-material value uses uniform() / uniformArray() so WGSL shader
// caching never aliases across distinct meshes or material instances.

// All 17 samples of the paint field use this same Hermite interpolation.
// Keep the paint hash distinct from the terrain hash to preserve wear patterns.
export function createPaintNoise(TSL) {
  const {fract, sin, dot, vec2, floor, float, mix} = TSL;
  const hash2 = p => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
  return TSL.Fn(([p]) => {
    const i = floor(p);
    const f = fract(p);
    const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
    const a = hash2(i);
    const b = hash2(i.add(vec2(1.0, 0.0)));
    const c = hash2(i.add(vec2(0.0, 1.0)));
    const d = hash2(i.add(vec2(1.0, 1.0)));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }, {
    name: 'paintNoise2', type: 'float', inputs: [{name:'point', type:'vec2'}],
  });
}

export function isPaintedBodyMaterial(orig) {
  if (!orig || orig.transparent || orig.vertexColors) return false;
  const name = (orig.name || '').toLowerCase();
  if (/glass|window|windscreen|rubber|tyre|tire|trim|plastic|grille|vent|black|dark|chrome|mirror|lamp|lens|light|interior|seat|dash|carpet|plate|license|exhaust|brake|caliper|rotor|rim|wheel|bullbar|crash_bar|armor|steel|skid|shackle/.test(name)) {
    return false;
  }
  const c = orig.color;
  if (!c) return false;
  // Detect colored automotive paint (e.g. Asti Stradale crimson/burgundy paint, non-charcoal/non-chrome)
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  const isPaintName = /paint|body|coat|car|chassis|shell|bonnet|hood|door|hatch|fender|bumper|red|crimson|maroon|metallic/.test(name);
  return isPaintName || (chroma > 0.045 && (orig.metalness ?? 0) < 0.85) || (lum > 0.14 && (orig.roughness ?? 0.5) < 0.58 && (orig.metalness ?? 0) < 0.85);
}

export function cloneToNodeMaterial(T, orig, { allowAutoPaint = false } = {}) {
  if (!orig) return orig;
  const autoPaint = allowAutoPaint && isPaintedBodyMaterial(orig);
  const isPhys = autoPaint || orig.isMeshPhysicalMaterial || orig.clearcoat > 0 || orig.transmission > 0;
  const mat = isPhys ? new T.MeshPhysicalNodeMaterial() : new T.MeshStandardNodeMaterial();
  if (orig.name) mat.name = orig.name;
  if (orig.color) mat.color.copy(orig.color);
  if (orig.emissive) mat.emissive.copy(orig.emissive);
  if (orig.emissiveIntensity !== undefined) mat.emissiveIntensity = orig.emissiveIntensity;
  if (orig.map) mat.map = orig.map;
  if (orig.normalMap) mat.normalMap = orig.normalMap;
  if (orig.normalScale) mat.normalScale.copy(orig.normalScale);
  if (orig.roughness !== undefined) mat.roughness = orig.roughness;
  if (orig.roughnessMap) mat.roughnessMap = orig.roughnessMap;
  if (orig.metalness !== undefined) mat.metalness = orig.metalness;
  if (orig.metalnessMap) mat.metalnessMap = orig.metalnessMap;
  if (orig.bumpMap) mat.bumpMap = orig.bumpMap;
  if (orig.bumpScale !== undefined) mat.bumpScale = orig.bumpScale;
  if (orig.aoMap) mat.aoMap = orig.aoMap;
  if (orig.aoMapIntensity !== undefined) mat.aoMapIntensity = orig.aoMapIntensity;
  if (orig.alphaMap) mat.alphaMap = orig.alphaMap;
  if (orig.envMapIntensity !== undefined) mat.envMapIntensity = orig.envMapIntensity;
  mat.transparent = !!orig.transparent;
  if (orig.opacity !== undefined) mat.opacity = orig.opacity;
  mat.depthWrite = orig.depthWrite !== undefined ? orig.depthWrite : !mat.transparent;
  mat.side = orig.side ?? T.FrontSide;
  mat.vertexColors = !!orig.vertexColors;
  if (isPhys) {
    if (orig.clearcoat !== undefined) mat.clearcoat = orig.clearcoat;
    if (orig.clearcoatRoughness !== undefined) mat.clearcoatRoughness = orig.clearcoatRoughness;
    if (orig.ior !== undefined) mat.ior = orig.ior;
    if (orig.reflectivity !== undefined) mat.reflectivity = orig.reflectivity;
  }
  if (autoPaint) {
    // GTA 6 / Gran Turismo Dual-Layer Metallic Base Coat + Polyurethane Clearcoat!
    mat.userData.isAutomotivePaint = true;
    mat.metalness = Math.max(mat.metalness ?? 0, 0.42);
    mat.roughness = Math.max(0.28, Math.min(0.42, mat.roughness ?? 0.34));
    mat.clearcoat = 1.0;
    mat.clearcoatRoughness = 0.088; // Soft real-world sprayed lacquer (duller than mirror chrome!)
    mat.ior = 1.52;
    mat.reflectivity = 0.92;
    mat.envMapIntensity = 1.12;
  }
  return mat;
}

export function createTslDeformBank(T, TSL, maxNodes = 52, maxImps = 16, maxRubs = 8) {
  const nodeRestArr = Array.from({ length: maxNodes }, () => new T.Vector4(0, 0, 0, 0));
  const nodeDispArr = Array.from({ length: maxNodes }, () => new T.Vector4(0, 0, 0, 0));
  const impPosArr = Array.from({ length: maxImps }, () => new T.Vector4(0, 0, 0, 0.2));
  const impDispArr = Array.from({ length: maxImps }, () => new T.Vector4(0, 0, 0, 0));
  const impShapeArr = Array.from({ length: maxImps }, () => new T.Vector4(0.3, 0, 0, 0));
  // Real car-to-car colored paint-transfer & clearcoat rub streaks (`[lx, ly, lz, radius]` + `[r, g, b, intensity]`)
  const rubPosArr = Array.from({ length: maxRubs }, () => new T.Vector4(0, 0, -99, 0.28));
  const rubColArr = Array.from({ length: maxRubs }, () => new T.Vector4(0.75, 0.75, 0.75, 0));
  return {
    maxNodes,
    maxImps,
    maxRubs,
    rubCursor: 0,
    nodeRestArr,
    nodeDispArr,
    impPosArr,
    impDispArr,
    impShapeArr,
    rubPosArr,
    rubColArr,
    uNodeCount: TSL.uniform(0, 'int'),
    uImpCount: TSL.uniform(0, 'int'),
    uRubCount: TSL.uniform(0, 'int'),
    uNodeRest: TSL.uniformArray(nodeRestArr, 'vec4'),
    uNodeDisp: TSL.uniformArray(nodeDispArr, 'vec4'),
    uImpPos: TSL.uniformArray(impPosArr, 'vec4'),
    uImpDisp: TSL.uniformArray(impDispArr, 'vec4'),
    uImpShape: TSL.uniformArray(impShapeArr, 'vec4'),
    uRubPos: TSL.uniformArray(rubPosArr, 'vec4'),
    uRubCol: TSL.uniformArray(rubColArr, 'vec4'),
    _evalDeform: null,
  };
}

export function recordPaintTransfer(T, bank, lx, ly, lz, hexColor, radius = 0.34, intensity = 0.85) {
  if (!bank || !bank.rubPosArr || !bank.rubColArr) return;
  const maxR = bank.maxRubs || bank.rubPosArr.length;
  const col = new T.Color(hexColor);
  // Coalesce into an existing nearby rub slot on the same flank/spot so repeated scraping intensifies naturally
  const cnt = bank.uRubCount.value | 0;
  for (let i = 0; i < cnt; i++) {
    const p = bank.rubPosArr[i];
    const dx = p.x - lx, dy = p.y - ly, dz = p.z - lz;
    if (dx * dx + dy * dy + dz * dz < 0.085) {
      p.w = Math.max(p.w, Math.min(0.55, radius));
      const c = bank.rubColArr[i];
      c.x = c.x * 0.4 + col.r * 0.6;
      c.y = c.y * 0.4 + col.g * 0.6;
      c.z = c.z * 0.4 + col.b * 0.6;
      c.w = Math.min(1.0, Math.max(c.w, intensity) + 0.14);
      return;
    }
  }
  const slot = cnt < maxR ? cnt : (bank.rubCursor % maxR);
  bank.rubCursor = (slot + 1) % maxR;
  bank.rubPosArr[slot].set(lx, ly, lz, Math.max(0.20, Math.min(0.55, radius)));
  bank.rubColArr[slot].set(col.r, col.g, col.b, Math.max(0.25, Math.min(1.0, intensity)));
  if (cnt < maxR) bank.uRubCount.value = cnt + 1;
}

export function clearPaintTransfers(bank) {
  if (!bank || !bank.rubPosArr) return;
  bank.uRubCount.value = 0;
  bank.rubCursor = 0;
  for (let i = 0; i < bank.rubPosArr.length; i++) {
    bank.rubPosArr[i].set(0, 0, -99, 0.28);
    bank.rubColArr[i].set(0.75, 0.75, 0.75, 0);
  }
}

export function resetTslDeformBank(bank) {
  bank.uNodeCount.value = 0;
  bank.uImpCount.value = 0;
  for (let i = 0; i < bank.maxNodes; i++) {
    bank.nodeRestArr[i].set(0, 0, 0, 0);
    bank.nodeDispArr[i].set(0, 0, 0, 0);
  }
  for (let i = 0; i < bank.maxImps; i++) {
    bank.impPosArr[i].set(0, 0, 0, 0.2);
    bank.impDispArr[i].set(0, 0, 0, 0);
    bank.impShapeArr[i].set(0.3, 0, 0, 0);
  }
  clearPaintTransfers(bank);
}

export function copyTslDeformBank(dst, src) {
  dst.uNodeCount.value = src.uNodeCount.value;
  dst.uImpCount.value = src.uImpCount.value;
  const nN = Math.min(dst.maxNodes, src.maxNodes);
  for (let i = 0; i < nN; i++) {
    dst.nodeRestArr[i].copy(src.nodeRestArr[i]);
    dst.nodeDispArr[i].copy(src.nodeDispArr[i]);
  }
  const nI = Math.min(dst.maxImps, src.maxImps);
  for (let i = 0; i < nI; i++) {
    dst.impPosArr[i].copy(src.impPosArr[i]);
    dst.impDispArr[i].copy(src.impDispArr[i]);
    dst.impShapeArr[i].copy(src.impShapeArr[i]);
  }
  if (dst.rubPosArr && src.rubPosArr) {
    dst.uRubCount.value = src.uRubCount.value;
    dst.rubCursor = src.rubCursor;
    const nR = Math.min(dst.rubPosArr.length, src.rubPosArr.length);
    for (let i = 0; i < nR; i++) {
      dst.rubPosArr[i].copy(src.rubPosArr[i]);
      dst.rubColArr[i].copy(src.rubColArr[i]);
    }
  }
}

// Physical lower-sidewall bulge cap in world metres (constant-perimeter sidewall conservation).
export const MAX_TYRE_BULGE_M = 0.018;

export function computeTyreBulgeM(unloadedRadiusM, loadedRadiusM, beadSeated = 1) {
  if (!(beadSeated > 0.5)) return 0;
  const defl = unloadedRadiusM - loadedRadiusM;
  if (!(defl > 0.0005)) return 0;
  return Math.min(MAX_TYRE_BULGE_M, defl * 0.30);
}

// Smooth CPU mirror of the chassis-node + impression body field (Blender axes: +X fwd, +Y left, +Z up).
// Used by suspension mounts and engine blocks to track the same deformed frame as body panels.
export function evalDeformField(bx, by, bz, nodes, nodeStride, nodeBase, imps = null, impStride = 10, maxNodes = 24, maxImps = 10) {
  let fx = 0, fy = 0, fz = 0, wSum = 0, wMax = 0;
  if (nodes && nodeStride >= 6) {
    const end = Math.min(nodes.length, nodeBase + 52 * nodeStride);
    // Use up to 52 nodes directly (weighted by inverse squared distance); matches the top-24 GPU field smoothly.
    for (let o = nodeBase; o + 6 <= end; o += nodeStride) {
      const ndx = nodes[o + 3], ndy = nodes[o + 4], ndz = nodes[o + 5];
      if (ndx * ndx + ndy * ndy + ndz * ndz <= 9e-6) continue;
      const dx = bx - nodes[o], dy = by - nodes[o + 1], dz = bz - nodes[o + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      const denom = d2 + 0.115;
      const w = 1.0 / (denom * denom);
      fx += ndx * w; fy += ndy * w; fz += ndz * w;
      wSum += w;
      if (w > wMax) wMax = w;
    }
  }
  let fOx = 0, fOy = 0, fOz = 0;
  if (wSum > 1e-6) {
    const nearFactor = Math.min(1.0, Math.max(0.0, (wMax / (1.0 / (0.115 * 0.115))) * 2.4));
    fOx = (fx / wSum) * nearFactor;
    fOy = (fy / wSum) * nearFactor;
    fOz = (fz / wSum) * nearFactor;
  }
  let ix = 0, iy = 0, iz = 0;
  if (imps && impStride >= 8) {
    const limit = Math.min(imps.length, maxImps * impStride * 4);
    for (let o = 0; o + impStride <= limit; o += impStride) {
      const r = Math.max(0.12, imps[o + 6]);
      const dx = bx - imps[o], dy = by - imps[o + 1], dz = bz - imps[o + 2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < r) {
        const u = 1.0 - dist / r;
        const w = u * u * (3.0 - 2.0 * u);
        const spanZ = Math.max(0.14, impStride >= 10 ? imps[o + 8] : 0.45);
        const zFac = 1.0 - Math.min(0.35, Math.max(0.0, Math.abs(dz) / (spanZ * 1.8)));
        ix += imps[o + 3] * w * zFac;
        iy += imps[o + 4] * w * zFac;
        iz += imps[o + 5] * w * zFac;
      }
    }
  }
  const fMag = Math.hypot(fOx, fOy, fOz);
  const impW = fMag > 0.005 ? 0.65 : 1.0;
  let tx = fOx + ix * impW, ty = fOy + iy * impW, tz = fOz + iz * impW;
  const magFinal = Math.hypot(tx, ty, tz);
  if (magFinal > 0.62) {
    const s = 0.62 / magFinal;
    tx *= s; ty *= s; tz *= s;
  }
  return [tx, ty, tz];
}

// Each hub uses the same body frame as the deformation field. Read the
// final upright pose, including suspension travel, impact-induced toe,
// buckled-rim sweep and physical sidewall bulge.
export function bindTyreContact(T, TSL, bank, root, layout) {
  if (!bank || !layout) return;
  const hubs = ['FL','FR','RL','RR'].map(key => root.getObjectByName('Upright_' + key));
  if (hubs.some(hub => !hub)) return;
  const axis = new T.Vector3();
  const baseR = layout.radiusM + 0.012;
  const baseHalf = layout.widthM / 2 + 0.009;
  const centres = hubs.map(() => new T.Vector4(0, 0, 0, 1 / (baseR * baseR)));
  const axes = hubs.map(() => new T.Vector4(0, 0, 0, 1 / (baseHalf * baseHalf)));
  bank.wheelCentres = TSL.uniformArray(centres, 'vec4');
  bank.wheelAxes = TSL.uniformArray(axes, 'vec4');
  bank.wheelLayout = layout;
  bank.updateTyres = (state = null) => {
    const corners = state?.corners;
    const stride = state?.cornerStride || 0;
    for (let i = 0; i < 4; i++) {
      const hub = hubs[i], p = hub.position;
      axis.set(0, 0, 1).applyQuaternion(hub.quaternion);
      let buckle = 0, bulge = 0;
      if (corners && stride >= 16 && corners.length >= (i + 1) * stride) {
        const b = i * stride;
        buckle = Math.max(0, corners[b + 14] || 0);
        bulge = computeTyreBulgeM(layout.radiusM, corners[b + 1], corners[b + 9]);
      }
      const sinB = Math.sin(buckle), cosB = Math.cos(buckle);
      const effR = Math.hypot(layout.radiusM, layout.widthM * 0.5 * sinB) + 0.016;
      const effHalf = layout.widthM * 0.5 * cosB + layout.radiusM * sinB + bulge + 0.014;
      centres[i].set(p.x, -p.z, p.y, 1 / (effR * effR));
      axes[i].set(axis.x, -axis.z, axis.y, 1 / (effHalf * effHalf));
    }
  };
  bank.updateTyres();
}

// Return the radial scale needed to slide crushed sheet metal onto a
// finite cylinder. The sidewall and tread meet continuously at the edge.
export function tyreContactScale({max, mul, sub, inverseSqrt}, distanceSq, axialSq, invRSq, invHalfSq) {
  const radiusSq = max(0, sub(distanceSq, axialSq));
  const reach = max(mul(radiusSq, invRSq), mul(axialSq, invHalfSq));
  return max(1, inverseSqrt(max(reach, 1e-8)));
}

export function getEvalDeformFn(TSL, bank) {
  if (bank._evalDeform) return bank._evalDeform;
  const { Fn, Loop, If, int, float, vec3, max, dot, length, clamp, sin, cos } = TSL;
  const displacement = ([bPos, innerFlag]) => {
    const fDisp = vec3(0, 0, 0).toVar();
    const wSum = float(0).toVar();
    const wMax = float(0).toVar();

    Loop({ start: int(0), end: bank.uNodeCount, type: 'int' }, ({ i }) => {
      const rest = bank.uNodeRest.element(i);
      const disp = bank.uNodeDisp.element(i).xyz;
      const d = bPos.sub(rest.xyz);
      const d2 = dot(d, d);
      const w = float(1.0).div(d2.add(0.115).mul(d2.add(0.115)));
      fDisp.addAssign(disp.mul(w));
      wSum.addAssign(w);
      wMax.assign(max(wMax, w));
    });

    const fOut = vec3(0, 0, 0).toVar();
    If(wSum.greaterThan(1e-6), () => {
      const fieldRaw = fDisp.div(wSum);
      const nearFactor = clamp(wMax.div(float(1.0).div(0.115 * 0.115)).mul(2.4), 0.0, 1.0);
      fOut.assign(fieldRaw.mul(nearFactor));
    });

    const iDisp = vec3(0, 0, 0).toVar();
    Loop({ start: int(0), end: bank.uImpCount, type: 'int' }, ({ i }) => {
      const ip = bank.uImpPos.element(i);
      const id = bank.uImpDisp.element(i).xyz;
      const sh = bank.uImpShape.element(i);
      const r = max(0.12, ip.w);
      const d = bPos.sub(ip.xyz);
      const dist = length(d);
      If(dist.lessThan(r), () => {
        const u = float(1.0).sub(dist.div(r));
        const w = u.mul(u).mul(float(3.0).sub(u.mul(2.0)));
        const spanZ = max(0.14, sh.x);
        const zFac = float(1.0).sub(clamp(d.z.abs().div(spanZ.mul(1.8)), 0.0, 0.35));
        iDisp.addAssign(id.mul(w).mul(zFac));
      });
    });

    const fMag = length(fOut);
    const impW = TSL.select(fMag.greaterThan(0.005), float(0.65), float(1.0));
    const tot = fOut.add(iDisp.mul(impW)).toVar();

    // Inner layers recess slightly deeper so sub-structure never pokes through outer painted panels!
    const innerScale = float(1.0).add(innerFlag.mul(0.06));
    tot.mulAssign(innerScale);

    // Subtle sheet-metal crease buckling on heavily crushed panels
    const mag = length(tot);
    If(mag.greaterThan(0.025), () => {
      const k = clamp(mag.sub(0.025).mul(3.5), 0.0, 1.0);
      const ripple = float(1.0).add(
        k.mul(0.065)
          .mul(sin(bPos.x.mul(17.0).add(bPos.y.mul(13.0))))
          .mul(cos(bPos.z.mul(15.0).sub(bPos.x.mul(9.0)))),
      );
      tot.mulAssign(ripple);
    });

    // Clamp peak displacement safely to <= 0.62 m
    const magFinal = length(tot);
    If(magFinal.greaterThan(0.62), () => {
      tot.mulAssign(float(0.62).div(magFinal));
    });
    if (bank.engineFace) {
      const minX = bank.engineMinX ?? 1.44;
      const midZ = bank.engineMidZ ?? 0.414;
      const sumpZ = bank.engineSumpZ ?? 0.11;
      const vBuckle = bank.engineVerticalBuckle ?? 1.05;
      const reliefSlope = bank.engineReliefSlope ?? 0.19;
      If(bPos.x.greaterThan(minX).and(tot.x.lessThan(-.04)), () => {
        const face = bank.engineFace;
        const q = bPos.add(tot).toVar();
        const depth = face.x.add(face.y.mul(q.y)).add(face.z.mul(q.z));
        const around = TSL.smoothstep(face.w.add(.035),face.w.add(.16),q.y.abs()).oneMinus();
        const aboveSump = TSL.smoothstep(sumpZ,sumpZ + .125,q.z);
        // Preserve the order of the laminated skins. Carry excess crush
        // into a vertical fold on either side of the bumper centreline.
        const lip = TSL.smoothstep(minX,minX + .22,bPos.x);
        const relief = max(0,bPos.x.sub(minX + .16)).mul(reliefSlope).add(.014);
        const excess = max(0,depth.add(relief).sub(q.x)).mul(around).mul(aboveSump).mul(lip).toVar();
        const buckle = clamp(bPos.z.sub(midZ).mul(6),-.61,1)
          .mul(TSL.smoothstep(minX + .27,minX + .50,bPos.x));
        tot.addAssign(vec3(excess,0,excess.mul(buckle).mul(vBuckle)));
      });
    }
    if (bank.wheelCentres) {
      // Deform the panel around the swept (buckled + bulged) tyre without moving
      // the actual wheel or reducing crush elsewhere. Sample the same constraint
      // for both tangent evaluations so highlights follow the new contact patch.
      If(magFinal.greaterThan(.0005), () => {
        const idx = TSL.select(bPos.x.greaterThan(0),int(0),int(2))
          .add(TSL.select(bPos.y.greaterThan(0),int(0),int(1)));
        const hub = bank.wheelCentres.element(idx);
        const axis = bank.wheelAxes.element(idx);
        const delta = bPos.add(tot).sub(hub.xyz).toVar();
        const along = dot(delta, axis.xyz);
        const scale = tyreContactScale(TSL,dot(delta,delta),along.mul(along),hub.w,axis.w);
        If(scale.greaterThan(1.0), () => {
          // Keep adjacent nose, arch and rear overhang vertices escaping to the same
          // coherent quadrant of the tyre so no triangle stretches across the spokes.
          const restRelX = bPos.x.sub(hub.x);
          const fromFront = restRelX.greaterThan(.18);
          const fromRear = restRelX.lessThan(-.18);
          const fromAbove = bPos.z.greaterThan(hub.z.add(.10));
          const useTread = fromFront.or(fromRear).or(fromAbove);
          If(useTread, () => {
            const effR = TSL.inverseSqrt(max(.0001, hub.w));
            const rawPlane = delta.sub(axis.xyz.mul(along));
            const safeX = TSL.select(
              fromFront,
              max(rawPlane.x, float(.08)),
              TSL.select(fromRear, TSL.min(rawPlane.x, float(-.08)), rawPlane.x),
            );
            const safeZ = TSL.select(fromAbove, max(rawPlane.z, float(.06)), max(rawPlane.z, float(-.04)));
            const guided = vec3(safeX, rawPlane.y, safeZ);
            const guidedPlane = guided.sub(axis.xyz.mul(dot(guided, axis.xyz)));
            const gLen = max(float(.001), length(guidedPlane));
            const targetPlane = guidedPlane.mul(effR.div(gLen));
            tot.addAssign(targetPlane.sub(rawPlane));
          }).Else(() => {
            tot.addAssign(delta.mul(scale.sub(1)));
          });
        });
      });
    }
    return tot;
  };
  // The displaced position and both normal tangents sample the same field.
  // Generate one shader function per builder. A global layout would retain
  // the first material's uniform names across differently ordered bindings.
  const fields = new WeakMap();
  bank._evalDeform = Fn(([position, layer], builder) => {
    let field = fields.get(builder);
    if (!field) {
      field = Fn(displacement).setLayout({
        name: 'bodyDisplacement', type: 'vec3',
        inputs: [{name: 'pointM', type: 'vec3'}, {name: 'inner', type: 'float'}],
      });
      fields.set(builder, field);
    }
    return field(position, layer);
  });
  return bank._evalDeform;
}

// Body-local metres, X forward and Z up. A fixed grain and a separate
// moving water field prevent dried channels sliding on a moving vehicle.
// Select the dominant projection before applying the accumulated distance.
// Blending long-running phases over a curved fender causes temporal aliasing.
export function panelWeatherCoordinates(math, p, n, flow) {
  const { abs, add, sub, mul, max, greaterThan, select } = math;
  const roof = greaterThan(abs(n.z), max(abs(n.x), abs(n.y)));
  const side = greaterThan(abs(n.y), max(abs(n.x), abs(n.z)));
  // Side water is dragged less than roof water. Offset opposing door skins
  // to break mirrored streaks without tying the field to the individual UVs.
  const across = select(side, add(p.x, mul(n.y, .143)), p.y);
  const running = add(across, select(side, mul(flow, .19), 0));
  const alongRoof = add(p.x, flow);
  // A rising spray plume trails the wheel. Points at the same position in
  // that plume have progressively smaller X as they rise above the sill.
  const plume = add(p.x, mul(max(0, sub(p.z, .22)), .82));
  return { across, running, alongRoof, roof, plume };
}

export function attachTslDeform(T, TSL, nodeMat, bank, {
  meshToBody,
  bodyToMesh,
  transforms = null,
  useScuff = false,
  innerLayer = false,
  paintEnv = null,
}) {
  const {
    uniform, varying, positionLocal, normalLocal, positionWorld, normalWorld, cameraPosition,
    vec2, vec3, vec4, float, int, length, clamp, max, min, sqrt, mix, dot, cross, pow, sin, cos, abs, fract, floor,
    normalize, smoothstep, texture, uv, select, transformNormalToView, dFdx, dFdy,
  } = TSL;
  // Keep position inputs independent of material overrides in shadow passes.
  // Share only panels with identical rest transforms from the same damage bank.
  const trim = !nodeMat.isMeshPhysicalNodeMaterial && !nodeMat.roughnessMap && !nodeMat.normalMap;
  const key = trim && (transforms
    ? [innerLayer, useScuff, transforms.toBody.id, transforms.toMesh.id]
    : [innerLayer, useScuff, ...meshToBody.elements, ...bodyToMesh.elements]).join(',');
  if (trim && bank.trimNodes?.has(key)) return Object.assign(nodeMat, bank.trimNodes.get(key));
  const uMeshToBody = transforms?.toBody ?? uniform(meshToBody);
  const uBodyToMesh = transforms?.toMesh ?? uniform(bodyToMesh);
  const uInnerLayer = uniform(innerLayer ? 1.0 : 0.0);
  const uUseScuff = uniform(useScuff ? 1.0 : 0.0);
  const evalDeform = getEvalDeformFn(TSL, bank);

  const bPos = uMeshToBody.mul(vec4(positionLocal, 1.0)).xyz;
  const active = bank.uNodeCount.greaterThan(int(0)).or(bank.uImpCount.greaterThan(int(0)));
  const disp = select(active, evalDeform(bPos, uInnerLayer), vec3(0, 0, 0));
  const displacedLocal = uBodyToMesh.mul(vec4(bPos.add(disp), 1.0)).xyz;

  nodeMat.positionNode = select(active, displacedLocal, positionLocal);

  // GTA 6 / RAGE 9 Analytical Bent-Metal Normal Recomputation (computed strictly in vertex stage!):
  // Evaluates the deformation Jacobian along 2 orthogonal body-space tangents so crushed hoods,
  // doors & fenders genuinely warp dynamic 128px CubeCamera reflections like real bent sheet metal!
  const nBodyRaw = uMeshToBody.mul(vec4(normalLocal, 0.0)).xyz;
  const nBody = normalize(nBodyRaw);
  const refAxis = select(abs(nBody.z).greaterThan(0.92), vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0));
  const tang1 = normalize(cross(refAxis, nBody));
  const tang2 = cross(nBody, tang1);
  const epsN = float(0.036);
  const dispT1 = select(active, evalDeform(bPos.add(tang1.mul(epsN)), uInnerLayer), vec3(0, 0, 0));
  const dispT2 = select(active, evalDeform(bPos.add(tang2.mul(epsN)), uInnerLayer), vec3(0, 0, 0));
  const edge1 = tang1.mul(epsN).add(dispT1.sub(disp));
  const edge2 = tang2.mul(epsN).add(dispT2.sub(disp));
  const bentBodyN = normalize(cross(edge1, edge2));
  const bentLocalN = normalize(uBodyToMesh.mul(vec4(bentBodyN, 0.0)).xyz);
  const vBentLocalN = varying(select(active, bentLocalN, normalLocal), 'vDeformBentN');

  // Pass displacement magnitude & rest body coords via vertex->fragment varying so evalDeform NEVER compiles in fragment stage!
  const vDispMag = varying(length(disp), 'vDeformMag');
  const vBodyPos = varying(bPos, 'vAutoBodyPos');
  const vBodyNorm = varying(nBody, 'vAutoBodyNorm');
  const scratchAmt = clamp(vDispMag.sub(0.022).mul(3.1), 0.0, 1.0).mul(uUseScuff);

  // Apply analytical bent-metal normals on outer painted/metal panels without clobbering existing normal maps
  if (!nodeMat.normalMap) {
    nodeMat.normalNode = transformNormalToView(normalize(vBentLocalN));
  }

  const baseRough = trim ? TSL.materialReference('roughness', 'float') : uniform(nodeMat.roughness ?? 0.35);
  const roughSample = nodeMat.roughnessMap ? texture(nodeMat.roughnessMap, uv()).g.mul(baseRough) : baseRough;
  nodeMat.roughnessNode = clamp(roughSample.add(scratchAmt.mul(0.45)), 0.04, 0.92);

  if (nodeMat.isMeshPhysicalNodeMaterial) {
    const baseCC = uniform(nodeMat.clearcoat ?? 0.0);

    // A continuous distance integral keeps the drops from jumping on gear
    // changes. The field is in vehicle space, independent of each rig's UVs.
    const flow = paintEnv?.uRunoff ?? float(0);
    const seconds = paintEnv?.uRainTime ?? float(0);
    const filmWet = paintEnv?.uWetness ?? float(0);
    const water = max(paintEnv?.uRainIntensity ?? float(0), filmWet.mul(0.82));
    const coords = panelWeatherCoordinates(TSL, vBodyPos, vBodyNorm, flow);
    const strip = coords.running.mul(31.0);
    const laneSeed = u => fract(sin(floor(u).mul(127.1)).mul(4312.73));
    const seed = laneSeed(strip);
    const vertical = vBodyPos.z.mul(5.8).add(seconds.mul(seed.mul(0.58).add(0.19)));
    const roof = coords.alongRoof.mul(4.2).add(vBodyPos.z.mul(2.6));
    const progress = fract(select(coords.roof, roof, vertical).add(seed));
    const lane = abs(fract(strip).sub(0.25).sub(seed.mul(0.5)).add(sin(progress.mul(6.283)).mul(0.042)));
    const crossSection = smoothstep(0.018, 0.128, lane).oneMinus();
    const drop = smoothstep(0.0, 0.084, abs(progress.sub(0.18))).oneMinus();
    const film = smoothstep(0.15, 0.23, progress).mul(smoothstep(0.23, 0.92, progress).oneMinus());
    const panelWater = drop.add(film.mul(0.43)).mul(crossSection).mul(water)
      .mul(smoothstep(0.21, 0.68, seed)).mul(smoothstep(-.64, -.12, vBodyNorm.z));
    const rippleNormal = height => {
      const n = transformNormalToView(normalize(vBentLocalN));
      const slope = clamp(vec3(dFdx(height), dFdy(height).negate(), 0), -0.32, 0.32);
      return normalize(n.sub(slope.sub(n.mul(dot(slope, n))).mul(0.38)));
    };
    const glassSunY = paintEnv?.uSunDir ? paintEnv.uSunDir.y : float(0.4);
    const glassDay = paintEnv?.uDaylight ?? float(1.0);
    const glassDayLit = smoothstep(-0.14, 0.08, glassSunY).mul(glassDay);
    if (nodeMat.userData?.rainGlass) {
      const rain = panelWater.mul(smoothstep(3, 12, length(positionWorld.sub(cameraPosition))).oneMinus());
      nodeMat.clearcoatNormalNode = rippleNormal(rain);
      nodeMat.opacityNode = float(nodeMat.opacity).add(rain.mul(0.14));
      nodeMat.emissiveNode = vec3(0.14, 0.18, 0.23).mul(rain).mul(float(0.08).add(glassDayLit.mul(0.92)));
    }
    if (nodeMat.userData?.isAutomotivePaint) {
      const uWet = paintEnv?.uWetness ?? uniform(0.0);
      const uRain = paintEnv?.uRainIntensity ?? uniform(0.0);
      const uRainT = paintEnv?.uRainTime ?? uniform(0.0);
      const uMud = paintEnv?.uMudLevel ?? uniform(0.0);
      const uDust = paintEnv?.uDustLevel ?? uniform(0.0);
      const uSunDir = paintEnv?.uSunDir ?? uniform(new T.Vector3(0.45, 0.72, 0.52).normalize());
      const uDaylight = paintEnv?.uDaylight ?? float(1.0);

      const viewVec = cameraPosition.sub(positionWorld);
      const camDist = length(viewVec);
      const V = viewVec.div(max(float(0.001), camDist));
      const N = normalize(normalWorld);
      const ndv = clamp(dot(N, V), 0.0, 1.0);

      const smoothNoise2 = createPaintNoise(TSL);

      // Triplanar-like continuous car-body UV blending side panels (XZ), front/rear (YZ), and top (XY)
      // so rear hatch, bumpers, fenders & doors all get seamless, unstretched organic weathering!
      const absN = abs(normalize(vBodyNorm));
      const sideW = absN.y;
      const endW = absN.x;
      const topW = absN.z;
      const normSum = max(float(0.001), sideW.add(endW).add(topW));
      const wS = sideW.div(normSum);
      const wE = endW.div(normSum);
      const wT = topW.div(normSum);

      // Airflow-sheared side projection so wheel spray sweeps naturally backward & upward along doors!
      const uvSide = vec2(coords.plume, vBodyPos.z.mul(1.25));
      const uvEnd = vec2(vBodyPos.y, vBodyPos.z.mul(1.2));
      const uvTop = vec2(vBodyPos.x, vBodyPos.y);
      const triNoise = scale =>
        smoothNoise2(uvSide.mul(scale)).mul(wS)
          .add(smoothNoise2(uvEnd.mul(scale).add(vec2(7.3, 2.9))).mul(wE))
          .add(smoothNoise2(uvTop.mul(scale).add(vec2(13.1, 5.7))).mul(wT));

      // Continuous directional brushed metal-scrape striations along crumpled impact ridges (ZERO squares!)
      const scrapeWarp = smoothNoise2(vec2(vBodyPos.x.mul(3.2), vBodyPos.z.mul(16.0)));
      const scrapeFine = smoothNoise2(vec2(vBodyPos.x.mul(5.5).add(scrapeWarp.mul(1.6)), vBodyPos.z.mul(48.0).add(vBodyPos.y.mul(14.0))));
      const scrapeStriation = smoothstep(0.22, 0.82, scrapeFine.mul(0.72).add(scrapeWarp.mul(0.28)));
      const bareSteelMask = clamp(scratchAmt.mul(float(0.50).add(scrapeStriation.mul(0.70))), 0.0, 1.0);
      const transferMask = smoothstep(0.50, 0.90, scratchAmt).mul(smoothstep(0.42, 0.80, scrapeWarp));

      // Real Car-to-Car Colored Paint-Transfer & Clearcoat Scuff Streaks (works even at 0 mm dent on Tier-1 rubs & PITs!)
      const rubAccum = float(0.0).toVar();
      const rubColSum = vec3(0.0, 0.0, 0.0).toVar();
      const rubWSum = float(0.0).toVar();
      if (bank && bank.uRubCount && bank.uRubPos && bank.uRubCol) {
        const { Loop, If, int } = TSL;
        Loop({ start: int(0), end: bank.uRubCount, type: 'int' }, ({ i }) => {
          const rp = bank.uRubPos.element(i);
          const rc = bank.uRubCol.element(i);
          const d = vBodyPos.sub(rp.xyz);
          // Anisotropic horizontal streak ellipse stretched along the car's longitudinal X axis!
          const anisoD = length(vec3(d.x.mul(0.42), d.y.mul(1.10), d.z.mul(1.65)));
          const rad = max(float(0.18), rp.w);
          If(anisoD.lessThan(rad), () => {
            const u = float(1.0).sub(anisoD.div(rad));
            const falloff = u.mul(u).mul(float(3.0).sub(u.mul(2.0)));
            const streakTex = float(0.28).add(scrapeStriation.mul(0.92));
            const w = clamp(falloff.mul(rc.w).mul(streakTex), 0.0, 1.0);
            rubAccum.assign(max(rubAccum, w));
            rubColSum.addAssign(rc.xyz.mul(w));
            rubWSum.addAssign(w);
          });
        });
      }
      const paintRubMask = clamp(rubAccum.mul(uUseScuff), 0.0, 0.92);
      const paintRubCol = rubColSum.div(max(float(0.001), rubWSum));

      // Organic Domain-Warped 4-Octave FBM Mud & Road-Dust Weathering (Forza / DiRT Rally style!)
      // Reuse the broad clay layer for the first domain warp. This saves
      // three bilinear noise evaluations per fragment (12 corner hashes).
      const nMacro = triNoise(2.8);
      const warpA = nMacro;
      const warpB = triNoise(5.4);
      const nMid = smoothNoise2(uvSide.mul(7.5).add(vec2(warpA.mul(1.8), warpB.mul(1.4)))).mul(wS)
        .add(smoothNoise2(uvEnd.mul(7.5).add(vec2(warpB.mul(1.6), warpA.mul(1.5)))).mul(wE))
        .add(smoothNoise2(uvTop.mul(7.5).add(vec2(warpA.mul(1.5), warpB.mul(1.5)))).mul(wT));
      const nFine = smoothNoise2(uvSide.mul(19.0).add(vec2(warpB.mul(2.4), warpA.mul(2.1)))).mul(wS)
        .add(smoothNoise2(uvEnd.mul(19.0).add(vec2(warpA.mul(2.2), warpB.mul(2.0)))).mul(wE))
        .add(smoothNoise2(uvTop.mul(19.0).add(vec2(warpB.mul(2.1), warpA.mul(2.3)))).mul(wT));
      const nSpeck = triNoise(46.0);
      const organicFbm = nMacro.mul(0.24).add(nMid.mul(0.36)).add(nFine.mul(0.26)).add(nSpeck.mul(0.14));

      // Centre the low band on the axle envelope shared by the fleet.
      // At door-handle height the same band has trailed back about 0.5 m.
      const splashHeight = smoothstep(.14, 1.10, vBodyPos.z).oneMinus();
      const fSpray = smoothstep(.09, 1.08, abs(coords.plume.sub(1.37))).oneMinus().mul(splashHeight);
      const rSpray = smoothstep(.09, 1.04, abs(coords.plume.add(1.37))).oneMinus().mul(splashHeight);
      const rockerBand = smoothstep(0.18, 0.86, vBodyPos.z).oneMinus();
      const rearWake = smoothstep(-1.95, -0.65, vBodyPos.x).oneMinus().mul(smoothstep(0.16, 1.20, vBodyPos.z).oneMinus());

      // Front/rear and left/right channels persist after evaporation.
      const deposits = paintEnv?.uPanelMud;
      const leftSide = smoothstep(-0.24, 0.24, vBodyPos.y);
      const frontHalf = smoothstep(-0.65, 0.6, vBodyPos.x);
      const localMud = deposits ? mix(mix(deposits.w, deposits.z, leftSide),
        mix(deposits.y, deposits.x, leftSide), frontHalf) : uMud;
      const paths = paintEnv?.uChannels;
      const residual = paths ? mix(mix(paths.w,paths.z,leftSide),mix(paths.y,paths.x,leftSide),frontHalf)
        : paintEnv?.uStreak ?? float(0);
      // Dried channels follow the irregular grain, never the animated drop
      // phase. While wet, the moving liquid also exposes the coat beneath.
      const track = coords.across.mul(31);
      const trackSeed = laneSeed(track);
      const trackWidth = nFine.mul(.105).add(.062);
      const offset = fract(track).sub(.25).sub(trackSeed.mul(.5)).add(nMid.sub(.5).mul(.25));
      const trail = smoothstep(.015, trackWidth, abs(offset)).oneMinus().mul(smoothstep(.21, .68, trackSeed));
      const rinsed = clamp(max(trail.mul(residual), panelWater), 0, 1);
      const effMud = clamp(localMud.mul(rinsed.mul(0.84).oneMinus()), 0.0, 1.0);
      const effDust = clamp(uDust.mul(0.75).mul(rinsed.mul(0.82).oneMinus()), 0.0, 0.42);
      const mudZone = clamp(rockerBand.mul(0.86).add(fSpray.mul(0.84)).add(rSpray.mul(0.90)).add(rearWake.mul(0.74)), 0.0, 1.0);
      const mudThreshold = float(0.80).sub(effMud.mul(0.36)).sub(mudZone.mul(0.30));
      const mudCoarse = smoothstep(mudThreshold, mudThreshold.add(0.09), organicFbm);
      // Crisp specked wheel-thrown mud droplets peppering the mid-door, arches & rear hatch above the lower crust!
      const speckField = nFine.mul(0.50).add(nSpeck.mul(0.50));
      const mudDots = smoothstep(0.58, 0.70, speckField).mul(mudZone).mul(effMud).mul(0.88);
      const mudCover = clamp(max(mudCoarse.mul(mudZone).mul(effMud.mul(1.18)), mudDots), 0.0, 0.94);

      // Keep fine road dust subtle so clean upper hood & door curves preserve wet glossy clearcoat!
      const upMask = smoothstep(0.28, 0.80, N.y);
      const dustZone = clamp(rockerBand.mul(.63).add(rearWake.mul(.68)).add(upMask.mul(.42)).add(.15),0,1);
      const dustCover = clamp(effDust.mul(dustZone).mul(float(0.30).add(organicFbm.mul(0.70))), 0.0, 0.34);
      // Powder gathers on ledges and roofs, dirty snow cakes in arch wakes.
      // Use deformed body coordinates for orientation and rest-space grains
      // so the boundary breaks up as it melts without crawling over the car.
      const winter = paintEnv?.uWinter ?? vec3(0);
      const powder = winter.x.mul(upMask).mul(float(1).sub(rinsed.mul(.45)));
      const crust = winter.y.mul(mudZone).mul(max(rSpray,fSpray).add(rearWake.mul(.36)));
      const deposit = clamp(max(powder,crust).add(winter.z.mul(.30).mul(upMask)),0,1);
      const snowCover = smoothstep(.67, .91, organicFbm.mul(.84).add(deposit.mul(.90)))
        .mul(smoothstep(.0,.22,deposit));
      const grimeTotal = clamp(mudCover.add(dustCover.mul(.72)).add(snowCover), 0.0, 1.0);

      // Raindrop beading & rain-impact micro-ripples on wet upward-facing painted bodywork (hood, roof, fenders)!
      // Fade cleanly by 7.5 m so sub-pixel bead cells never alias or sparkle on wet paint.
      const beadDistFade = smoothstep(1.6, 7.5, camDist).oneMinus();
      // Rest coordinates are Z-up. Roof beads must vary in both X and Y.
      const beadGrid = uvTop.mul(44.0);
      const bCell = floor(beadGrid);
      const bLoc = fract(beadGrid).sub(0.5);
      const bH1 = fract(sin(dot(bCell, vec2(127.1, 311.7))).mul(43758.5453));
      const bH2 = fract(sin(dot(bCell, vec2(269.5, 183.3))).mul(43758.5453));
      const bOff = vec2(bH1.sub(0.5), bH2.sub(0.5)).mul(0.46);
      const bDist = length(bLoc.sub(bOff));
      const bRad = float(0.14).add(bH1.mul(0.18));
      const staticBead = smoothstep(bRad.mul(0.18), bRad, bDist).oneMinus().mul(smoothstep(0.38, 0.85, bH2));
      const rGrid = uvTop.mul(14.0);
      const rCell = floor(rGrid);
      const rLoc = fract(rGrid).sub(0.5);
      const rSeed = fract(sin(dot(rCell, vec2(41.7, 289.1))).mul(19341.73));
      const rPhase = fract(uRainT.mul(1.85).add(rSeed));
      const rRing = smoothstep(0.0, 0.11, abs(length(rLoc).sub(rPhase.mul(0.40)))).oneMinus().mul(float(1.0).sub(rPhase));
      const bodyRainBeads = clamp(staticBead.mul(uWet).mul(0.72).add(rRing.mul(uRain).mul(0.75)), 0.0, 1.0)
        .mul(upMask)
        .add(panelWater.mul(upMask.mul(0.48).oneMinus()))
        .mul(beadDistFade)
        .mul(float(1.0).sub(scratchAmt))
        .mul(float(1.0).sub(mudCover)).mul(snowCover.oneMinus());

      // W3 P5.3/P6.4: Realistic 2-stage automotive lacquer (Asti deep oxblood OR Nano Banana PBR RGB+ARM paint!)
      nodeMat.clearcoatNormalNode = rippleNormal(bodyRainBeads);
      const useRgbAlbedo = !!nodeMat.userData?.useAlbedoMapRGB;
      const armTexNode = nodeMat.userData?.armMap ? texture(nodeMat.userData.armMap, uv()) : null;
      const totalClearcoatLoss = clamp(bareSteelMask.mul(0.92).add(paintRubMask.mul(0.78)), 0.0, 0.96);
      const cleanCoatMask = float(1.0).sub(totalClearcoatLoss).mul(float(1.0).sub(grimeTotal.mul(0.92)));
      const targetCC = useRgbAlbedo ? baseCC : max(baseCC, float(0.96));
      nodeMat.clearcoatNode = clamp(targetCC.mul(cleanCoatMask), 0.0, 1.0);
      const baseMetal = uniform(useRgbAlbedo ? (nodeMat.metalness ?? 0.42) : Math.min(0.16, nodeMat.metalness ?? 0.15));
      const effBaseMetal = armTexNode ? clamp(baseMetal.mul(armTexNode.b), 0.0, 0.92) : baseMetal;
      const scrapedMetal = mix(effBaseMetal, float(0.90), bareSteelMask.mul(0.85));
      const rubbedMetal = mix(scrapedMetal, float(0.08), paintRubMask.mul(0.85));
      nodeMat.metalnessNode = mix(rubbedMetal, float(0.02), grimeTotal);

      const wetCCRough = mix(float(0.048), float(0.022), uWet);
      const beadedRough = mix(wetCCRough, float(0.015), bodyRainBeads.mul(0.85));
      let rawCCRough = clamp(beadedRough.add(scratchAmt.mul(0.42)).add(paintRubMask.mul(0.58)).add(grimeTotal.mul(0.74)), 0.015, 0.92);
      // Kaplanyan/Hill Geometric Specular AA (`dFdx`/`dFdy` normal-variance roughness clamping):
      // eliminates moving 1-px specular sparkle on sharp body creases, roof seams & wheel arches at ~0.00 ms!
      let specAaVar = float(0.0);
      if (typeof dFdx === 'function' && typeof dFdy === 'function') {
        const dnx = dFdx(N);
        const dny = dFdy(N);
        specAaVar = min(float(0.16), dot(dnx, dnx).add(dot(dny, dny)).mul(0.32));
        rawCCRough = clamp(sqrt(max(float(1e-4), rawCCRough.mul(rawCCRough).add(specAaVar))), 0.015, 0.92);
      }
      nodeMat.clearcoatRoughnessNode = rawCCRough;

      // Scratched bare steel has crisp brushed metallic specular (`0.24`), transferred paint rub is matte chalky (`0.68`), dried mud is matte (`0.86`)!
      const effBaseRough = armTexNode ? clamp(baseRough.mul(armTexNode.g), 0.08, 0.96) : roughSample;
      const steelRough = mix(effBaseRough, float(0.24), bareSteelMask.mul(0.80));
      const rubRough = mix(steelRough, float(0.68), paintRubMask.mul(0.82));
      const mudRoughVal = mix(mix(float(0.84), float(0.30), uWet), float(.89), snowCover);
      const rawPaintRough = clamp(mix(rubRough, mudRoughVal, grimeTotal), 0.04, 0.94);
      nodeMat.roughnessNode = clamp(sqrt(max(float(1e-4), rawPaintRough.mul(rawPaintRough).add(specAaVar.mul(0.75)))), 0.04, 0.94);

      // Authentic metallic paint flop + micro-flake sparkle + bare steel + barrier paint transfer + mud/dust!
      const uPaintColor = uniform(nodeMat.color.clone());
      nodeMat.userData.uPaintColor = uPaintColor;
      nodeMat.userData.uPaintRough = baseRough;
      nodeMat.userData.uPaintMetal = baseMetal;
      // Root Fix 3: Solid deep metallic oxblood crimson on Asti, OR full RGB Nano Banana PBR albedo on Sculta fleet!
      let rawBase = uPaintColor;
      const baseMap = nodeMat.map;
      if (baseMap) {
        const texSample = texture(baseMap, uv()).rgb;
        if (useRgbAlbedo) {
          rawBase = texSample.mul(uPaintColor);
        } else {
          const texLum = dot(texSample, vec3(0.30, 0.59, 0.11));
          const panelSeamAo = mix(float(0.68), float(1.04), smoothstep(0.04, 0.28, texLum));
          rawBase = uPaintColor.mul(panelSeamAo);
        }
        nodeMat.map = null;
      }
      if (armTexNode) {
        rawBase = rawBase.mul(mix(float(0.62), float(1.02), armTexNode.r));
      }
      if (nodeMat.vertexColors) {
        rawBase = rawBase.mul(TSL.attribute('color', 'vec3'));
      }
      // Share the same seam occlusion, albedo and livery uniform in the garage.
      if (baseMap || armTexNode) nodeMat.userData.parkedColor = rawBase;
      // Deep saturated automotive crimson flop (never washes out to dusty salmon/mauve at Dusk!)
      const flopShift = mix(float(0.72), float(1.04), pow(max(float(1e-4), ndv), 0.72));
      const H = normalize(V.add(normalize(uSunDir)));
      const skyLitEnv = smoothstep(-0.14, 0.06, uSunDir.y).mul(uDaylight);
      const sunSpecCone = pow(max(float(1e-4), clamp(dot(N, H), 0.0, 1.0)), 22.0).mul(smoothstep(0.02, 0.16, uSunDir.y)).mul(uDaylight);
      const flakeDistFade = smoothstep(2.5, 14.0, camDist).oneMinus();
      const flCell = vBodyPos.mul(185.0);
      const flakeN = fract(sin(dot(flCell, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
      const flakeGlint = smoothstep(0.82, 0.99, flakeN).mul(sunSpecCone).mul(flakeDistFade).mul(float(1.0).sub(scratchAmt)).mul(float(1.0).sub(grimeTotal));
      const beadFresnel = pow(max(float(1e-4), float(1.0).sub(ndv)), 2.4).mul(0.55).add(0.45);
      // Clear water beads refract via clearcoatNormalNode rather than painting white diffuse dots at night.
      const beadHighlight = vec3(0.82, 0.84, 0.86).mul(bodyRainBeads).mul(beadFresnel).mul(float(0.055).mul(skyLitEnv));

      const flakeTint = rawBase.mul(0.65).add(vec3(0.32, 0.32, 0.32));
      const sillAO = mix(float(0.80), float(1.00), smoothstep(-0.18, 0.36, vBodyPos.z));
      let col = rawBase.mul(flopShift).mul(sillAO).add(flakeTint.mul(flakeGlint).mul(0.36)).add(beadHighlight);
      // Exposed bright brushed bare sheet metal & grey primer along impact creases
      const steelCol = mix(vec3(0.38, 0.40, 0.42), vec3(0.74, 0.76, 0.79), scrapeStriation);
      col = mix(col, steelCol, bareSteelMask.mul(0.84));
      // Real colored car-to-car paint transfer streaks from rubbing doors & PIT maneuvers!
      col = mix(col, paintRubCol, paintRubMask.mul(0.84));
      // Scraped chalky barrier/concrete scuff transfer on extreme creases
      col = mix(col, vec3(0.76, 0.74, 0.70), transferMask.mul(0.45));
      // Layer dark wet SnowRunner mud splatter & dried clay patina along doors, arches & hatch!
      const dustCol = mix(vec3(0.24, 0.14, 0.08), vec3(0.32, 0.19, 0.11), nMacro).mul(float(1.0).sub(uWet.mul(0.36)));
      const mudDryEdge = vec3(0.20, 0.11, 0.055);
      const mudRichCore = mix(vec3(0.095, 0.052, 0.028), vec3(0.052, 0.029, 0.016), uWet);
      const mudCol = mix(mudDryEdge, mudRichCore, clamp(mudCover.mul(1.15).add(nMid.mul(0.25)), 0.0, 1.0));
      // Subtle scorched black exhaust soot near rear lower quarter & hood-stack vents
      const sootPatch = smoothstep(0.0, 0.45, length(vec2(vBodyPos.x.add(1.05), vBodyPos.z.sub(0.38)))).oneMinus().mul(0.38);
      col = mix(col, dustCol, dustCover);
      col = mix(col, mudCol, mudCover.mul(0.92));
      col = mix(col, vec3(0.04, 0.038, 0.036), sootPatch);
      const packedSnow = mix(vec3(.36,.315,.26),vec3(.78,.84,.91),upMask.mul(.64).add(.36))
        .mul(nSpeck.mul(.24).add(.81)).mul(float(1).sub(mudCover.mul(.25)));
      nodeMat.colorNode = mix(col,packedSnow,snowCover);
      // W3 Crisp Clearcoat Twilight / Golden-Hour Sky Horizon Reflection Streak across clean hood, roof & curved fenders (`target_05` & Q4!)
      // Gate strictly by solar twilight/daylight envelope so pitch midnight paint never self-emits white/tan sky streaks.
      const reflV = V.negate().add(N.mul(ndv.mul(2.0)));
      const skyStreakBand = smoothstep(-0.08, 0.24, reflV.y).mul(smoothstep(0.26, 0.68, reflV.y).oneMinus());
      const ccFresnel = pow(max(float(1e-4), float(1.0).sub(ndv)), 3.2);
      const isDuskEnv = smoothstep(-0.02, 0.14, uSunDir.y).oneMinus().mul(skyLitEnv);
      const ccSkyTint = mix(vec3(1.0, 0.78, 0.48), vec3(0.56, 0.68, 0.94), isDuskEnv.mul(0.72));
      const ccEmissive = ccSkyTint.mul(skyStreakBand.mul(0.22).add(ccFresnel.mul(0.14))).mul(cleanCoatMask).mul(targetCC).mul(float(0.65).add(isDuskEnv.mul(0.55))).mul(skyLitEnv);
      nodeMat.emissiveNode = ccEmissive;
    } else {
      nodeMat.clearcoatNode = max(0.0, baseCC.mul(float(1.0).sub(scratchAmt.mul(0.88))));
    }
  }
  if (trim) {
    const {positionNode, normalNode, roughnessNode} = nodeMat;
    (bank.trimNodes ??= new Map()).set(key, {positionNode, normalNode, roughnessNode});
  }
  return nodeMat;
}

function buildRefractiveDropOptics(T, TSL, wf, { envCubeTex = null, sceneLens = null, baseColor, baseOpacity, trailMask = null, ridgeMask = null, filmSheen = null }) {
  const {
    float, vec2, vec3,
    positionWorld, normalWorld, cameraPosition,
    abs, length, clamp, mix, smoothstep, dot, pow, normalize, cross, max,
  } = TSL;

  // Crisp meniscus threshold: clear water beads pop sharply without looking foggy or chalky!
  const dropMask = smoothstep(0.045, 0.16, wf.domeH);
  const gradMag = length(vec2(wf.gradX, wf.gradY));
  // Sharp total-internal-reflection meniscus rim around the perimeter of every bead & teardrop
  const edgeRim = smoothstep(0.08, 0.72, gradMag).mul(dropMask);

  // World-space glass tangent frame shared by live sun-glint specular & convex-lens cubemap refraction
  const wN = normalize(normalWorld);
  const upRef = vec3(0.0, 1.0, 0.0);
  const rawRight = cross(upRef, wN);
  const wRight = rawRight.div(max(float(0.001), length(rawRight)));
  const wGlassUp = normalize(cross(wN, wRight));
  const vGlassDir = normalize(cameraPosition.sub(positionWorld));

  // 3D convex water-hemisphere surface normal in world space (`gradY < 0` = upper curve facing sky, `gradY > 0` = lower curve!)
  const dropWorldN = normalize(
    wN.mul(0.85).add(wRight.mul(wf.gradX.negate())).add(wGlassUp.mul(wf.gradY.negate())),
  );
  const lightDir = normalize(wf.uSunDir);
  const skyLum = smoothstep(-0.14, 0.10, lightDir.y).mul(wf.uDaylight ?? float(1.0));
  const dropHalf = normalize(lightDir.add(vGlassDir));
  const dropSpec = pow(max(float(1e-4), clamp(dot(dropWorldN, dropHalf), 0.0, 1.0)), 42.0)
    .mul(smoothstep(0.02, 0.16, lightDir.y)).mul(wf.uDaylight ?? float(1.0));

  // True Convex Water-Lens Refraction (`IOR 1.333`):
  // - Bottom half of droplet (`gradY > 0`) bends sightline UPWARD -> refracts bright inverted sky/clouds!
  // - Top half of droplet (`gradY < 0`) bends sightline DOWNWARD -> refracts darker road/hood/trees!
  // - Crisp upper meniscus specular glint + sharp dark-to-bright refractive contact ring!
  let refractedWorldCol;
  if (envCubeTex && typeof TSL.cubeTexture === 'function') {
    const I = normalize(positionWorld.sub(cameraPosition));
    // Inverted convex-lens ray deflection into the live 128px dynamic world CubeMap!
    const refrDir = normalize(
      I.add(wRight.mul(wf.gradX.mul(-0.55))).add(wGlassUp.mul(wf.gradY.mul(0.72))),
    );
    const cubeRefr = TSL.cubeTexture(envCubeTex, refrDir).rgb;
    // Gently tone-lift the refracted cubemap caustic in daylight; keep dark night glass crisp without milky lift
    refractedWorldCol = cubeRefr.mul(mix(float(1.02), float(1.18), skyLum)).add(vec3(0.04, 0.06, 0.08).mul(skyLum));
  } else {
    // Physically matched analytical inverted-lens fallback scaled to solar sky luminance
    const invSky = clamp(wf.gradY.mul(0.85).add(0.42), 0.0, 1.0);
    const skyFallback = mix(vec3(0.08, 0.11, 0.15), vec3(0.84, 0.91, 0.97), skyLum);
    refractedWorldCol = mix(vec3(0.05, 0.07, 0.09), skyFallback, invSky);
  }

  if (sceneLens) refractedWorldCol = mix(refractedWorldCol, sceneLens.color, sceneLens.amount);
  // Inverted lower-crescent sky caustic & upper-crescent ground refraction contrast
  const lowerCaustic = clamp(wf.gradY.mul(0.95), 0.0, 1.0).mul(dropMask);
  const upperShadow = clamp(wf.gradY.negate().mul(0.90), 0.0, 1.0).mul(dropMask);
  const specPinpoint = dropSpec.mul(1.65).mul(dropMask);

  // Wave 4 (TP-4.2): Crystal-clear physical Schlick Fresnel automotive glass (`target_02` & `target_05`!)
  // Head-on view stays transparent (0.14 opacity -> shows dark shaded rollcage & seats inside!),
  // rising crisply at grazing angles with real Poly Haven HDRI reflection while preserving 100% of raindrops & cracks!
  const glassNdv = clamp(abs(dot(wN, vGlassDir)), 0.0, 1.0);
  const glassFresnel = float(0.05).add(pow(max(float(1e-4), float(1.0).sub(glassNdv)), 4.0).mul(0.88));
  const darkTintGlass = vec3(0.06, 0.08, 0.09);

  // Compose true liquid water-drop optical shading over crystal-clear automotive glass!
  let wetCol = mix(darkTintGlass, refractedWorldCol, dropMask.mul(0.76));
  // Subtle dark upper refractive contour & razor-thin outer meniscus ring so clear beads pop against bright clouds!
  wetCol = mix(wetCol, vec3(0.05, 0.07, 0.10), clamp(upperShadow.mul(0.32).add(edgeRim.mul(0.24)), 0.0, 0.50));
  // Brighten inverted lower sky caustic in daylight, and keep night drops subtle refractive lenses catching floodlights
  const nightCausticScale = mix(float(0.24), float(1.0), skyLum);
  const causticTint = mix(vec3(0.28, 0.34, 0.42), vec3(0.96, 0.99, 1.0), skyLum);
  const glintBoost = clamp(lowerCaustic.mul(0.42).mul(nightCausticScale).add(specPinpoint).add(edgeRim.mul(0.20).mul(nightCausticScale)), 0.0, 1.0);
  wetCol = mix(wetCol, causticTint, glintBoost.mul(0.72));

  // Delicate glistening wet rivulet trails & wiper blade pushed bead (never chalky at night!)
  const tMask = trailMask ?? float(0.0);
  const rMask = ridgeMask ?? float(0.0);
  const fSheen = filmSheen ?? float(0.0);
  wetCol = mix(
    wetCol,
    mix(vec3(0.26, 0.31, 0.37), vec3(0.88, 0.94, 0.99), skyLum),
    clamp(rMask.mul(0.48).add(tMask.mul(0.18)).add(fSheen.mul(0.12)), 0.0, 0.68).mul(mix(float(0.45), float(1.0), skyLum)),
  );

  // Physical Fresnel opacity: ~0.16 head-on (crystal clear interior visibility!) -> ~0.68 at steep grazing angles!
  const clearGlassOp = mix(float(0.15), float(0.64), glassFresnel);
  const dropVisScale = mix(float(0.55), float(1.0), skyLum);
  const rainOp = clamp(
    clearGlassOp
      .add(dropMask.mul(0.07).mul(dropVisScale))
      .add(edgeRim.mul(0.20).mul(dropVisScale))
      .add(lowerCaustic.mul(0.14).mul(dropVisScale))
      .add(upperShadow.mul(0.10))
      .add(specPinpoint.mul(0.34))
      .add(rMask.mul(0.24).mul(dropVisScale))
      .add(tMask.mul(0.06))
      .add(fSheen.mul(0.04)),
    0.0,
    0.84,
  );

  const wetRough = mix(float(0.042), float(0.008), clamp(dropMask.add(rMask).add(tMask), 0.0, 1.0));
  return { wetCol, rainOp, wetRough, dropMask };
}

export function attachTslWindscreen(T, TSL, nodeMat, bank, {
  meshToBody,
  bodyToMesh,
  crackUniform,
  crackTex,
  glintTex,
  crackLociArr,
  windowRain = null,
  envCubeTex = null,
}) {
  const {
    uniform, uniformArray, texture, positionLocal, normalLocal, uv, vec2, vec3, vec4,
    float, int, length, min, max, clamp, mix, smoothstep, sin, cos, floor, fract, dot, abs, pow, normalize,
    Loop, If, Fn, transformNormalToView,
  } = TSL;

  const uMeshToBody = uniform(meshToBody);
  const uBodyToMesh = uniform(bodyToMesh);
  const uZeroInner = uniform(0.0);
  const uLoci = uniformArray(crackLociArr, 'vec4');
  const uRainTime = uniform(0.0);
  const uRainGlass = uniform(0.0); // 0 = dry, 0..1 = rain / pond bow-wave spray on windscreen
  const uCarSpeed = uniform(0.0);  // m/s: < 9.6 m/s gravity slides drops DOWN; > 9.6 m/s airflow pushes drops UP!
  const evalDeform = getEvalDeformFn(TSL, bank);

  const vUv = uv();
  const evalWindscreenPos = Fn(() => {
    const bPos = uMeshToBody.mul(vec4(positionLocal, 1.0)).xyz;
    const totalD = vec3(0, 0, 0).toVar();
    If(bank.uNodeCount.greaterThan(int(0)).or(bank.uImpCount.greaterThan(int(0))), () => {
      totalD.addAssign(evalDeform(bPos, uZeroInner));
    });

    // Real 3D viscoelastic PVB interlayer inward bowl-sag at fractured windscreen loci!
    If(crackUniform.greaterThan(0.01), () => {
      const sag = float(0).toVar();
      Loop(4, ({ i }) => {
        const loc = uLoci.element(i);
        If(loc.w.greaterThan(0.5), () => {
          const lu = vec2(float(1.0).sub(loc.x), float(1.0).sub(loc.y));
          const d = length(vUv.sub(lu));
          const rad = float(0.16).add(loc.z.mul(0.24));
          If(d.lessThan(rad), () => {
            const f = float(1.0).sub(d.div(rad));
            sag.addAssign(f.mul(f).mul(float(0.016).add(loc.z.mul(0.032))));
          });
        });
      });
      const edge = min(min(vUv.x, float(1.0).sub(vUv.x)), min(vUv.y, float(1.0).sub(vUv.y)));
      const sealPin = smoothstep(0.02, 0.14, edge);
      sag.mulAssign(sealPin.mul(crackUniform));
      totalD.addAssign(vec3(sag.mul(-0.82), 0.0, sag.mul(-0.58)));
    });
    return uBodyToMesh.mul(vec4(bPos.add(totalD), 1.0)).xyz;
  });

  nodeMat.positionNode = evalWindscreenPos();

  // --- Persistent WebGPU Compute Windshield Raindrops, Twin-Wiper Arcs & Refractive Lens Optics ---
  const baseColor = uniform(nodeMat.color ? nodeMat.color.clone() : new T.Color(0x98b4c4));
  const baseOpacity = uniform(nodeMat.opacity ?? 0.35);
  const ct = texture(crackTex, vUv);
  const glint = texture(glintTex, vUv).r;
  const crackCol = mix(ct.rgb, vec3(1.0, 1.0, 1.0), glint.mul(0.55));
  const blendA = ct.a.mul(crackUniform);

  if (windowRain?.sampleWindshieldFluidTsl) {
    // True Lagrangian 2,560-Droplet WebGPU Windshield Optics with 3x3 Coalescence & Cubemap Refraction:
    const wf = windowRain.sampleWindshieldFluidTsl(vUv);
    const trailMask = smoothstep(0.05, 0.36, wf.trailWet).mul(0.36);
    const ridgeMask = smoothstep(0.05, 0.42, wf.ridge);
    const filmSheen = clamp(wf.wipeFilm, 0.0, 0.22);

    // One opaque-frame copy for the player windshield only, with bounded
    // displacement so screen edges never wrap around through a drop.
    let sceneLens = null;
    if (TSL.viewportTexture && TSL.screenUV && windowRain.sceneLens) {
      const offset = vec2(wf.gradX, wf.gradY).mul(vec2(-0.026, 0.045));
      const sample = TSL.viewportTexture(clamp(TSL.screenUV.add(offset), 0.002, 0.998));
      const copy = sample.updateBefore.bind(sample);
      sample.updateBefore = frame => {
        if (windowRain.sceneLens.value > 0) copy(frame);
      };
      sceneLens = { color: sample.rgb, amount: windowRain.sceneLens.mul(0.78) };
    }
    const opt = buildRefractiveDropOptics(T, TSL, wf, {
      envCubeTex,
      sceneLens,
      baseColor,
      baseOpacity,
      trailMask,
      ridgeMask,
      filmSheen,
    });

    // W3 P2.5: Subtle dusty windscreen perimeter & twin-wiper swept clean arcs + curved sky Fresnel sheen!
    const wiperCleanArc = wf.sweptMask;
    const borderDust = smoothstep(0.02, 0.22, min(min(vUv.x, float(1.0).sub(vUv.x)), min(vUv.y, float(1.0).sub(vUv.y)))).oneMinus();
    const dustMaskWs = clamp(float(1.0).sub(wiperCleanArc).mul(0.55).add(borderDust.mul(0.55)), 0.0, 0.72).mul(float(1.0).sub(uRainGlass.mul(0.65)));
    const dustClayCol = vec3(0.34, 0.24, 0.16);
    const dustyGlassCol = mix(opt.wetCol, dustClayCol, dustMaskWs.mul(0.42));
    const dustyGlassOp = clamp(opt.rainOp.add(dustMaskWs.mul(0.18)), 0.0, 0.88);
    const dustyGlassRough = mix(opt.wetRough, float(0.46), dustMaskWs.mul(0.68));

    // Ice adheres near the seal. A blade can move liquid but cannot
    // clear bonded frost. Keep a readable view through the centre.
    const frost = borderDust.mul(0.48).add(0.055).mul(windowRain.frost ?? float(0));
    const frosted = mix(dustyGlassCol, vec3(0.72, 0.81, 0.87), frost);
    nodeMat.colorNode = mix(frosted, crackCol, blendA);
    nodeMat.opacityNode = mix(mix(dustyGlassOp, float(0.91), frost), max(dustyGlassOp, clamp(baseOpacity.add(ct.a.mul(0.88)), 0.0, 0.95)), crackUniform);
    nodeMat.roughnessNode = mix(dustyGlassRough, float(0.78), frost);
    // Strong 3D liquid dome normal perturbation bends real-time PBR cubemap reflections across every bead!
    nodeMat.normalNode = transformNormalToView(
      normalLocal.add(vec3(wf.gradX.mul(0.82), wf.gradY.mul(0.82), float(0.0))).normalize(),
    );
  } else {
    const hash22 = p => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453));
    const gUv = vec2(vUv.x.mul(24.0), vUv.y.mul(10.5));
    const id = floor(gUv);
    const loc = fract(gUv).sub(0.5);
    const rnd = hash22(id);
    const rainMask = smoothstep(0.05, 0.18, length(loc)).oneMinus().mul(smoothstep(0.30, 0.72, rnd.x)).mul(uRainGlass);
    nodeMat.colorNode = mix(mix(baseColor, vec3(0.88, 0.94, 0.99), rainMask.mul(0.65)), crackCol, blendA);
    nodeMat.opacityNode = mix(clamp(baseOpacity.add(rainMask.mul(0.30)), 0.0, 0.85), clamp(baseOpacity.add(ct.a.mul(0.88)), 0.0, 0.95), crackUniform);
    nodeMat.roughnessNode = mix(float(0.08), float(0.02), rainMask);
  }

  return { nodeMat, uLoci, uRainTime, uRainGlass, uCarSpeed };
}

/**
 * Attach true Lagrangian WebGPU Compute raindrops to all 7 side & rear windows
 * (`Door_FL/FR/RL/RR_Glass`, `Quarter_L/R`, `Hatch_Glass`):
 * - Samples the 1,536-droplet multi-zone `1024x768` HalfFloat metaball dome RenderTarget + 256x192
 *   wet rivulet trail & 3x3 coalescence grid via `windowRain.sampleSideWindowFluidTsl`!
 * - Renders true convex-lens cubemap refraction + sharp inverted sky caustic + glistening wet trails!
 */
export function attachTslSideWindowRain(T, TSL, nodeMat, { windowRain, envCubeTex = null }) {
  const {
    float, vec3,
    uniform, positionLocal, normalLocal, transformNormalToView,
    smoothstep,
  } = TSL;

  const wf = windowRain.sampleSideWindowFluidTsl(TSL.attribute('rainUV', 'vec2'));
  const trailMask = wf.trailWet ? smoothstep(0.06, 0.38, wf.trailWet).mul(0.30) : float(0.0);
  const baseColor = uniform(nodeMat.color ? nodeMat.color.clone() : new T.Color(0x98b4c4));
  const baseOpacity = uniform(nodeMat.opacity ?? 0.34);

  const opt = buildRefractiveDropOptics(T, TSL, wf, {
    envCubeTex,
    baseColor,
    baseOpacity,
    trailMask,
  });

  const frost = (windowRain.sideFrost ?? float(0)).mul(0.32);
  nodeMat.colorNode = TSL.mix(opt.wetCol, vec3(0.72, 0.81, 0.87), frost);
  nodeMat.opacityNode = TSL.mix(opt.rainOp, float(0.86), frost);
  nodeMat.roughnessNode = TSL.mix(opt.wetRough, float(0.78), frost);
  nodeMat.normalNode = transformNormalToView(
    normalLocal.add(vec3(wf.gradX.mul(0.78), wf.gradY.mul(0.78), float(0.0))).normalize(),
  );
  return nodeMat;
}
