/**
 * Fixed-window counter kept in memory: per isolate, so it is approximate across Cloudflare's
 * fleet, but it reliably stops a burst from one client (which lands on the same isolate).
 * Keys (client IPs) live only in this map, for at most one window, and are never logged.
 */
export function memoryRateLimiter(limit: number, windowMs = 60_000, maxKeys = 10_000) {
  let windowStart = 0;
  const counts = new Map<string, number>();
  return (key: string, now = Date.now()): boolean => {
    if (now - windowStart >= windowMs) {
      windowStart = now;
      counts.clear();
    }
    // Under a flood of distinct keys, stop tracking new ones rather than grow without bound.
    if (!counts.has(key) && counts.size >= maxKeys) return true;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= limit;
  };
}
