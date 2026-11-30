/**
 * The public REST API as one runtime-neutral fetch handler (Request → Response), so it runs on
 * Cloudflare Workers, Deno, Bun or Node 18+ unchanged. It never logs anything: requests hold
 * amounts, rates and incomes, and those stay out of every log.
 *
 *   GET  /api/v1/loan-simulations?amount=…   (or POST with a JSON body)   also offer-checks, notary-fees
 *   POST /api/v1/simulations, /simulation-comparisons, and one resource per website tool
 *   GET  /api/v1/usury-rates, /usury-rates/current, /usury-rates/{quarter}, /countries[/{code}], /loan-types
 *   GET  /api/v1/docs (Swagger UI), /api/v1/openapi.json
 * Errors are RFC 9457 problem details (application/problem+json).
 */
import { z } from 'zod';
import { swaggerPage } from './docs';
import { buildOpenApi, inputJsonSchema } from './openapi';
import { InputError } from './errors';
import { getCountry, listCountries, listLoanTypes } from './reference';
import { CALC_RESOURCES, getUsuryRates, isPostOnly, listUsuryRates, type CalcResource } from './resources';

export const API_PREFIX = '/api/v1';
/** Request bodies above this size are refused before parsing (the largest valid body is well under 1 KB). */
export const MAX_BODY_BYTES = 8_192;
/** Must match [[ratelimits]] in wrangler.toml. */
export const RATE_LIMIT_PER_MINUTE = 60;
/** When the pre-REST paths (/simulate-loan, /check-offer) were deprecated: 2026-11-29 (RFC 9745). */
const DEPRECATED_AT = '@1795910400';

export interface HandlerOptions {
  /** Returns false when the caller is over its limit. Leave out to disable rate limiting (tests, local). */
  rateLimit?: (request: Request) => Promise<boolean>;
  /** Clock for the usury table; tests pin it. */
  now?: () => Date;
  /** Public docs page that / redirects to and the index links to. Defaults to this API's own Swagger UI. */
  docsUrl?: string;
  /**
   * OpenAPI document built ahead of time for `origin` (the Worker does this at deploy time: building it
   * per request costs far more CPU than the free plan allows). Left out, it is built on each request.
   */
  openapi?: { text: string; origin: string };
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Expose-Headers': 'Retry-After, RateLimit-Policy, Deprecation, Link',
  'Access-Control-Max-Age': '86400',
};

const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...CORS };

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...extra },
  });
}

const TITLES: Record<number, string> = {
  400: 'Invalid input',
  404: 'Not found',
  405: 'Method not allowed',
  413: 'Body too large',
  429: 'Too many requests',
  500: 'Internal error',
};

/**
 * RFC 9457 problem details. `error` repeats `detail` (the field-naming message), kept for clients
 * written against the first version of the API.
 */
export function problem(status: number, detail: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: TITLES[status] ?? 'Error', status, detail, error: detail, ...extra }, null, 2), {
    status,
    headers: { 'Content-Type': 'application/problem+json; charset=utf-8', ...BASE_HEADERS, ...headers },
  });
}

/** "amount: Too big: expected number to be <=5000000" — names the field so an agent can fix its call. */
export function describeIssues(error: z.ZodError) {
  const errors: { field: string; message: string }[] = [];
  const parts = error.issues.map((i) => {
    const field = i.path.length ? i.path.join('.') : i.code === 'unrecognized_keys' ? i.keys.join(', ') : '';
    errors.push({ field, message: i.message });
    // Custom messages often start with the field name already.
    return field && i.code !== 'unrecognized_keys' && !i.message.startsWith(field) ? `${field}: ${i.message}` : i.message;
  });
  return { detail: parts.join('; '), fields: errors.map((e) => e.field).filter(Boolean), errors };
}

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const tooLarge = () => ({ ok: false as const, response: problem(413, `Body too large (max ${MAX_BODY_BYTES} bytes)`) });
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return tooLarge();
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return tooLarge();
  try {
    const value = JSON.parse(text || 'null');
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, response: problem(400, 'Body must be a JSON object, e.g. {"amount": 280000, "rate_percent": 3.4, "months": 300}') };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, response: problem(400, 'Body is not valid JSON') };
  }
}

/** Query string → object, typed from the input schema ("280000" → 280000, "true" → true). Bad values stay strings, so validation names them. */
export function queryToObject(params: URLSearchParams, resource: CalcResource): Record<string, unknown> {
  const props = (inputJsonSchema(resource).properties ?? {}) as Record<string, { type?: string }>;
  const out: Record<string, unknown> = {};
  params.forEach((raw, key) => {
    const type = props[key]?.type;
    const v = raw.trim();
    if ((type === 'number' || type === 'integer') && v !== '' && Number.isFinite(Number(v))) out[key] = Number(v);
    else if (type === 'boolean' && (v === 'true' || v === 'false')) out[key] = v === 'true';
    else out[key] = raw;
  });
  return out;
}

/** Read-only reference resources, listed in the index after the calculations. */
const REFERENCE = ['usury-rates', 'countries', 'loan-types'];

const methodNotAllowed = (allow: string) => problem(405, `Use ${allow.replace(', OPTIONS', '')}`, {}, { Allow: allow });

export async function handleRequest(request: Request, options: HandlerOptions = {}): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const today = () => options.now?.() ?? new Date();
  const method = request.method === 'HEAD' ? 'GET' : request.method;

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (options.rateLimit && !(await options.rateLimit(request))) {
    return problem(429, `The limit is about ${RATE_LIMIT_PER_MINUTE} requests per minute per IP address. Try again in a minute.`, {}, { 'Retry-After': '60' });
  }

  if (path === '/' || path === '/api') {
    return new Response(null, { status: 302, headers: { Location: options.docsUrl ?? `${API_PREFIX}/docs`, ...BASE_HEADERS } });
  }
  if (!path.startsWith(API_PREFIX)) return problem(404, `Unknown path. The API lives under ${API_PREFIX}; docs at ${API_PREFIX}/docs`);
  const rest = path.slice(API_PREFIX.length).replace(/^\//, '');

  // --- Index, docs, OpenAPI -------------------------------------------------------------
  if (rest === '' || rest === 'docs' || rest === 'openapi.json') {
    if (method !== 'GET') return methodNotAllowed('GET, OPTIONS');
    if (rest === 'docs') {
      return new Response(swaggerPage(`${API_PREFIX}/openapi.json`), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...BASE_HEADERS, 'Cache-Control': 'public, max-age=3600' },
      });
    }
    if (rest === 'openapi.json') {
      const cache = { 'Cache-Control': 'public, max-age=3600' };
      if (!options.openapi) return json(buildOpenApi(url.origin, today()), 200, cache);
      const { text, origin } = options.openapi;
      // Served from another address (local dev, a test Worker): point "Try it out" there.
      const body = origin === url.origin ? text : text.split(`"${origin}/api/v1"`).join(JSON.stringify(`${url.origin}/api/v1`));
      return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', ...BASE_HEADERS, ...cache } });
    }
    const base = `${url.origin}${API_PREFIX}`;
    return json({
      name: 'Credisim calculation API',
      version: 'v1',
      docs: options.docsUrl ?? `${base}/docs`,
      openapi: `${base}/openapi.json`,
      resources: {
        ...Object.fromEntries(CALC_RESOURCES.map((r) => [r.path, `${base}/${r.path}`])),
        ...Object.fromEntries(REFERENCE.map((p) => [p, `${base}/${p}`])),
      },
      simulator: 'https://creditsimulator.web.app',
    });
  }

  // --- Usury rates (reference data) -----------------------------------------------------
  const usury = rest.match(/^usury-rates(?:\/([^/]+))?$/);
  if (usury) {
    if (method !== 'GET') return methodNotAllowed('GET, OPTIONS');
    if (!usury[1]) return json(listUsuryRates(today()));
    const one = getUsuryRates(decodeURIComponent(usury[1]), today());
    return one ? json(one) : problem(404, `No usury table for "${usury[1]}". Use "current" or a quarter like 2026-Q4; GET ${API_PREFIX}/usury-rates lists them.`);
  }

  // --- Countries and loan types (reference data) -------------------------------------------
  const country = rest.match(/^countries(?:\/([^/]+))?$/);
  if (country || rest === 'loan-types') {
    if (method !== 'GET') return methodNotAllowed('GET, OPTIONS');
    if (rest === 'loan-types') return json(listLoanTypes());
    if (!country![1]) return json(listCountries());
    const one = getCountry(decodeURIComponent(country![1]));
    return one ? json(one) : problem(404, `No country "${country![1]}". GET ${API_PREFIX}/countries lists them (FR, BE, DE, ES, IT, NL).`);
  }

  // --- Calculations ----------------------------------------------------------------------
  const resource = CALC_RESOURCES.find((r) => r.path === rest);
  const legacy = resource ? undefined : CALC_RESOURCES.find((r) => r.legacyPath === rest);
  const target = resource ?? legacy;
  if (!target) {
    const list = [...CALC_RESOURCES.map((r) => r.path), ...REFERENCE].map((p) => `${API_PREFIX}/${p}`).join(', ');
    return problem(404, `Unknown resource. Available: ${list}. Docs: ${API_PREFIX}/docs`);
  }
  // Legacy paths were POST-only; keep them exactly that way.
  if (legacy && method !== 'POST') return methodNotAllowed('POST, OPTIONS');
  if (isPostOnly(target)) {
    if (method !== 'POST') return problem(405, 'Use POST with a JSON body: this resource takes a list', {}, { Allow: 'POST, OPTIONS' });
  } else if (method !== 'GET' && method !== 'POST') return methodNotAllowed('GET, POST, OPTIONS');

  let input: unknown;
  if (method === 'GET') {
    input = queryToObject(url.searchParams, target);
  } else {
    const body = await readJson(request);
    if (!body.ok) return body.response;
    input = body.value;
  }

  const parsed = target.schema.safeParse(input);
  if (!parsed.success) {
    const { detail, fields, errors } = describeIssues(parsed.error);
    return problem(400, detail, { fields, errors });
  }

  const headers: Record<string, string> = legacy
    ? { Deprecation: DEPRECATED_AT, Link: `<${API_PREFIX}/${target.path}>; rel="successor-version"` }
    : {};
  try {
    return json(target.run(parsed.data as never, today()), 200, headers);
  } catch (e) {
    // A rule across several fields (region of another country, duration too long for the loan type…).
    if (e instanceof InputError) return problem(400, e.message, { fields: [e.field], errors: [{ field: e.field, message: e.reason }] });
    // Never echo internals or inputs.
    return problem(500, 'Internal error');
  }
}
