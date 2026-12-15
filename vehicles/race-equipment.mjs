import { crownGlass, prepareWindscreen, finishWindscreen } from './glazing.mjs';
import { mountInstruments } from './instruments.mjs';
import { upholster } from './coachwork.mjs';
import { batchStaticMeshesByMaterial } from '../engine/static-batcher.mjs';
import { computeTyreBulgeM, evalDeformField, MAX_TYRE_BULGE_M } from '../tsl-deform.mjs';
// Sculta modules use local +X forward, +Y up and +Z starboard after GLB export.
// The historical part IDs are the wire contract shared with the damage solver.
const hinges = {
  Door_FL: [0.66, 0.7, -0.726],
  Door_FR: [0.66, 0.695, 0.734],
  Door_RL: [-0.33, 0.7, -0.727],
  Door_RR: [-0.33, 0.695, 0.735],
  Bonnet: [0.81, 0.891, 0],
  Hatch: [-1.24, 1.326, 0],
};

function group(T, parent, name, x = 0, y = 0, z = 0) {
  const node = new T.Group();
  node.name = name;
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

// Scratch space belongs to one build. Keep intermediate midpoints in double
// precision, then copy only the live spans into independent mesh attributes.
class PanelBuffers {
  constructor() {
    this.capacity = 0;
    this.triangles = new Uint32Array(2048);
  }

  reserve(count) {
    if (count <= this.capacity) return;
    const capacity = Math.max(256, count, this.capacity * 2);
    for (const [name, stride] of [['points', 3], ['normals', 3], ['colors', 4], ['uv', 2]]) {
      const data = new Float64Array(capacity * stride);
      if (this.capacity) data.set(this[name]);
      this[name] = data;
    }
    for (const name of ['first', 'next', 'end']) {
      const data = new Uint32Array(capacity);
      if (this.capacity) data.set(this[name]);
      this[name] = data;
    }
    this.capacity = capacity;
  }
}

// CAD bevels give the shell a strong profile but leave flat faces with only
// corner vertices. Split long edges once at load so a mid-panel impact can
// form a local crease. Only the driven Rook needs this dense visual mesh.
export function dentSurface(T, geometry, guard = false, maxEdge = 0.155, scratch = new PanelBuffers()) {
  const attributes = geometry.attributes;
  const colorAttr = attributes.color;
  const colorSize = colorAttr?.itemSize ?? 3;
  let count = attributes.position.count;
  scratch.reserve(count);
  scratch.points.set(attributes.position.array);
  if (attributes.normal) scratch.normals.set(attributes.normal.array);
  if (attributes.uv) scratch.uv.set(attributes.uv.array);
  if (colorAttr) scratch.colors.set(colorAttr.array);
  // Each original point has only a few incident edges. Keep a short
  // adjacency list indexed by the lower endpoint, with the midpoint
  // itself as the link. Zero is never a newly allocated midpoint.
  scratch.first.fill(0, 0, count);
  let result = scratch.triangles;
  let written = 0;
  const limitSq = maxEdge * maxEdge;
  const distance = (a, b) => {
    const { points } = scratch;
    let d = 0;
    for (let i = 0; i < 3; i++) d += (points[3 * a + i] - points[3 * b + i]) ** 2;
    // Put more vertices on the shoulders of the bumper where the bow
    // becomes steep. Leave the rigid centre and outer brackets untouched.
    if (guard) {
      const az = points[3*a+2], bz = points[3*b+2];
      const lo = Math.min(az, bz), hi = Math.max(az, bz);
      if ((lo < .42 && hi > .22) || (lo < -.22 && hi > -.42)) d += 5 * (az - bz) ** 2;
    }
    return d;
  };
  function split(a, b, c, ab, bc, ca) {
    if (Math.max(ab, bc, ca) <= limitSq) {
      if (written + 3 > result.length) {
        scratch.triangles = new Uint32Array(result.length * 2);
        scratch.triangles.set(result);
        result = scratch.triangles;
      }
      result[written++] = a;
      result[written++] = b;
      result[written++] = c;
      return;
    }
    // Rotate the triangle and its edge lengths together. A shared edge
    // can reuse its length, but the bumper shoulder test must be run on
    // both new halves because either may cross the flat plate boundary.
    if (bc > ab && bc >= ca) {
      const from = a;
      a = b; b = c; c = from;
      bc = ca; ca = ab;
    } else if (ca > ab && ca > bc) {
      const from = c;
      c = b; b = a; a = from;
      ca = bc; bc = ab;
    }
    const lo = Math.min(a, b), hi = Math.max(a, b);
    let m = scratch.first[lo];
    while (m && scratch.end[m] !== hi) m = scratch.next[m];
    if (!m) {
      m = count++;
      if (count > scratch.capacity) scratch.reserve(count);
      scratch.first[m] = 0;
      scratch.next[m] = scratch.first[lo];
      scratch.first[lo] = m;
      scratch.end[m] = hi;
      const { points, normals, colors, uv } = scratch;
      if (attributes.uv) {
        uv[m*2] = (uv[a*2] + uv[b*2]) * .5;
        uv[m*2+1] = (uv[a*2+1] + uv[b*2+1]) * .5;
      }
      for (let k = 0; k < 3; k++) {
        points[3*m+k] = .5 * (points[3*a+k] + points[3*b+k]);
        if (attributes.normal) normals[3*m+k] = .5 * (normals[3*a+k] + normals[3*b+k]);
      }
      if (colorAttr) {
        for (let k = 0; k < colorSize; k++) {
          colors[colorSize*m+k] = .5 * (colors[colorSize*a+k] + colors[colorSize*b+k]);
        }
      }
    }
    const mc = distance(m, c);
    split(a, m, c, distance(a, m), mc, ca);
    split(m, b, c, distance(m, b), bc, mc);
  }
  const index = geometry.index?.array;
  if (index) {
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i+1], c = index[i+2];
      split(a, b, c, distance(a,b), distance(b,c), distance(c,a));
    }
  } else {
    const vertCount = attributes.position.count;
    for (let i = 0; i + 2 < vertCount; i += 3) {
      split(i, i+1, i+2, distance(i,i+1), distance(i+1,i+2), distance(i+2,i));
    }
  }
  const { points, normals, colors, uv } = scratch;
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(points.subarray(0, count*3), 3));
  if (attributes.normal) g.setAttribute('normal', new T.Float32BufferAttribute(normals.subarray(0, count*3), 3));
  if (colorAttr) {
    // Single pieces use normalized byte tints (RGB or RGBA). Batching multiple panels
    // resolves them to linear float colors. Retain exact itemSize & encoding.
    const { array, normalized } = colorAttr;
    g.setAttribute('color', new T.BufferAttribute(new array.constructor(colors.subarray(0, count*colorSize)), colorSize, normalized));
  }
  if (attributes.uv) g.setAttribute('uv', new T.Float32BufferAttribute(uv.subarray(0, count*2), 2));
  const Index = count > 65535 ? Uint32Array : Uint16Array;
  g.setIndex(new T.BufferAttribute(new Index(result.subarray(0, written)), 1));
  if (attributes.normal) g.normalizeNormals();
  return g;
}

// A vehicle owns its deforming positions and normals. The topology of
// the welded assembly can be stamped once across the entire fleet.
const guardPanels = new WeakMap();
const guardAssemblies = new WeakMap();
const plateFinish = new Map();
for (const [tile, tint, pieces] of [
  [20,0xadb2bc,'Light BoxRail Blade WingClamps TowFoot RearLoop Step RubRail Plate CrashRail Slider WingReturns BladeReturns ShieldTruss SillBrace RearCross RallyHoop TouringHoop UtilityHoop DesertHoop DepotHoop AeroHoop'],
  [20,0x686b73,'TubeCollars Ribs EndShoes CornerFolds EyeTabs Saddles RockerCap BladeCrown LowerFlange AeroFins Bull Edge CornerCaps'],
  [20,0xe0ddda,'Skid BoxSkin CheekSkin BladeLugs TailGussets SillWeb RockerGrip'],
  [21,0xffffff,'SkidLip SkidLocks Bolts WingStuds BoxLip WingRivets BoxPins WinchLugs NickelBlade ReturnBolts SillStuds ShieldShims WearStrip BladePins CheekLips CheekPins CornerBeads CornerPins BladeLocks ClevisPin TowRing StepTreads TailPins TailCollars SaddleStuds SillStep RockerPins RockerBolts Cleats'],
  [22,0xffffff,'TubeBands BladeStripes TailShoe'],
  [23,0xfff6ee,'BoxScreen CheekScreen RockerScreen CrownMesh'],
]) {
  for (const name of pieces.split(' ')) plateFinish.set(name,{tile,tint});
}

// Rust reports permanent front bend in metres. Fit a smooth bow between
// the frame horns at z = ±0.42 m. Small parts follow the same curve so the
// brace, fasteners and lip stay on the panel. Never edit the shared kit.
function guardBow(T, mounts) {
  const panels = [];
  const scratch = new PanelBuffers();
  for (const mount of mounts) {
    for (const mesh of mount.children) {
      if (!mesh.isMesh) continue;
      const source = mesh.geometry;
      let panel = guardPanels.get(source);
      if (!panel) {
        const geometry = dentSurface(T, source, true, 0.155, scratch);
        const { position, normal } = geometry.attributes;
        const weights = new Float32Array(position.count);
        const slopes = new Float32Array(position.count);
        for (let i = 0; i < position.count; ++i) {
          // Leave a flat land under the 396 mm steel tag. A continuously
          // curved bumper used to pass through both studs in a second hit.
          const z = position.getZ(i);
          const t = Math.min(1, Math.max(0, (Math.abs(z) - .22) / .2));
          weights[i] = 1 - t * t * (3 - 2 * t);
          slopes[i] = -Math.sign(z) * 30 * t * (1 - t);
        }
        geometry.computeBoundingSphere();
        geometry.boundingSphere.radius += .18;
        panel = { geometry, weights, slopes, rest: position.array, original: normal.array };
        guardPanels.set(source, panel);
      }
      mesh.geometry = panel.geometry.clone();
      const { position, normal } = mesh.geometry.attributes;
      panels.push({ ...panel, mount, position, normal, last: 0 });
    }
  }
  return (depth) => {
    for (const panel of panels) {
      if (panel.last === depth || !panel.mount.visible) continue;
      const { position, normal, rest, original, weights, slopes } = panel;
      if (depth === 0) {
        position.array.set(rest);
        normal.array.set(original);
      } else {
        for (let i = 0; i < position.count; ++i) {
          const offset = i * 3;
          position.array[offset] = rest[offset] - depth * weights[i];
          // Inverse transpose of the local shear. The shader normalises it.
          normal.array[offset + 2] = original[offset + 2] + depth * slopes[i] * original[offset];
        }
      }
      position.needsUpdate = normal.needsUpdate = true;
      panel.last = depth;
    }
  };
}

export function rigRook(T, root, layout, dense = false) {
  const scratch = new PanelBuffers();
  const tag = (node) => {
    node.userData.part_id = 'asti.asset07/' + node.name;
    return node;
  };
  root.userData.modularArmor = true;
  root.userData.wheelLayout = layout;
  const owners = Object.entries(hinges).map(([key, pos]) => tag(group(T, root, key, ...pos)));
  const bumpers = [
    tag(group(T, root, 'Bumper_Front', 1.63, 0.43)),
    tag(group(T, root, 'Bumper_Rear', -1.7, 0.43)),
  ];
  const engine = tag(group(T, root, 'Engine_Transverse', 1.242, 0.499));
  const screen = group(T, root, 'Glazing', 0.522, 1.123, 0);
  const glazing = new T.MeshPhysicalMaterial({
    color: 0x182128,
    roughness: 0.115,
    metalness: 0.09,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: T.FrontSide,
    clearcoat: 0.9,
  });
  for (const mesh of [...root.children]) {
    if (!mesh.isMesh) continue;
    tag(mesh);
    const shared = mesh.geometry;
    if (dense && (
      /_Outer$|_Hem$|_Liner$|Body_Fixed_Skin|Roof$|_Cover_Skin$|Windscreen_Glass/.test(mesh.name) ||
      /Nose_(Apron|Brow|Intakes|Grille|Fins)|Tail_(Valance|RubStrip)|Roof_Accent/.test(mesh.name) ||
      /Bonnet_(Accent|Pressings)|Door_.._(Accent|Waist|Belt)|Pillars_|Quarter_/.test(mesh.name)
    )) {
      mesh.geometry = dentSurface(T, mesh.geometry, false, 0.155, scratch);
    }
    if (mesh.material.name === 'oxblood') mesh.material.name = 'Hero_Body_Paint';
    if (mesh.name === 'Nose_Lamps') mesh.material.name = '07c | Headlamp Fluted Glass';
    if (mesh.material.name === 'saffron') mesh.material.name = 'Safety trim';
    if (mesh.name.endsWith('_Glass')) {
      mesh.material = glazing;
      if (!dense || mesh.name !== 'Windscreen_Glass') mesh.geometry = mesh.geometry.clone();
      if (mesh.name === 'Windscreen_Glass' && T.MeshPhysicalNodeMaterial && T.TSL) {
        prepareWindscreen(T, mesh.geometry);
        const front = new T.MeshPhysicalNodeMaterial({
          color: glazing.color, roughness: glazing.roughness, metalness: glazing.metalness,
          opacity: glazing.opacity, transparent:true, depthWrite:false,
        });
        finishWindscreen(T.TSL, front);
        mesh.material = front;
      } else crownGlass(mesh.geometry, mesh.name);
    }
    const parent = mesh.name.startsWith('Windscreen_')
      ? screen
      : mesh.name === 'Front_Cover_Skin'
        ? bumpers[0]
        : mesh.name === 'Rear_Cover_Skin'
          ? bumpers[1]
          : mesh.name.startsWith('Engine_')
            ? engine
            : owners.find((n) => mesh.name.startsWith(n.name + '_'));
    if (!parent) continue;
    parent.attach(mesh);
    // Sculta can instance opposite panels. Bake each into its own hinge space
    // before the per-vertex damage and glass systems acquire the geometry.
    mesh.updateMatrix();
    // Glass and subdivided panels already own independent vertex data.
    if (mesh.geometry === shared) mesh.geometry = shared.clone();
    mesh.geometry.applyMatrix4(mesh.matrix);
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.setScalar(1);
  }
  for (const key of ['FL', 'FR', 'RL', 'RR']) {
    const front = key[0] === 'F';
    // Reuse exported pivots. Older cached Sculta shells only have the panel meshes.
    const up = tag(
      root.getObjectByName('Upright_' + key) ??
      group(
        T,
        root,
        'Upright_' + key,
        front ? layout.frontX : layout.rearX,
        0.222,
        (front ? layout.frontHalfTrack : layout.rearHalfTrack) * (key[1] === 'L' ? -1 : 1),
      ),
    );
    tag(up.getObjectByName('Spin_' + key) ?? group(T, up, 'Spin_' + key));
  }
  root.updateMatrixWorld(true);
}

// Measurements at the bumper mounts, sill and roll hoop for each authored shell.
export const fits = {
  'asti-89': { nose: 2.064, tail: 2.055, width: 0.82, rail: 0.366, dash: 1, rpm: 7800, color: '#ffb637' },
  'ironclad-v8': { nose: 2.39, tail: 2.32, width: 0.95, rail: 0.423, dash: 1.12, rpm: 6200, color: '#ff7336' },
  'sierra-4x4': { nose: 2.55, tail: 2.48, width: 1, rail: 0.612, dash: 1.18, rpm: 4800, color: '#e4ca75' },
  'dune-viper-92': { nose: 1.92, tail: 1.86, width: 0.69, rail: 0.452, dash: 0.81, rpm: 8400, color: '#fbde45' },
  'bison-v8-74': { nose: 2.39, tail: 2.39, width: 1, rail: 0.486, dash: 1.21, rpm: 5000, color: '#6ce6cd' },
  'valkyrie-85': { nose: 2.19, tail: 2.07, width: 0.95, rail: 0.333, dash: 1.08, rpm: 8200, color: '#6dcaff' },
};

// Seat cloth, moulded pad, wheel leather and the painted or anodised
// fascia. The first four atlas tiles carry the metal, cast, vinyl and cloth
// roughness profiles. Mesh colours preserve one material across the cabin.
const cabinFinish = {
  'asti-89':       { seat: 0x2d2e33, pad: 0x26272b, rim: 0x292a2e, trim: 0xc2c4c0, face: 0x2c2e33, grain: 3 },
  'ironclad-v8':   { seat: 0x764125, pad: 0x7a4426, rim: 0x764023, trim: 0xcac6be, face: 0x764126, grain: 2 },
  'sierra-4x4':    { seat: 0x6a604a, pad: 0x51583e, rim: 0x262726, trim: 0x78765c, face: 0x4f553c, grain: 2 },
  'dune-viper-92': { seat: 0x2c2d31, pad: 0x7f868d, rim: 0x27282b, trim: 0xc66927, face: 0x52575e, grain: 3 },
  'bison-v8-74':   { seat: 0x6b4b34, pad: 0x8b5c39, rim: 0x4d3322, trim: 0xd8d0bc, face: 0x3e6f67, grain: 2 },
  'valkyrie-85':   { seat: 0x2a3d5a, pad: 0x25354e, rim: 0x253650, trim: 0xc2cbd6, face: 0x24344c, grain: 3 },
};

// The fifth hinged panel is the Rook bonnet. Even with both hinges
// attached, a broken latch or a dent can expose the motor in chase view.
export function rookBayExposed(state) {
  if (!(state?.doorCount > 4 && state.doorStride >= 3 && state.doors)) return false;
  const b = 4 * state.doorStride;
  return state.doors[b] > 0 && (state.doors[b+1] !== 7 || state.doors[b+2] > 0);
}

export function mountEquipment(T, root, body, kit, manifest, defaultEye) {
  const fit = fits[manifest.id];
  const layout = manifest.wheelLayout;
  const isRook = root === body;
  // Keep the model-specific welded bumper and winch in Bruiser trim.
  const standardFront = body.getObjectByName('Bumper_Front');
  const standardRear = body.getObjectByName('Bumper_Rear');
  const [x, y, z] = manifest.driverEyeM ?? defaultEye;
  const tint = new T.MeshStandardMaterial({ color: fit.color, roughness: 0.45, metalness: 0.33 });
  const cabinNode = body.getObjectByName('Coach_Cabin');
  const finish = cabinNode?.userData.coachFinish ?? cabinNode?.material;
  const cabinStyle = cabinFinish[manifest.id];
  if (isRook && finish) {
    // The block bounds drive bonnet/grille contact. Retain its actual
    // vertices and use the same iron and steel as the bolted-on parts.
    for (const [part, color, tile] of [
      ['Engine_Block', 0x666363, 1], ['Engine_Cover', 0xb32f20, 1], ['Engine_Headers', 0xb4977c, 0],
    ]) {
      const mesh = body.getObjectByName(part);
      if (mesh) upholster(T, mesh, finish, color, tile);
    }
  }
  function add(parent, names) {
    for (const name of names.split(' ')) {
      const mesh = kit.getObjectByName(name).clone();
      if (mesh.material.name === 'saffron') mesh.material = tint;
      if (name === 'Sump' || name === 'Rocker') upholster(T, mesh, finish, 0x6f6a62, 1);
      if (name === 'Manifold') upholster(T, mesh, finish, 0xbb9a7f, 0);
      if (['Wishbone','TopArm','Carrier','RadiusLink'].includes(name)) upholster(T, mesh, finish, 0xb49e82, 1);
      if (['TieRod','Cardan','Halfshaft','Damper'].includes(name)) upholster(T, mesh, finish, 0xc4b7a1, 0);
      if (name === 'Plenum') upholster(T, mesh, finish, 0xb6b4ad, 0);
      if (name === 'Upholstery') upholster(T, mesh, finish, cabinStyle.seat, cabinStyle.grain);
      if (name === 'Belts') upholster(T, mesh, finish, fit.color, 3);
      if (['Dash', 'Binnacle', 'Console'].includes(name)) {
        const leather = manifest.id === 'ironclad-v8' || manifest.id === 'bison-v8-74';
        const metal = manifest.id === 'dune-viper-92';
        const tone = metal && name !== 'Dash' ? cabinStyle.face : cabinStyle.pad;
        upholster(T, mesh, finish, tone, metal ? 18 : leather ? 17 : 19);
      }
      // The gauge pods sit below the overhang. Keep a warm edge on the
      // vintage chrome, satin nickel on the utility dash and darker race
      // bezels on the open cars. All share the existing brushed atlas.
      if (name.endsWith('Bezels')) {
        const rim = [0xa29d95, 0xe3d5b8, 0xb2ab9a, 0x89857c, 0xb2a797, 0x90a2b5];
        upholster(T, mesh, finish, rim[manifest.simSpecIndex], 18);
      }
      if (['HornBar', 'Fasteners', 'Stick'].includes(name)) upholster(T, mesh, finish, 0xd5cabe, 18);
      if (name === 'HubRing') upholster(T, mesh, finish, 0x3d3f44, 18);
      if (name === 'Switches') upholster(T, mesh, finish, 0xb9af9e, 18);
      if (['UtilitySpokes','VanSpokes','MainSleeves','AuxSleeves'].includes(name)) {
        upholster(T, mesh, finish, name === 'UtilitySpokes' ? 0x2a2c2b : 0x383635, 19);
      }
      if (name === 'Wheel' || name === 'TourRim') upholster(T, mesh, finish, cabinStyle.rim, 2, manifest.id);
      if (['Bucket', 'UtilityBoss', 'TourBoss', 'CoupeBoss', 'Knob'].includes(name)) {
        upholster(T, mesh, finish, cabinStyle.rim, 2);
      }
      if (name === 'Fascia') {
        const wood = manifest.id === 'ironclad-v8';
        upholster(T, mesh, finish, wood ? 0x98613d : cabinStyle.face, wood ? 16 : 19);
      }
      if (['DashTrim', 'CoupeSpokes', 'DesertSpokes', 'RoadSpokes', 'Spokes'].includes(name)) {
        const brushed = name === 'CoupeSpokes' || name === 'RoadSpokes' || name === 'Spokes' || name === 'DesertSpokes';
        upholster(T, mesh, finish, cabinStyle.trim, brushed ? 18 : 0);
      }
      if (['HeritageInset', 'UtilityInset', 'CoupeBadge'].includes(name)) {
        upholster(T, mesh, finish, 0xffffff, 10 + manifest.simSpecIndex);
        // The utility casting takes the same enamel strip as the touring
        // wheel. Match its aspect ratio while retaining the deeper backing.
        if (name === 'UtilityInset') mesh.scale.y = .54;
      }
      mesh.userData.raceEquipment = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
    return parent;
  }
  let powerUnit = null;
  let powerUnitRestX = 0;
  let powerUnitFrontEngined = false;
  if (!isRook && manifest.id !== 'dune-viper-92') {
    const mid = manifest.id === 'valkyrie-85';
    const cabOver = manifest.id === 'bison-v8-74';
    powerUnitRestX = mid ? -0.96 : cabOver ? 1.26 : layout.frontX;
    powerUnitFrontEngined = !mid;
    powerUnit = add(
      group(
        T,
        body,
        'Power unit',
        powerUnitRestX,
        fit.rail + (mid ? 0.064 : 0.115),
        0,
      ),
      'Sump Rocker Plenum Pulleys Manifold',
    );
    if (mid) powerUnit.scale.x = 0.78;
  }
  // Optical faces use local X across and Z down, as required by mirrors.mjs.
  const silver = new T.MeshStandardMaterial({
    name: 'Mirror',
    color: 0xb0c8da,
    metalness: 0.89,
    roughness: 0.108,
  });
  function mirror(key, holder, width, height) {
    // Match the moulding in race_equipment.py. Keep a regular bounding
    // rectangle for the reflection UVs, with local +Y facing the driver.
    const r = key === 'centre' ? .014 : .017;
    const shape = new T.Shape();
    for (const [i, [sx, sy]] of [[1,1],[-1,1],[-1,-1],[1,-1]].entries()) {
      shape.absarc(sx * (width/2 - r), sy * (height/2 - r), r, i*Math.PI/2, (i+1)*Math.PI/2);
    }
    const plate = new T.ShapeGeometry(shape, 3);
    const uv = plate.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i)/width + .5, uv.getY(i)/height + .5);
    const face = new T.Mesh(plate.rotateX(-Math.PI / 2), silver);
    face.userData.part_id = 'asti.cockpit/06.Optical plate.' + key;
    face.quaternion.setFromRotationMatrix(
      new T.Matrix4().makeBasis(new T.Vector3(0, 0, 1), new T.Vector3(-1, 0, 0), new T.Vector3(0, -1, 0)),
    );
    face.position.x = -0.003;
    holder.add(face);
  }
  // Keep the mirror inboard of the raked mesh on the fastback and van.
  // Position the fastener on the header, below the outer skin. The buggy
  // mirror bolts through the forward cross-tube instead.
  const [reach, rise, lateral, stalk] = [
    [.495, .089, 0, .8],
    [.257, .047, -.065, .67],
    [.338, .089, 0, 1.45],
    [.39, .089, -.065, 1.32],
    [.33, .089, -.065, 1.79],
    [.321, .043, -.065, .49],
  ][manifest.simSpecIndex];
  const header = add(group(T, body, 'Interior mirror', x + reach,
    y + rise, lateral), 'MirrorCase MirrorFoot');
  const foot = header.getObjectByName('MirrorFoot');
  foot.scale.y = stalk;
  if (manifest.id === 'sierra-4x4' || manifest.id === 'bison-v8-74') foot.rotation.z = .45;
  header.rotation.y = -0.267;
  mirror('centre', header, 0.248, 0.066);
  // Anchor just under the door beltline or, on the buggy, in the padded
  // forward hoop. Points are in body space with positive half-width.
  const [mountX, mountY, halfWidth] = [
    [.585, .796, .784],
    [.325, .842, .858],
    [.77, 1.237, .934],
    [.462, 1.045, .544],
    [1.585, 1.278, .93],
    [.496, .788, .798],
  ][manifest.simSpecIndex];
  for (const s of [-1, 1]) {
    const holder = add(
      group(T, body, 'Wing mirror', isRook ? 0.51 : x + 0.614, y - 0.175, s * (fit.width + 0.093)),
      'WingCase',
    );
    const stalk = add(group(T, holder, 'Foot'), 'WingFoot');
    holder.rotation.y = s < 0 ? .34 : -.51;
    // Keep the live lens orientation and stretch the moulded boot from
    // its pivot in the case to the exact attachment under each skin.
    const pivot = new T.Vector3(.06, 0, 0);
    const arm = new T.Vector3(0, -.062, -.15);
    const to = new T.Vector3(mountX, mountY, s*halfWidth)
      .sub(holder.position).applyQuaternion(holder.quaternion.clone().invert()).sub(pivot);
    stalk.scale.setScalar(to.length() / arm.length());
    stalk.quaternion.setFromUnitVectors(arm.normalize(), to.normalize());
    stalk.position.copy(pivot).sub(pivot.multiply(stalk.scale).applyQuaternion(stalk.quaternion));
    mirror(s < 0 ? 'left' : 'right', holder, 0.181, 0.098);
    if (isRook) {
      holder.userData.part_id = 'asti.cockpit/06.Mirror pivot.' + (s < 0 ? 'left' : 'right');
      body.getObjectByName(s < 0 ? 'Door_FL' : 'Door_FR').attach(holder);
    }
  }
  const cabin = group(T, body, 'Interior', x, y, 0);
  const dash = add(group(T, cabin, 'Dashboard'), 'Dash Fascia DashTrim Console Switches');
  dash.scale.z = fit.dash;
  if (manifest.id === 'bison-v8-74' || manifest.id === 'sierra-4x4' || manifest.id === 'ironclad-v8') {
    // Keep the driver-facing edge at 488 mm while fitting the dash depth cleanly
    // behind each vehicle's raked windscreen so the pad never protrudes onto the cowl.
    const pad = dash.getObjectByName('Dash');
    pad.scale.x = manifest.id === 'bison-v8-74' ? .35 : manifest.id === 'sierra-4x4' ? .44 : .56;
    if (manifest.id === 'bison-v8-74') {
      // Only the centre bridge is rigid. The outer 250 mm and vents
      // share the door jambs' node displacement in the Sculta shell.
      for (const name of ['Dash','Fascia','DashTrim']) dash.getObjectByName(name).scale.z = .74;
    }
    pad.position.x = .488 * (1 - pad.scale.x);
  }
  // Both seats and harnesses are packed into the rigid cabin draw.
  // Keep the shared kit fallback for rigs built without coachwork.
  if (!finish) {
    for (const side of [-1, 1]) {
      add(group(T, cabin, 'Race seat', 0, 0, z * side), 'Bucket Upholstery Belts Buckles');
    }
  }
  const controls = add(group(T, cabin, 'Instruments', 0, 0, z), 'Binnacle');
  const updateDials = mountInstruments(T, controls, kit, fit, manifest.id, add, z);
  const steeringParts = {
    'ironclad-v8': 'TourRim RoadSpokes TourBoss HornBar HeritageInset',
    'bison-v8-74': 'TourRim VanSpokes TourBoss UtilityInset',
    'sierra-4x4': 'Wheel UtilitySpokes UtilityBoss UtilityInset',
    'dune-viper-92': 'Wheel DesertSpokes IndexStripe Horn HubRing Fasteners DesertButtons DesertCaps',
    'valkyrie-85': 'Wheel CoupeSpokes CoupeBoss CoupeBadge',
  };
  const wheel = add(group(T, controls, 'Steering', 0.337, -0.269, 0),
    steeringParts[manifest.id] ?? 'Wheel Spokes IndexStripe Horn HubRing Fasteners RallyButtons RallyCaps');
  wheel.rotation.order = 'ZXY';
  wheel.rotation.z = -0.18;
  const shift = add(group(T, cabin, 'Gear lever', 0.18, -0.516, 0), 'Stick Knob');
  const rubber = ['sierra-4x4', 'bison-v8-74'].includes(manifest.id);
  const pedals = [0.102, 0, -0.102].map((offset) => {
    const axis = group(T, controls, 'Foot lever', .607, -.47, offset);
    add(axis, rubber ? 'RubberPedal' : 'Pedal');
    // Keep the common name for instancing, replay and camera culling.
    axis.children[0].name = 'Pedal';
    return axis;
  });
  const hoop = add(group(T, cabin, 'Roll hoop', -0.34), 'Hoop');
  hoop.scale.z = fit.dash;
  const hoopRestPos = hoop.position.clone();
  const hoopRestScale = hoop.scale.clone();
  const brace = add(group(T, hoop, 'Gussets'), 'Brace');
  // Level colours are independent of body paint and are backed up by a
  // countable pattern, visible even when racing the same livery in poor light.
  const bands = [0xf3efda, 0xffb017, 0xff481a].map(
    (color) =>
      new T.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.105,
        roughness: 0.39,
        metalness: 0.25,
      }),
  );
  const plates = [];
  function gradePlate(parent, x, y, z, yaw = 0) {
    const mount = add(group(T, parent, 'Armour ID', x, y, z), 'TagBacking TagStuds');
    mount.rotation.y = yaw;
    const stripe = add(mount, 'Bars1').getObjectByName('Bars1');
    plates.push(stripe);
    return mount;
  }
  // Join hardware only within one moving member. The atlas gives zinc,
  // mill scale, mesh and safety paint a single shared draw per assembly.
  function forge(parent, names, side=-1) {
    const first = names.split(' ')[0];
    if (!finish) {
      add(parent,names);
      if (side>0) for (const mesh of parent.children) mesh.rotation.y=Math.PI;
      return parent;
    }
    const seed = kit.getObjectByName(first).geometry;
    let templates = guardAssemblies.get(seed);
    if (!templates) guardAssemblies.set(seed, templates=new Map());
    let geometry = templates.get(names);
    if (!geometry) {
      const parts = add(new T.Group(),names);
      for (const mesh of parts.children) {
        const {tile,tint} = plateFinish.get(mesh.name);
        upholster(T, mesh, finish, tint, tile);
      }
      const merged = batchStaticMeshesByMaterial(T,parts);
      geometry = merged.createdMeshes[0]?.geometry ?? parts.children[0].geometry;
      templates.set(names,geometry);
    }
    const mesh = new T.Mesh(geometry,finish);
    mesh.name = first;
    // Distant opponents bake every rigid fitting into one untextured draw.
    mesh.userData.farSteel = new T.Color(0x50535a);
    mesh.userData.raceEquipment = true;
    mesh.receiveShadow = true;
    if (side>0) mesh.rotation.y=Math.PI;
    parent.add(mesh);
    return parent;
  }
  const front = group(T, body, 'Front guard', fit.nose, fit.rail);
  const rear = group(T, body, 'Rear guard', -fit.tail, fit.rail);
  rear.rotation.y = Math.PI;
  front.scale.z = rear.scale.z = fit.width / 0.84;
  // On the open-wheel car both guards must clear the steered tyre envelope.
  const buggy = manifest.id === 'dune-viper-92';
  if (buggy) front.scale.z = rear.scale.z = 0.615;
  const pickup = manifest.id === 'sierra-4x4';
  const light = forge(group(T, front, 'Interceptor'),
    'Light TubeCollars TubeBands' + (isRook || pickup ? ' Skid SkidLip SkidLocks' : ' SkidLip'));
  if (manifest.id === 'sierra-4x4') {
    // The guard bows in local coordinates. Bake each recovery eye into
    // that frame before subdivision, keeping the shared rear ring intact.
    for (const side of [-1,1]) {
      add(light, 'TowRing');
      const eye = light.children.at(-1);
      eye.geometry = eye.geometry.clone().translate(-.051, 0, 0)
        .rotateY(Math.PI/2).translate(.033, .013, side*.377);
    }
  }
  const cradle = [
    'RallyHoop', 'TouringHoop NickelBlade', 'UtilityHoop WinchLugs',
    'DesertHoop', 'DepotHoop WinchLugs', 'AeroHoop AeroFins',
  ][manifest.simSpecIndex];
  const bar = forge(group(T, front, 'Bruiser'),
    'BoxRail BoxScreen BoxSkin BoxLip BoxPins WingClamps WingStuds WingReturns WingRivets ' + cradle);
  const bull = forge(group(T, front, 'Rad guard'), 'Bull');
  const blade = forge(group(T, front, 'Wedge'),
    'Blade Ribs WearStrip BladePins EndShoes CheekSkin CheekScreen CheekLips CheekPins ' +
    'BladeLugs BladeStripes BladeLocks CornerFolds CornerBeads CornerPins Edge ' +
    'BladeCrown CrownMesh BladeReturns ReturnBolts');
  // Keep the exposed lamps and radiator clear on the two open frames.
  // The wedge slope and ID backing share this scale through the impact.
  const wedgeHeight = buggy ? .73 : pickup ? .78 : 1;
  if (buggy || pickup) {
    blade.scale.z = bull.scale.z = pickup ? .9 : .94;
    bar.scale.y = .85;
  }
  blade.scale.y = wedgeHeight;
  bull.scale.y = wedgeHeight * (buggy || pickup ? .86 : 1);
  const bendGuard = guardBow(T, [light, bar, bull, blade]);
  const step = forge(group(T, rear, 'Reinforced beam'), 'Step StepTreads TailShoe TailPins CornerCaps');
  const bridge = forge(group(T, rear, 'Hatch guard'), 'BoxRail RearLoop TailGussets TailCollars RearCross CornerCaps');
  const marker = gradePlate(front, 0.053, 0, 0);
  gradePlate(rear, 0.076, 0, 0);
  const tow = forge(group(T, rear, 'Tow bracket'), 'TowFoot TowRing EyeTabs ClevisPin');
  const cheeks = forge(group(T, front, 'Corner guards'), 'CornerCaps');
  const sides = [-1, 1].map((side) => {
    const length = layout.frontX - layout.rearX - 2 * layout.radiusM - 0.25;
    const rail = forge(
      group(T, body, 'Sill guard', (layout.frontX + layout.rearX) / 2, fit.rail - 0.039, side * fit.width),
      'RubRail Saddles SaddleStuds', side,
    );
    rail.scale.x = length / 1.64;
    const plate = forge(group(T, rail, 'Doubler', 0, 0, side*.028),
      'Plate SillWeb SillStuds SillStep Slider', side);
    const shield = forge(group(T, rail, 'Rocker shield', 0, 0, side*.028),
      'Plate RockerGrip RockerScreen RockerPins SillStep ShieldTruss ShieldShims LowerFlange', side);
    const upper = forge(group(T, rail, 'Nerf bar', 0, 0, side*.064),
      'CrashRail RockerCap RockerBolts', side);
    const crossbar = forge(group(T, rail, 'Cross brace', 0, 0, side * 0.087), 'SillBrace');
    const badge = gradePlate(rail, -0.173, 0.011, side * 0.057, (-side * Math.PI) / 2);
    // Retain the visible race number above the truss on the low coupes.
    rail.scale.y = [.72,.68,.99,.53,1,.56][manifest.simSpecIndex];
    return { rail, plate, shield, upper, crossbar, badge, side,
      centreX: rail.position.x, lengthScale: rail.scale.x };
  });
  // Pickups use solid beams. The beam meshes are authored in body coordinates,
  // so pivot each one about its axle centre before applying differential travel.
  const beams = [];
  for (const [name, axleX, first] of [['Beam_Front', layout.frontX, 0], ['Beam_Rear', layout.rearX, 2]]) {
    const mesh = body.getObjectByName(name);
    if (!mesh) continue;
    const pivot = group(T, mesh.parent, name + '_Pivot', axleX, layout.radiusM);
    pivot.attach(mesh);
    beams.push({ pivot, first });
  }
  // Match the Sculta body-space pivot centres in Body.subframes and
  // Body.driveline. The raised game body has an offset from its hubs.
  const [seat, lowerY, diffY, rackY] = [
    [.298,.167,.194,.203], [.358,.211,.203,.228], [0,0,0,0],
    [.391,.357,.292,.408], [.403,.260,.257,.281], [.358,.167,.177,.207],
  ][manifest.simSpecIndex];
  const bodyY = isRook ? 0 : body.position.y;
  const upAxis = new T.Vector3(0, 1, 0);
  const delta = new T.Vector3();
  const back = new T.Vector3(0, 0, -1);
  const toward = new T.Vector3(0, 0, 1);
  const flip = new T.Quaternion(0, 1, 0, 0);
  const corners = ['FL', 'FR', 'RL', 'RR'].map((key) => {
    const upright = root.getObjectByName('Upright_' + key);
    const spin = upright.getObjectByName('Spin_' + key);
    const s = key[1] === 'L' ? 1 : -1;
    const front = key[0] === 'F';
    const { x, y, z } = upright.position;
    // Put the spring on the inner lug, clear of the swept tyre sidewall.
    const inset = s * (layout.widthM * .47 + (buggy ? .022 : .064));
    const link = group(T, root, 'Suspension ' + key, x, y, z + inset);
    // The wedge slopes down over the front damper caps. Keep the full
    // suspension travel, but locate the shorter strut tower below that panel.
    // On the buggy, seat the top cap inside the Shock_Towers hoop at rest.
    const lowNose = manifest.id === 'valkyrie-85' && front;
    const height = buggy ? .552 : layout.maxBumpM + (lowNose ? .167 : .229);
    const top = new T.Vector3(x, y + height, z + inset + s * (buggy ? .294 : .078));
    const arms = [];
    function arm(part, h, fore, width, height) {
      const piece = add(group(T, link, part, fore, h), part);
      const restAnchor = new T.Vector3(x + fore, bodyY + height, -s * width);
      const anchor = restAnchor.clone();
      // Rotate each ball seat about the upright. Neither its hub radius
      // nor its tyre clearance should change as steering lock increases.
      const fork = part === 'Wishbone' || part === 'TopArm';
      if (fork) piece.matrixAutoUpdate = false;
      arms.push({piece, anchor, restAnchor, fork, joint:new T.Vector3(fore,h,0)});
    }
    if (!beams.length) {
      arm('Wishbone', -.045, 0, seat, lowerY);
      if (buggy) arm('TopArm', .084, 0, .391, .484);
      if (front) arm('TieRod', .012, -.115, .323, rackY);
      if (!front || isRook) arm('Halfshaft', 0, 0, .149, diffY);
    }
    // The carrier spans from the damper foot to the inboard brake hat.
    const carrier = add(group(T,upright,'Carrier mount',0,0,inset),'Carrier');
    carrier.scale.z = (Math.abs(inset) - .035) / .092;
    if (s < 0) carrier.rotation.x = Math.PI;
    const shock = add(group(T, link, 'Coilover'), 'Damper Spring Piston');
    const spring = shock.getObjectByName('Spring');
    if (buggy) spring.material = bands[2];
    const piston = shock.getObjectByName('Piston');
    const brakeScale = layout.radiusM / .31;
    // The disc follows wheel spin. The caliper follows steering and camber only.
    add(group(T, upright, 'Brakes', 0, 0, s * .035), 'Caliper').scale.setScalar(brakeScale);
    add(group(T, spin, 'Disc ' + key, 0, 0, s * .035), 'Rotor').scale.setScalar(brakeScale);
    return {link, arms, shock, piston, spring, upright, top, carrier, s,
      upper:top.clone(), seat:top.clone(), inset, buckle:0, bulge:0,
      last:new T.Vector3(Infinity,0,0), rotation:new T.Quaternion()};
  });
  // A rigid pinion moves with each beam. The slip yoke changes length
  // and angle to meet the fixed transfer box. Put these pivots under a
  // suspension link so rival LOD and hardware instancing track them too.
  for (const beam of beams) {
    const front = beam.first === 0;
    const bars = beam.bars = [];
    function shaft(part, side, offset, end) {
      const holder = corners[beam.first + side].link;
      const piece = add(group(T,holder,part),part);
      bars.push({piece, local:new T.Vector3(...offset), anchor:new T.Vector3(...end)});
    }
    if (front) shaft('Cardan',0,[-.18,.015,.22],[.571,.495,.116]);
    else shaft('Cardan',0,[.19,.018,0],[-.10,.495,0]);
    for (const sign of [-1,1]) {
      const side = sign === -1 ? 0 : 1;
      const x = front ? layout.frontX : layout.rearX;
      shaft('RadiusLink',side,[0,-.017,sign*.539],[x-.63,.546,sign*.449]);
      if (!front) shaft('RadiusLink',side,[0,.021,sign*.539],[x+.63,.546,sign*.449]);
    }
  }
  function fitLink(piece, anchor, origin, reverse, fork) {
    delta.subVectors(anchor,origin).sub(piece.position);
    if (fork) {
      // Keep each pair of bushings on its fixed longitudinal hinge line.
      // Rotating the fork as a single rod used to sweep the inboard eyes
      // by up to 40 mm at lock. Map its full-width base and apex instead.
      const p = piece.position, s = reverse ? -1 : 1;
      const inv = s / Math.max(.001, Math.hypot(delta.y, delta.z));
      piece.matrix.set(
        s, 0, -delta.x/.365, p.x,
        0, -delta.z*inv, -delta.y/.365, p.y,
        0, delta.y*inv, -delta.z/.365, p.z,
        0, 0, 0, 1,
      );
      piece.matrixWorldNeedsUpdate = true;
      return;
    }
    piece.scale.z = delta.length() / .365;
    // Do not cross the antipodal quaternion singularity at zero jounce.
    piece.quaternion.setFromUnitVectors(reverse ? toward : back, delta.normalize());
    if (reverse) piece.quaternion.multiply(flip);
  }
  // chassis_frame.rs orders front towers at 8/9 and rear quarter
  // arches at 26/27. Read the persistent frame displacement even on
  // parked wheels. Revisions are sparse on rivals and shared across LODs.
  let mountsChanged = false;
  function setChassis(nodes, stride=6, base=0, rims=-1, imps=null, impStride=10) {
    // Real simulation packets carry non-zero rest positions at node 8 (FL tower).
    // Synthetic unit tests & 3-float replay slots supply raw tower offsets only.
    const hasRestCoords = !!(nodes && stride >= 6 && nodes.length >= base + 28 * stride &&
      Math.hypot(nodes[base + 8 * stride], nodes[base + 8 * stride + 1], nodes[base + 8 * stride + 2]) > 0.1);
    for (let i=0; i<4; ++i) {
      const c = corners[i];
      // Instant replay keeps just the four displacement triples.
      const p = stride===3 ? base+i*3 : base+(i<2 ? i+8 : i+24)*stride+3;
      c.upper.copy(c.top);
      c.buckle = rims >= 0 ? nodes[rims+i*3] : 0;
      if (hasRestCoords) {
        // Sample the same continuous body-shell field (nodes + impressions) at the actual
        // strut tower coordinate so upper caps stay inside deformed shock towers & bonnets.
        const [dx, dy, dz] = evalDeformField(c.top.x, -c.top.z, c.top.y, nodes, stride, base, imps, impStride);
        c.upper.x += dx;
        c.upper.y += dz;
        c.upper.z -= dy;
        for (const a of c.arms) {
          const r = a.restAnchor;
          const [adx, ady, adz] = evalDeformField(r.x, -r.z, r.y, nodes, stride, base, null, 10);
          const mag = Math.hypot(adx, ady, adz);
          const sc = mag > 0.24 ? 0.24 / mag : 1;
          a.anchor.set(r.x + adx * sc, r.y + adz * sc, r.z - ady * sc);
        }
      } else {
        if (nodes && (stride===3 || stride>=6) && nodes.length>=p+3) {
          c.upper.x += nodes[p];
          c.upper.y += nodes[p+2];
          c.upper.z -= nodes[p+1];
        }
        for (const a of c.arms) a.anchor.copy(a.restAnchor);
      }
    }
    if (powerUnit && powerUnitFrontEngined) {
      if (hasRestCoords) {
        // Shift front-mounted power unit slightly back with crushed subframe rails (nodes 6/7).
        const s6 = base + 6 * stride + 3, s7 = base + 7 * stride + 3;
        const avgDx = 0.5 * (nodes[s6] + nodes[s7]);
        powerUnit.position.x = powerUnitRestX + Math.max(-0.18, Math.min(0.02, avgDx * 0.65));
      } else {
        powerUnit.position.x = powerUnitRestX;
      }
    }
    if (hasRestCoords) {
      // Gently recess the interior roll hoop with mid-roof & B-pillar crush so tubes stay inside the roof skin.
      const n20 = base + 20 * stride + 3, n21 = base + 21 * stride + 3;
      const n22 = base + 22 * stride + 3, n23 = base + 23 * stride + 3;
      const roofDrop = Math.min(0, 0.5 * (nodes[n22 + 2] + nodes[n23 + 2]));
      const sidePinch = Math.max(0, Math.min(0.18, -nodes[n20 + 1] + nodes[n21 + 1]));
      const sideShift = -0.5 * (nodes[n20 + 1] + nodes[n21 + 1]);
      hoop.position.set(hoopRestPos.x, hoopRestPos.y + roofDrop * 0.45, hoopRestPos.z + sideShift * 0.45);
      hoop.scale.set(hoopRestScale.x, hoopRestScale.y * Math.max(0.84, 1 + roofDrop * 0.7), hoopRestScale.z * Math.max(0.82, 1 - sidePinch * 0.65));
    } else {
      hoop.position.copy(hoopRestPos);
      hoop.scale.copy(hoopRestScale);
    }
    mountsChanged = true;
  }
  const axis = new T.Vector3();
  const horizAxis = new T.Vector3();
  // Solve the inboard reach of the strut against the swept (buckled + bulged) sidewall.
  // The rim wobbles through its whole rotation. Using its instantaneous
  // tilt instead would shake the spring seat at wheel speed.
  function seatDamper(c) {
    const {link, carrier, upright, top, upper, s, buckle, bulge, inset} = c;
    axis.set(0,0,s).applyQuaternion(upright.quaternion);
    let lower = Math.abs(inset);
    c.seat.copy(upper);
    if (buckle || bulge || !upper.equals(top)) {
      delta.subVectors(upper, upright.position);
      const axial = delta.dot(axis);
      const radial = Math.sqrt(Math.max(.0001,delta.lengthSq()-axial*axial));
      // The rim sweeps a cone in the hub frame. The coil and cap have a
      // 57 mm radius. Test both ends of the finite tyre annulus (including
      // physical lower-sidewall bulge) because clearance is linear along the strut.
      const slant = Math.tan(buckle);
      const side = (layout.widthM*.5 + bulge + .058)/Math.cos(buckle);
      const near = Math.min(1,(layout.radiusM*.59-.057-layout.widthM*.5*slant)/radial);
      const far = Math.min(1,(layout.radiusM+.057+layout.widthM*.5*slant)/radial);
      const slope = slant*radial-axial;
      // Let the inboard lug yield first, keeping the bearing on the hub.
      // When the whole tower is crushed against the tyre the remaining
      // clearance has to come from the upper seat.
      let lift = 0;
      const maxLower = lower+.078;
      for (let end=0; end<2; end++) {
        const t = end ? far : near;
        const u = 1-t;
        const depth = side + t*(slope-lift) - u*lower;
        if (depth <= 0) continue;
        // Project onto the clearance plane. Weight the clevis more
        // than the upper seat so the fit stays continuous as the tyre
        // shoulder approaches a fully compressed strut.
        const shift = Math.min(maxLower-lower, depth*4*u/(4*u*u+t*t));
        lower += shift;
        lift += (depth-shift*u)/t;
      }
      if (lift > 0) {
        if (axis.y > 1e-4) {
          // On a cambered wheel, moving along tilted axis would lift the cap up through
          // the bonnet or rollcage. Shift horizontally inboard for the same axial clearance.
          horizAxis.set(axis.x, 0, axis.z);
          const hLen = horizAxis.length();
          if (hLen > 0.35) {
            c.seat.addScaledVector(horizAxis, lift / (hLen * hLen));
          } else {
            c.seat.addScaledVector(axis, lift);
          }
        } else {
          c.seat.addScaledVector(axis, lift);
        }
      }
    }
    carrier.position.z = s*lower;
    carrier.scale.z = (lower-.035)/.092;
    link.position.copy(upright.position).addScaledVector(axis,lower);
  }
  function updateRunningGear() {
    let moved = false;
    for (const c of corners) {
      const {link,arms,shock,piston,spring,upright,s,last,rotation} = c;
      if (!mountsChanged && last.equals(upright.position) && rotation.equals(upright.quaternion)) continue;
      last.copy(upright.position);
      rotation.copy(upright.quaternion);
      moved = true;
      seatDamper(c);
      for (const {piece,anchor,joint,fork} of arms) {
        piece.position.copy(joint).applyQuaternion(rotation);
        fitLink(piece,anchor,link.position,s > 0,fork);
      }
      delta.subVectors(c.seat,link.position);
      const length = Math.max(.135, delta.length());
      shock.quaternion.setFromUnitVectors(upAxis, delta.normalize());
      piston.position.y = length;
      // Telescope the rod into the sleeve without scaling the end fittings.
      piston.scale.y = Math.max(.3, (length - .085) / .205);
      spring.scale.y = (length - .08) / .252;
      spring.position.y = .064 - .068 * spring.scale.y;
    }
    mountsChanged = false;
    if (!moved) return;
    for (const { pivot, first, bars } of beams) {
      const left = corners[first].upright.position;
      const right = corners[first + 1].upright.position;
      pivot.position.lerpVectors(left, right, .5);
      pivot.position.y -= bodyY;
      pivot.rotation.x = Math.atan2(left.y - right.y, right.z - left.z);
      pivot.rotation.y = Math.atan2(right.x - left.x, right.z - left.z);
      for (const {piece,local,anchor} of bars) {
        piece.position.copy(local).applyQuaternion(pivot.quaternion).add(pivot.position);
        delta.subVectors(anchor,piece.position);
        piece.scale.z = delta.length() / .365;
        piece.quaternion.setFromUnitVectors(back,delta.normalize());
        piece.position.y += bodyY;
        piece.position.sub(piece.parent.position);
      }
    }
  }
  updateRunningGear();
  const markerOffsets = [0.043, 0.074, 0.169];
  // Maximum visible bow before the steel meets each car's grille or
  // integral bumper. Rust still carries the full crush between collisions.
  // The welded wedge projects far enough to use all 180 mm of travel.
  const bowLimits = [
    [.085, .07, .18],  // Rook
    [.125, .066, .18], // Ironclad
    [.18, .10, .18],   // Sierra
    [.18, .18, .18],   // Viper
    [.18, .13, .18],   // Bison
    [.058, .076, .18], // Valkyrie
  ][manifest.simSpecIndex];
  let preset = -1;
  function select(id) {
    if (id === preset) return;
    preset = id;
    light.visible = id === 0;
    bar.visible = id === 1;
    if (standardFront) standardFront.visible = id === 1;
    if (standardRear) standardRear.visible = id === 1;
    marker.position.x = markerOffsets[id];
    marker.scale.z = id === 2 ? blade.scale.z : 1;
    marker.scale.y = id === 2 ? wedgeHeight * (manifest.id === 'valkyrie-85' ? 1.13 : 1.5) : 1;
    marker.rotation.z = id === 2 ? Math.atan(.411 / wedgeHeight) : 0;
    marker.position.y = id === 2 ? -.026 * wedgeHeight : 0;
    cheeks.visible = step.visible = id === 1;
    bridge.visible = id === 2;
    tow.visible = id === 0;
    for (const stripe of plates) {
      stripe.geometry = kit.getObjectByName('Bars' + (id + 1)).geometry;
      stripe.material = bands[id];
      stripe.name = 'Bars' + (id + 1);
    }
    bull.visible = id === 2;
    blade.visible = brace.visible = id === 2;
    bendGuard(0);
    front.visible = rear.visible = true;
    for (const { plate, shield, upper, crossbar, badge, side } of sides) {
      badge.rotation.order = 'YXZ';
      badge.rotation.x = side>0 && id===2 ? Math.PI : 0;
      badge.scale.y = id === 2 ? 1.4 : 1;
      badge.position.z = side * [0.056, 0.081, 0.122][id];
      badge.position.y = [0.008, 0.072, 0.151][id];
      crossbar.visible = id === 2;
      plate.visible = id === 1;
      shield.visible = id === 2;
      upper.visible = id === 2;
    }
  }
  // The two bumper snapshots share Rust's nominal bar geometry. Use
  // the surviving side and swing angle in the fitted guard's own frame,
  // so its mounting tab remains fixed on every wheelbase and lift.
  const halfTurn = new T.Quaternion(0, 1, 0, 0);
  const swing = new T.Vector3();
  const pivot = new T.Vector3();
  // The bent slider returns extend to ±0.85 m in the kit's local frame.
  const railHalf = .85;
  const tyreReach = Math.hypot(layout.radiusM, layout.widthM * .5 + MAX_TYRE_BULGE_M) + .008;
  const hanging = [false,false];
  // Signed yaw per radian of droop. Rust applies .35 rad/rad inward.
  // Resolve fascia contact on the fitted mesh. The Rook's front
  // cover stops inward travel. The low Valkyrie chin and Bison's lower
  // I-beam flange guide the loose bar outwards as it slides down.
  const frontSwing = isRook ? 0 : manifest.id === 'valkyrie-85' ? .50 : -.35;
  const isVan = manifest.id === 'bison-v8-74';
  function hang(group, end, state, snapshot) {
    if (state!==1 && !hanging[end]) return;
    hanging[end] = state===1;
    const stride = snapshot?.bumperStride ?? 0;
    const bars = snapshot?.bumpers;
    const index = end*stride;
    const side = state===1 && stride>=16 && bars?.[index]===1 ? bars[index+1] : 0;
    if (!side) {
      group.rotation.set(0, end===0 ? 0 : Math.PI, state===1 ? -.43 : 0);
      group.position.y = fit.rail;
      group.position.z = 0;
      return;
    }
    const pin = Math.min(.72, .72 * group.scale.z);
    const reach = pin + .866 * group.scale.z;
    // The loose corner can skid along the road. Stop the roll when the
    // lower edge reaches the local ground plane.
    const lip = end===1 ? .1 : preset===2 ? .164*wedgeHeight : .164;
    let low = Infinity;
    for (const corner of corners) low = Math.min(low,corner.upright.position.y);
    const floor = Math.max(0, low - layout.radiusM - bodyY);
    const clearance = Math.max(0,fit.rail - lip - floor - .008);
    const roll = Math.min(bars[index+2], Math.asin(Math.min(1,clearance/reach)));
    const yaw = end===1 || (isVan && preset===1) ? .35 : frontSwing;
    swing.set(1,yaw,0);
    const angle = side*roll*swing.length();
    group.quaternion.setFromAxisAngle(swing.normalize(),angle);
    const held = -side*pin;
    pivot.set(0,0,held).applyQuaternion(group.quaternion);
    group.position.x -= pivot.x;
    group.position.y = fit.rail - pivot.y;
    group.position.z = held - pivot.z;
    if (end===1) group.quaternion.multiply(halfTurn);
  }
  let chassisRevision = 0;
  function update(c, armor, driver, now, snapshot) {
    if (snapshot) {
      const revision = snapshot.chassisRevision ?? 0;
      if (revision !== chassisRevision) {
        setChassis(
          revision ? snapshot.chassisNodes : null,
          snapshot.chassisNodeStride,
          0,
          -1,
          revision ? snapshot.impressions : null,
          snapshot.impressionStride ?? 10,
        );
        chassisRevision = revision;
      }
      for (let i=0; i<4; ++i) {
        const stride = snapshot.cornerStride;
        const buckle = stride>=16 ? Math.max(0, snapshot.corners?.[i*stride+14] ?? 0) : 0;
        const bulge = stride>=10 && snapshot.corners?.length >= (i+1)*stride
          ? computeTyreBulgeM(layout.radiusM, snapshot.corners[i*stride+1], snapshot.corners[i*stride+9])
          : 0;
        if (corners[i].buckle !== buckle || corners[i].bulge !== bulge) {
          corners[i].buckle = buckle;
          corners[i].bulge = bulge;
          mountsChanged = true;
        }
      }
    }
    if (driver && c) {
      wheel.rotation.x = -c[13];
      shift.rotation.z = c[17] === 0 ? 0 : c[17] % 2 ? -0.19 : 0.19;
      shift.rotation.x = c[17] < 0 ? 0.26 : c[17] === 0 ? 0 : (Math.ceil(c[17] / 2) - 2) * 0.14;
      for (let i = 0; i < 3; i++) pedals[i].rotation.z = c[14 + i] * 0.36;
    }
    updateDials(c, now, driver);
    const a = armor?.[0] === preset ? armor : null;
    front.visible = a?.[5] !== 2;
    rear.visible = preset === 0 || a?.[6] !== 2;
    if (standardFront) standardFront.visible = preset === 1 && a?.[5] !== 2;
    if (standardRear) standardRear.visible = preset === 1 && a?.[6] !== 2;
    const bend = Math.min(bowLimits[preset] ?? 0, Math.max(0, a?.[10] ?? 0));
    bendGuard(bend);
    marker.position.x = (markerOffsets[preset] ?? 0) - bend;
    front.position.x = fit.nose - (1 - (a?.[1] ?? 1)) * .028;
    rear.position.x = -fit.tail + (preset === 0 ? 0.042 : (1 - (a?.[4] ?? 1)) * .056);
    // Buckle the face while keeping the chassis ends of the brackets embedded.
    front.scale.x = .78 + .22 * (a?.[1] ?? 1);
    rear.scale.x = preset === 0 ? 1 : .66 + .34 * (a?.[4] ?? 1);
    hang(front, 0, a?.[5], snapshot);
    hang(rear, 1, preset>0 ? a?.[6] : 0, snapshot);
    for (let i = 0; i < 2; i++) {
      const { rail, side, centreX, lengthScale } = sides[i];
      // A crushed subframe can drive one wheel rearwards into its slider.
      // Leave the rear mount fixed and telescope the return by only the
      // lost clearance. The sphere includes every phase of rim wobble.
      const frontLimit = corners[i].upright.position.x - tyreReach;
      const tuck = a ? Math.max(0, centreX + railHalf * lengthScale - frontLimit) : 0;
      rail.scale.x = lengthScale - tuck / (2*railHalf);
      rail.position.x = centreX - tuck * .5;
      const crush = 1 - (a?.[2 + i] ?? 1);
      rail.position.z = side * (fit.width - crush * .033);
      rail.rotation.x = side * crush * .36;
    }
    updateRunningGear();
  }
  return { select, update, setChassis, prewarmInstruments: enabled => updateDials(null, 0, enabled) };
}
