/**
 * Cloudflare Worker entry for the public API (PUBLIC_ORIGIN in origin.ts).
 * Rate limit: an in-memory counter per isolate plus the Workers rate-limiting binding, keyed by
 * client IP. The IP is only a counter key and is never logged; observability (Workers Logs) is off
 * in wrangler.toml.
 */
import { handleRequest, RATE_LIMIT_PER_MINUTE } from '../src/http';
import { memoryRateLimiter } from '../src/ratelimit';
// Built before each deploy by scripts/build-openapi.ts ([build] in wrangler.toml).
import openapiText from './openapi.generated.txt';
import { PUBLIC_ORIGIN } from './origin';

// Strict local counter per isolate; the Cloudflare binding adds a looser, per-location limit on top.
const local = memoryRateLimiter(RATE_LIMIT_PER_MINUTE);

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
interface Env {
  LIMITER?: RateLimiter;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const limiter = env.LIMITER;
    const response = await handleRequest(request, {
      docsUrl: 'https://creditsimulator.web.app/api',
      openapi: { text: openapiText, origin: PUBLIC_ORIGIN },
      rateLimit: async (req) => {
        const key = req.headers.get('cf-connecting-ip') ?? 'unknown';
        if (!local(key)) return false;
        return limiter ? (await limiter.limit({ key })).success : true;
      },
    });
    // IETF RateLimit-Policy draft header.
    response.headers.set('RateLimit-Policy', `${RATE_LIMIT_PER_MINUTE};w=60`);
    return response;
  },
};
