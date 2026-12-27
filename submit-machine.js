// One idempotency key per user intent, reused across retries/refresh.
export function createSubmitter({ storage, send, newKey }) {
  let state = storage.get() ?? { status: 'idle', key: null };
  // Refresh mid-flight: the request may or may not have landed, so a persisted
  // "submitting" resumes as "unknown" with the same key — never deadlocked,
  // never a fresh key that could charge twice.
  if (state.status === 'submitting') state = { ...state, status: 'unknown' };
  const save = () => storage.set(state);
  return {
    get state() { return state; },
    async submit(body) {
      if (state.status === 'submitting') return { ignored: true };
      if (!state.key) state = { status: 'idle', key: newKey() };
      state = { ...state, status: 'submitting' }; save();
      try {
        const res = await send(body, state.key);
        if (res.status === 409) { state = { ...state, status: 'unknown' }; save(); return res; }
        if (res.status >= 200 && res.status < 300) {
          state = { status: 'confirmed', key: null }; save(); return res;
        }
        state = { ...state, status: 'failed' }; save(); return res;
      } catch {
        state = { ...state, status: 'unknown' }; save(); // outcome unknown: keep key
        return { status: 0, unknown: true };
      }
    },
    edit() { if (state.status !== 'submitting') { state = { status: 'idle', key: null }; save(); } },
  };
}
