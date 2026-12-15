// r187 visits the same render and frame uniforms in hundreds of materials.
// Keep Three's own update stamps beside each compiled node so a cache hit
// doesn't repeat reference resolution and a WeakMap lookup per draw.
export function shareFrameUpdates(renderer, TSL) {
  const nodes = renderer._nodes;
  const frame = nodes?.nodeFrame;
  const base = TSL.Node?.prototype;
  if (!renderer.backend?.isWebGPUBackend || !base || !frame?._getMaps ||
      !nodes.getNodeFrameForRender || !nodes.updateForRender) return;
  const {FRAME, RENDER} = TSL.NodeUpdateType;
  const schedules = new WeakMap();
  const original = nodes.updateForRender;
  nodes.updateForRender = function(renderObject) {
    const current = this.getNodeFrameForRender(renderObject);
    if (current !== frame) return original.call(this, renderObject);
    const list = renderObject.getNodeBuilderState().updateNodes;
    let schedule = schedules.get(list);
    if (!schedule) {
      // The update list is fixed by buildUpdateNodes. Only the default
      // reference (the node itself) and fixed frequency can share stamps.
      // Material, camera and object references retain all their callbacks.
      schedule = list.map(node => {
        const type = node.updateType;
        const fixed = (type === RENDER || type === FRAME) &&
          node.getUpdateType === base.getUpdateType && node.updateReference === base.updateReference;
        return {node, type, stamp: fixed ? frame._getMaps(frame.updateMap, node) : null};
      });
      schedules.set(list, schedule);
    }
    for (let i = 0; i < schedule.length; i++) {
      const {node, type, stamp} = schedule[i];
      if (stamp && (type === RENDER ? stamp.renderId === current.renderId : stamp.frameId === current.frameId)) continue;
      // Three handles update() returning false, nested passes and compute
      // jobs. No second clock and no optimistic marking on a failed update.
      current.updateNode(node);
    }
  };
}
