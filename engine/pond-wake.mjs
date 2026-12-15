// Short surface waves only. Rust owns the bed, water level and wheel drag.
// A 25 cm grid sampled at 30 Hz is stable for shallow water up to 0.44 m
// (c = sqrt(g h), Courant number < 0.28). Sleep when no wake remains.
import {CENTER_POND_X,CENTER_POND_Y,centerPondNormR} from '../terrain-height.mjs';
export const W=112,H=72;
const size=W*H, step=1/30;
const limit=(v,hi)=>Math.max(-hi,Math.min(hi,v));
export function createPondWake(){
  const data=new Uint8Array(size*4);
  const damp=new Float32Array(size), waves=new Float32Array(size);
  const velocity=new Float32Array(size), bubbles=new Float32Array(size);
  const left=CENTER_POND_X-W/8, north=-CENTER_POND_Y-H/8;
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const i=y*W+x;
    const r=centerPondNormR(left+(x+.5)/4,-north-(y+.5)/4);
    damp[i]=Math.min(1,Math.max(0,(.96-r)*6));
    data[i*4]=data[i*4+1]=data[i*4+2]=128;
  }
  let acc=0,life=0,peak=0;
  function disturb(x,z,force) {
    const ix=Math.floor((x-left)*4),iy=Math.floor((z-north)*4);
    if(ix<2||ix>=W-2||iy<2||iy>=H-2||!damp[iy*W+ix])return;
    life=150;
    for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++){
      const k=(iy+j)*W+ix+i;
      const q=Math.max(0,1-(i*i+j*j)/6);
      // Water displaced by the tread rises on the perimeter of the patch.
      // A zero-sum source avoids a lasting depression in still water.
      const kick=q*q*force*.0048;
      velocity[k]-=4*kick;
      velocity[k-1]+=kick;velocity[k+1]+=kick;
      velocity[k-W]+=kick;velocity[k+W]+=kick;
      bubbles[k]=Math.min(1,bubbles[k]+q*force);
    }
  }
  function tick(){
    for(let i=W+1;i<size-W-1;i++){
      if(!damp[i]){velocity[i]=0;continue;}
      const lap=waves[i-1]+waves[i+1]+waves[i-W]+waves[i+W]-4*waves[i];
      velocity[i]=limit((velocity[i]+lap*.071)*(.74+.215*damp[i]),.022);
    }
    for(let i=0;i<size;i++){
      waves[i]=limit(waves[i]+velocity[i],.058)*damp[i]*Math.min(1,life/22);
      bubbles[i]*=.946;
    }
  }
  function update(dt,cars) {
    if(!(dt>0))return false;
    acc+=Math.min(dt,.1);
    let dirty=false;
    while(acc+1e-9>=step){
      acc-=step;
      if(cars)for(const car of cars){
        if(car.speed<.45||Math.abs(car.x-CENTER_POND_X)>14||Math.abs(car.z+CENTER_POND_Y)>9)continue;
        const x=car.x-car.vx*acc,z=car.z-car.vz*acc;
        const dx=Math.cos(car.yaw),dz=-Math.sin(car.yaw);
        const power=Math.min(1,car.speed/12);
        for(const side of [-.79,.79])for(const axle of [-1.15,1.15])
          disturb(x+axle*dx-side*dz,z+axle*dz+side*dx,power);
      }
      if(!life)continue;
      dirty=true;
      tick();
      if(--life===0){waves.fill(0);velocity.fill(0);bubbles.fill(0);}
    }
    if(!dirty)return false;
    peak=0;
    for(let i=W+1;i<size-W-1;i++){
      const k=i*4;
      data[k]=128+Math.round(900*(waves[i+1]-waves[i-1]));
      data[k+1]=128+Math.round(900*(waves[i+W]-waves[i-W]));
      data[k+2]=128+Math.round(2000*waves[i]);
      data[k+3]=Math.round(255*bubbles[i]);
      peak=Math.max(peak,Math.abs(waves[i]));
    }
    return true;
  }
  return {data,update,left,north,stats:()=>({active:life>0,heightMm:peak*1000})};
}
