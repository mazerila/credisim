import { describe, expect, it } from 'vitest';
import { handleRequest, MAX_BODY_BYTES } from './http';
import { checkOffer, notaryFees, simulateLoan } from './tools';

const TODAY = new Date('2026-11-02');
const BASE = 'https://api.example';
const req = (path: string, init: RequestInit = {}) => handleRequest(new Request(BASE + path, init), { now: () => TODAY });
const get = (path: string) => req(path);
const post = (path: string, body: unknown) =>
  req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const LOAN = { amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3 };

describe('calculation resources', () => {
  it('GET /loan-simulations with query parameters returns the tool result', async () => {
    const res = await get('/api/v1/loan-simulations?amount=280000&rate_percent=3.4&months=300&insurance_rate_percent=0.3');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual(simulateLoan(LOAN, TODAY));
  });
  it('POST /loan-simulations with a JSON body gives the same result', async () => {
    const res = await post('/api/v1/loan-simulations', LOAN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(simulateLoan(LOAN, TODAY));
  });
  it('offer-checks and notary-fees, by GET and POST', async () => {
    const offer = { amount: 280000, rate_percent: 3.4, months: 300, monthly_payment: 1386.77 };
    expect(await (await post('/api/v1/offer-checks', offer)).json()).toEqual(checkOffer(offer, TODAY));
    expect(await (await get('/api/v1/offer-checks?amount=280000&rate_percent=3.4&months=300&monthly_payment=1386.77')).json()).toEqual(checkOffer(offer, TODAY));
    const fees = await (await get('/api/v1/notary-fees?price=300000&property_kind=new&first_time_buyer=true')).json();
    expect(fees).toEqual(notaryFees({ price: 300000, property_kind: 'new', first_time_buyer: true }));
  });
  it('accepts a trailing slash', async () => {
    expect((await get('/api/v1/notary-fees/?price=300000')).status).toBe(200);
  });
});

describe('deprecated first-version paths', () => {
  it('POST /simulate-loan still works and points to its successor', async () => {
    const res = await post('/api/v1/simulate-loan', LOAN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(simulateLoan(LOAN, TODAY));
    expect(res.headers.get('deprecation')).toMatch(/^@\d+$/);
    expect(res.headers.get('link')).toBe('</api/v1/loan-simulations>; rel="successor-version"');
  });
  it('POST /check-offer still works; GET is not allowed there', async () => {
    expect((await post('/api/v1/check-offer', { amount: 1000, rate_percent: 3, months: 12 })).status).toBe(200);
    expect((await get('/api/v1/check-offer?amount=1000')).status).toBe(405);
  });
});

describe('usury rates', () => {
  it('lists the quarters, newest first, in percent', async () => {
    const body = await (await get('/api/v1/usury-rates')).json();
    expect(body.current_quarter).toBe('2026-Q4');
    expect(body.quarters[0]).toMatchObject({ quarter: '2026-Q4', current: true, mortgage_percent: { fixed20yPlus: 5.4 } });
  });
  it('gets one quarter, or the current one', async () => {
    expect(await (await get('/api/v1/usury-rates/current')).json()).toMatchObject({ quarter: '2026-Q4', table_out_of_date: false });
    expect(await (await get('/api/v1/usury-rates/2026-Q3')).json()).toMatchObject({ quarter: '2026-Q3', current: false, consumer_percent: { above6000: 8.56 } });
    expect((await get('/api/v1/usury-rates/1999-Q1')).status).toBe(404);
    expect((await post('/api/v1/usury-rates', {})).status).toBe(405);
  });
});

describe('errors (RFC 9457 problem details)', () => {
  it('400 names the bad field', async () => {
    const res = await post('/api/v1/loan-simulations', { amount: 280000, rate_percent: 0.034, months: 300 });
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = await res.json();
    expect(body).toMatchObject({ type: 'about:blank', title: 'Invalid input', status: 400, fields: ['rate_percent'] });
    expect(body.detail).toMatch(/^rate_percent is in percent/);
    expect(body.error).toBe(body.detail);
    expect(body.errors[0].field).toBe('rate_percent');
  });
  it('400 for a missing field, an unknown field, or a non-number in the query', async () => {
    expect((await (await post('/api/v1/loan-simulations', { amount: 280000, months: 300 })).json()).detail).toMatch(/^rate_percent: /);
    const unknown = await (await post('/api/v1/loan-simulations', { ...LOAN, rate: 3.4 })).json();
    expect(unknown.fields).toEqual(['rate']);
    const text = await get('/api/v1/loan-simulations?amount=280k&rate_percent=3.4&months=300');
    expect(text.status).toBe(400);
    expect((await text.json()).fields).toEqual(['amount']);
  });
  it('400 for invalid JSON or a non-object body', async () => {
    expect((await post('/api/v1/notary-fees', '{nope')).status).toBe(400);
    expect((await post('/api/v1/notary-fees', '[1]')).status).toBe(400);
    expect((await post('/api/v1/notary-fees', '')).status).toBe(400);
  });
  it('413 for a body over the limit', async () => {
    expect((await post('/api/v1/notary-fees', JSON.stringify({ price: 1, pad: 'x'.repeat(MAX_BODY_BYTES) }))).status).toBe(413);
  });
  it('404 for an unknown resource, 405 for the wrong method', async () => {
    expect((await get('/api/v1/nope')).status).toBe(404);
    expect((await get('/elsewhere')).status).toBe(404);
    const put = await req('/api/v1/loan-simulations', { method: 'PUT', body: '{}' });
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET, POST, OPTIONS');
  });
  it('429 when the rate limiter says no', async () => {
    const res = await handleRequest(new Request(BASE + '/api/v1/notary-fees?price=1'), { rateLimit: async () => false });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });
});

describe('CORS, index, docs and OpenAPI', () => {
  it('answers preflight', async () => {
    const res = await req('/api/v1/loan-simulations', { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });
  it('redirects / to the docs and lists the resources at /api/v1', async () => {
    const root = await get('/');
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/api/v1/docs');
    const body = await (await get('/api/v1')).json();
    expect(Object.keys(body.resources)).toEqual([
      'loan-simulations', 'offer-checks', 'notary-fees', 'simulations', 'simulation-comparisons', 'early-repayments', 'renegotiations',
      'insurance-switches', 'revolving-credits', 'instalment-plans', 'car-lease-comparisons', 'debt-consolidations', 'bridge-loans',
      'rental-investments', 'rent-vs-buy-comparisons', 'usury-rates', 'countries', 'loan-types',
    ]);
    expect(body.docs).toBe(`${BASE}/api/v1/docs`);
  });
  it('serves Swagger UI', async () => {
    const res = await get('/api/v1/docs');
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('swagger-ui-dist@5.17.14');
    expect(html).toContain('"/api/v1/openapi.json"');
  });
  it('serves an OpenAPI 3.1 document with GET parameters, POST bodies and computed examples', async () => {
    const doc = await (await get('/api/v1/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers[0].url).toBe(`${BASE}/api/v1`);
    expect(Object.keys(doc.paths)).toEqual([
      '/loan-simulations', '/offer-checks', '/notary-fees', '/simulations', '/simulation-comparisons', '/early-repayments', '/renegotiations',
      '/insurance-switches', '/revolving-credits', '/instalment-plans', '/car-lease-comparisons', '/debt-consolidations', '/bridge-loans',
      '/rental-investments', '/rent-vs-buy-comparisons', '/usury-rates', '/usury-rates/{quarter}', '/countries', '/countries/{code}',
      '/loan-types', '/simulate-loan', '/check-offer',
    ]);
    const sim = doc.paths['/loan-simulations'];
    const amount = sim.get.parameters.find((p: { name: string }) => p.name === 'amount');
    expect(amount).toMatchObject({ in: 'query', required: true, schema: { type: 'number', maximum: 5_000_000 } });
    expect(sim.get.parameters.find((p: { name: string }) => p.name === 'loan_type').required).toBe(false);
    expect(sim.post.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/LoanSimulationInput');
    expect(sim.get.responses['200'].content['application/json'].example.monthly_payment).toBe(1386.77);
    expect(doc.components.schemas.LoanSimulationInput.required).toEqual(['amount', 'rate_percent', 'months']);
    expect(doc.components.schemas.LoanSimulationInput.additionalProperties).toBe(false);
    expect(doc.components.schemas.LoanSimulationResult.properties.taeg_percent.type).toBe('number');
    expect(doc.paths['/simulate-loan'].post.deprecated).toBe(true);
    // Every $ref resolves.
    const refs = JSON.stringify(doc).match(/"#\/components\/[^"]+"/g) ?? [];
    for (const r of refs) {
      const [, , kind, name] = JSON.parse(r).split('/');
      expect(doc.components[kind][name], r).toBeDefined();
    }
  });
});

describe('public docs page option', () => {
  it('redirects / and links the index to the given docs page', async () => {
    const opts = { docsUrl: 'https://site.example/api' };
    const root = await handleRequest(new Request(BASE + '/'), opts);
    expect(root.headers.get('location')).toBe('https://site.example/api');
    expect((await (await handleRequest(new Request(BASE + '/api/v1'), opts)).json()).docs).toBe('https://site.example/api');
  });
});

describe('prebuilt OpenAPI document', () => {
  it('is served as given, pointed at the address it is served from', async () => {
    const text = JSON.stringify({ openapi: '3.1.0', servers: [{ url: 'https://api.prod.example/api/v1' }] });
    const opts = { openapi: { text, origin: 'https://api.prod.example' } };
    const same = await handleRequest(new Request('https://api.prod.example/api/v1/openapi.json'), opts);
    expect(await same.text()).toBe(text);
    const other = await (await handleRequest(new Request('http://localhost:8787/api/v1/openapi.json'), opts)).json();
    expect(other.servers[0].url).toBe('http://localhost:8787/api/v1');
  });
});
