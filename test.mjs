import assert from 'node:assert';
import { createSubmitter } from './submit-machine.js';
import { createMockServer, createSend } from './mock-server.js';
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
// --- End to end against the mock server (the contract, not inline stubs) ---
// Timeout after charge: response lost, client lands in "unknown", retry with
// the same key replays the stored order. Exactly one charge, ever.
{
  const server = createMockServer();
  const s = createSubmitter({ storage: mem(), newKey, send: createSend(server, { dropFirstResponse: true }) });
  const first = await s.submit({ amount: 5000 });
  assert.equal(first.unknown, true);
  assert.equal(s.state.status, 'unknown');
  assert.equal(server.charges.length, 1); // server DID charge; client just doesn't know
  const retry = await s.submit({ amount: 5000 });
  assert.equal(retry.status, 201);
  assert.equal(retry.body.replayed, true);
  assert.equal(retry.body.id, server.charges[0].id);
  assert.equal(server.charges.length, 1); // retry did not charge again
  assert.equal(s.state.status, 'confirmed');
}
// Negative control: a naive client minting a fresh key per retry double-charges
// under the identical dropped-response scenario, so the test above can fail.
{
  const server = createMockServer();
  const send = createSend(server, { dropFirstResponse: true });
  await assert.rejects(() => send({ amount: 5000 }, newKey()));
  await send({ amount: 5000 }, newKey()); // fresh key = new intent = second charge
  assert.equal(server.charges.length, 2);
}
// Server contract: 422 on key reuse with a different body (incl. type change),
// 409 while in flight, 400 without a key, replay returns the original order.
{
  const server = createMockServer({ delayMs: 30 });
  const inFlight = server.handle({ key: 'k-1', body: { amount: 5000 } });
  const dup = await server.handle({ key: 'k-1', body: { amount: 5000 } });
  assert.equal(dup.status, 409);
  assert.equal(dup.headers['retry-after'], '1');
  const done = await inFlight;
  assert.equal(done.status, 201);
  const replay = await server.handle({ key: 'k-1', body: { amount: 5000 } });
  assert.equal(replay.body.id, done.body.id);
  assert.equal(replay.body.replayed, true);
  assert.equal((await server.handle({ key: 'k-1', body: { amount: 6000 } })).status, 422);
  assert.equal((await server.handle({ key: 'k-1', body: { amount: '5000' } })).status, 422);
  assert.equal((await server.handle({ body: { amount: 5000 } })).status, 400);
  assert.equal(server.charges.length, 1);
}
// Key expiry: after the TTL the same key is a fresh intent and may charge again.
{
  let t = 0;
  const server = createMockServer({ delayMs: 0, ttlMs: 1000, now: () => t });
  await server.handle({ key: 'k-2', body: { amount: 5000 } });
  t = 999;
  assert.equal((await server.handle({ key: 'k-2', body: { amount: 5000 } })).body.replayed, true);
  t = 1000;
  const again = await server.handle({ key: 'k-2', body: { amount: 5000 } });
  assert.equal(again.body.replayed, undefined);
  assert.equal(server.charges.length, 2);
}
// Refresh mid-flight: persisted "submitting" resumes as "unknown" (same key),
// so the form is neither deadlocked nor free to mint a second charge.
{
  const server = createMockServer();
  const storage = mem();
  const s1 = createSubmitter({ storage, newKey, send: createSend(server, { dropFirstResponse: true }) });
  await s1.submit({ amount: 5000 }); // charged, response lost
  storage.set({ status: 'submitting', key: storage.get().key }); // as a refresh mid-flight would find it
  const s2 = createSubmitter({ storage, newKey, send: createSend(server) });
  assert.equal(s2.state.status, 'unknown');
  const retry = await s2.submit({ amount: 5000 });
  assert.equal(retry.body.replayed, true);
  assert.equal(server.charges.length, 1);
  // Confirmed result clears the key: the next intent mints a fresh one.
  const next = await s2.submit({ amount: 5000 });
  assert.equal(next.body.replayed, undefined);
  assert.equal(server.charges.length, 2);
}
// Drop state is per sender: a second sender drops its own first response too.
{
  const server = createMockServer();
  await assert.rejects(() => createSend(server, { dropFirstResponse: true })({ amount: 1 }, newKey()));
  await assert.rejects(() => createSend(server, { dropFirstResponse: true })({ amount: 1 }, newKey()));
}
// Fingerprint is deep: nested key order replays, nested difference is 422.
{
  const server = createMockServer({ delayMs: 0 });
  await server.handle({ key: 'k-3', body: { amount: 5000, meta: { a: 1, b: 2 } } });
  assert.equal((await server.handle({ key: 'k-3', body: { meta: { b: 2, a: 1 }, amount: 5000 } })).body.replayed, true);
  assert.equal((await server.handle({ key: 'k-3', body: { amount: 5000, meta: { a: 1, b: 3 } } })).status, 422);
  assert.equal(server.charges.length, 1);
}
console.log('PASS: double-click ignored, timeout->unknown, refresh reuses key, edit rotates key');
console.log('PASS: mock server e2e — dropped response replays with one charge, naive client double-charges (negative control), 409/422/400 contract, TTL expiry');
