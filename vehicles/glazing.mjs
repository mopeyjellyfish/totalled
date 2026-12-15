// Vehicle GLBs use X forward, Y up. Give both sides of each pane the
// normals of a shallow curved laminate. Keep the real vertices and UVs
// on the collision surface so the rubber seals, wipers and rain line up.
export function crownGlass(geometry, name) {
  const broad = /^(Windscreen|Rear|Hatch)_Glass/.test(name);
  if (!broad && !/^Door_.._Glass/.test(name)) return;
  const { position, normal } = geometry.attributes;
  if (!normal || !position) return;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const centre = broad ? (min.z + max.z) / 2 : (min.y + max.y) / 2;
  const outward = broad ? (name.startsWith('Windscreen') ? 1 : -1)
    : (name.startsWith('Door_FL') || name.startsWith('Door_RL') ? -1 : 1);
  for (let i=0; i<normal.count; ++i) {
    const x=normal.getX(i), y=normal.getY(i), z=normal.getZ(i);
    // Leave the cut edges and bevels alone.
    const face = broad ? x : z;
    if (Math.abs(face)<.4 || (broad && Math.abs(z)>.3)) continue;
    const side = Math.sign(face)*outward;
    const ny = broad ? y : y + (position.getY(i)-centre)*side*.27;
    const nz = broad ? z + (position.getZ(i)-centre)*side*.26 : z;
    const inv = 1/Math.hypot(x,ny,nz);
    normal.setXYZ(i,x*inv,ny*inv,nz*inv);
  }
  normal.needsUpdate=true;
}

// Build a separate optical coordinate set for the ceramic border. The
// fracture grid and runoff atlas stay anchored to their existing UVs.
// A tapered pane has a narrower top rail than its lower wiper channel.
export function prepareWindscreen(T, geometry, flat = true) {
  const { position, normal } = geometry.attributes;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const height = Math.max(.001, max.y-min.y);
  const half = (max.z-min.z)/2;
  let top=0, bottom=0;
  for (let i=0; i<position.count; ++i) {
    const h=(position.getY(i)-min.y)/height;
    const width=Math.abs(position.getZ(i));
    if (h>.91) top=Math.max(top,width);
    if (h<.11) bottom=Math.max(bottom,width);
  }
  top ||= half;
  bottom ||= half;
  const coords = new Float32Array(position.count*3);
  for (let i=0; i<position.count; ++i) {
    const h=(position.getY(i)-min.y)/height;
    const width=bottom+(top-bottom)*h;
    const u=position.getZ(i)/width;
    coords[i*3]=u;
    coords[i*3+1]=h;
    const nx=normal.getX(i), ny=normal.getY(i), nz=normal.getZ(i);
    // A laminated screen has two independent surfaces. Keep the driver's
    // face untouched and add the transverse crown only to the outer sheet.
    if (nx<.32 || ny<.25 || Math.abs(nz)>.38) {
      if (flat && Math.abs(nx)>=.4 && Math.abs(nz)<=.3) {
        const z=nz+Math.sign(nx)*(position.getZ(i)-(min.z+max.z)/2)*.26;
        const inv=1/Math.hypot(nx,ny,z);
        normal.setXYZ(i,nx*inv,ny*inv,z*inv);
      }
      continue;
    }
    coords[i*3+2]=1;
    const pitch=(h-.5)*.11;
    const x=nx-ny*pitch, y=ny+nx*pitch;
    const z=nz+u*((flat ? .194 : .125)+.033*u*u);
    const inv=1/Math.hypot(x,y,z);
    normal.setXYZ(i,x*inv,y*inv,z*inv);
  }
  normal.needsUpdate=true;
  geometry.setAttribute('laminate',new T.BufferAttribute(coords,3));
}

// The dry graph only reads material properties and mesh attributes.
// Share its nodes so the renderer compiles a single parked permutation.
const parkedGlass = new WeakMap();

// Common finish for the inspection bay, menu and the wet/cracked driving
// glass. Let the environment map supply the reflected colours. Incidence
// changes the fraction of cabin light transmitted through the laminate.
export function finishWindscreen(TSL, material) {
  if (!TSL || !material.isMeshPhysicalNodeMaterial) return;
  const parked = !material.colorNode && !material.opacityNode && !material.roughnessNode;
  if (parked && parkedGlass.has(TSL)) {
    Object.assign(material, parkedGlass.get(TSL));
    return;
  }
  const { attribute, float, vec3, mix, smoothstep, dot, normalView, positionViewDirection } = TSL;
  const panel = attribute('laminate','vec3');
  const outside = panel.z;
  const cosine = dot(normalView,positionViewDirection).abs().clamp(0,1);
  const grazing = cosine.oneMinus();
  const shade = smoothstep(.22,1,panel.y);
  const marginX = panel.x.abs().oneMinus();
  const marginY = TSL.min(panel.y,panel.y.oneMinus());
  const corner = TSL.max(TSL.vec2(.082).sub(TSL.vec2(marginX,marginY)),0);
  const edge = float(.082).sub(TSL.length(corner));
  const frit = smoothstep(.057,.065,edge).oneMinus();
  const base = material.colorNode ?? TSL.materialColor.rgb;
  const opacity = material.opacityNode ?? TSL.materialOpacity;
  const roughness = material.roughnessNode ?? TSL.materialRoughness;
  const reflection = grazing.mul(.24).add(shade.mul(.055));
  const tint = vec3(.14,.17,.185).mul(reflection.add(.025));
  const glass = base.add(tint.mul(outside));
  const seal = outside.mul(frit);
  material.colorNode = mix(glass,vec3(.004,.005,.006),seal);
  material.opacityNode = mix(opacity.add(reflection.mul(outside)).min(.94),float(.96),seal);
  material.roughnessNode = mix(roughness.add(outside.mul(.06)),float(.49),seal);
  material.clearcoatNode = mix(TSL.materialClearcoat,float(.86),outside).mul(seal.oneMinus());
  material.clearcoatRoughnessNode = mix(TSL.materialClearcoatRoughness,float(.085),outside);
  if (parked) {
    const {colorNode,opacityNode,roughnessNode,clearcoatNode,clearcoatRoughnessNode} = material;
    parkedGlass.set(TSL,{colorNode,opacityNode,roughnessNode,clearcoatNode,clearcoatRoughnessNode});
  }
}
