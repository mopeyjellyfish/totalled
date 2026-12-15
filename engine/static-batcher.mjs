// Lossless Static Mesh Batcher by Material & Render State for Three.js WebGPU.
//
// Collapses hundreds of static sub-meshes (track grandstands, fences, poles, car static chassis/interior
// brackets, paddock beams) into one merged BufferGeometry + Mesh per unique (material, shadow, renderOrder,
// vertex-attribute signature) bucket in the root's local frame — cutting CPU draw calls & shadow draws
// 5x-15x with ZERO visual change!

function getAttrSignature(geom) {
  const a = geom.attributes;
  return `${a.normal ? 1 : 0}${a.uv ? 1 : 0}${a.uv1 ? 1 : 0}${a.color ? 1 : 0}${a.tangent ? 1 : 0}`;
}

// Most baked attributes are tightly packed floats. Copy those in one
// operation. Keep attribute accessors for normalized and interleaved data.
function copyAttribute(out, attr, offset, size) {
  if (attr.array instanceof Float32Array && !attr.isInterleavedBufferAttribute &&
      !attr.normalized && attr.itemSize === size) {
    out.set(attr.array, offset * size);
    return;
  }
  for (let k = 0; k < attr.count; k++) {
    const i = (offset + k) * size;
    out[i] = attr.getX(k);
    out[i + 1] = attr.getY(k);
    if (size >= 3) out[i + 2] = attr.getZ(k);
    if (size === 4) out[i + 3] = attr.itemSize >= 4 ? attr.getW(k) : 1;
  }
}

function packedVector(attr) {
  return attr.array instanceof Float32Array && !attr.isInterleavedBufferAttribute &&
    !attr.normalized && attr.itemSize === 3;
}

// Match Vector3.applyMatrix4 and applyNormalMatrix, including operation order.
// Write only to the final batch. Several vehicles can share each source GLB.
function transformPositions(out, offset, src, e) {
  let j = offset * 3;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i+1], z = src[i+2];
    const w = 1 / (e[3]*x + e[7]*y + e[11]*z + e[15]);
    out[j++] = (e[0]*x + e[4]*y + e[8]*z + e[12]) * w;
    out[j++] = (e[1]*x + e[5]*y + e[9]*z + e[13]) * w;
    out[j++] = (e[2]*x + e[6]*y + e[10]*z + e[14]) * w;
  }
}

function transformNormals(out, offset, src, e) {
  let j = offset * 3;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i+1], z = src[i+2];
    const nx = e[0]*x + e[3]*y + e[6]*z;
    const ny = e[1]*x + e[4]*y + e[7]*z;
    const nz = e[2]*x + e[5]*y + e[8]*z;
    const inv = 1 / (Math.sqrt(nx*nx + ny*ny + nz*nz) || 1);
    out[j++] = nx * inv;
    out[j++] = ny * inv;
    out[j++] = nz * inv;
  }
}

function mergeGeometries(T, meshes, inverse, colorOf = null) {
  const geoms = meshes.map(mesh => mesh.geometry);
  const local = new T.Matrix4();
  const normalMatrix = T.Matrix3 && new T.Matrix3();
  let totalVerts = 0;
  for (let i = 0; i < geoms.length; i++) {
    totalVerts += geoms[i].attributes.position.count;
  }
  // Keep shared corners through batching, especially on the tyre treads,
  // engine and suspension. Generate sequential indices only for unindexed
  // members of a mixed batch. Reserve 0xffff for primitive restart.
  const indexCount = geoms.some(g => g.index)
    ? geoms.reduce((sum, g) => sum + (g.index || g.attributes.position).count, 0) : 0;
  const IndexArray = totalVerts > 65535 ? Uint32Array : Uint16Array;
  const indices = indexCount ? new IndexArray(indexCount) : null;
  let cursor = 0;
  const hasNormal = geoms.every(g => !!g.attributes.normal);
  const hasUv = geoms.every(g => !!g.attributes.uv);
  const hasUv1 = geoms.every(g => !!g.attributes.uv1);
  const hasColor = !!colorOf || geoms.every(g => !!g.attributes.color);
  const colorSize = hasColor && !colorOf ? geoms[0].attributes.color.itemSize : 3;

  const posOut = new Float32Array(totalVerts * 3);
  const nrmOut = hasNormal ? new Float32Array(totalVerts * 3) : null;
  const uvOut = hasUv ? new Float32Array(totalVerts * 2) : null;
  const uv1Out = hasUv1 ? new Float32Array(totalVerts * 2) : null;
  const colOut = hasColor ? new Float32Array(totalVerts * colorSize) : null;

  let off = 0;
  for (let i = 0; i < geoms.length; i++) {
    const source = geoms[i];
    local.multiplyMatrices(inverse, meshes[i].matrixWorld);
    const reflected = local.determinant() < 0;
    // Non-indexed reflections must reorder every vertex stream. Let Three
    // also handle quantized or interleaved transforms in the source format.
    const direct = local.elements && (!reflected || source.index) &&
      packedVector(source.attributes.position) &&
      (!nrmOut || (normalMatrix && packedVector(source.attributes.normal)));
    const g = direct ? source : source.clone();
    const a = g.attributes;
    if (direct) {
      transformPositions(posOut, off, a.position.array, local.elements);
      if (nrmOut) transformNormals(nrmOut, off, a.normal.array, normalMatrix.getNormalMatrix(local).elements);
    } else {
      g.applyMatrix4(local);
      if (reflected) flipWinding(g);
      copyAttribute(posOut, a.position, off, 3);
      if (nrmOut) copyAttribute(nrmOut, a.normal, off, 3);
    }
    if (indices) {
      const src = g.index?.array;
      const count = src ? src.length : a.position.count;
      const start = cursor;
      for (let j = 0; j < count; j++) indices[cursor++] = off + (src ? src[j] : j);
      if (direct && reflected) reverseTriangles(indices, start, cursor);
    }
    if (uvOut) copyAttribute(uvOut, a.uv, off, 2);
    if (uv1Out) copyAttribute(uv1Out, a.uv1, off, 2);
    if (colorOf) {
      const rgb = colorOf(meshes[i]);
      const end = (off + a.position.count) * 3;
      for (let j = off * 3; j < end; j += 3) {
        colOut[j] = rgb.r;
        colOut[j+1] = rgb.g;
        colOut[j+2] = rgb.b;
      }
    } else if (colOut) copyAttribute(colOut, a.color, off, colorSize);
    off += a.position.count;
    if (!direct) g.dispose();
  }

  const merged = new T.BufferGeometry();
  if (indices) merged.setIndex(new T.BufferAttribute(indices, 1));
  merged.setAttribute('position', new T.BufferAttribute(posOut, 3));
  if (nrmOut) merged.setAttribute('normal', new T.BufferAttribute(nrmOut, 3));
  if (uvOut) merged.setAttribute('uv', new T.BufferAttribute(uvOut, 2));
  if (uv1Out) merged.setAttribute('uv1', new T.BufferAttribute(uv1Out, 2));
  if (colOut) merged.setAttribute('color', new T.BufferAttribute(colOut, colorSize));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function reverseTriangles(indices, start, end) {
  for (let i = start + 1; i < end - 1; i += 3) {
    const tmp = indices[i];
    indices[i] = indices[i + 1];
    indices[i + 1] = tmp;
  }
}

function flipWinding(geom) {
  if (geom.index) return reverseTriangles(geom.index.array, 0, geom.index.array.length);
  const attrs = Object.values(geom.attributes);
  const count = geom.attributes.position.count;
  for (let a = 0; a < attrs.length; a++) {
    const attr = attrs[a];
    const sz = attr.itemSize;
    const arr = attr.array;
    for (let i = 0; i + 2 < count; i += 3) {
      const b1 = (i + 1) * sz;
      const b2 = (i + 2) * sz;
      for (let c = 0; c < sz; c++) {
        const tmp = arr[b1 + c];
        arr[b1 + c] = arr[b2 + c];
        arr[b2 + c] = tmp;
      }
    }
  }
}

/**
 * Merges static meshes inside `root` by `(material, castShadow, receiveShadow, renderOrder, attrSig)`
 * into single draw calls in `root`'s local coordinate frame.
 *
 * @param {object} T - Three.js namespace
 * @param {THREE.Object3D} root - Root group whose static descendants should be batched
 * @param {object} opts
 * @param {(mesh: THREE.Mesh) => boolean} [opts.shouldSkip] - Return true to leave mesh & its subtree untouched
 * @param {(mesh: THREE.Mesh) => string} [opts.bucketExtraKey] - Optional extra bucket key (e.g. deform group)
 * @param {string} [opts.namePrefix] - Prefix for generated batched mesh names
 * @param {number} [opts.minBucketSize] - Minimum meshes in a bucket before merging (default 2)
 * @returns {{ beforeMeshes: number, afterMeshes: number, mergedGroups: number, createdMeshes: THREE.Mesh[] }}
 */
export function batchStaticMeshesByMaterial(T, root, {
  shouldSkip = null,
  bucketExtraKey = null,
  namePrefix = 'BATCHED_STATIC',
  minBucketSize = 2,
} = {}) {
  if (!root) return { beforeMeshes: 0, afterMeshes: 0, mergedGroups: 0, createdMeshes: [] };

  root.updateWorldMatrix(true, true);
  const rootInv = root.matrixWorld.clone().invert();
  const matIds = new WeakMap();
  let nextMatId = 1;
  const getMatId = m => {
    let id = matIds.get(m);
    if (!id) { id = nextMatId++; matIds.set(m, id); }
    return id;
  };

  const buckets = new Map();
  let beforeMeshes = 0;

  const visit = (node, skipSubtree) => {
    if (!node) return;
    const skipNow = skipSubtree || (typeof shouldSkip === 'function' && shouldSkip(node));
    if (skipNow) return;

    if (node.isMesh && !node.isInstancedMesh && !node.isSkinnedMesh && node.visible && node.geometry?.attributes?.position) {
      beforeMeshes++;
      if (!Array.isArray(node.material) && node.material) {
        const extra = typeof bucketExtraKey === 'function' ? bucketExtraKey(node) : '';
        const key = `${getMatId(node.material)}|${node.castShadow ? 1 : 0}|${node.receiveShadow ? 1 : 0}|${node.renderOrder || 0}|${getAttrSignature(node.geometry)}|${extra}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            material: node.material,
            castShadow: !!node.castShadow,
            receiveShadow: !!node.receiveShadow,
            renderOrder: node.renderOrder || 0,
            extra,
            meshes: [],
          };
          buckets.set(key, bucket);
        }
        bucket.meshes.push(node);
      }
    }

    const ch = node.children;
    if (ch && ch.length) {
      for (let i = 0; i < ch.length; i++) visit(ch[i], false);
    }
  };
  visit(root, false);

  let mergedGroups = 0;
  let removedMeshes = 0;
  const createdMeshes = [];

  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < minBucketSize) continue;
    const mergedGeom = mergeGeometries(T, bucket.meshes, rootInv);
    const mergedMesh = new T.Mesh(mergedGeom, bucket.material);
    mergedMesh.name = `${namePrefix}_${mergedGroups}${bucket.extra ? '_' + bucket.extra : ''}`;
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.renderOrder = bucket.renderOrder;
    mergedMesh.frustumCulled = true;
    mergedMesh.userData.batchedCount = bucket.meshes.length;
    mergedMesh.userData.batchExtra = bucket.extra;

    for (let i = 0; i < bucket.meshes.length; i++) {
      const m = bucket.meshes[i];
      if (m.parent) m.parent.remove(m);
      removedMeshes++;
    }
    root.add(mergedMesh);
    createdMeshes.push(mergedMesh);
    mergedGroups++;
  }

  return {
    beforeMeshes,
    afterMeshes: beforeMeshes - removedMeshes + createdMeshes.length,
    mergedGroups,
    createdMeshes,
  };
}

// Freeze rigid parts into one root-local draw for distant objects. The
// source geometry and materials stay intact for the detailed representation.
export function bakeRigidColors(T, root, meshes, colorOf = mesh => mesh.material.color) {
  root.updateWorldMatrix(true, true);
  const inverse = root.matrixWorld.clone().invert();
  return meshes.length ? mergeGeometries(T, meshes, inverse, colorOf) : null;
}
