// Eight skyline elevations per terrain vertex. Store sin(elevation) so a
// normalized light direction's Y component can be compared directly.
// The skirt is a warped grid with increasing row index toward world -Z.
export function bakeRidgeLight(pos, width) {
  const cardinal = new Uint8Array(width * width * 4);
  const diagonal = new Uint8Array(cardinal.length);
  const steps = [1, 2, 3, 5, 8, 13, 20, 32, 48, 72];
  const axes = [[1, 0], [0, -1], [-1, 0], [0, 1]];
  for (let k = 0; k < 8; k++) {
    const out = k < 4 ? cardinal : diagonal;
    const channel = k % 4;
    const xStep = axes[channel][0] + (k < 4 ? 0 : axes[(channel + 1) % 4][0]);
    const jStep = axes[channel][1] + (k < 4 ? 0 : axes[(channel + 1) % 4][1]);
    const stride = (jStep * width + xStep) * 3;
    for (let j = 0; j < width; j++) {
      for (let i = 0; i < width; i++) {
        const vertex = j * width + i;
        const a = vertex * 3;
        let riseSquared = 0;
        for (const step of steps) {
          const x = i + xStep * step;
          const row = j + jStep * step;
          if (x < 0 || x >= width || row < 0 || row >= width) break;
          const b = a + stride * step;
          const dy = pos[b + 1] - pos[a + 1];
          if (dy <= 0) continue;
          const dx = pos[b] - pos[a];
          const dz = pos[b + 2] - pos[a + 2];
          const horizontal = dx * dx + dz * dz;
          if (horizontal < 1e-6) continue;
          riseSquared = Math.max(riseSquared, dy * dy / horizontal);
        }
        out[vertex * 4 + channel] = Math.round(255 * Math.sqrt(riseSquared / (1 + riseSquared)));
      }
    }
  }
  return { cardinal, diagonal };
}

// Interpolate the two sectors around the sun in the vertex shader. Ridge
// light varies over tens of metres, much more slowly than granite detail.
export function ridgeLightNode(TSL, sun) {
  const { attribute, vec3, vec4, dot, max, smoothstep, varying } = TSL;
  const cardinal = attribute('aHorizon', 'vec4');
  const diagonal = attribute('aHorizonDiag', 'vec4');
  const dir = sun.xz.div(max(TSL.length(sun.xz), 0.001));
  const sectors = (x, z) => max(vec4(x, z, x.negate(), z.negate()).sub(Math.SQRT1_2), vec4(0));
  const a = sectors(dir.x, dir.y);
  const b = sectors(dir.x.add(dir.y).mul(Math.SQRT1_2), dir.y.sub(dir.x).mul(Math.SQRT1_2));
  const horizon = dot(cardinal, a).add(dot(diagonal, b)).div(max(dot(a.add(b), vec4(1)), 0.001));
  const direct = smoothstep(-0.055, 0.085, sun.y.sub(horizon));
  // Average blocked irradiance over the hemisphere (sin² of elevation).
  const blocked = dot(cardinal, cardinal).add(dot(diagonal, diagonal)).mul(1 / 8);
  // A skyline sector replaces a fraction sin²(elevation)/8 of the
  // cosine-weighted sky with a facing slope. Approximate that slope by
  // the line to the horizon, with normal (-sin(e)*axis, cos(e)).
  // Evaluate its incident sunlight even if the donor is behind the camera.
  // This single diffuse transfer uses the existing eight visibility samples.
  const facing = (sector, x, z) => {
    const area = sector.mul(sector);
    const vertical = TSL.sqrt(vec4(1).sub(area));
    const along = vec4(x, z, x.negate(), z.negate());
    const incidence = max(vertical.mul(sun.y).sub(along.mul(sector)), vec4(0));
    return dot(area, incidence);
  };
  const opposite = facing(cardinal, sun.x, sun.z);
  const angled = facing(diagonal, sun.x.add(sun.z).mul(Math.SQRT1_2),
    sun.z.sub(sun.x).mul(Math.SQRT1_2));
  const transfer = opposite.add(angled).mul(1 / 8);
  return varying(vec3(direct, blocked, transfer));
}
