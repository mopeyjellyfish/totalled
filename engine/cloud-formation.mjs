// The 24x12 weather grid is published south row first. Three stacked RGBA
// bands carry the ten WMO genera plus two vertical profile controls. A
// column may feed several layers at once (Webanck et al., Procedural
// Cloudscapes, 2018). Values are profile strengths, not probabilities.
export const CLOUD_GENERA = [
  'cumulus', 'stratocumulus', 'stratus', 'nimbostratus',
  'altocumulus', 'altostratus', 'cirrus', 'cirrostratus',
  'cirrocumulus', 'cumulonimbus',
];
const WIDTH = 24, HEIGHT = 12, N = WIDTH * HEIGHT;
const unit = x => Math.max(0, Math.min(1, x));
const ramp = (a, b, x) => {
  const t = unit((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// The race solver resolves moisture exchange and uplift at the track.
// Extrapolate the unresolved sky above it with slow, advected variations.
// A stable warm lid favours layers, while heating over moist ground drives
// vertically growing cells. Separate growth and dissipation times retain
// cloud ice and anvil outflow after the updraft subsides.
export function createCloudFormation() {
  const pixels = new Uint8Array(N * 12);
  const state = new Float32Array(pixels.length);
  const target = new Float32Array(12);
  let elapsed = 0, pending = 0, live = false, initialized = false;
  let xShift = 0, zShift = 0;

  function update(dt, air, atmo, variety) {
    pending += dt;
    if (initialized && pending < 1 / 12) return false;
    const step = pending;
    elapsed += step;
    pending = 0;
    const map = air?.cloudMap;
    live = map?.length === 4 * N;
    const windX = air?.aloftX ?? air?.windX ?? 3;
    const windZ = air?.aloftZ ?? air?.windZ ?? 2;
    const shear = unit(Math.hypot(windX, windZ) / 13);
    xShift += windX * step / 220;
    zShift += windZ * step / 220;
    const cover = atmo.cloudCover;
    const dark = atmo.cloudDarkness;
    const available = ramp(.015, .24, cover);
    const rain = unit(Math.max(dark, air?.meanRain ?? 0));
    const heating = ramp(.05, .72, atmo.sunDir[1]) * (1 - dark * .66);
    const rh = unit(air?.humidity ?? .34 + cover * .56);
    const decay = initialized ? 1 - Math.exp(-step / 3.2) : 1;
    const growth = initialized ? 1 - Math.exp(-step / 1.3) : 1;
    const iceDecay = initialized ? 1 - Math.exp(-step / 6.8) : 1;
    let changed = false;
    for (let i = 0; i < N; i++) {
      const x = i % WIDTH - xShift;
      const z = Math.floor(i / WIDTH) + zShift;
      const wave = Math.sin(x * .45 + z * .33 + elapsed * .021);
      const pulse = Math.cos(z * .82 - x * .38 - elapsed * .034);
      const ridge = Math.sin(x * .72 - z * .14 + elapsed * .013);
      const base = i * 4;
      const low = (live ? map[base] / 255 : rh) * .60 + cover * .4 + wave * .08;
      const mid = (live ? map[base + 1] / 255 : rh) * .64 + cover * .36 + pulse * .12;
      const high = (live ? map[base + 2] / 255 : rh) * .64 + cover * .36 + ridge * .15;
      const up = live ? map[base + 3] / 255 : air?.lift ?? 0;
      const instability = unit(heating * .52 + variety * .46 + wave * .16 + pulse * .11 + up * .85);
      const flat = ramp(.48, .88, low) * (1 - instability);
      const middle = ramp(.24, .86, mid);
      const icy = ramp(.14, .80, high);
      const storm = Math.max(up, rain * ramp(.18, .92, instability + shear * .3) * ramp(.09, .9, wave));
      const deep = ramp(.10, .85, storm) * ramp(.35, .76, mid + up * .38);
      const veil = ramp(.48, .88, high) * (1 - instability * .65);
      const middleSheet = ramp(.54, .94, mid) * (1 - instability * .52);
      target[0] = available * (.15 + instability * .85) * (1 - deep);
      target[1] = ramp(.16, .78, low) * (1 - flat) * (1 - deep) * (.95 - instability * .48);
      target[2] = flat * (1 - rain * .84);
      target[3] = rain * middle * (1 - deep * .62);
      target[4] = available * middle * (1 - middleSheet) * (.62 + pulse * .34);
      target[5] = middleSheet;
      target[6] = available * icy * (1 - veil) * (.72 + shear * .28);
      target[7] = veil;
      target[8] = available * icy * (.52 + ridge * .46) * (1 - shear * .68);
      target[9] = deep;
      target[10] = instability;
      target[11] = Math.max(deep * (.48 + shear * .52), air?.storm?.[1] ?? 0);
      for (let channel = 0; channel < 12; channel++) {
        const k = base + (channel % 4) + (channel >> 2) * 4 * N;
        const delta = target[channel] - state[k];
        const rate = delta > 0 ? growth : (channel === 11 || (channel >= 6 && channel <= 8)) ? iceDecay : decay;
        state[k] += delta * rate;
        const value = Math.round(unit(state[k]) * 255);
        if (pixels[k] !== value) {
          pixels[k] = value;
          changed = true;
        }
      }
    }
    initialized = true;
    return changed;
  }

  function stats() {
    const mean = {}, peak = {};
    CLOUD_GENERA.forEach((name, c) => {
      const offset = (c >> 2) * 4 * N + c % 4;
      let sum = 0, max = 0;
      for (let i = 0; i < N; i++) {
        const v = state[offset + i * 4];
        sum += v;
        max = Math.max(max, v);
      }
      mean[name] = sum / N;
      peak[name] = max;
    });
    return { live, mean, peak };
  }
  return { pixels, width: WIDTH, height: HEIGHT * 3, update, stats };
}
