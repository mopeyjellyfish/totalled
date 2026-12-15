import {mulberry32} from './tsl-common.mjs';

// Coordinates are Three.js metres, east and south. Warp the main bands
// with longer waves, then break up the margins at tussock scale. This
// field is shared by card placement, the local blade ring and the soil.
export function meadowCover(x,z) {
  const bend=1.9*Math.sin(x*.15+z*.23)+.7*Math.sin(z*.49-x*.37);
  return .5+.22*Math.sin(x*.40+z*.67+bend)
    +.17*Math.sin(z*.86-x*.27+bend*.65)+.11*Math.sin(x*1.86+z*1.44-bend);
}
export function meadowNode({sin},x,z) {
  const bend=sin(x.mul(.15).add(z.mul(.23))).mul(1.9).add(sin(z.mul(.49).sub(x.mul(.37))).mul(.7));
  return sin(x.mul(.40).add(z.mul(.67)).add(bend)).mul(.22).add(.5)
    .add(sin(z.mul(.86).sub(x.mul(.27)).add(bend.mul(.65))).mul(.17))
    .add(sin(x.mul(1.86).add(z.mul(1.44)).sub(bend)).mul(.11));
}

// Variable-radius Poisson disk by bounded dart throwing. One accepted
// centre per 0.4 m bin (diagonal < smallest separation). Work and storage
// stay bounded even on maps where almost all terrain is excluded.
export function meadowSites(allowed,seed=42191) {
  const random=mulberry32(seed);
  const width=374, bins=new Uint16Array(width*120), sites=[];
  for(let i=0;i<14500 && sites.length<3300;i++){
    const x=random()*146-73, z=random()*44.4-22.2;
    const cover=meadowCover(x,z);
    if(cover<.185 || !allowed(x,-z))continue;
    const radius=1.36-.71*cover;
    const cell=(4+Math.floor((z+22.2)*2.5))*width+4+Math.floor((x+73)*2.5);
    let valid=true;
    for(let row=-4;row<=4 && valid;row++){
      for(let col=-4;col<=4;col++){
        const idx=bins[cell+row*width+col];
        if(!idx)continue;
        const other=sites[idx-1], dx=x-other.x, dz=z-other.z;
        if(dx*dx+dz*dz<Math.max(radius,other.radius)**2){valid=false;break;}
      }
    }
    if(valid){
      sites.push({x,z,radius,cover});
      bins[cell]=sites.length;
    }
  }
  return sites;
}
