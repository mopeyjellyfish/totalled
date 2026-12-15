// Rust owns legality, split crossings, and rounding. Storage owns only records.
export function formatLap(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return '—';
  return `${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}.${String(ms%1000).padStart(3,'0')}`;
}
const valid=n=>Number.isSafeInteger(n)&&n>0;
const sectors=(a,ms)=>Array.isArray(a)&&a.length===2&&a.every(valid)&&a[0]<a[1]&&a[1]<ms;
export function bestBook(storage,{course,rules,setup,build,rate}) {
  const fields=[course,rules,setup,build,rate];if(fields.some(v=>v==null||v==='')) throw Error('Missing PB class');
  const key='TOTALLED:PB:'+JSON.stringify(fields);let record=null;
  function reload(){try{const v=JSON.parse(storage.getItem(key)),ms=v?.ms??v;if(valid(ms)&&(!record||ms<record.ms))record={ms,splits:sectors(v?.splits,ms)?v.splits.slice():null};}catch{}}
  reload();
  return {get best(){return record?.ms??null;},get splits(){return record?.splits?.slice()??null;},finish(ms,splits){if(!valid(ms)||(splits!==undefined&&!sectors(splits,ms)))return false;reload();if(record&&ms>=record.ms)return false;record={ms,splits:splits?.slice()??null};try{storage.setItem(key,JSON.stringify(record));}catch{}return true;}};
}
// Ordered worker replies: a restart can supersede a pose, never a scored finish.
export function finishInbox(book){let seen=0,delta=null;return t=>{if(t){const [,,,n,ms,e,w]=t;if(n>seen){const old=book.splits;delta=old?[e-old[0],w-old[1]]:null;book.finish(ms,[e,w]);}if(n===0)delta=null;seen=n;}return delta;};}
