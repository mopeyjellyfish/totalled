// Lightweight opt-in diagnostics; neither presentation feedback nor GPU timing.
export function frameCapture(capacity=3600){
  if(!Number.isSafeInteger(capacity)||capacity<1||capacity>14400)throw RangeError('Invalid capture capacity');
  const fields=['raf_ms','raf_interval_ms','render_submit_cpu_ms','sim_tick','contacts'];
  const buf=new Float64Array(capacity*fields.length);let n=0,dropped=0,previous=null;
  return {record(raf,cpu,tick,contacts){
    if(![raf,cpu].every(Number.isFinite)||cpu<0||raf<0||(previous!==null&&raf<previous)||![tick,contacts].every(v=>Number.isSafeInteger(v)&&v>=0))throw RangeError('Invalid frame sample');
    if(n===capacity){dropped++;return;}
    const i=n++*fields.length;buf[i]=raf;buf[i+1]=previous===null?NaN:raf-previous;buf[i+2]=cpu;buf[i+3]=tick;buf[i+4]=contacts;previous=raf;
  },export(){
    const rows=Array.from({length:n},(_,k)=>Array.from(buf.subarray(k*5,k*5+5),v=>Number.isNaN(v)?null:v));
    return {schema:'TOTALLED/frame-capture/1',fields:[...fields],capacity,dropped,rows,
      intervalMs:framePercentiles(rows.map(row=>row[1])),
      submitCpuMs:framePercentiles(rows.map(row=>row[2]))};
  }};
}

// Compute only on export, using the same ranks as bench-storm.cjs.
export function framePercentiles(values){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return null;
  const at=p=>+sorted[Math.floor(sorted.length*p/100)].toFixed(2);
  return {count:sorted.length,p50:at(50),p95:at(95),p99:at(99),max:sorted.at(-1)};
}
