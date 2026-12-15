// Three r187 PhysicalLightingModel.direct, expressed using its own BRDF nodes.
// A layout makes a single WGSL function per finish. With ten track lights,
// rebuilding the full graph for each light dominates many material builds.
export function createDirectLightResponse(TSL, T) {
  const {Fn, F_Schlick, BRDF_GGX, BRDF_Lambert, vec3, float, mat3,
    normalView, positionViewDirection, diffuseContribution, specularColor,
    specularColorBlended, specularF90, roughness, clearcoatNormalView,
    clearcoatRoughness} = TSL;
  const finishInputs = {
    normal: 'vec3', eye: 'vec3', diffuse: 'vec3', f0: 'vec3', blended: 'vec3',
    f90: 'float', roughness: 'float', compensation: 'vec3',
  };
  const clearInputs = {finish: 'vec3', polish: 'float'};
  function response(coat) {
    const inputs = {lightDirection: 'vec3', lightColor: 'vec3', ...finishInputs};
    if (coat) Object.assign(inputs, clearInputs);
    return Fn(({lightDirection, lightColor, normal, eye, diffuse, f0, blended,
      f90, roughness, compensation, finish, polish}) => {
      const irradiance = normal.dot(lightDirection).clamp().mul(lightColor);
      const dotVH = eye.dot(lightDirection.add(eye).normalize()).clamp();
      const fresnel = F_Schlick({f0, f90, dotVH});
      const specular = BRDF_GGX({lightDirection, f0: blended, f90, roughness,
        normalView: normal, viewDirection: eye});
      const lambert = BRDF_Lambert({diffuseColor: diffuse});
      const surface = coat ? finish.dot(lightDirection).clamp().mul(lightColor).mul(BRDF_GGX({
        lightDirection, f0: vec3(.04), f90: float(1), roughness: polish,
        normalView: finish, viewDirection: eye,
      })) : vec3(0);
      // Pack Three's three independent light contributions as columns.
      return mat3(irradiance.mul(lambert).mul(fresnel.oneMinus()),
        irradiance.mul(specular).mul(compensation), surface);
    }, {...inputs, return: 'mat3'});
  }
  const coated = response(true);
  const base = response(false);
  function spotlight(coat) {
    const inputs = {lamp:'mat4', view:'mat4', position:'vec3', ...finishInputs};
    if (coat) Object.assign(inputs, clearInputs);
    return Fn(({lamp, view, position, normal, eye, diffuse, f0, blended,
      f90, roughness, compensation, finish, polish}) => {
      const origin = lamp.element(0), world = lamp.element(1);
      const target = lamp.element(2), power = lamp.element(3);
      const vector = origin.xyz.sub(position);
      const lightDirection = vector.normalize();
      const axis = view.transformDirection(world.xyz.sub(target.xyz));
      const cone = TSL.smoothstep(target.w, power.w, lightDirection.dot(axis));
      const attenuation = TSL.getDistanceAttenuation({
        lightDistance: vector.length(), cutoffDistance: origin.w, decayExponent: world.w,
      });
      const lightColor = power.xyz.mul(cone).mul(attenuation);
      const args = {lightDirection, lightColor, normal, eye, diffuse, f0, blended,
        f90, roughness, compensation};
      return coat ? coated({...args, finish, polish}) : base(args);
    }, {...inputs, return:'mat3'});
  }
  const spotBase = spotlight(false);
  const spotCoated = spotlight(true);
  const lamps = new WeakMap();
  // Pass the same four vectors as Three's ordinary spotlight through a
  // single uniform. Keep world and target positions separate so subtraction
  // and normalization still happen at shader precision. Recompute view
  // space for every camera, including the rear-view mirror.
  function spotUniform(light) {
    let lamp = lamps.get(light);
    if (lamp) return lamp;
    const origin = new T.Vector3();
    const matrix = new T.Matrix4();
    lamp = TSL.uniform(matrix).setGroup(TSL.renderGroup).onRenderUpdate(({camera}) => {
      const values = matrix.elements;
      const position = light.matrixWorld.elements, target = light.target.matrixWorld.elements;
      origin.setFromMatrixPosition(light.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
      origin.toArray(values);
      values[3] = light.distance;
      for (let i=0;i<3;i++) {
        values[4+i] = position[12+i];
        values[8+i] = target[12+i];
      }
      values[7] = light.decay;
      values[11] = Math.cos(light.angle);
      values[12] = light.color.r * light.intensity;
      values[13] = light.color.g * light.intensity;
      values[14] = light.color.b * light.intensity;
      values[15] = Math.cos(light.angle * (1-light.penumbra));
      return matrix;
    });
    lamps.set(light, lamp);
    return lamp;
  }
  // One function call for consecutive lamps. The accumulators enter and
  // leave in the original order. Do not combine either side of a projected
  // beam, a shadow or a light with a custom attenuation model.
  const banks = new Map();
  function bank(count, coat) {
    const key = count * 2 + Number(coat);
    if (banks.has(key)) return banks.get(key);
    const inputs = {
      view:'mat4', position:'vec3', ...finishInputs,
      priorDiffuse:'vec3', priorSpecular:'vec3',
    };
    if (coat) Object.assign(inputs, {...clearInputs, priorSurface:'vec3'});
    for (let i=0;i<count;i++) inputs['beam'+i]='mat4';
    const fn = Fn(params => {
      const diffuse = params.priorDiffuse.toVar();
      const specular = params.priorSpecular.toVar();
      const surface = coat ? params.priorSurface.toVar() : vec3(0);
      for (let i=0;i<count;i++) {
        const lamp = params['beam'+i];
        // The power column is a draw-uniform RGB value. An unlit lamp
        // contributes exactly zero, even on a clear-coated finish.
        TSL.If(lamp.element(3).xyz.notEqual(vec3(0)).any(), () => {
          const args = {
            lamp, view:params.view, position:params.position, normal:params.normal,
            eye:params.eye, diffuse:params.diffuse, f0:params.f0, blended:params.blended,
            f90:params.f90, roughness:params.roughness, compensation:params.compensation,
          };
          const value = (coat ? spotCoated({...args, finish:params.finish, polish:params.polish})
            : spotBase(args)).toConst();
          diffuse.addAssign(value.element(0));
          specular.addAssign(value.element(1));
          if (coat) surface.addAssign(value.element(2));
        });
      }
      return mat3(diffuse, specular, surface);
    }, {...inputs, return:'mat3'});
    banks.set(key, fn);
    return fn;
  }
  function ordinary(node) {
    return node?.constructor === T.SpotLightNode && !node.light.castShadow &&
      !node.light.colorNode && !node.light.map;
  }
  return (model, {lightDirection, lightColor, reflectedLight, lightNode}, builder) => {
    if (model.sheen || model.iridescence || model.anisotropy ||
        model.retroreflection || model.diffuseRoughness) return false;
    const args = {
      normal: normalView, eye: positionViewDirection,
      diffuse: diffuseContribution, f0: specularColor, blended: specularColorBlended,
      f90: specularF90, roughness, compensation: model.multiScatteringCompensation,
    };
    if (model.clearcoat) Object.assign(args, {finish: clearcoatNormalView, polish: clearcoatRoughness});
    if (T && builder && !builder.camera.isArrayCamera && ordinary(lightNode)) {
      const list = builder.lightsNode.getLightNodes(builder);
      const first = list.indexOf(lightNode);
      if (first >= 0) {
        if (ordinary(list[first-1])) return true;
        args.view = TSL.cameraViewMatrix;
        args.position = builder.context.positionView || TSL.positionView;
        args.priorDiffuse = reflectedLight.directDiffuse;
        args.priorSpecular = reflectedLight.directSpecular;
        if (model.clearcoat) args.priorSurface = model.clearcoatSpecularDirect;
        let count=0;
        while (ordinary(list[first+count])) {
          args['beam'+count] = spotUniform(list[first+count].light);
          count++;
        }
        const value = bank(count, !!model.clearcoat)(args).toConst();
        reflectedLight.directDiffuse.assign(value.element(0));
        reflectedLight.directSpecular.assign(value.element(1));
        if (model.clearcoat) model.clearcoatSpecularDirect.assign(value.element(2));
        return true;
      }
    }
    const light = (model.clearcoat ? coated : base)({...args, lightDirection, lightColor}).toConst();
    reflectedLight.directDiffuse.addAssign(light.element(0));
    reflectedLight.directSpecular.addAssign(light.element(1));
    if (model.clearcoat) model.clearcoatSpecularDirect.addAssign(light.element(2));
    return true;
  };
}

// Keep the probe, DFG texture and ambient occlusion in the material graph.
// Only the arithmetic between them is shared by standard opaque finishes.
export function createIndirectLightResponse(TSL) {
  const {Fn, BRDF_Lambert, mat3, vec3, mix, diffuseContribution, diffuseColor,
    specularColor, specularF90, metalness} = TSL;
  const response = Fn(({dfg, diffuse, albedo, dielectric, f90, metal,
    irradiance, radiance, ibl, priorDiffuse, priorSpecular}) => {
    // Three r187 PhysicalLightingModel.computeMultiscattering, evaluated
    // independently for the dielectric and conductor lobes.
    const missing = dfg.x.add(dfg.y).oneMinus();
    const scatter = f0 => {
      const single = f0.mul(dfg.x).add(f90.mul(dfg.y));
      const avg = f0.add(f0.oneMinus().mul(.047619));
      const multi = single.mul(avg).div(missing.mul(avg).oneMinus()).mul(missing);
      return {single, multi};
    };
    const a = scatter(dielectric), b = scatter(albedo);
    const available = a.single.add(a.multi).oneMinus();
    const environment = ibl.mul(1/Math.PI);
    const bounced = irradiance.mul(BRDF_Lambert({diffuseColor:diffuse})).mul(available);
    const specular = radiance.mul(mix(a.single,b.single,metal))
      .add(mix(a.multi,b.multi,metal).mul(environment));
    return mat3(priorDiffuse.add(bounced).add(diffuse.mul(available).mul(environment)),
      priorSpecular.add(specular), vec3(0));
  }, {dfg:'vec2',diffuse:'vec3',albedo:'vec3',dielectric:'vec3',f90:'float',metal:'float',
    irradiance:'vec3',radiance:'vec3',ibl:'vec3',priorDiffuse:'vec3',priorSpecular:'vec3',return:'mat3'});
  return (model, {irradiance, radiance, iblIrradiance, reflectedLight}) => {
    const value = response({dfg:model.dfg, diffuse:diffuseContribution, albedo:diffuseColor.rgb,
      dielectric:specularColor, f90:specularF90, metal:metalness, irradiance, radiance, ibl:iblIrradiance,
      priorDiffuse:reflectedLight.indirectDiffuse, priorSpecular:reflectedLight.indirectSpecular}).toConst();
    reflectedLight.indirectDiffuse.assign(value.element(0));
    reflectedLight.indirectSpecular.assign(value.element(1));
  };
}
