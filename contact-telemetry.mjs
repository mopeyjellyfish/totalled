// Snapshot only on demand. The worker already publishes the whole corner
// stride. Never retain its typed views past a snapshot or vehicle change.
export function contactTelemetry(state, air=state?.air) {
  const c = state?.corners;
  const n = state?.cornerStride;
  if (!(n >= 21) || !c || c.length < n*4) return null;
  const m = state.mechanical;
  return {
    tick: state.tick,
    speedMps: state.current?.[3],
    coolantC: state.cockpit?.[4],
    coolantFraction: m?.[1], oilFraction: m?.[11], engineFraction: m?.[2],
    radiatorDamage: m?.[0], airC: air?.airC, groundC: air?.groundC,
    wheels: ['FL','FR','RL','RR'].map((wheel,i) => {
      const b=i*n;
      return {
        wheel, travelMm: c[b]*1000, pressureKpa: c[b+2], treadC: c[b+3], discC: c[b+4],
        slipMps: c[b+11], normalN: c[b+16], forwardN: c[b+17], leftN: c[b+18],
        waterGrip: c[b+19], treadMm: c[b+20]*1000,
        depthMm: state.waterDepths ? state.waterDepths[i]*1000 : null,
      };
    }),
  };
}

export function contactTable(state) {
  const sample = contactTelemetry(state);
  if (!sample) return 'Waiting for wheel contact data';
  const table = (labels, values) => '<table class="tel-tbl"><thead><tr><th>Wheel</th>'+
    labels.map(label=>'<th>'+label+'</th>').join('')+'</tr></thead><tbody>'+
    sample.wheels.map(w=>'<tr><td>'+w.wheel+'</td>'+values(w).map(([v,d=0])=>
      '<td>'+(Number.isFinite(v) ? v.toFixed(d) : '—')+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  return table(['Load N','Fwd N','Left N','Travel mm','Slip m/s'],
    w=>[[w.normalN],[w.forwardN],[w.leftN],[w.travelMm,1],[w.slipMps,2]])+
    table(['Film mm','Wet ×','Tread mm','kPa','Tyre °C','Disc °C'],
      w=>[[w.depthMm,2],[w.waterGrip,2],[w.treadMm,2],[w.pressureKpa],[w.treadC],[w.discC]])+
    '<div class="tel-kv">'+[['Engine',sample.engineFraction],['Coolant',sample.coolantFraction],
      ['Oil',sample.oilFraction]].map(([key,v])=>'<span>'+key+' <b>'+(Number.isFinite(v)?Math.round(v*100)+'%':'—')+'</b></span>').join('')+'</div>';
}
