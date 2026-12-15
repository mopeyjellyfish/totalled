// The atlas and vertex tints are shared between all garages, race cars and
// replays. Only the body deformation uniforms belong to an individual car.
import { getEvalDeformFn, cloneToNodeMaterial } from '../tsl-deform.mjs';

export async function loadCoachFinish(T, loadTexture) {
  const [map, normalMap, orm] = await Promise.all(['albedo', 'normal', 'orm'].map(async name => {
    const key = 'textures/vehicles/shared/coach-' + name + '.webp';
    const texture = await loadTexture(key);
    // Keep the Sculta GLB UVs in the original 1024² coordinate space.
    // Stitched grips, fitted dash trim and armour occupy 128 rows each.
    texture.flipY = false;
    texture.repeat.y = 1024 / 1408;
    texture.updateMatrix();
    texture.anisotropy = 4;
    if (name === 'albedo') texture.colorSpace = T.SRGBColorSpace;
    return texture;
  }));
  return new T.MeshStandardMaterial({
    name: 'Coachwork', vertexColors: true, map, normalMap, normalScale: new T.Vector2(.5, .5),
    roughness: 1, metalness: 1, roughnessMap: orm, metalnessMap: orm, aoMap: orm,
  });
}

export function mountCoachwork(body, source, material) {
  for (const original of source.children) {
    const part = original.clone();
    const owner = part.name.slice('Coach_'.length);
    part.receiveShadow = true;
    part.material = material;
    body.add(part);
    if (owner === 'Cabin' || owner === 'Shell' || owner === 'Wipers') continue;
    // Bake coordinates are in shell space. Preserve them when switching
    // into the live hinge, engine mount or solid axle's local space.
    const joint = body.getObjectByName(owner);
    if (!joint) throw new Error('No Sculta mount for ' + owner);
    joint.attach(part);
  }
}

export function deformCoachwork(T, TSL, root, bank) {
  const shell = root.getObjectByName('Coach_Shell');
  const cabin = root.getObjectByName('Coach_Cabin');
  if ((!shell && !cabin) || !TSL || !bank) return;
  root.updateWorldMatrix(true, true);
  const rootInv = root.matrixWorld.clone().invert();
  const rot = new T.Matrix4().makeRotationX(Math.PI / 2);
  const { Fn, If, int, positionLocal, uniform, vec4, float } = TSL;
  const deform = getEvalDeformFn(TSL, bank);
  const patch = (mesh, innerFlag) => {
    if (!mesh) return null;
    // Preserve the undeformed atlas material for rigid cabin controls & guards mounted later.
    if (mesh === cabin && !mesh.userData.coachFinish) mesh.userData.coachFinish = mesh.material;
    const material = cloneToNodeMaterial(T, mesh.material);
    const meshToBody = rot.clone().multiply(rootInv).multiply(mesh.matrixWorld);
    const forward = uniform(meshToBody);
    const inverse = uniform(meshToBody.clone().invert());
    material.positionNode = Fn(() => {
      const pos = positionLocal.toVar();
      If(bank.uNodeCount.greaterThan(int(0)).or(bank.uImpCount.greaterThan(int(0))), () => {
        const p = forward.mul(vec4(positionLocal, 1)).xyz;
        pos.assign(inverse.mul(vec4(p.add(deform(p, float(innerFlag))), 1)).xyz);
      });
      return pos;
    })();
    mesh.material = material;
    return material;
  };
  const shellMat = patch(shell, 0);
  // Deform inner cabin framing & cargo ribs with innerFlag=1 (1.06x recess) so rigid interior
  // bows never poke outside dented side walls while staying untouched at rest.
  const cabinMat = patch(cabin, 1);
  if (shellMat && cabinMat) {
    const origDispose = shellMat.dispose.bind(shellMat);
    shellMat.dispose = () => {
      origDispose();
      cabinMat.dispose();
    };
  }
  return shellMat ?? cabinMat;
}

// Shared kit geometry is also used by the other five cars. Cache the UVs
// by source and dye so a livery change never edits another driver's seats.
const fabricCache = new WeakMap();
const grip = {
  'asti-89': 0, 'dune-viper-92': 0, // suede
  'ironclad-v8': 1, 'bison-v8-74': 1, // saddle leather
  'sierra-4x4': 2, 'valkyrie-85': 3, // moulded and perforated
};
export function upholster(T, mesh, material, tint, tile, wheelModel) {
  if (!material) return;
  const strip = grip[wheelModel];
  const key = tile + '-' + tint + '-' + strip;
  const source = mesh.geometry;
  let cache = fabricCache.get(source);
  if (!cache) fabricCache.set(source, cache = new Map());
  if (!cache.has(key)) {
    const g = source.clone();
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    const pos = g.getAttribute('position');
    const normal = g.getAttribute('normal');
    const major = mesh.name === 'TourRim' ? .159 : .151;
    const dx = Math.max(1e-5, max.x - min.x);
    const dy = Math.max(1e-5, max.y - min.y);
    const dz = Math.max(1e-5, max.z - min.z);
    const uv = new T.BufferAttribute(new Float32Array(pos.count * 2), 2);
    const colors = new T.BufferAttribute(new Uint8Array(pos.count * 3), 3, true);
    const dye = new T.Color(tint);
    for (let j = 0; j < pos.count; j++) {
      const x = pos.getX(j), y = pos.getY(j), z = pos.getZ(j);
      if (strip !== undefined) {
        const radius = Math.hypot(y, z);
        if (radius > .1) {
          // Eight mirrored sections on the 64-segment rim. Fold at a ring
          // vertex so no triangle ever crosses into the hub or a badge.
          const arc = Math.atan2(z, y) * (4 / Math.PI);
          const u = Math.abs(arc - 2 * Math.round(arc * .5));
          const v = Math.atan2(Math.abs(x), radius - major) / Math.PI;
          uv.setXY(j, (256 * strip + 8 + u * 240) / 1024, 1 + (7 + v * 114) / 1024);
          // Polished patches at 10 and 2 follow the rotating rim. The
          // seam and the inside of the grip stay in the wheel's shadow.
          const gripWear = Math.max(0, 1 - Math.abs(Math.abs(arc) - 1.28) * 1.65);
          const light = .63 + .38 * (1-v) + gripWear * .44;
          colors.setXYZ(j, dye.r * light, dye.g * light, dye.b * light);
          continue;
        }
      }
      let u = (z - min.z) / dz;
      let v = (max.y - y) / dy;
      // Flat faces on the dash top and returns used to sample a single
      // line of vinyl. Select their local plane, leaving lettering alone.
      if ((tile < 4 || tile >= 16) && normal) {
        const nx = Math.abs(normal.getX(j));
        const ny = Math.abs(normal.getY(j));
        const nz = Math.abs(normal.getZ(j));
        if (ny > nx && ny > nz) v = (max.x - x) / dx;
        else if (nz > nx && nz >= ny) u = (x - min.x) / dx;
      }
      if (tile >= 20) {
        // Exposed metal is lit by the scene without the dash cavity gradient.
        uv.setXY(j, ((tile % 4)*256 + 7 + 242*u)/1024, (1280 + 7 + 114*v)/1024);
        colors.setXYZ(j, dye.r, dye.g, dye.b);
        continue;
      }
      // Small steering pad badges use only the upper wordmark, keeping
      // the smaller technical lettering on the large passenger plaque.
      if (tile >= 16) {
        // Trim follows local panel axes. Darken the lower returns and the
        // back of the dash where light is blocked by the windscreen rail.
        uv.setXY(j, ((tile % 4)*256 + 7 + 242*u)/1024, (1152 + 7 + 114*v)/1024);
        const top = (y-min.y)/dy;
        let light = .44 + .41*top + .15*(1-(x-min.x)/dx);
        if (mesh.name === 'Switches' && y > -.44) {
          // The three Sculta knobs have 38 mm OD and 61 mm pitch. Map
          // the turned end faces individually and shade the recessed cut
          // around the shaft. The toggle row below retains its own UVs.
          const lateral = z - Math.round(z / .061) * .061;
          if (normal.getX(j) < -.7) {
            uv.setXY(j, (640 + lateral*3000)/1024, (1216 - (y+.413)*2800)/1024);
          }
          light = x < .387 ? 1.52 : x < .400 ? .98 : .5;
        }
        colors.setXYZ(j, dye.r*light, dye.g*light, dye.b*light);
        continue;
      }
      const row = Math.floor(tile / 4);
      const tileV = tile >= 10 ? .158 + .452 * v : .025 + .95 * v;
      uv.setXY(j, (tile % 4 + .025 + .95 * u) * .25, (row + tileV) * .25);
      colors.setXYZ(j, dye.r, dye.g, dye.b);
    }
    g.setAttribute('uv', uv);
    g.setAttribute('color', colors);
    cache.set(key, g);
  }
  mesh.geometry = cache.get(key);
  mesh.material = material;
}

// The physics history retains 24 pressure marks. Never let older scuffs
// use up every shader slot and hide a later, much deeper strike. Reuse
// this scratch space between damage revisions instead of sorting tuples.
export function strongestOffsets(limit) {
  const offsets = new Uint32Array(limit);
  const scores = new Float64Array(limit);
  return (data, stride, minimum = 0) => {
    if (!Number.isInteger(stride) || stride < 6) throw new RangeError('Invalid deformation stride');
    let used = 0;
    for (let base = 0; base + stride <= data.length; base += stride) {
      const x = data[base + 3], y = data[base + 4], z = data[base + 5];
      const score = x * x + y * y + z * z;
      if (!(score > minimum) || (used === limit && score <= scores[limit - 1])) continue;
      let slot = Math.min(used, limit - 1);
      while (slot > 0 && score > scores[slot - 1]) {
        scores[slot] = scores[slot - 1];
        offsets[slot] = offsets[slot - 1];
        slot--;
      }
      offsets[slot] = base;
      scores[slot] = score;
      if (used < limit) used++;
    }
    return offsets.subarray(0, used);
  };
}
