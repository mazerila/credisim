/**
 * The public API as one runtime-neutral fetch handler (Request → Response), so it runs on
 * Cloudflare Workers, Deno, Bun or Node 18+ unchanged. It never logs anything: request bodies
 * hold amounts, rates and incomes, and those stay out of every log.
 */
import { z } from 'zod';
import { buildOpenApi } from './openapi';
import { checkOffer, checkOfferInput, notaryFees, notaryFeesInput, simulateLoan, simulateLoanInput } from './tools';

export const API_PREFIX = '/api/v1';
/** Request bodies above this size are refused before parsing (the largest valid body is well under 1 KB). */
export const MAX_BODY_BYTES = 8_192;
/** Must match [[ratelimits]] in wrangler.toml. */
export const RATE_LIMIT_PER_MINUTE = 60;

type Tool = { schema: z.ZodObject; run: (input: never, today: Date) => unknown };

// Strict on the HTTP side: an unknown field ("rate" instead of "rate_percent") is a 400, not silently dropped.
export const ROUTES: Record<string, Tool> = {
  'simulate-loan': { schema: simulateLoanInput.strict(), run: simulateLoan as Tool['run'] },
  'check-offer': { schema: checkOfferInput.strict(), run: checkOffer as Tool['run'] },
  'notary-fees': { schema: notaryFeesInput.strict(), run: (x) => notaryFees(x) },
};

export interface HandlerOptions {
  /** Returns false when the caller is over its limit. Leave out to disable rate limiting (tests, local). */
  rateLimit?: (request: Request) => Promise<boolean>;
  /** Clock for the usury table; tests pin it. */
  now?: () => Date;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS,
      ...extra,
    },
  });
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  json({ error, ...extra }, status, headers);

/** "amount: Too big: expected number to be <=5000000" — names the field so an agent can fix its call. */
export function describeIssues(error: z.ZodError): { error: string; fields: string[] } {
  const fields: string[] = [];
  const parts = error.issues.map((i) => {
    const keys = i.code === 'unrecognized_keys' ? i.keys : [];
    const field = i.path.length ? i.path.join('.') : keys.join(', ');
    if (field) fields.push(field);
    // Custom messages often start with the field name already.
    return field && i.code !== 'unrecognized_keys' && !i.message.startsWith(field) ? `${field}: ${i.message}` : i.message;
  });
  return { error: parts.join('; '), fields };
}

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return { ok: false, response: fail(413, `Body too large (max ${MAX_BODY_BYTES} bytes)`) };
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return { ok: false, response: fail(413, `Body too large (max ${MAX_BODY_BYTES} bytes)`) };
  }
  try {
    const value = JSON.parse(text || 'null');
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, response: fail(400, 'Body must be a JSON object, e.g. {"amount": 280000, "rate_percent": 3.4, "months": 300}') };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, response: fail(400, 'Body is not valid JSON') };
  }
}

export async function handleRequest(request: Request, options: HandlerOptions = {}): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (options.rateLimit && !(await options.rateLimit(request))) {
    return fail(429, `Too many requests: the limit is about ${RATE_LIMIT_PER_MINUTE} per minute per IP address. Try again in a minute.`, {}, { 'Retry-After': '60' });
  }

  if (path === '/' || path === API_PREFIX) {
    if (request.method !== 'GET') return fail(405, 'Use GET', {}, { Allow: 'GET' });
    return json({
      name: 'Credisim calculation API',
      version: 'v1',
      docs: `${url.origin}${API_PREFIX}/openapi.json`,
      endpoints: Object.keys(ROUTES).map((r) => `POST ${url.origin}${API_PREFIX}/${r}`),
      simulator: 'https://creditsimulator.web.app',
    });
  }

  if (path === `${API_PREFIX}/openapi.json`) {
    if (request.method !== 'GET') return fail(405, 'Use GET', {}, { Allow: 'GET' });
    return json(buildOpenApi(url.origin, options.now?.() ?? new Date()), 200, { 'Cache-Control': 'public, max-age=3600' });
  }

  const name = path.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length + 1) : '';
  const tool = ROUTES[name];
  if (!tool) return fail(404, `Unknown endpoint. Available: ${Object.keys(ROUTES).map((r) => `POST ${API_PREFIX}/${r}`).join(', ')}`);
  if (request.method !== 'POST') return fail(405, 'Use POST with a JSON body', {}, { Allow: 'POST, OPTIONS' });

  const body = await readJson(request);
  if (!body.ok) return body.response;

  const parsed = tool.schema.safeParse(body.value);
  if (!parsed.success) {
    const { error, fields } = describeIssues(parsed.error);
    return fail(400, error, { fields });
  }
  try {
    return json(tool.run(parsed.data as never, options.now?.() ?? new Date()));
  } catch {
    // Never echo internals or inputs.
    return fail(500, 'Internal error');
  }
}
