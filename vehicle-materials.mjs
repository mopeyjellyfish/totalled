// Realistic PBR automotive material skinning for chassis, subframe, suspension,
// brakes, exhaust, cooling pack, and powertrain hardware. Replaces placeholder
// CAD/study diagram colors (blues, teals, plums, ochres, browns) at load time
// with physically coherent metals, cast alloys, e-coated steel, and EPDM rubber
// using shared procedural cast-metal roughness/bump micro-grain (zero runtime cost).

const grainSize = 256;

// Bake both opaque maps together on the course worker. The same routine
// runs locally when the worker is unavailable or the car arrives first.
export function bakeMetalGrain() {
  const size = grainSize;
  const bump = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(bump.length);
  // Deterministic hash-based sand-cast / stamped-steel grain (repeatable, tileable).
  let s = 133791;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let y = 0; y < size; y++) {
    const streak = Math.sin(y * 0.24) * 8 + Math.sin(y * 0.91) * 4;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const fine = (rand() - 0.5) * 46;
      const coarse = Math.sin(x * 0.13 + y * 0.17) * 14 + Math.cos(x * 0.07 - y * 0.11) * 10;
      const bv = Math.max(0, Math.min(255, Math.round(128 + fine + coarse + streak * 0.4)));
      const rv = Math.max(0, Math.min(255, Math.round(188 + fine * 0.65 - coarse * 0.4)));
      bump[i] = bump[i + 1] = bump[i + 2] = bv;
      bump[i + 3] = 255;
      rough[i] = rough[i + 1] = rough[i + 2] = rv;
      rough[i + 3] = 255;
    }
  }
  return {bump, rough};
}

// These small canvases are read back by copyExternalImageToTexture.
// CPU backing avoids waiting on the garage shader compilation queue.
function createMetalGrainTextures(T, pixels) {
  if (typeof document === 'undefined') return { bump: null, rough: null };
  const size = grainSize;
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d', {willReadFrequently: true});
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d', {willReadFrequently: true});
  if (!bCtx || !rCtx) return { bump: null, rough: null };

  const bImg = bCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  pixels ??= bakeMetalGrain();
  bImg.data.set(pixels.bump);
  rImg.data.set(pixels.rough);
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const bump = new T.CanvasTexture(bumpCanvas);
  bump.wrapS = bump.wrapT = T.RepeatWrapping;
  bump.repeat.set(4, 4);

  const rough = new T.CanvasTexture(roughCanvas);
  rough.wrapS = rough.wrapT = T.RepeatWrapping;
  rough.repeat.set(4, 4);

  return { bump, rough };
}

// Lookup table mapping CAD/study placeholder material names -> realistic automotive PBR presets.
const MATERIAL_PRESETS = {
  // Chassis, subframe, strut towers & structural stamped steel
  'Study | E-coated subframe': { color: 0x1e2022, metalness: 0.48, roughness: 0.52, grain: 0.008 },
  'Study | Pressed teal steel': { color: 0x1f2124, metalness: 0.56, roughness: 0.46, grain: 0.008 },
  '07 | Stamped teal steel': { color: 0x1f2124, metalness: 0.56, roughness: 0.48, grain: 0.008 },
  '07 | Beam e-coat': { color: 0x222528, metalness: 0.52, roughness: 0.52, grain: 0.010 },
  '07 | Darker seats': { color: 0x25272a, metalness: 0.60, roughness: 0.48, grain: 0.008 },
  'Study | Dark machined steel': { color: 0x242628, metalness: 0.68, roughness: 0.42, grain: 0.006 },
  'Dark steel hat': { color: 0x242628, metalness: 0.70, roughness: 0.42, grain: 0.006 },
  '07 | Rotor hat': { color: 0x26282a, metalness: 0.68, roughness: 0.42, grain: 0.006 },

  // Upgraded off-road lift-kit coilover springs (rally gold) & monotube dampers (anodized Fox/Bilstein blue!)
  'Study | Anti-roll plum': { color: 0x252729, metalness: 0.46, roughness: 0.40, grain: 0.005 },
  'Study | Damper satin blue': { color: 0x1b62b0, metalness: 0.72, roughness: 0.28, grain: 0.004 },
  '07 | Damper blue': { color: 0x1b62b0, metalness: 0.72, roughness: 0.28, grain: 0.004 },
  'Study | Coil ochre paint': { color: 0xd88814, metalness: 0.34, roughness: 0.30, grain: 0.004 },
  '07 | Amber springs': { color: 0xd88814, metalness: 0.34, roughness: 0.30, grain: 0.004 },

  // Engine, transaxle, differential, uprights & cooling pack
  'Study | Engine blue castings': { color: 0x45484b, metalness: 0.66, roughness: 0.54, grain: 0.014 },
  'Study | Gearbox graphite blue': { color: 0x86898c, metalness: 0.78, roughness: 0.48, grain: 0.014 },
  'Study | Final drive warm cast': { color: 0x6c6f72, metalness: 0.72, roughness: 0.52, grain: 0.014 },
  'Study | Cast aluminium': { color: 0x7a7d80, metalness: 0.76, roughness: 0.46, grain: 0.012 },
  'Study | Machined aluminium': { color: 0xa2a5a8, metalness: 0.84, roughness: 0.34, grain: 0.006 },
  'Study | Radiator dark aluminium': { color: 0x45484c, metalness: 0.76, roughness: 0.44, grain: 0.010 },
  'Study | Heat-stained steel': { color: 0x6a5f56, metalness: 0.64, roughness: 0.54, grain: 0.014 },

  // Zinc-plated steel shafts, fasteners, brakes & cables
  'Study | Satin nickel fasteners': { color: 0x989b9e, metalness: 0.82, roughness: 0.32, grain: 0.004 },
  '07 | Alloy and pins': { color: 0x96999c, metalness: 0.80, roughness: 0.34, grain: 0.004 },
  'Study | Brake vermilion': { color: 0x4d4f52, metalness: 0.68, roughness: 0.50, grain: 0.012 },
  '07 | Caliper vermilion': { color: 0x4d4f52, metalness: 0.68, roughness: 0.50, grain: 0.012 },
  'Cold cast iron': { color: 0x8a8c8e, metalness: 0.84, roughness: 0.30, grain: 0.006 },
  '07 | Machined rotor': { color: 0x8a8c8e, metalness: 0.84, roughness: 0.30, grain: 0.006 },
  '07 | Cable sheath': { color: 0x18191b, metalness: 0.05, roughness: 0.72, grain: 0 },

  // Neutral rubber, EPDM hoses, CV boots & tyres
  'Study | Rubber and EPDM': { color: 0x161719, metalness: 0.04, roughness: 0.72, grain: 0 },
  '07 | Elastomer': { color: 0x161719, metalness: 0.04, roughness: 0.74, grain: 0 },

  // Wave F5 (Iter 4): Jewel-like divided dark-ruby/amber/crystal automotive acrylic lenses (`nb_target_02`/`03`/`04`)!
  '07c | Headlamp Fluted Glass': { color: 0xdce1e2, metalness: 0.46, roughness: 0.08, clearcoat: 1.0, clearcoatRoughness: 0.05, ior: 1.50, reflectivity: 0.94, envMapIntensity: 1.35, grain: 0, emissive: 0xffeed6, emissiveIntensity: 0.04, forceOverride: true, lensKind: 'headlamp' },
  '07c | Tail Stop Ruby Lens': { color: 0x7a050a, metalness: 0.26, roughness: 0.07, clearcoat: 1.0, clearcoatRoughness: 0.04, ior: 1.52, reflectivity: 0.96, envMapIntensity: 1.45, grain: 0, emissive: 0x9a0604, emissiveIntensity: 0.65, forceOverride: true, lensKind: 'tail_ruby' },
  '07c | Tail Smoked Acrylic Cover': { color: 0x161414, metalness: 0.06, roughness: 0.04, clearcoat: 1.0, clearcoatRoughness: 0.03, ior: 1.52, reflectivity: 0.96, envMapIntensity: 1.55, transparent: true, opacity: 0.12, depthWrite: false, grain: 0, forceOverride: true },
  '07c | Turn Signal Amber Lens': { color: 0xc86408, metalness: 0.24, roughness: 0.07, clearcoat: 1.0, clearcoatRoughness: 0.04, ior: 1.52, reflectivity: 0.94, envMapIntensity: 1.38, grain: 0, emissive: 0x9c4204, emissiveIntensity: 0.22, forceOverride: true, lensKind: 'tail_amber' },
  '07c | Reverse Crystal Lens': { color: 0xc8cfd8, metalness: 0.34, roughness: 0.07, clearcoat: 1.0, clearcoatRoughness: 0.04, ior: 1.52, reflectivity: 0.96, envMapIntensity: 1.48, grain: 0, forceOverride: true, lensKind: 'tail_clear' },
  // Wave F5 (Iter 4): Deep wet-look metallic dark burgundy-crimson `#88` paint (`#761e22`, crisp roof/tailgate clearcoat!)
  'Hero_Body_Paint': { color: 0x761e22, metalness: 0.42, roughness: 0.24, clearcoat: 0.96, clearcoatRoughness: 0.07, ior: 1.52, reflectivity: 0.94, envMapIntensity: 1.35, grain: 0 },
  'APGRPA89_Bodymat': { color: 0x761e22, metalness: 0.42, roughness: 0.24, clearcoat: 0.96, clearcoatRoughness: 0.07, ior: 1.52, reflectivity: 0.94, envMapIntensity: 1.35, grain: 0 },
  'Study Rubber / no source tyre textures': { color: 0x131416, metalness: 0.02, roughness: 0.86, grain: 0.006 },
};

// Part-specific overrides where one shared CAD material covers two distinct real-world finishes
// (e.g. twin-cam alloy cam cover vs cast-iron block, chrome damper rods vs zinc shafts, red battery + post).
function partOverride(partId) {
  if (!partId) return null;
  if (partId.includes('Tail_Stop_Lamps')) {
    return { key: 'tail_stop_ruby', ...MATERIAL_PRESETS['07c | Tail Stop Ruby Lens'] };
  }
  if (partId.includes('Tail_Indicators')) {
    return { key: 'tail_ind_amber', ...MATERIAL_PRESETS['07c | Turn Signal Amber Lens'] };
  }
  if (partId.includes('Tail_Reverse')) {
    return { key: 'tail_rev_clear', ...MATERIAL_PRESETS['07c | Reverse Crystal Lens'] };
  }
  if (partId.includes('Tail_Lenses')) {
    return { key: 'tail_outer_acrylic', ...MATERIAL_PRESETS['07c | Tail Smoked Acrylic Cover'] };
  }
  if (partId.includes('Engine_Transverse_Cam_Cover')) {
    return { key: 'cam_cover', color: 0x8b8e91, metalness: 0.78, roughness: 0.44, grain: 0.014 };
  }
  if (partId.includes('Piston_Rod') || partId.includes('Damper_RL_Piston') || partId.includes('Damper_RR_Piston')) {
    return { key: 'chrome_rod', color: 0xd4d8dc, metalness: 0.94, roughness: 0.12, grain: 0 };
  }
  if (partId.includes('Post_Positive')) {
    return { key: 'post_pos', color: 0x8f1c14, metalness: 0.18, roughness: 0.42, grain: 0 };
  }
  if (partId.includes('Chassis_Tower_')) {
    return { key: 'chassis_tower', color: 0x262426, metalness: 0.38, roughness: 0.54, grain: 0.010 };
  }
  if (partId.includes('Wheelhouse_')) {
    return { key: 'wheelhouse', color: 0x151618, metalness: 0.06, roughness: 0.90, grain: 0.014 };
  }
  if (partId.includes('Rear_Cover_Skin') || partId.includes('Front_Cover_Skin')) {
    return { key: 'bumper_cover', color: 0x1c1917, metalness: 0.32, roughness: 0.62, grain: 0.012, forceOverride: true, clearMap: true };
  }
  return null;
}

let _sharedLensTex = null;
function getLensTextures(T) {
  if (_sharedLensTex) return _sharedLensTex;
  const out = {};
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    _sharedLensTex = out;
    return out;
  }
  const make = (kind, drawFn, clampWrap = false) => {
    const c = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(256, 256);
    c.width = 256; c.height = 256;
    drawFn(c.getContext('2d', {willReadFrequently: true}), 256, 256);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.wrapS = clampWrap ? T.ClampToEdgeWrapping : T.RepeatWrapping;
    tex.wrapT = clampWrap ? T.ClampToEdgeWrapping : T.RepeatWrapping;
    tex.generateMipmaps = true;
    out[kind] = tex;
  };
  // Fluted 1989 Group-B halogen parabolic headlamp lens with dark bezel recess, vertical fresnel prisms & warm bulb filament core
  make('headlamp', (ctx, w, h) => {
    const rad = ctx.createRadialGradient(w * 0.5, h * 0.5, 8, w * 0.5, h * 0.5, w * 0.52);
    rad.addColorStop(0, '#fffae8');
    rad.addColorStop(.10, '#B8B3AA');
    rad.addColorStop(.17, '#444B53');
    rad.addColorStop(.38, '#c7ccce');
    rad.addColorStop(.59, '#f2efe2');
    rad.addColorStop(.69, '#a9b1b2');
    rad.addColorStop(.76, '#585e61');
    rad.addColorStop(.84, '#e1e0d8');
    rad.addColorStop(.94, '#212322');
    rad.addColorStop(1.0, '#121110');
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, w, h);
    // Pressed aluminium reflector facets catch light in opposing quadrants.
    for (let i = 0; i < 36; i++) {
      ctx.beginPath();
      ctx.moveTo(w / 2, h / 2);
      ctx.arc(w / 2, h / 2, w * .44, i * Math.PI / 18, (i + .96) * Math.PI / 18);
      ctx.fillStyle = 'rgba(9,16,24,' + (.23 + .21 * Math.sin(i * Math.PI / 9)) + ')';
      ctx.fill();
    }
    // Vertical glass Fresnel flute ribs + horizontal optic divider bars
    for (let x = 0; x < w; x += 10) {
      ctx.fillStyle = 'rgba(255,244,214,0.22)';
      ctx.fillRect(x, 0, 3, h);
      ctx.fillStyle = 'rgba(18,14,10,0.34)';
      ctx.fillRect(x + 4, 0, 2, h);
    }
    ctx.strokeStyle = 'rgba(24,20,16,0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(w * 0.5, h * 0.5, w * 0.36, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,240,196,0.38)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(w * 0.5, h * 0.5, w * 0.21, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(20,16,12,0.52)';
    ctx.fillRect(0, h * 0.48, w, 5);
  });
  // Wave F5 (Iter 4): Divided dark-framed jewel automotive taillight clusters (`nb_target_02`/`03`/`04`)!
  // Crisp matte-black horizontal housing divider bars + micro-prismatic Fresnel optical grid ridges inside recessed cells!
  const drawPrismCell = (ctx, x0, y0, cw, ch, { coreHex, midHex, edgeHex, cellHi, cellLo, fluteCol, step = 9 }) => {
    const cx = x0 + cw * 0.5;
    const cy = y0 + ch * 0.5;
    const rad = ctx.createRadialGradient(cx, cy, Math.min(cw, ch) * 0.08, cx, cy, Math.max(cw, ch) * 0.62);
    rad.addColorStop(0.0, coreHex);
    rad.addColorStop(0.48, midHex);
    rad.addColorStop(1.0, edgeHex);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, cw, ch);
    ctx.clip();
    ctx.fillStyle = rad;
    ctx.fillRect(x0, y0, cw, ch);
    // Micro-prismatic Fresnel PMMA grid ridges + vertical optical flutes
    for (let y = y0; y < y0 + ch; y += step) {
      for (let x = x0; x < x0 + cw; x += step) {
        const odd = ((Math.floor((x - x0) / step) + Math.floor((y - y0) / step)) & 1) === 0;
        ctx.fillStyle = odd ? cellHi : cellLo;
        ctx.fillRect(x + 1, y + 1, step - 2, step - 2);
        ctx.fillStyle = fluteCol;
        ctx.fillRect(x + 1, y + 1, step - 3, 2);
        ctx.strokeStyle = 'rgba(0,0,0,0.42)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, step - 1, step - 1);
      }
      // Subtle horizontal injection-molded optical louver line
      ctx.fillStyle = 'rgba(4,2,2,0.28)';
      ctx.fillRect(x0, y, cw, 1.5);
    }
    // Recessed dark perimeter depth shadow inside cell walls
    const edgeShade = ctx.createLinearGradient(x0, y0, x0, y0 + ch);
    edgeShade.addColorStop(0.0, 'rgba(0,0,0,0.62)');
    edgeShade.addColorStop(0.14, 'rgba(0,0,0,0.0)');
    edgeShade.addColorStop(0.86, 'rgba(0,0,0,0.0)');
    edgeShade.addColorStop(1.0, 'rgba(0,0,0,0.68)');
    ctx.fillStyle = edgeShade;
    ctx.fillRect(x0, y0, cw, ch);
    ctx.restore();
    // Crisp dark molded cell trim outline
    ctx.strokeStyle = '#070505';
    ctx.lineWidth = 5;
    ctx.strokeRect(x0, y0, cw, ch);
  };

  // Divided dual-cell ruby stop/tail cluster (upper full-width ruby cell + lower-outer ruby cell split by bold matte-black divider bar!)
  make('tail_ruby', (ctx, w, h) => {
    ctx.fillStyle = '#060404';
    ctx.fillRect(0, 0, w, h);
    const rubyStyle = {
      coreHex: '#ff2414',
      midHex: '#b20a0d',
      edgeHex: '#380204',
      cellHi: 'rgba(255,44,24,0.34)',
      cellLo: 'rgba(92,4,6,0.48)',
      fluteCol: 'rgba(255,140,108,0.22)',
      step: 9,
    };
    // Upper full-width ruby stop/tail cell (Y: -0.045..+0.031 -> canvas y: 12..114)
    drawPrismCell(ctx, 12, 12, w - 24, 100, rubyStyle);
    // Lower-outer ruby tail/marker cell (Y: -0.133..-0.049, outer Z -> canvas x: 124..244, y: 136..244)
    drawPrismCell(ctx, 126, 136, w - 138, h - 148, { ...rubyStyle, coreHex: '#e61c10', midHex: '#9c080b' });
    // Bold matte-black horizontal housing divider bar + subtle specular plastic lip!
    ctx.fillStyle = '#050404';
    ctx.fillRect(0, 112, w, 24);
    ctx.fillStyle = 'rgba(90,72,72,0.26)';
    ctx.fillRect(10, 113, w - 20, 2);
    // Crisp vertical black housing partition on upper row (gives multi-cell jewel depth!)
    ctx.fillStyle = 'rgba(8,4,4,0.88)';
    ctx.fillRect(120, 10, 10, 104);
    // Matte-black outer weather-seal housing bezel frame
    ctx.strokeStyle = '#050404';
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, w - 14, h - 14);
  }, true);

  // Top burnt-amber turn-signal cluster cell with bold matte-black housing frame & horizontal optic rib
  make('tail_amber', (ctx, w, h) => {
    ctx.fillStyle = '#060404';
    ctx.fillRect(0, 0, w, h);
    drawPrismCell(ctx, 12, 16, w - 24, h - 32, {
      coreHex: '#ffa81c',
      midHex: '#c65606',
      edgeHex: '#3c1402',
      cellHi: 'rgba(255,168,36,0.36)',
      cellLo: 'rgba(116,44,4,0.48)',
      fluteCol: 'rgba(255,222,146,0.24)',
      step: 10,
    });
    // Subtle dark horizontal center rib & vertical inner divider matching lower ruby cluster!
    ctx.fillStyle = 'rgba(10,6,4,0.72)';
    ctx.fillRect(10, h * 0.5 - 4, w - 20, 8);
    ctx.fillRect(120, 14, 10, h - 28);
    ctx.strokeStyle = '#050404';
    ctx.lineWidth = 16;
    ctx.strokeRect(8, 8, w - 16, h - 16);
  }, true);

  // Bottom-inner crystal smoked reverse lens cell with diamond retro-reflector prisms & bold black bezel
  make('tail_clear', (ctx, w, h) => {
    ctx.fillStyle = '#060404';
    ctx.fillRect(0, 0, w, h);
    drawPrismCell(ctx, 14, 16, w - 28, h - 32, {
      coreHex: '#e6ecf4',
      midHex: '#96a0ac',
      edgeHex: '#2e343c',
      cellHi: 'rgba(244,248,255,0.40)',
      cellLo: 'rgba(108,118,128,0.46)',
      fluteCol: 'rgba(255,255,255,0.34)',
      step: 11,
    });
    ctx.fillStyle = 'rgba(8,8,10,0.68)';
    ctx.fillRect(12, h * 0.5 - 3, w - 24, 6);
    ctx.strokeStyle = '#050404';
    ctx.lineWidth = 16;
    ctx.strokeRect(8, 8, w - 16, h - 16);
  }, true);
  _sharedLensTex = out;
  return out;
}

function applyPreset(mat, preset, grainTex, lensTex = null) {
  if (!mat || (mat.map && !preset.forceOverride)) return; // Never overwrite authored textured materials unless explicitly overridden
  if (preset.clearMap && mat.map) mat.map = null;
  if (preset.lensKind && lensTex?.[preset.lensKind]) {
    mat.map = lensTex[preset.lensKind];
    mat.emissiveMap = lensTex[preset.lensKind];
  }
  if (preset.color !== undefined && mat.color?.setHex) mat.color.setHex(preset.color);
  if (typeof mat.metalness === 'number' && preset.metalness !== undefined) mat.metalness = preset.metalness;
  if (typeof mat.roughness === 'number' && preset.roughness !== undefined) mat.roughness = preset.roughness;
  if (preset.clearcoat !== undefined) mat.clearcoat = preset.clearcoat;
  if (preset.clearcoatRoughness !== undefined) mat.clearcoatRoughness = preset.clearcoatRoughness;
  if (preset.ior !== undefined) mat.ior = preset.ior;
  if (preset.reflectivity !== undefined) mat.reflectivity = preset.reflectivity;
  if (preset.envMapIntensity !== undefined) mat.envMapIntensity = preset.envMapIntensity;
  if (preset.transparent !== undefined) mat.transparent = preset.transparent;
  if (preset.opacity !== undefined) mat.opacity = preset.opacity;
  if (preset.depthWrite !== undefined) mat.depthWrite = preset.depthWrite;
  if (preset.emissive !== undefined && mat.emissive?.setHex) {
    mat.emissive.setHex(preset.emissive);
    if (typeof preset.emissiveIntensity === 'number') mat.emissiveIntensity = preset.emissiveIntensity;
  }
  if (preset.grain > 0 && grainTex.bump) {
    mat.bumpMap = grainTex.bump;
    mat.bumpScale = preset.grain;
  }
  if (preset.grain > 0 && grainTex.rough && (preset.metalness ?? 0) >= 0.35) {
    mat.roughnessMap = grainTex.rough;
  }
  mat.needsUpdate = true;
}

export function ensureGeometryUv(T, geom, scale = 1.0) {
  if (!geom || geom.attributes?.uv || !geom.attributes?.position) return;
  const pos = geom.attributes.position;
  const count = pos.count;
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    uvs[i * 2] = (x + z) * scale;
    uvs[i * 2 + 1] = (y + z * 0.5) * scale;
  }
  geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
}

// Re-project clean symmetrical [0..1] x [0..1] per-cluster UVs on Left (z < 0) and Right (z >= 0) taillight
// lens meshes so matte-black horizontal housing divider bars & faceted cells align 1:1 with the 3D optics!
function normalizeTailClusterUvs(T, geom) {
  if (!geom?.attributes?.position) return;
  const pos = geom.attributes.position;
  const count = pos.count;
  if (count === 0) return;
  const bounds = [
    { yMin: Infinity, yMax: -Infinity, azMin: Infinity, azMax: -Infinity, n: 0 }, // left (z < 0)
    { yMin: Infinity, yMax: -Infinity, azMin: Infinity, azMax: -Infinity, n: 0 }, // right (z >= 0)
  ];
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const az = Math.abs(z);
    const b = bounds[z < 0 ? 0 : 1];
    if (y < b.yMin) b.yMin = y;
    if (y > b.yMax) b.yMax = y;
    if (az < b.azMin) b.azMin = az;
    if (az > b.azMax) b.azMax = az;
    b.n++;
  }
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const az = Math.abs(z);
    const b = bounds[z < 0 ? 0 : 1];
    const spanZ = Math.max(1e-4, b.azMax - b.azMin);
    const spanY = Math.max(1e-4, b.yMax - b.yMin);
    uvs[i * 2] = Math.max(0, Math.min(1, (az - b.azMin) / spanZ));
    uvs[i * 2 + 1] = Math.max(0, Math.min(1, (y - b.yMin) / spanY));
  }
  geom.setAttribute('uv', new T.BufferAttribute(uvs, 2));
}

// Apertures in body space [lateral centre, height, width, optional height].
// The mirrored side shares one fluted reflector. Lamps and housings remain
// separate so only the lens lights up and follows the damaged lamp bank.
const headLenses = [
  [[.479,.561,.128], [.648,.561,.154]],
  [[.655,.605,.16], [.22,.565,.144], [.455,.598,.105,.058]],
  [[.728,.918,.2,.126], [.728,1.112,.2,.126]],
  [[.315,.742,.148]],
  [[.695,.845,.184]],
  [[.11,.64,.168], [.33,.64,.168], [.555,.398,.145,.064], [.579,.735,.246,.109]],
];
const roofLenses = {
  2: [[.13,2.085,.152], [.39,2.085,.152]],
  3: [[0,1.448,.112,.048], [.136,1.448,.112,.048]],
};

export function fitSealedBeams(T, geometry, model, roof = false) {
  const lamps = (roof ? roofLenses : headLenses)[model];
  const pos = geometry?.attributes?.position;
  if (!lamps || !pos) return;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), z = Math.abs(pos.getZ(i));
    let best = Infinity;
    for (const lamp of lamps) {
      const u = (z - lamp[0]) / lamp[2];
      const v = (y - lamp[1]) / (lamp[3] ?? lamp[2]);
      const d = u * u + v * v;
      if (d < best) {
        best = d;
        // Valkyrie rectangular lenses have physical seals and frames.
        // Only the central fluted glass belongs on these apertures. Keep
        // the circular reflector rim for the four round driving lights.
        const span = model === 5 && lamp[3] ? .53 : 1;
        uv[i * 2] = Math.min(1, Math.max(0, .5 + u * span));
        uv[i * 2 + 1] = Math.min(1, Math.max(0, .5 + v * span));
      }
    }
  }
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
}

export function reflectorMap(T) {
  return getLensTextures(T).headlamp ?? null;
}

export function applyRealisticVehicleMaterials(T, car, grainPixels) {
  const grainTex = createMetalGrainTextures(T, grainPixels);
  const lensTex = getLensTextures(T);
  const patchedShared = new Set();
  const overrideCache = new Map();
  const clonedMats = [];
  let reskinnedCount = 0;

  car.traverse(obj => {
    if (!obj.isMesh || !obj.material) return;
    const partId = obj.userData?.part_id ?? obj.name ?? '';
    if (obj.geometry && /Nose_Lamps$/.test(partId)) {
      fitSealedBeams(T, obj.geometry, 0);
    } else if (obj.geometry && /Tail_Stop_Lamps|Tail_Indicators|Tail_Reverse|Tail_Lenses/.test(partId)) {
      normalizeTailClusterUvs(T, obj.geometry);
    } else if (obj.geometry && !obj.geometry.attributes?.uv) {
      ensureGeometryUv(T, obj.geometry, 2.0);
    }
    const override = partOverride(partId);

    const handleSingle = mat => {
      if (!mat) return mat;
      if (override) {
        const cacheKey = `${mat.uuid}|${override.key}`;
        let shared = overrideCache.get(cacheKey);
        if (!shared) {
          shared = mat.clone();
          applyPreset(shared, override, grainTex, lensTex);
          overrideCache.set(cacheKey, shared);
          clonedMats.push(shared);
          reskinnedCount++;
        }
        return shared;
      }
      const baseMatName = (mat.name || '').replace(/\.\d{3}$/, '');
      const preset = MATERIAL_PRESETS[mat.name] || MATERIAL_PRESETS[baseMatName];
      if (preset && !patchedShared.has(mat)) {
        applyPreset(mat, preset, grainTex, lensTex);
        patchedShared.add(mat);
        reskinnedCount++;
      }
      return mat;
    };

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(handleSingle);
    } else {
      obj.material = handleSingle(obj.material);
    }
  });

  return {
    reskinnedCount,
    dispose() {
      for (const m of clonedMats) m.dispose?.();
      grainTex.bump?.dispose?.();
      grainTex.rough?.dispose?.();
    },
  };
}
