// Use the same versioned module URLs as the page. Module workers don't
// inherit the document's import map.
self.onmessage = async ({ data }) => {
  try {
    const [soil, particles, arena, materials] = await Promise.all(data.map(url => import(url)));
    const grain = materials.bakeMetalGrain();
    self.postMessage({ grain }, [grain.bump.buffer, grain.rough.buffer]);
    const terrain = soil.buildStaticArenaArrays();
    // The garage needs terrain first. Do not hold it behind the forest bake.
    self.postMessage({ terrain }, [
      terrain.staticGeom.buffer, terrain.staticMix.buffer, terrain.wear.pixels.buffer,
    ]);
    const plume = particles.bakePlumePixels();
    self.postMessage({ plume }, [plume.cd.buffer, plume.nd.buffer]);
    const skirt = arena.buildSkirtGeometry();
    const forest = arena.generateArenaForestLayout();
    const propNormals = arena.bakePropNormals();
    self.postMessage({ landscape: { skirt, forest, propNormals } }, [
      skirt.pos.buffer, skirt.uvs.buffer, skirt.ridgeLight.cardinal.buffer, skirt.ridgeLight.diagonal.buffer,
      propNormals.toolbox.buffer, propNormals.drum.buffer,
    ]);
  } catch {
    self.postMessage(null);
  }
};
