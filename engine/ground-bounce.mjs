// Low-frequency diffuse transfer from the ground and the inside of the
// retaining wall. All positions are Three world metres, north toward -Z.
import { bakePixels } from './pixel-bake.mjs';
import {
  apronElevationBlender, ovalSignedOffset, ovalOutwardDir, OVAL_BARRIER_OFFSET,
  tarmacPadMask, sandWashMask, centerPondNormR, pondWaterZ,
  ARENA_INNER_TYRES, ARENA_INNER_TYRE_RADIUS_M,
} from '../terrain-height.mjs';

const WIDTH = 128, HEIGHT = 64, CELL = 1.6;
const N = WIDTH * HEIGHT;
const sat = x => Math.max(0, Math.min(1, x));
const byte = x => Math.round(255 * sat(x));

// Top atlas half stores diffuse reflectance and receiver elevation. Lower
// half holds a cosine-weighted donor normal and the validity of the probe.
// Bake once. The shader can relight all 8192 sites without texture uploads.
export function bakeGroundBounce() {
  const pixels = new Uint8Array(N * 8);
  const surface = new Float32Array(N * 4);
  const radius = new Float32Array(N);
  for (let i=0; i<N; i++) {
    const x = (i % WIDTH + .5 - WIDTH / 2) * CELL;
    const y = (HEIGHT / 2 - Math.floor(i / WIDTH) - .5) * CELL;
    const offset = ovalSignedOffset(x, y);
    radius[i] = offset;
    const pond = centerPondNormR(x, y) < 1;
    const road = tarmacPadMask(x, y);
    const sand = sandWashMask(x, y);
    const meadow = sat((-offset - 9) / 5);
    const tyre = ARENA_INNER_TYRES.some(([tx, ty]) =>
      (tx-x)**2 + (ty-y)**2 <= (ARENA_INNER_TYRE_RADIUS_M + .32)**2);
    const base = 4 * i;
    const soil = 1 - road - sand;
    surface[base] = tyre ? .035 : pond ? .035 : .09*road + .52*sand + (.38 - .20*meadow)*soil;
    surface[base+1] = tyre ? .032 : pond ? .082 : .085*road + .36*sand + (.185 + .026*meadow)*soil;
    surface[base+2] = tyre ? .03 : pond ? .08 : .08*road + .18*sand + (.088 - .02*meadow)*soil;
    surface[base+3] = pond ? pondWaterZ() : apronElevationBlender(x,y);
  }
  // Project a centre patch and two rings of ground into a one-metre-high
  // receiver. Surface slope changes incident sunlight on the bank and jump.
  const taps = [[0,0,.28]];
  for (let z=-1; z<=1; z++) for (let x=-1; x<=1; x++) {
    if (!x && !z) continue;
    taps.push([x,z,.064],[x*2,z*2,.026]);
  }
  for (let i=0; i<N; i++) {
    const col = i % WIDTH, row = Math.floor(i / WIDTH);
    const k = 4*i, m = k + 4*N;
    const gap = OVAL_BARRIER_OFFSET - radius[i];
    if (gap < -2 || col < 3 || col >= WIDTH-3 || row < 3 || row >= HEIGHT-3) continue;
    let r=0, g=0, b=0, nx=0, ny=0, nz=0, w=0;
    for (const [dx,dz,weight] of taps) {
      const j = i + dz*WIDTH + dx;
      if (radius[j] > OVAL_BARRIER_OFFSET && j !== i) continue;
      const p = j * 4;
      const sx = surface[p-1] - surface[p+7];
      const sz = surface[p+3-WIDTH*4] - surface[p+3+WIDTH*4];
      const inv = weight / Math.sqrt(sx*sx + sz*sz + 4*CELL*CELL);
      nx += sx*inv;
      ny += 2*CELL*inv;
      nz += sz*inv;
      r += surface[p]*weight;
      g += surface[p+1]*weight;
      b += surface[p+2]*weight;
      w += weight;
    }
    const x = (col + .5 - WIDTH / 2)*CELL;
    const y = (HEIGHT / 2 - row - .5)*CELL;
    const [ex,ey] = ovalOutwardDir(x,y);
    // A 1.06 m wall subtends a wider angle as the receiver approaches.
    // Both ends of the oval have dark rubber lining the concrete.
    const wall = .55 - Math.atan(Math.max(0,gap)/1.06) * (.55 * 2/Math.PI);
    const concrete = Math.abs(x) > 55 ? .043 : .39;
    const ground = (1-wall)/w;
    pixels[k] = byte(r*ground + wall*concrete);
    pixels[k+1] = byte(g*ground + wall*concrete*.96);
    pixels[k+2] = byte(b*ground + wall*concrete*.90);
    pixels[k+3] = byte((surface[k+3]+2)/12);
    pixels[m] = byte(.5 + .5*(nx*ground-ex*wall));
    pixels[m+1] = byte(ny*ground);
    pixels[m+2] = byte(.5 + .5*(nz*ground+ey*wall));
    pixels[m+3] = byte((gap+2)*.5);
  }
  return { pixels, width: WIDTH, height: HEIGHT*2, cell: CELL };
}

export function groundBouncePixels() {
  return bakeGroundBounce().pixels;
}

export function makeArenaProbe(T, TSL, sky, enabled, cache) {
  if (!enabled || !T.LightProbeNode || !T.LightProbe.registerNode) return new T.LightProbe();
  // A zero validity channel leaves the ordinary sky probe unchanged
  // while the existing pixel worker builds the immutable atlas.
  const pixels = new Uint8Array(8 * N);
  const atlas = new T.DataTexture(pixels, WIDTH, HEIGHT*2, T.RGBAFormat);
  const generate = () => groundBouncePixels().buffer;
  let disposed = false;
  bakePixels(cache, 'engine/ground-bounce.mjs', 'groundBouncePixels', generate)
    .then(buffer => {
      if (disposed || buffer.byteLength !== pixels.byteLength) return;
      pixels.set(new Uint8Array(buffer));
      atlas.needsUpdate = true;
    });
  atlas.name = 'Placerville diffuse transfer';
  atlas.minFilter = atlas.magFilter = T.LinearFilter;
  atlas.generateMipmaps = false;
  atlas.needsUpdate = true;
  const { vec2, clamp, texture, varying, positionWorld, normalWorld, wgslFn } = TSL;
  // The same transfer is used in every lit material. Keep one native
  // function instead of rebuilding dozens of arithmetic nodes per variant.
  // Texture sampling stays with Three for binding and derivative handling.
  const relight = wgslFn(`
    fn arenaRelight(surface: vec4f, transfer: vec4f, altitude: f32,
      sunDir: vec3f, transmission: f32, darkness: f32, daylight: f32,
      zenith: vec3f, direct: vec3f, ground: vec3f) -> vec3f {
      let terrainNormal = transfer.xyz * vec3f(2.,1.,2.) - vec3f(1.,0.,1.);
      let above = altitude - (surface.a * 12. - 2.);
      let validity = (1. - smoothstep(1.5, 7., above)) * transfer.a;
      let incident = max(0., dot(terrainNormal, sunDir)) * transmission * (1. - darkness) * daylight;
      let local = surface.rgb * (zenith * .29 + direct * incident);
      return max(local - ground, ground * -.48) * validity * mix(.72, .12, darkness) * daylight;
    }
  `);

  // Register on this subclass only. Other scenes keep their normal SH probe.
  class ArenaProbe extends T.LightProbe {}
  class ArenaProbeNode extends T.LightProbeNode {
    setup(builder) {
      super.setup(builder);
      const uv = clamp(positionWorld.xz.mul(1/(WIDTH*CELL)).add(vec2(.5,.25)),
        vec2(.005),vec2(.995,.495));
      const surface = texture(atlas,uv).level(0);
      const transfer = texture(atlas,uv.add(vec2(0,.5))).level(0);
      const delta = varying(relight(surface, transfer, positionWorld.y, sky.uTrueSunDir,
        sky.uSunCloudTrans, sky.uCloudDarkness, sky.uDaylight,
        sky.uZenithColor, sky.uTrueSunColor, sky.uGroundColor));
      const facesGround = clamp(normalWorld.y.mul(-.5).add(.5),0,1);
      builder.context.irradiance.addAssign(delta.mul(facesGround));
    }
  }
  ArenaProbe.registerNode(ArenaProbeNode);
  const probe = new ArenaProbe();
  probe.dispose = () => {
    disposed = true;
    atlas.dispose();
  };
  return probe;
}
