// Local light leaking through the windscreen and side openings is missing
// from an outdoor reflection probe. Project the reflected ray onto those
// openings in cabin coordinates. A rough finish sees a wider, dimmer image.
import {cloneToNodeMaterial} from '../tsl-deform.mjs';

export function createCabinLighting(T, tsl, finish) {
  const {Fn, uniform, vec3, vec4, float, smoothstep, mix, reflect, normalView,
    cameraWorldMatrix, positionViewDirection, positionWorld, roughness,
    specularColorBlended, diffuseContribution, output} = tsl;
  const mounts = new WeakMap();
  // The rival pack replaces its trim with a single mesh under the rig
  // root. Resolve that batch once, even if the original cabin was pruned.
  function resolveRig(object) {
    let rig = mounts.get(object);
    if (rig) return rig;
    for (let parent = object.parent; parent; parent = parent.parent) {
      rig = mounts.get(parent);
      if (rig) {
        mounts.set(object, rig);
        return rig;
      }
    }
    throw new Error('Unbound cabin mesh ' + object.name);
  }
  const daylight = uniform(new T.Vector3(1, .93, .83));
  const backlight = uniform(0);
  // Direction and intensity of the bright patch in the sky. The inspection
  // bay uses its daylight key. In the race this follows the world sun.
  const key = uniform(new T.Vector4(.408, .816, -.408, 1));
  const cabinFrame = uniform(new T.Matrix4()).onObjectUpdate(({object, renderId, frameId}) => {
    const rig = resolveRig(object);
    if (rig.render !== renderId || rig.frame !== frameId) {
      rig.inverse.multiplyMatrices(rig.root.matrixWorld, rig.local).invert();
      rig.render = renderId;
      rig.frame = frameId;
    }
    return rig.inverse;
  });
  const dimensions = uniform(new T.Vector4()).onObjectUpdate(({object}) => resolveRig(object).size);
  const ink = uniform(new T.Color()).onObjectUpdate(({object}) => resolveRig(object).ink);
  const material = cloneToNodeMaterial(T, finish);
  material.name = 'Cabin trim';
  material.normalScale.set(.48,.48);
  material.outputNode = Fn(() => {
    const p = cabinFrame.mul(vec4(positionWorld, 1)).xyz;
    const n = cabinFrame.mul(cameraWorldMatrix.mul(vec4(normalView,0))).xyz;
    const eye = cabinFrame.mul(cameraWorldMatrix.mul(vec4(positionViewDirection,0))).xyz;
    const r = reflect(eye.negate(), n);
    const gloss = roughness.oneMinus();
    const blur = roughness.mul(roughness).mul(.58).add(.022);
    const edge = (distance, width) => smoothstep(blur.negate(), blur, float(width).sub(distance.abs()));
    // Distances are measured from the driver eye, on the car centreline.
    const frontT = dimensions.x.sub(p.x).max(0).div(r.x.max(.02));
    const front = edge(p.y.add(frontT.mul(r.y)).add(.028), dimensions.y)
      .mul(edge(p.z.add(frontT.mul(r.z)),dimensions.z))
      .mul(smoothstep(.01,.28,r.x));
    const sideT = dimensions.z.sub(p.z.mul(r.z.sign())).max(0).div(r.z.abs().max(.02));
    const side = edge(p.y.add(sideT.mul(r.y)).add(.047), dimensions.y)
      .mul(edge(p.x.add(sideT.mul(r.x)),.63))
      .mul(smoothstep(.01,.28,r.z.abs()));
    const rearT = p.x.add(1.14).max(0).div(r.x.negate().max(.02));
    const rear = edge(p.y.add(rearT.mul(r.y)).add(.04),.16)
      .mul(edge(p.z.add(rearT.mul(r.z)),.57)).mul(smoothstep(.05,.32,r.x.negate()));
    const opening = side.max(front).max(rear.mul(.54));
    const sky = smoothstep(-.09,.13,r.y);
    const fresnel = eye.dot(n).clamp().oneMinus().pow(5);
    const f = mix(specularColorBlended,vec3(1),fresnel.mul(gloss).mul(gloss));
    const level = smoothstep(-.56,-.13,p.y);
    // The reflected horizon splits the cool sky from the warm infield.
    // Only the visible part of the sky can produce a directional glint.
    const sun = cabinFrame.mul(vec4(key.xyz,0)).xyz;
    const lobe = r.dot(sun).clamp().oneMinus().div(roughness.mul(roughness).mul(.43).add(.024)).add(1);
    const glint = key.w.mul(5.5).mul(gloss.mul(gloss)).div(lobe.mul(lobe));
    const tone = mix(vec3(.55,.32,.17),vec3(1.05,1.18,1.38),sky);
    const reflected = f.mul(opening).mul(tone.add(glint)).mul(gloss.mul(gloss).mul(gloss).mul(3.2).add(gloss.mul(.09)));
    // Soft contact under the projecting gauge hood and behind the centre
    // gauges. Evaluate in metres so this stays put when the camera leans.
    const hood = smoothstep(.159,.217,p.z.sub(dimensions.w).abs()).oneMinus()
      .mul(smoothstep(.388,.44,p.x)).mul(smoothstep(-.18,-.155,p.y).oneMinus());
    const centre = smoothstep(.086,.142,p.z.abs()).oneMinus()
      .mul(smoothstep(.37,.428,p.x)).mul(smoothstep(.028,.095,p.y.add(.275).abs()).oneMinus());
    const visibility = float(1).sub(hood.max(centre).mul(.52));
    // Ground bounce reaches the polished lower rim, shifter and switchgear.
    const lower = n.y.negate().clamp().mul(.52).add(.19).mul(level.oneMinus());
    const bounce = diffuseContribution.mul(n.y.mul(.31).add(.37).add(vec3(1,.7,.46).mul(lower)));
    // Metals facing away from the windows pick up a soft, warm return
    // from the upholstery. Keep the darker footwell below the beltline.
    const returnLight = f.mul(vec3(.31,.235,.183)).mul(opening.oneMinus())
      .mul(smoothstep(-.84,.11,r.y).mul(.74).add(.26));
    const light = daylight.mul(reflected.add(bounce).add(returnLight)).mul(level.mul(.78).add(.22));
    // Local fill from the lit instrument cluster fades before the far door.
    const offset = p.sub(vec3(.41,-.21,dimensions.w));
    const d = offset.dot(offset);
    const spill = ink.mul(backlight).mul(float(1).div(d.mul(27).add(1)))
      .mul(diffuseContribution.add(f.mul(.34)).add(.018));
    return vec4(output.rgb.mul(level.mul(.40).add(.38)).add(light).mul(visibility).add(spill), output.a);
  })();

  // The five convex lenses share one draw. Let narrow sky bands sweep
  // across the glass as the eye moves, preserving the printed scales.
  let glass;
  function lens(original) {
    const lens = cloneToNodeMaterial(T, original);
    lens.outputNode = Fn(() => {
      const reflected = reflect(positionViewDirection.negate(),normalView);
      const ray = cabinFrame.mul(cameraWorldMatrix.mul(vec4(reflected,0))).xyz;
      const strip = ray.y.add(ray.z.mul(.22)).add(.28).abs();
      const glint = smoothstep(.014,.145,strip).oneMinus();
      const light = daylight.mul(glint).mul(.34);
      return vec4(output.rgb.mul(.38).add(light),float(.057).add(glint.mul(.086)));
    })();
    return lens;
  }

  function bind(body, manifest, root = body) {
    const cabin = body.getObjectByName('Interior');
    const id = manifest.simSpecIndex;
    // Interior is rigid in body space. Non-Rook rivals also have a
    // fixed lift transform between the body and their batch parent.
    cabin.updateMatrix();
    const local = cabin.matrix.clone();
    if (body !== root) {
      body.updateMatrix();
      local.premultiply(body.matrix);
    }
    const rig = {root, local, inverse:new T.Matrix4(), frame:-1, render:-1,
      size:new T.Vector4([.70,.66,.79,.68,.62,.66][id], [.18,.15,.22,.31,.24,.15][id],
        [.76,.85,.91,.66,.9,.83][id], cabin.getObjectByName('Instruments').position.z),
      ink:new T.Color([0xff9452,0xffb66d,0xffd688,0xff8944,0x76e9ce,0x61bcff][id])};
    mounts.set(root, rig);
    function mount(mesh) {
      if (mesh.material !== finish) return;
      mounts.set(mesh,rig);
      mesh.material = material;
    }
    mount(body.getObjectByName('Coach_Cabin'));
    cabin.traverse(mount);
    const pane = cabin.getObjectByName('Instrument glass');
    mounts.set(pane,rig);
    pane.material = glass ??= lens(pane.material);
  }

  function update(darkness, transmission, snow, lamps, sun) {
    if (sun) key.value.set(sun.x, sun.y, sun.z, transmission * (1-darkness) * Math.min(1, Math.max(0,sun.y*10)));
    else key.value.set(0,1,0,0);
    const sky = (1-darkness)*(.55+.45*transmission)*(1+.25*snow);
    daylight.value.set(sky+.031, sky*(1-.07*transmission)+.043, sky*(1.08-.25*transmission)+.071);
    backlight.value = lamps ? .02+.41*darkness : 0;
  }
  return {bind,update};
}
