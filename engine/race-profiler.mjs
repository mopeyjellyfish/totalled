// Diagnostics are installed only on ?profile=1. Keep elapsed build latency,
// concurrent driver requests and timestamp-query durations separate.
export function shaderTracker(limit = 4096) {
  const sources = new Map(), pairs = new Map(), builds = [], pipelines = [];
  let omitted = 0;
  const id = code => {
    if (!code) return 0;
    if (!sources.has(code)) sources.set(code, sources.size + 1);
    return sources.get(code);
  };
  return {
    build(builder, phase, ms, async) {
      if (builds.length >= limit) { omitted++; return; }
      const key = [builder.vertexShader,builder.fragmentShader,builder.computeShader].map(id).join('/');
      const repeated = key !== '0/0/0' && pairs.has(key);
      pairs.set(key, (pairs.get(key) || 0)+1);
      builds.push({phase,object:builder.object?.name || '',material:builder.material?.name ||
        builder.material?.type || 'compute',source:key,repeated,async,ms:+ms.toFixed(3)});
    },
    pipeline(phase, kind, ms, failed) {
      if (pipelines.length < limit) pipelines.push({phase,kind,ms:+ms.toFixed(3),failed});
      else omitted++;
    },
    report() {
      const phases = {};
      for (const row of builds) {
        const group = phases[row.phase] ??= {builders:0,repeatedSources:0};
        group.builders++;
        if (row.repeated) group.repeatedSources++;
      }
      return {phases,omitted,uniqueSources:sources.size,builds:builds.map(r=>({...r})),pipelines:pipelines.map(r=>({...r}))};
    },
  };
}

export function installRaceProfiler(renderer, phase, allowTimer) {
  const backend=renderer.backend, device=backend.device, tracker=shaderTracker();
  const before=renderer.debug.onNodeBuilderCreated;
  renderer.debug.onNodeBuilderCreated = (builder,obj) => {
    before?.(builder,obj);
    for (const key of ['build','buildAsync']) {
      const original=builder[key];
      if (!original) continue;
      builder[key]=function(...args) {
        const stage=phase(), start=performance.now();
        const result=original.apply(this,args);
        const finish=()=>tracker.build(this,stage,performance.now()-start,key==='buildAsync');
        if (result?.then) result.then(finish,()=>{});
        else finish();
        return result;
      };
    }
  };
  for (const kind of ['createRenderPipelineAsync','createRenderPipeline','createComputePipelineAsync','createComputePipeline']) {
    const original=device[kind];
    if (!original) continue;
    device[kind]=function(...args) {
      const start=performance.now(),stage=phase();
      const finish=failed=>tracker.pipeline(stage,kind,performance.now()-start,failed);
      try {
        const result=original.apply(this,args);
        if (result?.then) result.then(()=>finish(false),()=>finish(true));
        else finish(false);
        return result;
      } catch (error) { finish(true); throw error; }
    };
  }
  let busy=false;
  return {
    shaders:()=>tracker.report(),
    async gpu(frames=6) {
      if (!allowTimer || !device.features.has('timestamp-query')) return {available:false};
      if (busy) throw Error('GPU capture already active');
      if (!Number.isInteger(frames) || frames<1 || frames>6) throw RangeError('Choose 1–6 frames');
      busy=true;
      try { return await capturePasses(backend,frames); } finally { busy=false; }
    },
  };
}

async function capturePasses(backend,frames) {
  const d=backend.device, rows=[], byPass=new WeakMap();
  const next=()=>new Promise(requestAnimationFrame);
  const restore=[];
  function wrap(obj,key,fn) {
    const orig=obj[key], own=Object.hasOwn(obj,key);
    obj[key]=fn(orig);
    restore.push(()=>{ if (own) obj[key]=orig; else delete obj[key]; });
  }
  let frame=0,qs,buffer,read,overflow=false;
  try {
    qs=d.createQuerySet({type:'timestamp',count:1024});
    buffer=d.createBuffer({size:8192,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
    read=d.createBuffer({size:8192,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    await next();
    // Wrap only encoders created on this device during the measured frames.
    wrap(d,'createCommandEncoder',orig=>function(...args){
      const encoder=orig.apply(this,args);
      for (const kind of ['Render','Compute']) {
        const key='begin'+kind+'Pass', begin=encoder[key];
        encoder[key]=function(desc={}) {
          if (frame>=frames || desc.timestampWrites) return begin.call(this,desc);
          if (rows.length>=512) {overflow=true;return begin.call(this,desc);}
          const index=rows.length*2;
          const pass=begin.call(this,{...desc,timestampWrites:{querySet:qs,
            beginningOfPassWriteIndex:index,endOfPassWriteIndex:index+1}});
          const row={frame,kind,label:desc.label || kind,draws:0,examples:[]};
          rows.push(row);
          byPass.set(pass,row);
          return pass;
        };
      }
      return encoder;
    });
    wrap(backend,'draw',orig=>function(ro,...rest) {
      const row=byPass.get(this.get(ro.context).currentPass);
      if (row) {
        const name=ro.material?.name || ro.object?.name || ro.material?.type;
        if (row.draws++===0) {
          const rt=ro.context.renderTarget;
          row.label=ro.material?.isShadowPassMaterial || /shadow/i.test(name) ? 'Shadow' :
            rt?.texture?.name || (rt?.isWebGLCubeRenderTarget || rt?.isCubeRenderTarget ? 'Reflection cube' :
              !rt ? 'Canvas' : name || row.label);
          row.width=ro.context.width;
          row.height=ro.context.height;
        }
        if (row.draws>1 && row.label==='output') row.label='Scene (shared)';
        if (name && row.examples.length<4 && !row.examples.includes(name)) row.examples.push(name);
      }
      return orig.call(this,ro,...rest);
    });
    wrap(backend,'compute',orig=>function(group,node,...rest) {
      const row=byPass.get(this.get(group).passEncoderGPU);
      if (row) {row.draws++; row.label=node?.name || group?.name || row.label;}
      return orig.call(this,group,node,...rest);
    });
    for (;frame<frames;frame++) await next();
    while (restore.length) restore.pop()();
    if (overflow || !rows.length) throw Error(overflow?'Retry with fewer frames':'No GPU passes sampled');
    const resolve=d.createCommandEncoder();
    resolve.resolveQuerySet(qs,0,2*rows.length,buffer,0);
    resolve.copyBufferToBuffer(buffer,0,read,0,16*rows.length);
    d.queue.submit([resolve.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const values=new BigUint64Array(read.getMappedRange());
    rows.forEach((row,i)=>{row.ms=Number(values[i*2+1]-values[i*2])/1e6;});
    read.unmap();
    return {available:true,frames,rows};
  } finally {
    while (restore.length) restore.pop()();
    qs?.destroy(); buffer?.destroy(); read?.destroy();
  }
}
