/**
 * Cloudflare Worker entry for the public API (https://credisim-api.credisim-calc.workers.dev).
 * Rate limit: Workers rate-limiting binding, keyed by client IP. The IP is only a counter key
 * and is never logged; observability (Workers Logs) is off in wrangler.toml.
 */
import { handleRequest } from '../src/http';

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
interface Env {
  LIMITER?: RateLimiter;
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const limiter = env.LIMITER;
    return handleRequest(request, {
      rateLimit: limiter
        ? async (req) => (await limiter.limit({ key: req.headers.get('cf-connecting-ip') ?? 'unknown' })).success
        : undefined,
    });
  },
};
