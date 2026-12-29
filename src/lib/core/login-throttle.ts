// Failed-login throttle. An attempt is reserved before the asynchronous password check,
// so concurrent guesses cannot all pass on the same stale count.
const LIMIT = 10;
const WINDOW = 5 * 60000;
const CAPACITY = 5000;
type Entry = { count: number; until: number };

// Unknown identifiers live in their own pool and cannot evict counters of real accounts.
const g = globalThis as unknown as { __loginThrottle?: { known: Map<string, Entry>; unknown: Map<string, Entry>; swept: number } };
const st = (g.__loginThrottle ||= { known: new Map(), unknown: new Map(), swept: 0 });

function sweep(t: number) {
  if (t - st.swept < 30000 && st.known.size < CAPACITY && st.unknown.size < CAPACITY) return;
  st.swept = t;
  for (const pool of [st.known, st.unknown]) {
    for (const [k, e] of pool) if (e.until <= t) pool.delete(k);
    if (pool.size < CAPACITY) continue;
    // Still full: drop the least suspicious counters first, oldest first among equals.
    const victims = [...pool].sort((a, b) => a[1].count - b[1].count || a[1].until - b[1].until).slice(0, pool.size - CAPACITY + 500);
    for (const [k] of victims) pool.delete(k);
  }
}

export type Attempt = { success: () => void; cancel: () => void };

/** Reserve one attempt, or return null when the account is temporarily locked. */
export function reserveAttempt(identifier: string, userId?: string): Attempt | null {
  const t = Date.now();
  sweep(t);
  const pool = userId ? st.known : st.unknown;
  const key = userId || identifier.toLowerCase().slice(0, 128);
  let e = pool.get(key);
  if (!e || e.until <= t) pool.set(key, (e = { count: 0, until: t + WINDOW }));
  if (e.count >= LIMIT) return null;
  e.count++;
  const mine = e;
  return {
    success: () => { pool.delete(key); },
    cancel: () => { mine.count = Math.max(0, mine.count - 1); },
  };
}
