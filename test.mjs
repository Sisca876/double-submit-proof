import assert from 'node:assert';
import { createSubmitter } from './submit-machine.js';
const mem = () => { let v=null; return { get:()=>v, set:(x)=>{v={...x};} }; };
let n=0; const newKey=()=>'key-'+(++n);
// double-click: second submit ignored while first in flight
{
  const storage=mem(); let calls=0;
  const s=createSubmitter({storage,newKey,send:async()=>{calls++;await new Promise(r=>setTimeout(r,20));return{status:201};}});
  const [a,b]=await Promise.all([s.submit({}),s.submit({})]);
  assert.equal(calls,1); assert.equal(b.ignored,true); assert.equal(s.state.status,'confirmed');
}
// timeout -> unknown, refresh (new submitter, same storage) reuses same key
{
  const storage=mem(); const keys=[];
  let first=true;
  const send=async(_b,k)=>{keys.push(k); if(first){first=false; throw new Error('timeout');} return {status:201};};
  const s1=createSubmitter({storage,newKey,send});
  await s1.submit({}); assert.equal(s1.state.status,'unknown');
  const s2=createSubmitter({storage,newKey,send}); // simulated refresh
  await s2.submit({}); assert.equal(keys[0],keys[1]); assert.equal(s2.state.status,'confirmed');
}
// deliberate edit rotates key
{
  const storage=mem(); const keys=[];
  const s=createSubmitter({storage,newKey,send:async(_b,k)=>{keys.push(k);return{status:422};}});
  await s.submit({}); s.edit(); await s.submit({});
  assert.notEqual(keys[0],keys[1]);
}
console.log('PASS: double-click ignored, timeout->unknown, refresh reuses key, edit rotates key');
