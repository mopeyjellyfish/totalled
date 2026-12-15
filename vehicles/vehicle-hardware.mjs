// The four corners have separate suspension poses but use the same kit meshes.
// Keep the source nodes in the rig so the suspension and replay can still
// drive them. Only replace the draws, within one vehicle and one LOD.
export function instanceVehicleHardware(T, body, links = [], wheels = [], detail = []) {
  const groups = new Map();
  body.updateWorldMatrix(true, true);
  const collect = node => {
    if (!node.isMesh || node.isInstancedMesh || node.children.length || node.isSkinnedMesh ||
        node.morphTargetInfluences || !node.material?.isMeshStandardMaterial || node.matrixWorld.determinant() < 0 ||
        node.material.transparent || node.material.isNodeMaterial) return;
    const key = [node.geometry.id, node.material.id, node.renderOrder, node.castShadow, node.receiveShadow, detail.includes(node)].join('/');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  };
  for (const link of links) link.traverseVisible(collect);
  for (const wheel of wheels) wheel.upright.traverseVisible(collect);

  // Player parts outside the kit can also be controlled by X-ray,
  // damage and camera culling. Leave those original meshes alone.
  body.traverse(node => {
    if (!node.userData.raceEquipment) return;
    if (node.parent?.name === 'Armour ID' || node.name === 'RubRail') collect(node);
    else if (links.length && detail.includes(node) && /^(Plate|Cleats|CrashRail|SillBrace)$/.test(node.name)) collect(node);
    else if (!links.length && /^(Spring|Piston|Damper|Caliper|Rotor|Wishbone|TopArm|TieRod|Halfshaft|Carrier|RadiusLink|Cardan|Pedal|WingCase|WingFoot|Buckles)$/.test(node.name)) collect(node);
  });

  const batches = [];
  for (const parts of groups.values()) {
    if (parts.length < 2) continue;
    const first = parts[0];
    const mesh = new T.InstancedMesh(first.geometry, first.material, parts.length);
    mesh.name = 'Instanced ' + first.name;
    mesh.renderOrder = first.renderOrder;
    mesh.receiveShadow = first.receiveShadow;
    mesh.castShadow = first.castShadow;
    mesh.userData.raceEquipment = true;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    body.add(mesh);
    const nearOnly = detail.includes(first);
    for (const part of parts) {
      part.visible = false;
      if (nearOnly) detail.splice(detail.indexOf(part), 1);
    }
    if (nearOnly) detail.push(mesh);
    batches.push({ mesh, parts, stripe: first.name.startsWith('Bars') });
  }
  const inverse = new T.Matrix4();
  const local = new T.Matrix4();
  function sync() {
    inverse.copy(body.matrixWorld).invert();
    for (const { mesh, parts, stripe } of batches) {
      if (!mesh.visible) continue;
      // Each armour preset changes the geometry and paint of all four stripes.
      const geometryChanged = stripe && mesh.geometry !== parts[0].geometry;
      if (stripe) {
        mesh.geometry = parts[0].geometry;
        mesh.material = parts[0].material;
      }
      let count = 0, changed = geometryChanged || mesh.boundingSphere === null;
      const matrices = mesh.instanceMatrix.array;
      for (const part of parts) {
        // Compact the active instances when an impact removes a guard.
        let parent = part.parent;
        while (parent && parent !== body && parent.visible) parent = parent.parent;
        if (parent !== body) continue;
        local.multiplyMatrices(inverse, part.matrixWorld);
        // Body motion alone cancels here. Ignore round-off from that
        // cancellation, but always compare against the last uploaded pose
        // so even very slow movement accumulates correctly.
        if (!changed) {
          for (let j = 0; j < 16; j++) {
            if (Math.abs(matrices[16 * count + j] - local.elements[j]) > 1e-6) {
              changed = true;
              break;
            }
          }
        }
        if (changed) mesh.setMatrixAt(count, local);
        count++;
      }
      if (!changed && count === mesh.count) continue;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }
  sync();
  return {
    sync,
    dispose() {
      // Geometry and material belong to the original rig.
      for (const { mesh } of batches) mesh.dispose();
    },
  };
}
