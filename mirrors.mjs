// Three real rear-view mirrors (header centre + FL/FR door-mounted wing mirrors)
// driven by bounded WebGLRenderTarget rear cameras from the live world pose of
// each optical plate and the current driver eye. No static environment maps:
// opening or detaching Door_FL / Door_FR physically moves its wing mirror reflection.
// Restores authored polished mirror material outside Driver view and frustum-culls
// offscreen plates so right mirror costs zero GPU work until glanced at.

const MIRROR_SPECS = [
  { key: 'centre', id: 'asti.cockpit/06.Optical plate.centre', fov: 22, aspect: 3.73, width: 320, height: 96 },
  { key: 'left', id: 'asti.cockpit/06.Optical plate.left', fov: 28, aspect: 1.85, width: 256, height: 144 },
  { key: 'right', id: 'asti.cockpit/06.Optical plate.right', fov: 28, aspect: 1.85, width: 256, height: 144 },
];

function buildPlanarMirrorGeometry(T, origGeom) {
  const geom = origGeom.clone();
  const pos = geom.attributes.position;
  let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  const dx = Math.max(1e-6, xMax - xMin);
  const dz = Math.max(1e-6, zMax - zMin);
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    // WebGPU RenderTargets use top-down UV.y (0 = top, 1 = bottom), and local +Z points downward on
    // all 3 GLB optical plates — so V = normZ keeps all 3 rear-view mirrors strictly right-side up!
    // Horizontally mirror U (1 - normX) so left/right matches real physical reflection.
    uv[i * 2] = 1 - (pos.getX(i) - xMin) / dx;
    uv[i * 2 + 1] = (pos.getZ(i) - zMin) / dz;
  }
  geom.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geom.computeBoundingSphere();
  return geom;
}

export function bindRearViewMirrors(T, car, samples = 1, tsl) {
  const parts = new Map();
  car.traverse(o => { if (o.userData.part_id) parts.set(o.userData.part_id, o); });

  const mirrors = [];
  for (const spec of MIRROR_SPECS) {
    const mesh = parts.get(spec.id);
    if (!mesh || !mesh.isMesh || !mesh.geometry?.attributes?.position) continue;
    const origGeom = mesh.geometry;
    const origMat = mesh.material;
    const geom = buildPlanarMirrorGeometry(T, origGeom);
    const RTClass = T.RenderTarget ?? T.WebGLRenderTarget;
    const rt = new RTClass(spec.width, spec.height, {
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      // Match the main scene pass. A different sample count forces WebGPU to
      // compile a second pipeline for every new surface seen in reflection.
      samples,
      type: T.HalfFloatType,
    });
    const Glass = tsl ? T.MeshBasicNodeMaterial : T.MeshBasicMaterial;
    const mat = new Glass({map: rt.texture, color: 0xdce4ec, toneMapped: true});
    if (tsl) {
      // Use the same live image. Absorption through the silvered plate
      // increases near the surround, with a narrow cut edge at the gasket.
      const {uv, materialColor, vec2, mix, smoothstep, luminance} = tsl;
      const offset = uv().sub(.5).abs();
      const margin = vec2(.5).sub(offset);
      const edge = margin.x.mul(spec.aspect).min(margin.y);
      const shade = smoothstep(0, .085, edge).mul(.29).add(.71);
      const bevel = smoothstep(0, .018, edge.sub(.022).abs()).oneMinus();
      const image = materialColor.rgb;
      mat.colorNode = mix(image, luminance(image), .16)
        .mul(shade).mul(.83).add(bevel.mul(.042));
    }
    mesh.geometry = geom;
    // Start with authored polished material; swap to live reflection texture only when active.
    const cam = new T.PerspectiveCamera(spec.fov, spec.aspect, 0.15, 280);
    mirrors.push({ spec, mesh, origGeom, origMat, geom, rt, mat, cam, usingLiveMat: false });
  }

  const plateWorldPos = new T.Vector3();
  const plateNormal = new T.Vector3();
  const plateUp = new T.Vector3();
  const eyeToPlate = new T.Vector3();
  const reflectDir = new T.Vector3();
  const lookTarget = new T.Vector3();
  const normalMat = new T.Matrix3();
  const frustum = new T.Frustum();
  const projScreen = new T.Matrix4();

  function setLiveMaterials(live) {
    for (const m of mirrors) {
      if (m.usingLiveMat !== live) {
        m.mesh.material = live ? m.mat : m.origMat;
        m.usingLiveMat = live;
      }
    }
  }

  let mirrorFrame = 0;
  let lastCapture = -Infinity;
  let excluded = [];
  let shadows = [];
  const captures = [];
  const hidden = [];

  function hide(object) {
    if (object.visible) {
      hidden.push(object);
      object.visible = false;
    }
  }
  // Skip hidden branches and stop at the first drawable. Keep the car's
  // light branches visible so the renderer reuses its lighting pipelines.
  function hideBody(object) {
    if (!object.visible) return;
    if (object.isMesh || object.isSprite) return hide(object);
    const children = object.children;
    for (let i = 0; i < children.length; i++) hideBody(children[i]);
  }

  function visiblePlate(mesh) {
    for (let node = mesh; node; node = node.parent) {
      if (!node.visible) return false;
    }
    mesh.updateWorldMatrix(true, false);
    return frustum.intersectsObject(mesh);
  }


  return {
    count: mirrors.length,
    // One render target per optical channel, reused across vehicle swaps.
    setVehicle(root) {
      if (root === car) return;
      setLiveMaterials(false);
      const next = new Map();
      root.traverse(o => { if (o.userData.part_id) next.set(o.userData.part_id, o); });
      for (const m of mirrors) {
        const mesh = next.get(m.spec.id);
        m.mesh.geometry = m.origGeom;
        m.geom.dispose();
        m.origMat = mesh.material;
        m.origGeom = mesh.geometry;
        m.mesh = mesh;
        m.geom = buildPlanarMirrorGeometry(T, m.origGeom);
        mesh.geometry = m.geom;
      }
      car = root;
      lastCapture = -Infinity;
    },
    setExcludeObjects(list = []) {
      excluded = Array.isArray(list) ? list.filter(Boolean) : [];
    },
    setShadowLights(lights) {
      // The far cascade isn't parented to the scene. Save both maps
      // explicitly so reflections never consume a pending main-view refresh.
      shadows = lights.filter(light => light?.shadow).map(light => ({
        light, autoUpdate: false, needsUpdate: false,
      }));
    },
    setLiveMaterials,
    render(renderer, scene, mainCamera, active, mirrorsIntact = null, speed = 10, prime = false) {
      if (!active || !mirrors.length) {
        setLiveMaterials(false);
        return;
      }
      setLiveMaterials(true);
      // Reduce redundant scene submissions while the car is stationary.
      const now = performance.now();
      const interval = Math.abs(speed) < 0.3 ? 49 : 0;
      if (!prime && now - lastCapture < interval) return;
      mainCamera.updateMatrixWorld(true);
      projScreen.multiplyMatrices(mainCamera.projectionMatrix, mainCamera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projScreen);

      // Populate every visible reflection under the loading cover. Once in
      // motion keep the normal round-robin budget of one mirror per frame.
      const startSlot = prime ? 0 : mirrorFrame++ % mirrors.length;
      for (let step = 0; step < mirrors.length; step++) {
        const mi = (startSlot + step) % mirrors.length;
        const m = mirrors[mi];
        if (mirrorsIntact) {
          if (m.spec.key === 'left' && mirrorsIntact[0] === 0) continue;
          if (m.spec.key === 'right' && mirrorsIntact[1] === 0) continue;
        }
        if (!visiblePlate(m.mesh)) continue;
        captures.push(m);
        if (!prime) break;
      }
      if (!captures.length) return;

      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      for (const entry of shadows) {
        const shadow = entry.light.shadow;
        entry.autoUpdate = shadow.autoUpdate;
        entry.needsUpdate = shadow.needsUpdate;
        shadow.autoUpdate = shadow.needsUpdate = false;
      }
      try {
        renderer.autoClear = true;
        hideBody(car);
        for (const object of excluded) hide(object);
        for (const m of captures) {
          plateWorldPos.setFromMatrixPosition(m.mesh.matrixWorld);
          normalMat.getNormalMatrix(m.mesh.matrixWorld);
          plateNormal.set(0, 1, 0).applyMatrix3(normalMat).normalize();
          eyeToPlate.subVectors(plateWorldPos, mainCamera.position).normalize();
          if (plateNormal.dot(eyeToPlate) > 0) plateNormal.negate();

          // Law of reflection: R = I - 2 * dot(I, N) * N
          reflectDir.copy(eyeToPlate).addScaledVector(plateNormal, -2 * eyeToPlate.dot(plateNormal)).normalize();
          // Local -Z is mirror up (consistent with inverted V UV mapping above) — no discontinuous sign flip!
          plateUp.set(0, 0, -1).applyMatrix3(normalMat).normalize();

          m.cam.position.copy(plateWorldPos).addScaledVector(reflectDir, 0.04);
          m.cam.up.copy(plateUp);
          lookTarget.copy(m.cam.position).add(reflectDir);
          m.cam.lookAt(lookTarget);
          m.cam.updateMatrixWorld(true);

          renderer.setRenderTarget(m.rt);
          renderer.render(scene, m.cam);
        }
        lastCapture = now;
      } finally {
        captures.length = 0;
        for (const object of hidden) object.visible = true;
        hidden.length = 0;
        for (const entry of shadows) {
          entry.light.shadow.autoUpdate = entry.autoUpdate;
          entry.light.shadow.needsUpdate = entry.needsUpdate;
        }
        renderer.autoClear = prevAutoClear;
        renderer.setRenderTarget(prevTarget);
      }
    },
    dispose() {
      for (const m of mirrors) {
        m.mesh.geometry = m.origGeom;
        m.mesh.material = m.origMat;
        m.geom.dispose();
        m.mat.dispose();
        m.rt.dispose();
      }
    },
  };
}
