import { describe, expect, it } from 'vitest';
import { handleRequest, MAX_BODY_BYTES } from './http';
import { simulateLoan } from './tools';

const TODAY = new Date('2026-11-02');
const BASE = 'https://api.example';
const call = (path: string, body?: unknown, init: RequestInit = {}) =>
  handleRequest(
    new Request(BASE + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      ...init,
    }),
    { now: () => TODAY },
  );

describe('POST endpoints', () => {
  it('simulate-loan returns the same JSON as the tool function', async () => {
    const input = { amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3 };
    const res = await call('/api/v1/simulate-loan', input);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual(simulateLoan(input, TODAY));
  });
  it('check-offer and notary-fees answer', async () => {
    const offer = await call('/api/v1/check-offer', { amount: 280000, rate_percent: 3.4, months: 300, monthly_payment: 1386.77 });
    expect(offer.status).toBe(200);
    expect((await offer.json()).checks[0]).toMatchObject({ check: 'payment', status: 'ok' });
    const fees = await call('/api/v1/notary-fees', { price: 300000 });
    expect(fees.status).toBe(200);
    expect((await fees.json()).total).toBeGreaterThan(20000);
  });
  it('accepts a trailing slash', async () => {
    expect((await call('/api/v1/notary-fees/', { price: 300000 })).status).toBe(200);
  });
});

describe('errors', () => {
  it('400 names the bad field', async () => {
    const res = await call('/api/v1/simulate-loan', { amount: 280000, rate_percent: 0.034, months: 300 });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/^rate_percent is in percent/);
    expect(body.fields).toEqual(['rate_percent']);
  });
  it('400 for a missing field and for an unknown field', async () => {
    const missing = await (await call('/api/v1/simulate-loan', { amount: 280000, months: 300 })).json();
    expect(missing.error).toMatch(/^rate_percent: /);
    const unknown = await call('/api/v1/simulate-loan', { amount: 280000, rate: 3.4, rate_percent: 3.4, months: 300 });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ fields: ['rate'] });
  });
  it('400 for invalid JSON or a non-object body', async () => {
    expect((await call('/api/v1/notary-fees', '{nope')).status).toBe(400);
    expect((await call('/api/v1/notary-fees', '[1]')).status).toBe(400);
    expect((await call('/api/v1/notary-fees', '')).status).toBe(400);
  });
  it('413 for a body over the limit', async () => {
    const res = await call('/api/v1/notary-fees', JSON.stringify({ price: 1, pad: 'x'.repeat(MAX_BODY_BYTES) }));
    expect(res.status).toBe(413);
  });
  it('404 for an unknown path, 405 for the wrong method', async () => {
    expect((await call('/api/v1/nope', {})).status).toBe(404);
    const get = await call('/api/v1/simulate-loan');
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toContain('POST');
  });
  it('429 when the rate limiter says no', async () => {
    const res = await handleRequest(new Request(BASE + '/api/v1/notary-fees', { method: 'POST', body: '{"price":1}' }), {
      rateLimit: async () => false,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });
});

describe('CORS, index and OpenAPI', () => {
  it('answers preflight', async () => {
    const res = await call('/api/v1/simulate-loan', undefined, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });
  it('lists the endpoints', async () => {
    const body = await (await call('/api/v1')).json();
    expect(body.endpoints).toHaveLength(3);
    expect(body.docs).toBe(`${BASE}/api/v1/openapi.json`);
  });
  it('serves an OpenAPI 3.1 document with schemas and computed examples', async () => {
    const doc = await (await call('/api/v1/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers[0].url).toBe(`${BASE}/api/v1`);
    const op = doc.paths['/simulate-loan'].post;
    const schema = op.requestBody.content['application/json'].schema;
    expect(schema.required).toEqual(['amount', 'rate_percent', 'months']);
    expect(schema.properties.amount.maximum).toBe(5_000_000);
    expect(schema.additionalProperties).toBe(false);
    expect(op.responses['200'].content['application/json'].example.monthly_payment).toBe(1386.77);
    expect(Object.keys(doc.paths)).toEqual(['/simulate-loan', '/check-offer', '/notary-fees']);
  });
});
