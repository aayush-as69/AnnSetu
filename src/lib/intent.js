// One idempotency key per user intent. The same action (method + path + body) reuses its key
// until it settles, so a retry after a lost response is recognised by the server as a replay
// instead of being performed twice. A definitive answer (success or a 4xx) retires the key.
export function createIntentStore(newKey = () => crypto.randomUUID()) {
  const open = new Map();
  const signature = (method, path, body) => `${method} ${path} ${JSON.stringify(body ?? null)}`;
  return {
    keyFor(method, path, body) {
      const sig = signature(method, path, body);
      if (!open.has(sig)) open.set(sig, newKey());
      return open.get(sig);
    },
    settle(method, path, body) {
      open.delete(signature(method, path, body));
    },
    size: () => open.size,
  };
}

// Network failures and 5xx are worth retrying with the same key; 4xx answers are final.
export const isRetryable = (err) => !err?.status || err.status >= 500;
