// Detailed Welded Steel Front Bullbar & Heavy-Duty Steel Rear Crash Bar (Three.js r187 WebGPU).
//
// Coordinates: Three.js car-root space (+X forward, +Y up, +Z right / -Z left).
// Built purely from dense subdivided tubes, gusseted plates, brackets, skid ribs, recovery shackles,
// push-pads, and rally spotlights so GPU soft-body vertex deformation (`attachTslDeform`) bends,
// twists, and scuffs the steel bars smoothly with zero rigid-box clipping!

export const OFFROAD_LIFT_M = 0.088; // Exact 1:1 match with Rust `sim/src/vehicle_systems.rs::OFFROAD_LIFT_M`

class ArmorBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.uv = [];
    this.col = [];
  }

  pushQuad(p0, p1, p2, p3, n, c = [1, 1, 1]) {
    this.pos.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
    for (let i = 0; i < 6; i++) {
      this.nrm.push(n[0], n[1], n[2]);
      this.col.push(c[0], c[1], c[2]);
    }
    this.uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  }

  /** Subdivided box so GPU chassis deformation bends long steel beams smoothly instead of staying straight. */
  addBox(cx, cy, cz, sx, sy, sz, { segX = 1, segY = 1, segZ = 1, color = [1, 1, 1], rotY = 0, rotZ = 0 } = {}) {
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const cyR = Math.cos(rotY), syR = Math.sin(rotY);
    const czR = Math.cos(rotZ), szR = Math.sin(rotZ);
    const xf = (lx, ly, lz) => {
      const rx = lx * czR - ly * szR;
      const ry = lx * szR + ly * czR;
      const rz = lz;
      return [
        cx + rx * cyR + rz * syR,
        cy + ry,
        cz - rx * syR + rz * cyR,
      ];
    };
    const xfN = (nx, ny, nz) => {
      const rx = nx * czR - ny * szR;
      const ry = nx * szR + ny * czR;
      const rz = nz;
      return [rx * cyR + rz * syR, ry, -rx * syR + rz * cyR];
    };

    const emitFace = (uSteps, vSteps, ptAt, n) => {
      const wn = xfN(...n);
      for (let iu = 0; iu < uSteps; iu++) {
        const u0 = iu / uSteps, u1 = (iu + 1) / uSteps;
        for (let iv = 0; iv < vSteps; iv++) {
          const v0 = iv / vSteps, v1 = (iv + 1) / vSteps;
          this.pushQuad(
            xf(...ptAt(u0, v0)),
            xf(...ptAt(u1, v0)),
            xf(...ptAt(u1, v1)),
            xf(...ptAt(u0, v1)),
            wn,
            color,
          );
        }
      }
    };

    const lerp = (a, b, t) => a + (b - a) * t;
    emitFace(segZ, segY, (u, v) => [hx, lerp(-hy, hy, v), lerp(-hz, hz, u)], [1, 0, 0]);
    emitFace(segZ, segY, (u, v) => [-hx, lerp(-hy, hy, v), lerp(hz, -hz, u)], [-1, 0, 0]);
    emitFace(segX, segZ, (u, v) => [lerp(-hx, hx, u), hy, lerp(hz, -hz, v)], [0, 1, 0]);
    emitFace(segX, segZ, (u, v) => [lerp(-hx, hx, u), -hy, lerp(-hz, hz, v)], [0, -1, 0]);
    emitFace(segX, segY, (u, v) => [lerp(-hx, hx, u), lerp(-hy, hy, v), hz], [0, 0, 1]);
    emitFace(segX, segY, (u, v) => [lerp(hx, -hx, u), lerp(-hy, hy, v), -hz], [0, 0, -1]);
  }

  /** Subdivided welded steel tube connecting a polyline of 3D points (smooth bend elbows & deformable spans). */
  addTubePath(points, radius, { radialSegs = 10, color = [1, 1, 1], closed = false, capEnds = true } = {}) {
    if (points.length < 2) return;
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = a => {
      const l = Math.hypot(a[0], a[1], a[2]) || 1;
      return [a[0] / l, a[1] / l, a[2] / l];
    };

    // Subdivide long straight segments (~0.12 m step) so GPU deformation bends tubes organically!
    const dense = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const steps = Math.max(1, Math.ceil(len / 0.12));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      }
    }

    const nPts = dense.length;
    const rings = [];
    let prevU = null;
    for (let i = 0; i < nPts; i++) {
      const pPrev = dense[i > 0 ? i - 1 : (closed ? nPts - 2 : 0)];
      const pNext = dense[i < nPts - 1 ? i + 1 : (closed ? 1 : nPts - 1)];
      const tang = norm(sub(pNext, pPrev));
      let u;
      if (!prevU) {
        const ref = Math.abs(tang[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
        u = norm(cross(tang, ref));
      } else {
        // Parallel-transport frame along the tube to avoid twist kinks at elbows
        const proj = sub(prevU, scale(tang, dot(prevU, tang)));
        u = Math.hypot(...proj) > 1e-4 ? norm(proj) : norm(cross(tang, [0, 1, 0]));
      }
      const v = norm(cross(tang, u));
      prevU = u;
      const ring = [];
      for (let k = 0; k < radialSegs; k++) {
        const ang = (k / radialSegs) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const dir = add(scale(u, ca), scale(v, sa));
        ring.push({ p: add(dense[i], scale(dir, radius)), n: dir });
      }
      rings.push(ring);
    }

    for (let i = 0; i < nPts - 1; i++) {
      const r0 = rings[i], r1 = rings[i + 1];
      for (let k = 0; k < radialSegs; k++) {
        const kn = (k + 1) % radialSegs;
        const nAvg = norm(add(add(r0[k].n, r0[kn].n), add(r1[k].n, r1[kn].n)));
        this.pushQuad(r0[k].p, r1[k].p, r1[kn].p, r0[kn].p, nAvg, color);
      }
    }

    if (capEnds && !closed) {
      const capAt = (center, ring, flip) => {
        const tDir = norm(sub(dense[flip ? 1 : nPts - 2], center));
        const cn = scale(tDir, -1);
        for (let k = 0; k < radialSegs; k++) {
          const kn = (k + 1) % radialSegs;
          const a = ring[k].p, b = ring[kn].p;
          if (flip) {
            this.pos.push(...center, ...b, ...a);
          } else {
            this.pos.push(...center, ...a, ...b);
          }
          for (let j = 0; j < 3; j++) {
            this.nrm.push(cn[0], cn[1], cn[2]);
            this.col.push(color[0], color[1], color[2]);
          }
          this.uv.push(0.5, 0.5, 1, 0.5, 0.5, 1);
        }
      };
      capAt(dense[0], rings[0], true);
      capAt(dense[nPts - 1], rings[nPts - 1], false);
    }
  }

  toGeometry(T) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new T.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new T.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

let _sharedArmorGeoms = null;

function buildAllArmorGeometries(T) {
  // Linear RGB values (Three.js BufferAttribute `color` is linear, NOT sRGB!)
  const STEEL_DARK = [0.022, 0.025, 0.030];     // Satin charcoal powder-coated structural steel
  const STEEL_GUNMETAL = [0.065, 0.072, 0.084]; // Welded gunmetal tubing & gussets
  const STEEL_SKID = [0.18, 0.20, 0.22];        // Heavy brushed steel skid plate
  const PAD_RUBBER = [0.009, 0.009, 0.010];     // Matte vulcanized rubber ramming striker pads
  const SHACKLE_RED = [0.62, 0.022, 0.014];     // Forged crimson recovery D-ring shackles
  const LAMP_CHROME = [0.68, 0.70, 0.74];       // Brushed chrome spotlight pedestals & bezels
  const LAMP_WARM = [0.92, 0.82, 0.54];         // Warm halogen rally spotlight lenses

  // =========================================================================
  // 1. DETAILED WELDED STEEL FRONT BULLBAR (Heavy Off-Road / Derby Push Bar)
  // =========================================================================
  const frontSteel = new ArmorBuilder();

  // 1a. Heavy chassis frame-horn brackets & gusseted mounting plates tying into front rails
  for (const sgn of [-1, 1]) {
    frontSteel.addBox(1.80, 0.40, sgn * 0.37, 0.30, 0.11, 0.08, { segX: 3, color: STEEL_DARK });
    frontSteel.addBox(1.92, 0.41, sgn * 0.37, 0.05, 0.17, 0.13, { color: STEEL_GUNMETAL });
    // Diagonal side gussets reinforcing the bullbar frame horns
    frontSteel.addBox(1.83, 0.34, sgn * 0.41, 0.22, 0.06, 0.025, { rotZ: 0.28, color: STEEL_DARK });
  }

  // 1b. Main heavy trapezoidal C-channel front bash bumper beam (tucked snug against Asti nose!)
  frontSteel.addBox(1.995, 0.425, 0.0, 0.13, 0.165, 1.04, { segX: 2, segY: 2, segZ: 10, color: STEEL_DARK });
  // Raised chamfered center winch-plate & bash flange
  frontSteel.addBox(2.065, 0.425, 0.0, 0.032, 0.11, 0.62, { segZ: 6, color: STEEL_GUNMETAL });
  // Angled high-clearance rock-crawler side wings sweeping around front fender corners
  for (const sgn of [-1, 1]) {
    frontSteel.addBox(1.93, 0.43, sgn * 0.66, 0.11, 0.14, 0.34, { segZ: 4, rotY: sgn * 0.42, color: STEEL_DARK });
    // Corner vertical steel end-cap gussets
    frontSteel.addBox(1.85, 0.43, sgn * 0.80, 0.10, 0.13, 0.03, { color: STEEL_GUNMETAL });
  }

  // 1c. Heavy-gauge angled steel front lower skid plate + 4 welded bash ribs shielding radiator & sump
  frontSteel.addBox(1.73, 0.255, 0.0, 0.54, 0.026, 0.82, { segX: 5, segZ: 6, rotZ: 0.35, color: STEEL_SKID });
  for (const zr of [-0.30, -0.10, 0.10, 0.30]) {
    frontSteel.addBox(1.74, 0.245, zr, 0.48, 0.038, 0.028, { segX: 4, rotZ: 0.35, color: STEEL_GUNMETAL });
  }

  // 1d. Main heavy 60 mm welded tubular A-frame center push hoop (hugs Asti grille tightly!)
  frontSteel.addTubePath([
    [2.01, 0.46, -0.39],
    [2.04, 0.64, -0.37],
    [2.01, 0.83, -0.32],
    [1.99, 0.87, -0.22],
    [1.99, 0.87,  0.22],
    [2.01, 0.83,  0.32],
    [2.04, 0.64,  0.37],
    [2.01, 0.46,  0.39],
  ], 0.030, { radialSegs: 10, color: STEEL_GUNMETAL });

  // Horizontal mid-grille cross-bar + lower spotlight mounting bar inside center hoop
  frontSteel.addTubePath([
    [2.02, 0.68, -0.36],
    [2.02, 0.68,  0.36],
  ], 0.020, { radialSegs: 8, color: STEEL_DARK });
  frontSteel.addTubePath([
    [2.00, 0.52, -0.37],
    [2.00, 0.52,  0.37],
  ], 0.018, { radialSegs: 8, color: STEEL_DARK });

  // 1e. Twin heavy-duty vertical ramming push-uprights (angled steel bash uprights!)
  for (const sgn of [-1, 1]) {
    frontSteel.addBox(2.065, 0.60, sgn * 0.37, 0.09, 0.42, 0.055, { segY: 4, rotZ: 0.08, color: STEEL_DARK });
    // Welded mounting clevis tabs for red recovery shackles
    frontSteel.addBox(2.08, 0.41, sgn * 0.25, 0.06, 0.075, 0.032, { color: STEEL_GUNMETAL });
  }

  // 1f. Wrap-around tubular steel headlight brush guards protecting the quad Asti lamps!
  for (const sgn of [-1, 1]) {
    // Upper headlight cage tube
    frontSteel.addTubePath([
      [2.01, 0.81, sgn * 0.34],
      [1.99, 0.80, sgn * 0.62],
      [1.94, 0.78, sgn * 0.78],
      [1.85, 0.74, sgn * 0.83],
      [1.76, 0.66, sgn * 0.83],
    ], 0.020, { radialSegs: 8, color: STEEL_GUNMETAL });
    // Lower headlight cage tube
    frontSteel.addTubePath([
      [2.03, 0.54, sgn * 0.38],
      [2.01, 0.54, sgn * 0.64],
      [1.95, 0.53, sgn * 0.79],
      [1.85, 0.50, sgn * 0.83],
      [1.76, 0.47, sgn * 0.82],
    ], 0.018, { radialSegs: 8, color: STEEL_DARK });
    // Outer vertical corner brush stanchion + mid-lamp guard strut
    frontSteel.addTubePath([
      [1.94, 0.48, sgn * 0.78],
      [1.94, 0.78, sgn * 0.78],
    ], 0.017, { radialSegs: 8, color: STEEL_DARK });
    frontSteel.addTubePath([
      [2.00, 0.54, sgn * 0.58],
      [1.99, 0.80, sgn * 0.58],
    ], 0.014, { radialSegs: 6, color: STEEL_DARK });
  }

  // 1g. Accents: rubber push-pads, forged red steel recovery D-ring shackles & twin rally spotlights
  const frontAccents = new ArmorBuilder();
  for (const sgn of [-1, 1]) {
    // Matte rubber ramming striker pad on front face of each push-upright
    frontAccents.addBox(2.112, 0.61, sgn * 0.37, 0.024, 0.34, 0.048, { segY: 3, rotZ: 0.08, color: PAD_RUBBER });
    // Forged red steel D-ring recovery shackle hanging off clevis tab
    frontAccents.addTubePath([
      [2.10, 0.41, sgn * 0.25 - 0.028],
      [2.11, 0.35, sgn * 0.25 - 0.032],
      [2.11, 0.32, sgn * 0.25],
      [2.11, 0.35, sgn * 0.25 + 0.032],
      [2.10, 0.41, sgn * 0.25 + 0.028],
    ], 0.012, { radialSegs: 6, color: SHACKLE_RED });
    // Twin round rally auxiliary spotlights mounted inside center hoop
    const lz = sgn * 0.16;
    frontAccents.addTubePath([
      [1.94, 0.60, lz],
      [2.005, 0.60, lz],
    ], 0.082, { radialSegs: 12, color: STEEL_DARK });
    frontAccents.addTubePath([
      [2.004, 0.60, lz],
      [2.018, 0.60, lz],
    ], 0.072, { radialSegs: 12, color: LAMP_WARM });
    // Spotlight mounting pedestal foot
    frontAccents.addBox(1.98, 0.53, lz, 0.04, 0.05, 0.03, { color: LAMP_CHROME });
  }

  // =========================================================================
  // 2. HEAVY-DUTY WELDED STEEL REAR CRASH BAR (Progressively Deforms Over Time!)
  // =========================================================================
  const rearSteel = new ArmorBuilder();

  // 2a. Twin heavy bolted chassis rail brackets tying rear crash bar to rear frame rails
  for (const sgn of [-1, 1]) {
    rearSteel.addBox(-1.87, 0.41, sgn * 0.42, 0.28, 0.11, 0.085, { segX: 3, color: STEEL_DARK });
    rearSteel.addBox(-1.98, 0.41, sgn * 0.42, 0.04, 0.16, 0.13, { color: STEEL_GUNMETAL });
  }

  // 2b. Heavy main rear tubular steel bash bar (upper + lower parallel 52 mm steel tubes wrapping rear corners!)
  rearSteel.addTubePath([
    [-1.80, 0.49, -0.82],
    [-1.93, 0.49, -0.81],
    [-2.02, 0.49, -0.68],
    [-2.045, 0.49, 0.0],
    [-2.02, 0.49,  0.68],
    [-1.93, 0.49,  0.81],
    [-1.80, 0.49,  0.82],
  ], 0.027, { radialSegs: 10, color: STEEL_GUNMETAL });

  rearSteel.addTubePath([
    [-1.82, 0.35, -0.81],
    [-1.94, 0.35, -0.79],
    [-2.02, 0.35, -0.66],
    [-2.045, 0.35, 0.0],
    [-2.02, 0.35,  0.66],
    [-1.94, 0.35,  0.79],
    [-1.82, 0.35,  0.81],
  ], 0.025, { radialSegs: 10, color: STEEL_DARK });

  // 2c. Box-section rear center bash plate & vertical steel gusset uprights joining upper & lower tubes
  rearSteel.addBox(-2.015, 0.42, 0.0, 0.075, 0.145, 0.96, { segZ: 10, color: STEEL_DARK });
  for (const sgn of [-1, 1]) {
    rearSteel.addBox(-2.035, 0.42, sgn * 0.42, 0.06, 0.18, 0.055, { color: STEEL_GUNMETAL });
    rearSteel.addTubePath([
      [-1.94, 0.35, sgn * 0.79],
      [-1.93, 0.49, sgn * 0.81],
    ], 0.019, { radialSegs: 8, color: STEEL_GUNMETAL });
  }
  // Center heavy steel rear tow-hitch receiver + forged red rear recovery loop
  rearSteel.addBox(-2.04, 0.31, 0.0, 0.12, 0.07, 0.12, { color: STEEL_DARK });
  rearSteel.addTubePath([
    [-2.05, 0.31, -0.04],
    [-2.10, 0.31, -0.04],
    [-2.11, 0.31,  0.0],
    [-2.10, 0.31,  0.04],
    [-2.05, 0.31,  0.04],
  ], 0.013, { radialSegs: 6, color: SHACKLE_RED });

  // 1g. Option 2C Heavy Demolition Rebar Cross-Chains & Welded Ramming Grille Teeth!
  frontSteel.addTubePath([
    [2.05, 0.76, -0.34],
    [2.07, 0.64, -0.14],
    [2.07, 0.62,  0.14],
    [2.05, 0.76,  0.34],
  ], 0.015, { radialSegs: 6, color: STEEL_SKID });
  frontSteel.addTubePath([
    [2.05, 0.56, -0.34],
    [2.07, 0.68, -0.14],
    [2.07, 0.68,  0.14],
    [2.05, 0.56,  0.34],
  ], 0.015, { radialSegs: 6, color: STEEL_SKID });
  // Heavy welded rebar side-rocker sliders + external door armor rub-rails on BOTH flanks!
  for (const sgn of [-1, 1]) {
    // Lower rock-slider steel nerf rail protecting both sills
    frontSteel.addTubePath([
      [ 1.08, 0.26, sgn * 0.87],
      [ 0.96, 0.26, sgn * 0.91],
      [-0.96, 0.26, sgn * 0.91],
      [-1.12, 0.27, sgn * 0.87],
    ], 0.026, { radialSegs: 8, color: STEEL_GUNMETAL });
    // Mid-door heavy welded horizontal crash-bar rail
    frontSteel.addTubePath([
      [ 0.86, 0.62, sgn * 0.86],
      [ 0.72, 0.62, sgn * 0.905],
      [-0.86, 0.62, sgn * 0.905],
      [-1.00, 0.62, sgn * 0.86],
    ], 0.020, { radialSegs: 8, color: STEEL_DARK });
    // Welded vertical rebar gusset struts tying sill slider to door crash rail
    for (const gx of [-0.62, 0.02, 0.62]) {
      frontSteel.addTubePath([
        [gx, 0.26, sgn * 0.905],
        [gx, 0.62, sgn * 0.905],
      ], 0.014, { radialSegs: 6, color: STEEL_SKID });
    }
  }

  return {
    frontSteelGeom: frontSteel.toGeometry(T),
    frontAccentsGeom: frontAccents.toGeometry(T),
    rearSteelGeom: rearSteel.toGeometry(T),
  };
}

// Procedural 512x256 Weathered Heavy-Demolition Door Armor & Livery Plate Texture (Option 2C + Bold Liveries!)
function makeDoorLiveryTexture(T, {
  number = '88',
  baseHex = '#53583c',
  accentHex = '#eab322',
  stripeStyle = 'hazard', // 'hazard' | 'double' | 'scallop'
  sponsor = "RUSTY'S GARAGE",
  seed = 1,
} = {}) {
  if (typeof document === 'undefined') return null;
  const W = 512, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;

  // 1. Bolted rusted steel / faded paint base coat
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, W, H);

  // Subtle welded steel panel seam & weathered patina wash
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.08)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.04)');
  grad.addColorStop(1.0, 'rgba(72,38,18,0.68)'); // heavy Placerville red-clay mud cake along bottom edge!
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 2. Bold Livery Graphics (Hazard chevrons / Twin Racing Stripes / Scallop Accent)
  ctx.save();
  if (stripeStyle === 'hazard') {
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 148, W, 64);
    ctx.fillStyle = '#151719';
    for (let x = -64; x < W + 64; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 212); ctx.lineTo(x + 24, 212);
      ctx.lineTo(x + 48, 148); ctx.lineTo(x + 24, 148);
      ctx.closePath(); ctx.fill();
    }
  } else if (stripeStyle === 'scallop') {
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 142, W, 76);
    ctx.fillStyle = '#f2efe6';
    ctx.fillRect(0, 134, W, 12);
    for (let x = 22; x < W; x += 44) {
      ctx.beginPath(); ctx.arc(x, 144, 14, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 136, W, 24);
    ctx.fillRect(0, 170, W, 14);
    ctx.fillStyle = '#f2efe6';
    ctx.fillRect(0, 160, W, 8);
  }
  ctx.restore();

  // 3. Stenciled Door Number Box + Bold Hand-Painted Demolition Numerals
  ctx.fillStyle = 'rgba(244,240,230,0.92)';
  ctx.fillRect(154, 18, 204, 148);
  ctx.strokeStyle = '#181a1c';
  ctx.lineWidth = 8;
  ctx.strokeRect(158, 22, 196, 140);
  ctx.fillStyle = '#141618';
  ctx.font = 'italic 900 118px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), 254, 96);

  // 4. Weathered Local Sponsor Stencil Graphic
  ctx.fillStyle = 'rgba(244,240,228,0.88)';
  ctx.font = '900 22px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(sponsor, 22, 46);
  ctx.fillStyle = accentHex;
  ctx.fillRect(22, 58, 114, 5);

  // 5. Heavy Bolted Steel Plate Rivets + Scratches & Mud Splatter (deterministic per car seed!)
  let s = (seed * 9301 + 49297) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  ctx.strokeStyle = 'rgba(26,28,30,0.85)';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, W - 10, H - 10);
  for (let rx = 24; rx <= W - 24; rx += 58) {
    for (const ry of [16, H - 16]) {
      ctx.fillStyle = '#8b8f94';
      ctx.beginPath(); ctx.arc(rx, ry, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#181a1c'; ctx.lineWidth = 1.5; ctx.stroke();
    }
  }
  // Scuffs & mud crust splashes along lower rockers
  for (let i = 0; i < 95; i++) {
    const mx = rnd() * W;
    const my = H * (0.58 + rnd() * 0.42);
    const mr = 4 + rnd() * 18;
    ctx.fillStyle = rnd() > 0.45 ? 'rgba(92,48,22,0.52)' : 'rgba(136,78,36,0.40)';
    ctx.beginPath();
    ctx.ellipse(mx, my, mr * 1.4, mr * 0.72, (rnd() - 0.5) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  // Bare steel battle scrape streaks
  ctx.strokeStyle = 'rgba(195,200,206,0.55)';
  for (let i = 0; i < 16; i++) {
    const sx = rnd() * W, sy = 24 + rnd() * (H - 48);
    ctx.lineWidth = 1.2 + rnd() * 2.5;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 35 + rnd() * 75, sy + (rnd() - 0.5) * 14); ctx.stroke();
  }

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function makeRoofFinTexture(T, number = '88', accentHex = '#eab322') {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 192;
  const ctx = c.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;
  ctx.fillStyle = '#ebe6d8';
  ctx.fillRect(0, 0, 256, 192);
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 18;
  ctx.strokeRect(9, 9, 238, 174);
  ctx.fillStyle = '#15171a';
  ctx.font = 'italic 900 116px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(number), 126, 102);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Attaches Option 2C Heavy Welded-Armor & Weathered Livery Demolition Kit (unique per car!):
 * - Bolted steel side-door livery & race-number plates on BOTH flanks
 * - Short-track vertical roof shark-fin number plate (visible from chase cam & pack!)
 * - Modular silhouette variety: twin hood-stack exhausts, external roof roll-frame, amber roof lightbar, or mesh driver window net!
 */
// Clean weathered hand-painted racing number stencil texture (transparent background — airbrushed directly onto paint!)
function makePaintedNumberStencilTexture(T, {
  number = '88',
  style = 'stencil', // 'stencil' (target_01/02 crisp weathered white numerals) | 'roundel' (target_05 classic white meatball)
  seed = 1,
} = {}) {
  if (typeof document === 'undefined') return null;
  const W = 512, H = 384;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;

  ctx.clearRect(0, 0, W, H);
  let s = (seed * 9301 + 49297) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

  if (style === 'roundel') {
    // Classic vintage Group-B painted off-white circular racing roundel (`target_05`)
    ctx.fillStyle = 'rgba(238,233,220,0.92)';
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, 168, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(24,22,20,0.82)';
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.fillStyle = '#141517';
    ctx.font = 'italic 900 186px system-ui, -apple-system, Impact, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), W * 0.49, H * 0.52);
  } else {
    // Bold weathered hand-painted off-white racing numerals directly on crimson paint (`target_01` & `target_02`!)
    ctx.fillStyle = 'rgba(244,240,230,0.94)';
    ctx.font = 'italic 900 292px "DejaVu Sans", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), W * 0.49, H * 0.52);
    // Subtle dark hairline paint drop edge for crisp contrast over lighter liveries (ochre/silver)
    ctx.strokeStyle = 'rgba(18,16,15,0.42)';
    ctx.lineWidth = 6;
    ctx.strokeText(String(number), W * 0.49, H * 0.52);
  }

  // Authentic chipped paint speckles & mud-scratch distress using `destination-out` so car clearcoat peeks cleanly through!
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 65; i++) {
    const sx = 64 + rnd() * (W - 128);
    const sy = 44 + rnd() * (H - 88);
    const rx = 2 + rnd() * 14;
    const ry = 1.5 + rnd() * 5;
    ctx.fillStyle = `rgba(0,0,0,${(0.28 + rnd() * 0.45).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(sx, sy, rx, ry, (rnd() - 0.5) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Weathered stamped-steel California Fairgrounds Rear Race Plate decal (fills the blank rear hatch recess!)
function makeRearRacePlateTexture(T, {
  number = '88',
  accentHex = '#c83424',
  seed = 1,
} = {}) {
  if (typeof document === 'undefined') return null;
  const W = 512, H = 224;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;

  let s = (seed * 7919 + 31337) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };

  // Weathered off-white enamel stamped steel plate
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0.0, '#eae3d2');
  bg.addColorStop(0.65, '#ddd4be');
  bg.addColorStop(1.0, '#c2b499');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Embossed outer dark trim + accent stripe
  ctx.strokeStyle = '#1b1d20';
  ctx.lineWidth = 12;
  ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.fillStyle = accentHex;
  ctx.fillRect(16, 16, W - 32, 36);

  // Header text inside accent banner
  ctx.fillStyle = '#f5f0e3';
  ctx.font = '900 22px "Arial Narrow", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('PLACERVILLE · DIRT DERBY', W * 0.5, 35);

  // Bold stamped racing numerals
  const numStr = `#${String(number)}`;
  ctx.font = 'italic 900 132px system-ui, -apple-system, Impact, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillText(numStr, W * 0.495 + 4, H * 0.64 + 4);
  ctx.fillStyle = '#141517';
  ctx.fillText(numStr, W * 0.495, H * 0.64);

  // 4 rusted steel mounting bolts
  for (const bx of [36, W - 36]) {
    for (const by of [34, H - 30]) {
      ctx.fillStyle = '#6f7378';
      ctx.beginPath(); ctx.arc(bx, by, 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#181a1c'; ctx.lineWidth = 2.5; ctx.stroke();
    }
  }

  // Subtle Placerville red-clay spatter & wear along lower plate edge
  for (let i = 0; i < 42; i++) {
    const mx = rnd() * W;
    const my = H * (0.55 + rnd() * 0.45);
    const mr = 3 + rnd() * 14;
    ctx.fillStyle = rnd() > 0.45 ? 'rgba(92,48,22,0.46)' : 'rgba(128,72,34,0.34)';
    ctx.beginPath();
    ctx.ellipse(mx, my, mr * 1.3, mr * 0.72, (rnd() - 0.5) * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function attachDerbyBruiserKit(T, carRoot, {
  number = '88',
  baseHex = '#53583c',
  accentHex = '#eab322',
  stripeStyle = 'hazard',
  sponsor = "RUSTY'S GARAGE",
  variant = 0,
  seed = 1,
} = {}) {
  if (!T?.Group || !T?.Mesh || !carRoot?.add) return null;
  const existing = carRoot.getObjectByName('DERBY_BRUISER_KIT');
  if (existing) carRoot.remove(existing);
  const existingPlate = carRoot.getObjectByName?.('Bruiser_Rear_Race_Plate');
  if (existingPlate?.parent) existingPlate.parent.remove(existingPlate);

  const kit = new T.Group();
  kit.name = 'DERBY_BRUISER_KIT';
  kit.userData.__dynamicCarNode = true;
  kit.userData.__rivalDynamic = true;

  const mats = [];
  const texs = [];
  const geoms = [];
  let rearPlateMesh = null;
  const stencils = [];
  // A livery can change after the damage rig has bound its closure meshes.
  carRoot.userData.stencilVersion = (carRoot.userData.stencilVersion || 0) + 1;
  function mountMark(mesh, owner) {
    mesh.updateMatrix();
    mesh.geometry.applyMatrix4(mesh.matrix);
    mesh.position.setScalar(0);
    mesh.quaternion.identity();
    mesh.updateMatrix();
    mesh.userData.panelMark = true;
    owner.add(mesh);
  }
  function stencil(mesh, panel) {
    const owner = carRoot.userData.modularArmor && carRoot.getObjectByName(panel);
    if (!owner) return kit.add(mesh);
    // Each panel uses its own rest pivot, including when changing liveries
    // while the hinge is open. Avoid parenting these decals to the chassis.
    owner.getObjectByName(mesh.name)?.removeFromParent();
    owner.userData.stencilPivot ??= owner.position.toArray();
    mesh.position.sub(new T.Vector3().fromArray(owner.userData.stencilPivot));
    mountMark(mesh, owner);
    stencils.push(mesh);
  }

  const hasBlenderArmor = !!carRoot.userData?.__hasBlenderArmor;

  // 1. Crisp Painted Weathered White Racing Stencils (`target_01` + `target_02` + `target_05`!)
  //    NO clunky bolted yellow-striped mailbox slabs — clean flush decals painted directly onto doors, rear quarters & hood!
  const stencilTex = makePaintedNumberStencilTexture(T, {
    number,
    style: 'stencil',
    seed,
  });
  if (stencilTex) {
    texs.push(stencilTex);
    const decalMat = new T.MeshStandardMaterial({
      map: stencilTex,
      transparent: true,
      alphaTest: 0.06,
      roughness: 0.46,
      metalness: 0.08,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    mats.push(decalMat);

    // A) Side Door bold painted numerals (`target_01` & `target_02`: sits cleanly on upper glossy crimson front door!)
    for (const sgn of [-1, 1]) {
      const doorGeo = new T.PlaneGeometry(0.7, 0.342, 10, 5);
      geoms.push(doorGeo);
      const m = new T.Mesh(doorGeo, decalMat);
      m.name = sgn < 0 ? 'Bruiser_Door_Stencil_L' : 'Bruiser_Door_Stencil_R';
      // Three.js car space: +X forward, +Y up, -Z left (+Y Blender), +Z right (-Y Blender)
      // Door_FL_Outer sits at y_three=0.50..0.85, |z_three|=0.778 -> place flush at 0.787!
      m.position.set(0.18, 0.615, sgn * 0.796);
      m.rotation.y = sgn > 0 ? 0 : Math.PI;
      m.castShadow = false;
      m.receiveShadow = true;
      stencil(m, sgn < 0 ? 'Door_FL' : 'Door_FR');
    }

    // B) Rear Quarter smaller painted numerals (`target_01` chase-cam hero detail right behind the rear arch!)
    const qtrGeo = new T.PlaneGeometry(0.26, 0.156, 4, 3);
    geoms.push(qtrGeo);
    for (const sgn of [-1, 1]) {
      const m = new T.Mesh(qtrGeo, decalMat);
      m.name = sgn < 0 ? 'Bruiser_Quarter_Stencil_L' : 'Bruiser_Quarter_Stencil_R';
      m.position.set(-1.657, 0.761, sgn * 0.78);
      m.rotation.y = sgn > 0 ? 0.04 : (Math.PI - 0.04);
      m.castShadow = false;
      m.receiveShadow = true;
      kit.add(m);
    }

    // C) Hood / Bonnet painted numerals (`target_02` front 3/4 hero detail!)
    const hoodGeo = new T.PlaneGeometry(0.56, 0.39, 8, 6);
    geoms.push(hoodGeo);
    const hm = new T.Mesh(hoodGeo, decalMat);
    hm.name = 'Bruiser_Hood_Stencil';
    // The scoop ends at x=1.435. Seat the stencil 2 mm above Bonnet_Outer.
    const pitch = 8 * Math.PI / 180;
    const hoodX = 1.65;
    hm.position.set(hoodX, .764 + .0275 / Math.cos(pitch) - (hoodX - 1.343) * Math.tan(pitch) + .002, 0);
    hm.rotation.order = 'YXZ';
    hm.rotation.x = -Math.PI * 0.5;
    hm.rotation.z = -Math.PI * 0.5; // Numerals face forward toward oncoming viewers (`target_02`)
    hm.rotation.y = 0.0;
    // Tilt forward to match bonnet downward slope (+X dips down)
    hm.rotateOnWorldAxis(new T.Vector3(0, 0, 1), -pitch);
    hm.castShadow = false;
    hm.receiveShadow = true;
    stencil(hm, 'Bonnet');
  }

  // D) Weathered California Fairgrounds Rear Race Plate Decal (fills the blank rear hatch plate recess in Chase Cam!)
  const rearPlateTex = makeRearRacePlateTexture(T, {
    number,
    accentHex: accentHex || '#c83424',
    seed,
  });
  if (rearPlateTex) {
    texs.push(rearPlateTex);
    const plateMat = new T.MeshStandardMaterial({
      name: 'Bruiser_Rear_Race_Plate_Mat',
      map: rearPlateTex,
      roughness: 0.48,
      metalness: 0.22,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    mats.push(plateMat);
    const plateGeo = new T.PlaneGeometry(0.38, 0.162, 6, 3);
    geoms.push(plateGeo);
    const pm = new T.Mesh(plateGeo, plateMat);
    pm.name = 'Bruiser_Rear_Race_Plate';
    pm.userData.__dynamicCarNode = true;
    pm.userData.__rivalDynamic = true;
    pm.rotation.order = 'YXZ';
    pm.rotation.y = -Math.PI * 0.5;
    pm.rotation.x = -0.087; // Matches exact 5.0-deg Hatch_Number_Plate tilt!
    pm.castShadow = false;
    pm.receiveShadow = true;
    const hatchNode = carRoot.getObjectByName?.('Hatch');
    if (hatchNode?.add) {
      pm.position.set(-.784, -.726, 0);
      mountMark(pm, hatchNode);
    } else {
      pm.position.set(-1.896, 0.747, 0.005);
      kit.add(pm);
    }
    rearPlateMesh = pm;
  }

  // 2. Clean bare welded exo-cage roofline matching `target_01` & `target_02` (removed boxy taxi-sign roof pod!)
  // Keep the authored rally wheels and their shared trim materials intact.
  carRoot.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const pid = o.userData?.part_id || o.name || '';
    const isRim = /Rim_|Wheel_Rim|Alloy|Hub_Cap/i.test(pid) && !/Tyre|Tire|Brake|Rotor|Caliper/i.test(pid);
    const isLowerTrim = /Bumper_Rear_Cover|Rear_Cover_Skin|Front_Cover_Skin/i.test(pid);
    if (isRim && carRoot.userData.modularArmor) return;
    if (!isRim && !isLowerTrim) return;
    const matsList = Array.isArray(o.material) ? o.material : [o.material];
    for (const mt of matsList) {
      if (!mt) continue;
      if (isRim) {
        if (mt.color) mt.color.setHex(0x2a2927);
        if (mt.userData?.uPaintColor?.value) mt.userData.uPaintColor.value.setHex(0x2a2927);
        if ('roughness' in mt) mt.roughness = Math.max(mt.roughness ?? 0.5, 0.64);
        if ('metalness' in mt) mt.metalness = 0.52;
      } else if (isLowerTrim) {
        // Darken plain beige lower valance trim into weathered dark satin charcoal-iron matching `target_01`!
        if (mt.color && mt.color.r > 0.35 && mt.color.g > 0.28 && mt.color.b > 0.18) {
          mt.color.setHex(0x22201e);
          if (mt.userData?.uPaintColor?.value) mt.userData.uPaintColor.value.setHex(0x22201e);
          if ('roughness' in mt) mt.roughness = 0.72;
        }
      }
    }
  });

  // 3. Modular Silhouette Variety:
  //    - When Blender thick-steel armor GLB is attached, toggle per-car Hood Stacks / Exo-Cage visibility
  //      so every rival has a distinct bruiser silhouette without duplicating procedural cages!
  if (hasBlenderArmor) {
    const stacksGrp = carRoot.getObjectByName('Offroad_Hood_Stacks');
    if (stacksGrp) stacksGrp.visible = (variant % 2 === 0);
    const cageGrp = carRoot.getObjectByName('Offroad_Rollcage_Exo');
    if (cageGrp) cageGrp.visible = (variant === 0 || variant % 2 === 1 || variant === 2);
  }

  // Variant C (3, 6): Heavy Roof-Mounted Amber Derby Lightbar!
  if (variant === 3 || variant === 6) {
    const barGeom = new T.BoxGeometry(0.18, 0.10, 0.76);
    geoms.push(barGeom);
    const barMat = new T.MeshStandardMaterial({
      color: 0x995810,
      emissive: 0x803804,
      emissiveIntensity: 0.22,
      roughness: 0.32,
      metalness: 0.12,
    });
    mats.push(barMat);
    const bar = new T.Mesh(barGeom, barMat);
    bar.position.set(0.18, 1.44, 0.0);
    kit.add(bar);
  }

  if (!hasBlenderArmor && !carRoot.userData.modularArmor) {
    // Procedural fallback exo-cage & hood stacks when GLB armor isn't loaded
    const exo = new ArmorBuilder();
    const RAW_STEEL = [0.10, 0.11, 0.12];
    const RUST_STEEL = [0.22, 0.11, 0.06];
    const CHROME_PIPE = [0.36, 0.37, 0.39];
    const MESH_DARK = [0.02, 0.022, 0.024];

    for (let i = 0; i < 6; i++) {
      const nx = -0.34 + i * 0.13;
      exo.addTubePath([[nx, 0.90, -0.78], [nx, 1.26, -0.66]], 0.006, { radialSegs: 4, color: MESH_DARK });
    }
    for (let j = 0; j < 4; j++) {
      const t = j / 3;
      const ny = 0.94 + t * 0.28;
      const nz = -0.77 + t * 0.10;
      exo.addTubePath([[-0.38, ny, nz], [0.34, ny, nz]], 0.006, { radialSegs: 4, color: MESH_DARK });
    }
    if (variant % 2 === 0) {
      for (const sz of [-0.14, 0.14]) {
        exo.addTubePath([[1.18, 0.80, sz], [1.16, 1.04, sz], [1.12, 1.24, sz * 1.12]], 0.032, { radialSegs: 8, color: CHROME_PIPE });
      }
    }
    if (variant === 0 || variant % 2 === 1) {
      const railCol = variant % 3 === 0 ? RUST_STEEL : RAW_STEEL;
      for (const sgn of [-1, 1]) {
        exo.addTubePath([
          [ 0.80, 0.88, sgn * 0.68],
          [ 0.28, 1.33, sgn * 0.54],
          [-0.90, 1.33, sgn * 0.54],
          [-1.44, 0.90, sgn * 0.68],
        ], 0.021, { radialSegs: 8, color: railCol });
      }
      exo.addTubePath([[0.22, 1.34, -0.54], [0.22, 1.34, 0.54]], 0.019, { radialSegs: 6, color: railCol });
      exo.addTubePath([[-0.86, 1.34, -0.54], [-0.86, 1.34, 0.54]], 0.019, { radialSegs: 6, color: railCol });
    }
    const exoGeom = exo.toGeometry(T);
    geoms.push(exoGeom);
    const exoMat = new T.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.44,
      metalness: 0.68,
    });
    mats.push(exoMat);
    const exoMesh = new T.Mesh(exoGeom, exoMat);
    exoMesh.name = 'Bruiser_Welded_Exo_Mesh';
    exoMesh.castShadow = true;
    exoMesh.receiveShadow = true;
    kit.add(exoMesh);
  }

  carRoot.add(kit);
  return {
    kit,
    dispose() {
      carRoot.remove(kit);
      if (rearPlateMesh?.parent) rearPlateMesh.parent.remove(rearPlateMesh);
      for (const mesh of stencils) mesh.removeFromParent();
      carRoot.userData.stencilVersion++;
      for (const g of geoms) g.dispose?.();
      for (const m of mats) m.dispose?.();
      for (const t of texs) t.dispose?.();
    },
  };
}

/**
 * Attaches the detailed welded steel front bullbar and heavy steel rear crash bar to a vehicle root.
 * Must be called BEFORE `bindDamageView` / `bindDerbyPackView` so both armor assemblies bind cleanly
 * into the live GPU soft-body deformation shader (`attachTslDeform`) and deform & scuff on impact!
 */
/**
 * Attaches the Blender 5.3.0 authored thick-steel demolition armor GLB (`bruiser-armor.glb`)
 * onto `carRoot` with clean semantic `part_id` groups so:
 *  - Front Bullbar (`bumperIdx: 0`) & Rear Crash Bar (`bumperIdx: 1`) dent, scratch, buckle
 *    AND shear completely off with 6-DOF physics on massive hits!
 *  - Side Door Armor + Rocker Sliders + Arch Hoops, Chromoly Roll-Cage & Hood Stacks all deform
 *    and scuff smoothly via `attachTslDeform`!
 * Falls back cleanly to `attachOffroadSteelArmor` if no GLB scene is provided.
 */
let _armorHotspotPack = null;
function getArmorHotspotPack(T) {
  if (_armorHotspotPack !== null) return _armorHotspotPack;
  if (typeof document === 'undefined' || !T?.TextureLoader) {
    _armorHotspotPack = undefined;
    return null;
  }
  const loader = new T.TextureLoader();
  const load = (rel, srgb) => {
    const tex = loader.load(`./${rel}`);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.anisotropy = 4;
    tex.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
    return tex;
  };
  _armorHotspotPack = {
    gunmetalNrm: load('textures/hotspot/gunmetal_forged_normal.webp', false),
    gunmetalOrm: load('textures/hotspot/gunmetal_forged_orm.webp', false),
    boltsNrm: load('textures/hotspot/armor_bolts_normal.webp', false),
    boltsOrm: load('textures/hotspot/armor_bolts_orm.webp', false),
    stainlessNrm: load('textures/hotspot/tanker_stainless_normal.webp', false),
  };
  return _armorHotspotPack;
}

export function attachBlenderBruiserArmor(T, carRoot, armorScene) {
  if (!armorScene?.traverse || !carRoot?.add) {
    return attachOffroadSteelArmor(T, carRoot);
  }
  if (carRoot.userData?.__hasOffroadArmor) return null;

  const groups = {
    front: new T.Group(),
    rear: new T.Group(),
    side: new T.Group(),
    cage: new T.Group(),
    stacks: new T.Group(),
  };
  groups.front.name = 'Offroad_Front_Bullbar';
  groups.front.userData.part_id = 'asti.asset07/Offroad_Front_Bullbar';
  groups.rear.name = 'Offroad_Rear_Crash_Bar';
  groups.rear.userData.part_id = 'asti.asset07/Offroad_Rear_Crash_Bar';
  groups.side.name = 'Offroad_Side_Armor';
  groups.side.userData.part_id = 'asti.asset07/Offroad_Side_Armor';
  groups.cage.name = 'Offroad_Rollcage_Exo';
  groups.cage.userData.part_id = 'asti.asset07/Offroad_Rollcage_Exo';
  groups.stacks.name = 'Offroad_Hood_Stacks';
  groups.stacks.userData.part_id = 'asti.asset07/Offroad_Hood_Stacks';

  for (const g of Object.values(groups)) {
    g.userData.__dynamicCarNode = true;
    g.userData.__rivalDynamic = true;
  }

  const cloned = armorScene.clone(true);
  const meshes = [];
  cloned.traverse(o => { if (o.isMesh) meshes.push(o); });

  const hs = getArmorHotspotPack(T);
  for (const m of meshes) {
    m.userData.__dynamicCarNode = true;
    m.userData.__rivalDynamic = true;
    const n = m.name || '';
    // Only primary heavy silhouette steel bars cast directional shadows (prunes ~45 redundant bolt/shackle/side shadow draws!)
    m.castShadow = n === 'Offroad_Front_Bullbar_Steel' || n === 'Offroad_Rear_Crash_Bar_Steel';
    m.receiveShadow = true;
    if (m.material) {
      // Clone material so each car can independently scuff/deform in TSL without aliasing
      m.material = Array.isArray(m.material) ? m.material.map(mt => mt.clone()) : m.material.clone();
      if (hs && !Array.isArray(m.material) && m.geometry?.attributes?.uv) {
        const mt = m.material;
        if (/Skid/i.test(n)) {
          mt.normalMap = hs.boltsNrm;
          mt.normalScale = new T.Vector2(0.55, 0.55);
          mt.roughnessMap = hs.boltsOrm;
          mt.aoMap = hs.boltsOrm;
          mt.aoMapIntensity = 0.55;
        } else if (/Exhaust|Hood_Stacks$/i.test(n)) {
          mt.normalMap = hs.stainlessNrm;
          mt.normalScale = new T.Vector2(0.32, 0.32);
        } else if (/Steel|Rollcage_Exo|Side_Armor/i.test(n) && !/Rivets|FogLamps|Tape|Shackles|Bezels/i.test(n)) {
          mt.normalMap = hs.gunmetalNrm;
          mt.normalScale = new T.Vector2(0.45, 0.45);
          mt.roughnessMap = hs.gunmetalOrm;
          mt.aoMap = hs.gunmetalOrm;
          mt.aoMapIntensity = 0.50;
        }
      }
    }
    if (n.includes('Front_Bullbar')) groups.front.add(m);
    else if (n.includes('Rear_Crash_Bar')) groups.rear.add(m);
    else if (n.includes('Side_Armor')) groups.side.add(m);
    else if (n.includes('Rollcage_Exo')) groups.cage.add(m);
    else if (n.includes('Hood_Stacks')) groups.stacks.add(m);
    else groups.front.add(m);
  }

  carRoot.add(groups.front, groups.rear, groups.side, groups.cage, groups.stacks);
  carRoot.userData.__hasOffroadArmor = true;
  carRoot.userData.__hasBlenderArmor = true;
  return groups;
}

export function attachOffroadSteelArmor(T, carRoot) {
  if (!T?.BufferGeometry || !T?.Mesh || !T?.MeshStandardMaterial || !carRoot?.add) return null;
  if (carRoot.userData?.__hasOffroadArmor) return null;
  if (!_sharedArmorGeoms) _sharedArmorGeoms = buildAllArmorGeometries(T);

  const steelMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.62,
  });
  steelMat.name = 'Offroad_Bullbar_Steel';

  const accentMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.50,
    metalness: 0.32,
  });
  accentMat.name = 'Offroad_Bullbar_Accents';

  const rearMat = new T.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.62,
  });
  rearMat.name = 'Offroad_Rear_Crash_Bar_Steel';

  const frontGroup = new T.Group();
  frontGroup.name = 'Offroad_Front_Bullbar';
  frontGroup.userData.part_id = 'asti.asset07/Offroad_Front_Bullbar';
  frontGroup.userData.__dynamicCarNode = true;

  const frontSteelMesh = new T.Mesh(_sharedArmorGeoms.frontSteelGeom, steelMat);
  frontSteelMesh.name = 'Offroad_Front_Bullbar_Steel';
  frontSteelMesh.userData.__dynamicCarNode = true;
  frontSteelMesh.userData.__rivalDynamic = true;
  frontSteelMesh.castShadow = true;
  frontSteelMesh.receiveShadow = true;

  const frontAccentMesh = new T.Mesh(_sharedArmorGeoms.frontAccentsGeom, accentMat);
  frontAccentMesh.name = 'Offroad_Front_Bullbar_Accents';
  frontAccentMesh.userData.__dynamicCarNode = true;
  frontAccentMesh.userData.__rivalDynamic = true;
  frontAccentMesh.castShadow = true;
  frontAccentMesh.receiveShadow = true;

  frontGroup.add(frontSteelMesh, frontAccentMesh);

  const rearMesh = new T.Mesh(_sharedArmorGeoms.rearSteelGeom, rearMat);
  rearMesh.name = 'Offroad_Rear_Crash_Bar';
  rearMesh.userData.part_id = 'asti.asset07/Offroad_Rear_Crash_Bar';
  rearMesh.userData.__dynamicCarNode = true;
  rearMesh.userData.__rivalDynamic = true;
  rearMesh.castShadow = true;
  rearMesh.receiveShadow = true;

  carRoot.add(frontGroup, rearMesh);
  carRoot.userData.__hasOffroadArmor = true;
  return { frontGroup, frontSteelMesh, frontAccentMesh, rearMesh };
}
