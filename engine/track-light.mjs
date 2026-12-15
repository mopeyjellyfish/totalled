// Both rigs mount their lamps on damage pivots. A constant field angle keeps
// the projector coordinates stable while suspension, pitch and damage aim it.
export function aimHeadlamp(light, target, high, darkness, transmission=1) {
  light.color.setHex(high ? 0xfff2d7 : 0xffe2b4);
  light.distance = high ? 110 : 58;
  light.angle = .66;
  light.penumbra = .56;
  target.position.set(18,high ? -.36 : -1.16,0);
  light.intensity = (high ? 430+1950*darkness : 190+820*darkness)*transmission;
}

// A light function on the two existing WebGPU spotlights. No cookie texture
// or sampler. The stepped dipped cutoff opens towards the right shoulder.
// Keep some foreground spill, but direct most of the flux down the straight.
export function headlampOptics({Fn,smoothstep,abs,mix,vec3}, high) {
  // Keep one typed function for the complete beam profile. Projector
  // inputs belong to the caller so no material captures another lamp.
  const beamProfile = Fn(({uv,high}) => {
    const x=uv.x.sub(.5).mul(2*Math.tan(.66));
    const y=uv.y.sub(.5).mul(2*Math.tan(.66));
    const cutoff=smoothstep(-.04,.21,x).mul(.025).add(.034);
    const shade=smoothstep(cutoff.sub(.011),cutoff.add(.014),y).oneMinus();
    const side=abs(x);
    const hot=smoothstep(.018,mix(.28,.18,high),side).oneMinus();
    const focus=smoothstep(.02,mix(.15,.092,high),abs(y)).oneMinus();
    const spill=smoothstep(.09,.54,abs(y)).oneMinus().mul(smoothstep(.19,.69,side).oneMinus());
    const horizon=smoothstep(.008,.057,abs(y.sub(mix(.012,-.009,high)))).oneMinus();
    const beam=hot.mul(focus).mul(.95).add(spill.mul(.09)).add(.008)
      .add(horizon.mul(hot).mul(mix(3.3,6.8,high)));
    return vec3(beam.mul(mix(shade.mul(.98).add(.02),1,high)));
  }, {uv:'vec3', high:'float', return:'vec3'});
  return Fn(([uv]) => beamProfile({uv,high}));
}

// Four straight banks and four corner banks. Their centres within a group
// are >48 m apart. Each group has one specular key, faded out before a
// hand-off. The static diffuse footprint of every bank remains on the dirt.
export function closestBank(anchors,from,x,z) {
  let nearest=from, d2=Infinity;
  for(let i=from;i<from+4;i++){
    const site=anchors[i];
    const r=(site.aimX-x)**2+(site.aimZ-z)**2;
    if(r<d2){d2=r;nearest=i;}
  }
  const t=Math.min(1,Math.max(0,(24-Math.sqrt(d2))/12));
  return {site:anchors[nearest],gain:t*t*(3-2*t)};
}

export function createBankLights(T,group,anchors) {
  const keys=[0,4].map(from=>{
    const lamp=new T.SpotLight(0xfff1dc,0,48,.74,.81,2);
    lamp.name='Arena bank '+from;
    group.add(lamp,lamp.target);
    return {from,lamp};
  });
  return (car,strength)=>{
    for(const {from,lamp} of keys) {
      if(!car || strength<=0){lamp.intensity=0;continue;}
      const {site,gain}=closestBank(anchors,from,car.x,car.z);
      lamp.position.set(site.x,site.y,site.z);
      lamp.target.position.set(site.aimX,site.aimY,site.aimZ);
      lamp.intensity=gain*strength*1120;
    }
  };
}
