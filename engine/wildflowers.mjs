// Three small meshes shared across the entire infield. Petals, paired
// bracts, bent stems and seed heads have silhouettes from above as well
// as at driver height. Coordinates use Y up, in metres.
import {mulberry32} from './tsl-common.mjs';

export function flowerShape(kind) {
  const positions=[],colors=[],flex=[];
  function face(a,b,c,col) {
    for(const v of [a,b,c]) {
      positions.push(...v);
      const tint=.56+.60*v[1];
      colors.push(col[0]*tint,col[1]*tint,col[2]*tint);
      flex.push(v[1]*v[1]);
    }
  }
  const green=[.127,.21,.036],straw=[.49,.32,.105];
  const stem=kind===2?straw:green;
  const tip=kind===1 ? .62 : .71;
  const point=(h,r=0,a=0)=>[.12*h*h+r*Math.cos(a),h,.03*h+r*Math.sin(a)];
  for(const a of [0,Math.PI/2]){
    for(const h of [0,tip*.5]){
      const end=h+tip*.5;
      const l=point(h,-.005,a),r=point(h,.005,a),u=point(end,.003,a),v=point(end,-.003,a);
      face(l,r,u,stem);face(u,v,l,stem);
    }
  }
  for(let i=0;i<6;i++){
    const a=i*2.4,h=.04+i*.073,w=kind===2 ? .009 : .021;
    const side=point(h+.083,.093,a-w*10),edge=point(h+.083,.093,a+w*10);
    face(point(h),edge,side,green);
    face(side,edge,point(h+.114,.192-i*.014,a),green);
  }
  if(kind===0){
    // Flared poppy cup with overlapping, scalloped petals.
    for(let i=0;i<5;i++){
      const a=i*1.257, c=point(tip), orange=[1.02,.20+.036*i,.009];
      const l=point(tip+.04,.045,a-.68),r=point(tip+.04,.045,a+.68);
      face(c,l,point(tip+.048,.061,a),orange);
      face(c,point(tip+.048,.061,a),r,orange);
      face(point(tip+.024),point(tip+.017,.021,a-.66),point(tip+.017,.021,a+.66),[1,.58,.04]);
    }
  }else{
    // Spirals of small pea flowers or drooping grains, narrowing to a tip.
    for(let i=0;i<17;i++){
      const a=i*2.4,h=tip+i*.011,r=.046-i*.0014;
      const bloom=kind===1?(i>13?[.64,.55,.92]:[.19,.105,.59]):[.75,.52,.19];
      const u=point(h+.012,r,a-.38),v=point(h+.012,r,a+.38);
      face(point(h),u,v,bloom);
      face(u,v,point(h+(kind===1 ? .037 : -.028),r*1.32,a),bloom);
      face(point(h),point(h,.003,a),point(h+.012),stem);
    }
  }
  return {positions,colors,flex};
}

export function plantDrifts(spots,allowed,ground) {
  const rand=mulberry32(73812), drifts=[[],[],[]];
  for(const p of spots){
    const patch=Math.sin(p.x*.46+p.z*.83)+Math.cos(p.z*.39-p.x*.28);
    const kind=patch>.44?1:patch<-.62?2:0;
    for(let i=0,n=3+Math.floor(rand()*5);i<n;i++){
      const a=rand()*Math.PI*2,r=i===0?0:rand()*.75+.09;
      const x=p.x+r*Math.cos(a),z=p.z+r*Math.sin(a);
      if(!allowed(x,-z))continue;
      const h=.71+rand()*.56;
      drifts[kind].push({x,z,y:ground(x,-z)-.02,sy:h,sx:.74+rand()*.59,yaw:a});
    }
  }
  return drifts;
}
