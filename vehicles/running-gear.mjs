import {applyBoxProjectedUVs} from './sculta-vehicle-rig.mjs';

// Prepare each shared source once before cloning the race and inspection rigs.
export function finishRunningGear(T, kit, wheel, mill, tread) {
  if (mill) kit.traverse(mesh => {
    if (mesh.material?.name !== 'gunmetal') return;
    applyBoxProjectedUVs(T, mesh.geometry, .46);
    const mat = mesh.material;
    mat.map = mat.roughnessMap = mill;
    mat.color.setHex(0x85827a);
    mat.roughness = .69;
    mat.metalness = .47;
  });
  // The polished face shares a draw with the unpainted barrel. Darken
  // its inside wall and the recessed spoke returns in local wheel space.
  // The outward face is +Z before the left-hand assemblies are mirrored.
  const rim = wheel?.getObjectByName('Offroad_Steelie_Rim');
  if (rim && !rim.geometry.hasAttribute('color')) {
    const {position,normal} = rim.geometry.attributes;
    const finish = new Uint8Array(position.count*3);
    for (let i=0; i<position.count; i++) {
      const r = Math.hypot(position.getX(i),position.getY(i));
      const z = position.getZ(i);
      const barrel = r > .18 && z < .105;
      const edge = Math.max(0,Math.min(1,(normal.getZ(i)+.05)*1.1));
      const light = barrel ? .045 : .22 + .78*edge;
      finish.fill(Math.round(255*light), i*3, i*3+3);
    }
    rim.geometry.setAttribute('color',new T.BufferAttribute(finish,3,true));
    rim.material.vertexColors=true;
  }
  const hub = wheel?.getObjectByName('Hub_Nuts');
  if (hub) {
    hub.material = hub.material.clone();
    hub.material.color.setHex(0x38332f);
    hub.material.metalness = .57;
  }
  const rubber = wheel?.getObjectByName('Offroad_Knobby_Tyre');
  if (rubber && tread) {
    applyBoxProjectedUVs(T, rubber.geometry, .26);
    rubber.material.map = rubber.material.roughnessMap = tread;
    rubber.material.color.setHex(0x252628);
    rubber.material.roughness = 1;
  }
}
