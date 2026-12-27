# Double-submit demo

Companion prototype for the proposed Smashing Magazine article
"Double-Clicked, Refreshed, Offline: Designing Web Forms That Can't Submit Twice".
Zero dependencies, Node 18+.

- `submit-machine.js` — front-end submission state machine
  (idle → submitting → confirmed / failed / unknown). One idempotency key per
  user intent, persisted so a refresh resumes the same operation, rotated only
  after a confirmed result or a deliberate edit.
- `mock-server.js` — mock orders server implementing the contract: same key +
  same body replays the stored response, same key + different body is `422`,
  a duplicate while in flight is `409` with `Retry-After`, a missing/invalid
  key is `400`, keys expire after a TTL (24 h by default).
- `test.mjs` — asserted scenarios, including the hardest one: the server
  charged the card but the response was lost, the client lands in "unknown",
  and the retry replays the original order with exactly one charge. A
  negative control shows a naive client minting a fresh key per retry
  double-charging under the identical scenario.

## Run the tests

```sh
node test.mjs
```

## Run the mock server over HTTP

```sh
node mock-server.js
curl -X POST localhost:8787/orders \
  -H 'content-type: application/json' \
  -H 'idempotency-key: demo-1' \
  -d '{"amount":5000}'
# repeat the same request: same order id, "replayed": true, no second charge
```
