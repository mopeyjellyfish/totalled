// AAA 10-Second Crash Instant Replay & Free-Orbit Photo Mode Ring Buffer (Zero GC).
// Records up to 600 frames (~10 s @ 60 Hz) of player pose, all 6 Derby Rival poses,
// and all 24 Persistent Track Debris poses into compact preallocated Float32Array rings.
// Scrubbing & slow-motion (0.1x / 0.25x / 0.5x / 1.0x) smoothly interpolate between frames!

export const REPLAY_CAPACITY = 600;
const PLAYER_STRIDE = 12; // [x, y, z, yaw, roll, pitch, steer, s0, s1, s2, s3, speed]
const RIVAL_COUNT = 6;
// Pose, tyre travel, driven angle, four armour zones, brake signal and four wheel angles.
export const RIVAL_STRIDE = 22;
// Four displacement triples per rival, then four [bend, phase, camber]
// triples per rival. Preserve the sparse live packet's node-then-rim order.
export const RIVAL_MOUNT_SLOT = 4 * 3;
const MOUNT_BLOCK = RIVAL_COUNT * RIVAL_MOUNT_SLOT;
const DEBRIS_COUNT = 24;
const DEBRIS_STRIDE = 7;  // [x, y, z, yaw, pitch, roll, active]

function lerpAngle(a, b, t) {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

export function createInstantReplayBuffer(capacity = REPLAY_CAPACITY) {
  const cap = Math.max(8, capacity | 0);
  const playerBuf = new Float32Array(cap * PLAYER_STRIDE);
  const rivalBuf = new Float32Array(cap * RIVAL_COUNT * RIVAL_STRIDE);
  const debrisBuf = new Float32Array(cap * DEBRIS_COUNT * DEBRIS_STRIDE);
  const metaBuf = new Uint8Array(cap); // bit0: derbyActive, bit1: hasDebris

  // An impact is discrete. Point every frame to the last event so a seek
  // never has to scan backward. At most one event is written per frame,
  // so the next event cannot overwrite one still used by a retained frame.
  const mountFrame = new Int32Array(cap);
  const mountEvents = new Array(cap);
  let nextEvent = 0, currentEvent = -1, mountRevision = 0;

  function recordMounts(state, revision) {
    if (revision === mountRevision) return;
    if (!revision) {
      currentEvent = -1;
      mountRevision = 0;
      return;
    }
    const src = state.derbyChassis;
    if (!src) return;
    const stride = state.chassisNodeStride || 6;
    const nodes = state.chassisNodeCount || 36;
    const slot = stride * nodes;
    const rimStart = RIVAL_COUNT * slot;
    if (stride < 6 || nodes < 28 || src.length < rimStart) return;
    // Grow only as impacts arrive, reusing storage across laps and resets.
    const dst = (mountEvents[nextEvent] ??= new Float32Array(2 * MOUNT_BLOCK));
    for (let i = 0; i < RIVAL_COUNT; i++) {
      for (let k = 0; k < 4; k++) {
        const p = i * slot + (k < 2 ? 8+k : 24+k) * stride + 3;
        const d = i * RIVAL_MOUNT_SLOT + k * 3;
        dst[d] = src[p];
        dst[d+1] = src[p+1];
        dst[d+2] = src[p+2];
      }
    }
    if (src.length >= rimStart + MOUNT_BLOCK) {
      for (let j=0; j<MOUNT_BLOCK; j++) dst[MOUNT_BLOCK+j] = src[rimStart+j];
    } else dst.fill(0, MOUNT_BLOCK);
    mountRevision = revision;
    currentEvent = nextEvent;
    nextEvent = (nextEvent + 1) % cap;
  }

  let writeIdx = 0;
  let count = 0;

  function clear() {
    currentEvent = -1;
    mountRevision = 0;
    writeIdx = 0;
    count = 0;
  }

  function record(pose, state) {
    if (!pose) return;
    const slot = writeIdx;
    const pb = slot * PLAYER_STRIDE;
    playerBuf[pb] = pose.x ?? 0;
    playerBuf[pb + 1] = pose.heave ?? 0;
    playerBuf[pb + 2] = pose.z ?? 0;
    playerBuf[pb + 3] = pose.yaw ?? 0;
    playerBuf[pb + 4] = pose.roll ?? 0;
    playerBuf[pb + 5] = pose.pitch ?? 0;
    playerBuf[pb + 6] = pose.steer ?? 0;
    playerBuf[pb + 7] = pose.spin?.[0] ?? 0;
    playerBuf[pb + 8] = pose.spin?.[1] ?? 0;
    playerBuf[pb + 9] = pose.spin?.[2] ?? 0;
    playerBuf[pb + 10] = pose.spin?.[3] ?? 0;
    playerBuf[pb + 11] = pose.speed ?? 0;

    let flags = 0;
    const rData = state?.derbyRivals;
    const rStride = state?.derbyRivalStride || 16;
    if (state?.derbyMeta?.[0] > 0.5 && rData && rData.length >= rStride) {
      flags |= 1;
      const rb0 = slot * RIVAL_COUNT * RIVAL_STRIDE;
      let revision = 0;
      for (let i = 0; i < RIVAL_COUNT; i++) {
        const src = i * rStride;
        const dst = rb0 + i * RIVAL_STRIDE;
        if (src + 10 <= rData.length) {
          // Live mount revisions are monotonic until grid reset.
          revision += rData[src + 14] || 0;
          rivalBuf[dst] = rData[src];         // bx
          rivalBuf[dst + 1] = rData[src + 1]; // by
          rivalBuf[dst + 2] = rData[src + 2]; // bz
          rivalBuf[dst + 3] = rData[src + 3]; // yaw
          rivalBuf[dst + 4] = rData[src + 4]; // roll
          rivalBuf[dst + 5] = rData[src + 5]; // pitch
          rivalBuf[dst + 6] = rData[src + 8]; // steer
          rivalBuf[dst + 7] = rData[src + 9]; // spin
          for (let k = 0; k < 9; k++) {
            rivalBuf[dst+8+k] = rStride >= 25 ? rData[src+16+k] :
              k < 4 ? 0 : k === 4 ? rData[src+9] : 1;
          }
          rivalBuf[dst+17] = rData[src+12] || 0;
          for (let k = 0; k < 4; k++) {
            rivalBuf[dst+18+k] = rStride >= 34 ? rData[src+30+k] :
              k < 2 ? rivalBuf[dst+7] : rivalBuf[dst+12];
          }
        }
      }
      recordMounts(state, revision);
      mountFrame[slot] = currentEvent;
    } else {
      currentEvent = -1;
      mountRevision = 0;
    }

    const dData = state?.derbyDebris;
    const dStride = state?.derbyDebrisStride || 8;
    if ((flags & 1) && dData && dData.length >= dStride) {
      flags |= 2;
      const db0 = slot * DEBRIS_COUNT * DEBRIS_STRIDE;
      for (let i = 0; i < DEBRIS_COUNT; i++) {
        const src = i * dStride;
        const dst = db0 + i * DEBRIS_STRIDE;
        if (src + 8 <= dData.length) {
          debrisBuf[dst] = dData[src];
          debrisBuf[dst + 1] = dData[src + 1];
          debrisBuf[dst + 2] = dData[src + 2];
          debrisBuf[dst + 3] = dData[src + 3];
          debrisBuf[dst + 4] = dData[src + 4];
          debrisBuf[dst + 5] = dData[src + 5];
          debrisBuf[dst + 6] = dData[src + 7];
        }
      }
    }

    metaBuf[slot] = flags;
    writeIdx = (writeIdx + 1) % cap;
    if (count < cap) count++;
  }

  // Sample interpolated frame at normalized cursor `u ∈ [0, 1]` (0 = oldest recorded, 1 = latest).
  const outPlayer = {
    x: 0, heave: 0, z: 0, yaw: 0, roll: 0, pitch: 0, steer: 0,
    spin: [0, 0, 0, 0], speed: 0,
  };
  const outRivals = new Float32Array(RIVAL_COUNT * RIVAL_STRIDE);
  const outDebris = new Float32Array(DEBRIS_COUNT * DEBRIS_STRIDE);

  function sample(normCursor) {
    if (count === 0) return null;
    const u = Math.max(0, Math.min(1, normCursor));
    const fPos = u * Math.max(0, count - 1);
    const i0 = Math.floor(fPos);
    const i1 = Math.min(count - 1, i0 + 1);
    const frac = fPos - i0;
    const oldest = count < cap ? 0 : writeIdx;
    const s0 = (oldest + i0) % cap;
    const s1 = (oldest + i1) % cap;

    const p0 = s0 * PLAYER_STRIDE;
    const p1 = s1 * PLAYER_STRIDE;
    const lp = k => playerBuf[p0 + k] + (playerBuf[p1 + k] - playerBuf[p0 + k]) * frac;
    outPlayer.x = lp(0);
    outPlayer.heave = lp(1);
    outPlayer.z = lp(2);
    outPlayer.yaw = lerpAngle(playerBuf[p0 + 3], playerBuf[p1 + 3], frac);
    outPlayer.roll = lerpAngle(playerBuf[p0 + 4], playerBuf[p1 + 4], frac);
    outPlayer.pitch = lerpAngle(playerBuf[p0 + 5], playerBuf[p1 + 5], frac);
    outPlayer.steer = lp(6);
    outPlayer.spin[0] = lp(7);
    outPlayer.spin[1] = lp(8);
    outPlayer.spin[2] = lp(9);
    outPlayer.spin[3] = lp(10);
    outPlayer.speed = lp(11);

    const hasRivals = ((metaBuf[s0] & 1) !== 0) && ((metaBuf[s1] & 1) !== 0);
    if (hasRivals) {
      const r0 = s0 * RIVAL_COUNT * RIVAL_STRIDE;
      const r1 = s1 * RIVAL_COUNT * RIVAL_STRIDE;
      for (let i = 0; i < RIVAL_COUNT; i++) {
        const a = r0 + i * RIVAL_STRIDE;
        const b = r1 + i * RIVAL_STRIDE;
        const d = i * RIVAL_STRIDE;
        outRivals[d] = rivalBuf[a] + (rivalBuf[b] - rivalBuf[a]) * frac;
        outRivals[d + 1] = rivalBuf[a + 1] + (rivalBuf[b + 1] - rivalBuf[a + 1]) * frac;
        outRivals[d + 2] = rivalBuf[a + 2] + (rivalBuf[b + 2] - rivalBuf[a + 2]) * frac;
        outRivals[d + 3] = lerpAngle(rivalBuf[a + 3], rivalBuf[b + 3], frac);
        outRivals[d + 4] = lerpAngle(rivalBuf[a + 4], rivalBuf[b + 4], frac);
        outRivals[d + 5] = lerpAngle(rivalBuf[a + 5], rivalBuf[b + 5], frac);
        outRivals[d + 6] = rivalBuf[a + 6] + (rivalBuf[b + 6] - rivalBuf[a + 6]) * frac;
        for (let k = 7; k < RIVAL_STRIDE; k++) {
          outRivals[d+k] = rivalBuf[a+k] + (rivalBuf[b+k] - rivalBuf[a+k]) * frac;
        }
      }
    }

    const hasDebris = ((metaBuf[s0] & 2) !== 0) && ((metaBuf[s1] & 2) !== 0);
    if (hasDebris) {
      const d0 = s0 * DEBRIS_COUNT * DEBRIS_STRIDE;
      const d1 = s1 * DEBRIS_COUNT * DEBRIS_STRIDE;
      for (let i = 0; i < DEBRIS_COUNT; i++) {
        const a = d0 + i * DEBRIS_STRIDE;
        const b = d1 + i * DEBRIS_STRIDE;
        const o = i * DEBRIS_STRIDE;
        const act = debrisBuf[a + 6] > 0.5 && debrisBuf[b + 6] > 0.5;
        outDebris[o + 6] = act ? 1 : 0;
        if (act) {
          outDebris[o] = debrisBuf[a] + (debrisBuf[b] - debrisBuf[a]) * frac;
          outDebris[o + 1] = debrisBuf[a + 1] + (debrisBuf[b + 1] - debrisBuf[a + 1]) * frac;
          outDebris[o + 2] = debrisBuf[a + 2] + (debrisBuf[b + 2] - debrisBuf[a + 2]) * frac;
          outDebris[o + 3] = lerpAngle(debrisBuf[a + 3], debrisBuf[b + 3], frac);
          outDebris[o + 4] = lerpAngle(debrisBuf[a + 4], debrisBuf[b + 4], frac);
          outDebris[o + 5] = lerpAngle(debrisBuf[a + 5], debrisBuf[b + 5], frac);
        }
      }
    }

    // Avoid an off-by-one on exact frame seeks such as 29/100 * 100.
    const event = mountFrame[frac > 1-1e-9 ? s1 : s0];
    return {
      player: outPlayer,
      rivals: hasRivals ? outRivals : null,
      rivalMounts: hasRivals && event >= 0 ? mountEvents[event] : null,
      debris: hasDebris ? outDebris : null,
      frameCount: count,
      timeOffsetSec: -((count - 1) * (1 - u)) / 60,
    };
  }

  return {
    record,
    sample,
    clear,
    getCount: () => count,
    getCapacity: () => cap,
  };
}
