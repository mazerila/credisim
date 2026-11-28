import { describe, expect, it } from 'vitest';
import { memoryRateLimiter } from './ratelimit';

describe('memoryRateLimiter', () => {
  it('allows the limit per key, then refuses until the window ends', () => {
    const allow = memoryRateLimiter(3, 60_000);
    const t = 1_000_000;
    expect([1, 2, 3, 4].map(() => allow('a', t))).toEqual([true, true, true, false]);
    expect(allow('b', t)).toBe(true);
    expect(allow('a', t + 59_999)).toBe(false);
    expect(allow('a', t + 60_000)).toBe(true);
  });
  it('does not grow past maxKeys', () => {
    const allow = memoryRateLimiter(1, 60_000, 2);
    allow('a', 0);
    allow('b', 0);
    expect(allow('c', 0)).toBe(true);
    expect(allow('c', 0)).toBe(true);
  });
});
