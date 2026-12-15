// Streamlined Single-Arena Map Spec (`web/engine/map-registry.mjs`)
// Placerville Dirt Demolition Derby Arena (1/4-Mile High-Banked Clay/Sand Bowl · El Dorado County, CA).

import {
  OVAL_HALF_STRAIGHT,
  OVAL_HALF_WIDTH,
  OVAL_TURN_R,
  apronElevationBlender,
  ovalSignedOffset,
  worldGroundZBlender,
} from '../terrain-height.mjs';
import { sampleOptimalRacingLine } from '../racing-line.mjs';

export const PLACERVILLE_ARENA_SPEC = Object.freeze({
  id: 0,
  slug: 'arena',
  name: 'Placerville Dirt Derby',
  tag: '1/4-Mile Clay & Sand Arena',
  spawnPose: [-14.0, -31.0, 0.0],
  trackBounds: {
    minX: -104.0,
    maxX: 104.0,
    minY: -56.0,
    maxY: 56.0,
  },
  classifyWheelTerrain: (bx, by) => {
    const off = ovalSignedOffset(bx, by);
    if (off > 7.4) return 3; // loose golden sand cushion
    if (off < -8.8) return 1; // grassy infield meadow
    return 5; // sunlit light soil dirt oval
  },
  groundZ: (bx, by) => worldGroundZBlender(bx, by),
  splashGroundZ: (bx, by) => apronElevationBlender(bx, by),
  isPavedAt: (bx, by) => Math.abs(ovalSignedOffset(bx, by)) < OVAL_HALF_WIDTH,
  hasRacingLine: true,
  sampleRacingLine: sNorm => sampleOptimalRacingLine(sNorm),
  getGodRayAnchors: () => [
    { x: 0, y: apronElevationBlender(0, 0) - 0.3, z: 0, width: 1.0, height: 1.0 },
    { x: -38, y: apronElevationBlender(-38, -31) - 0.3, z: 31, width: 1.0, height: 1.0 },
    { x: 42, y: apronElevationBlender(42, 31) - 0.3, z: -31, width: 1.0, height: 1.0 },
    { x: 76, y: apronElevationBlender(76, 8) - 0.3, z: -8, width: 1.1, height: 1.05 },
    { x: -76, y: apronElevationBlender(-76, -8) - 0.3, z: 8, width: 1.1, height: 1.05 },
  ],
  getStuntCenter: () => ({ type: 'oval', halfStraight: OVAL_HALF_STRAIGHT, turnR: OVAL_TURN_R }),
});

export const MAP_SPECS = Object.freeze([PLACERVILLE_ARENA_SPEC]);

export function getMapSpec() {
  return PLACERVILLE_ARENA_SPEC;
}
