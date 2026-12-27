// Mock orders server implementing the idempotency contract the article teaches:
// one key per user intent; same key + same body replays the stored response;
// same key + different body is 422; a duplicate while in flight is 409.
// Zero dependencies. Run directly (`node mock-server.js`) for a real HTTP
// server on port 8787, or import createMockServer() for in-process tests.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Canonical JSON: object keys sorted recursively, array order preserved,
// types significant (5000 !== "5000").
const fingerprint = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
  const entries = Object.keys(value).sort()
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${fingerprint(value[k])}`);
  return `{${entries.join(',')}}`;
};

export function createMockServer({ delayMs = 20, ttlMs = 24 * 60 * 60 * 1000, now = Date.now } = {}) {
  const records = new Map(); // key -> { fingerprint, status, response, expiresAt, inFlight }
  const charges = [];        // the side effect that must happen exactly once per key
  let orderSeq = 0;

  async function handle({ key, body }) {
    if (!key || typeof key !== 'string' || key.length > 255 || /[^\x21-\x7e]/.test(key)) {
      return { status: 400, body: { error: 'missing or invalid Idempotency-Key' } };
    }
    const fp = fingerprint(body);
    const existing = records.get(key);
    if (existing && existing.expiresAt > now()) {
      if (existing.fingerprint !== fp) {
        return { status: 422, body: { error: 'key already used with a different body' } };
      }
      if (existing.inFlight) {
        return { status: 409, headers: { 'retry-after': '1' }, body: { error: 'request in progress' } };
      }
      return { status: existing.status, body: { ...existing.response, replayed: true } };
    }

    // Claim synchronously before any await, so a concurrent duplicate sees
    // the in-flight record instead of starting a second charge.
    const record = { fingerprint: fp, status: null, response: null, inFlight: true, expiresAt: now() + ttlMs };
    records.set(key, record);
    await new Promise((r) => setTimeout(r, delayMs)); // simulated payment work
    const order = { id: `order-${++orderSeq}`, amount: body?.amount ?? null };
    charges.push(order);
    record.status = 201;
    record.response = order;
    record.inFlight = false;
    return { status: 201, body: order };
  }

  return { handle, charges, records };
}

// Adapter matching the submit machine's send(body, key) signature.
// dropFirstResponse simulates the article's hardest case: the server charged
// the card, but the response died on the wire, so the client cannot know.
// The drop flag lives in this sender instance's closure, so each sender
// drops its own first response; senders never share drop state.
export function createSend(server, { dropFirstResponse = false } = {}) {
  let dropped = false;
  return async (body, key) => {
    const res = await server.handle({ key, body });
    if (dropFirstResponse && !dropped) {
      dropped = true;
      throw new Error('network timeout: response lost after server processed request');
    }
    return res;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createMockServer();
  createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* fall through to 400 below */ }
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'content-type, idempotency-key',
      };
      if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
      const out = req.method === 'POST' && req.url === '/orders'
        ? await server.handle({ key: req.headers['idempotency-key'], body })
        : { status: 404, body: { error: 'POST /orders only' } };
      res.writeHead(out.status, { 'content-type': 'application/json', ...cors, ...(out.headers ?? {}) });
      res.end(JSON.stringify(out.body));
    });
  }).listen(8787, () => console.log('mock orders server: POST http://localhost:8787/orders (Idempotency-Key header required)'));
}
