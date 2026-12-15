// Spatial frequencies in radians per metre, in Three's east/south plane.
// Keep the wave axes fixed. Rotating a wave with each new weather sample
// would sweep its phase across distant trees even when the air hardly moved.
export const GUST_A = Object.freeze([0.094, 0.048]);
export const GUST_B = Object.freeze([-0.069, 0.137]);

// One critically damped response for the whole canopy. XY of the uniform
// carry velocity (m/s), ZW carry the two integrated wave phases (radians).
// Evaluate the spring and its integral analytically between wind samples so
// the result is independent of render cadence. No per-tree CPU updates.
export function createTreeWind(uniformValue) {
  const omega = 4.5;
  const turn = 2 * Math.PI;
  let x = 0, z = 0, vx = 0, vz = 0;
  let phaseA = 0, phaseB = 0;

  return function advance(dt, east, south) {
    if (!(dt > 0) || !Number.isFinite(dt + east + south)) return;
    const speed = Math.hypot(east, south);
    if (speed > 16) {
      east *= 16 / speed;
      south *= 16 / speed;
    }
    const decay = Math.exp(-omega * dt);
    const ax = vx + omega * (x - east);
    const az = vz + omega * (z - south);
    const nextX = east + (x - east + ax * dt) * decay;
    const nextZ = south + (z - south + az * dt) * decay;
    const nextVx = (vx - ax * omega * dt) * decay;
    const nextVz = (vz - az * omega * dt) * decay;

    // Integrate x'' + 2ωx' + ω²(x - target) = 0 for the distance.
    const dx = east * dt - (nextVx - vx) / (omega * omega) - 2 * (nextX - x) / omega;
    const dz = south * dt - (nextVz - vz) / (omega * omega) - 2 * (nextZ - z) / omega;
    phaseA = (phaseA + GUST_A[0] * dx + GUST_A[1] * dz) % turn;
    phaseB = (phaseB + GUST_B[0] * dx + GUST_B[1] * dz) % turn;
    x = nextX;
    z = nextZ;
    vx = nextVx;
    vz = nextVz;
    uniformValue.set(x, z, phaseA, phaseB);
  };
}
