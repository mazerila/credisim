/**
 * OpenAPI 3.1 document for the public REST API, generated from the same zod schemas that validate
 * requests. Example responses are computed by the engine, and response schemas are inferred from
 * them, so the docs never drift from the code.
 */
import { z } from 'zod';
import { CALC_RESOURCES, getUsuryRates, listUsuryRates, type CalcResource } from './resources';
import { LIMITS } from './tools';

type JsonSchema = Record<string, unknown> & { properties?: Record<string, Record<string, unknown>>; required?: string[] };

const cache = new WeakMap<CalcResource, JsonSchema>();
/** JSON Schema (draft 2020-12) of a resource's input, as clients send it (defaults are optional). */
export function inputJsonSchema(r: CalcResource): JsonSchema {
  let s = cache.get(r);
  if (!s) {
    const { $schema: _drop, ...rest } = z.toJSONSchema(r.schema, { io: 'input', target: 'draft-2020-12' }) as JsonSchema;
    s = rest;
    cache.set(r, s);
  }
  return s;
}

type Schema = Record<string, unknown> & { properties?: Record<string, Schema> };

/** Merge two inferred object schemas (array items of different shapes, like the offer checks). */
function merge(a: Schema, b: Schema): Schema {
  if (a.type !== 'object' || b.type !== 'object') return a;
  const properties = { ...a.properties };
  for (const [k, v] of Object.entries(b.properties ?? {})) properties[k] = properties[k] ? merge(properties[k], v) : v;
  return { type: 'object', properties };
}

/** Response schema inferred from an example value (types and nesting; array items merged). */
export function inferSchema(v: unknown): Schema {
  if (v === null) return { type: 'null' };
  if (Array.isArray(v)) return { type: 'array', items: v.length ? v.map(inferSchema).reduce(merge) : {} };
  if (typeof v === 'object') {
    const entries = Object.entries(v as object).filter(([, x]) => x !== undefined);
    return { type: 'object', properties: Object.fromEntries(entries.map(([k, x]) => [k, inferSchema(x)])) as Record<string, Schema> };
  }
  return { type: typeof v };
}

const problemSchema = {
  type: 'object',
  description: 'RFC 9457 problem details',
  required: ['type', 'title', 'status', 'detail'],
  properties: {
    type: { type: 'string', example: 'about:blank' },
    title: { type: 'string', example: 'Invalid input' },
    status: { type: 'integer', example: 400 },
    detail: { type: 'string', description: 'What is wrong, naming the field. Safe to show to a user or a model.' },
    error: { type: 'string', description: 'Same as detail (kept for clients of the first version)' },
    fields: { type: 'array', items: { type: 'string' }, description: 'Fields at fault (400 only)' },
    errors: {
      type: 'array',
      description: 'One entry per problem (400 only)',
      items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } },
    },
  },
};

const problemResponse = (description: string, example?: object) => ({
  description,
  content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' }, ...(example ? { example } : {}) } },
});

const RESPONSES = {
  BadRequest: problemResponse('Invalid input: `detail` names the field', {
    type: 'about:blank',
    title: 'Invalid input',
    status: 400,
    detail: 'rate_percent: Too big: expected number to be <=30',
    error: 'rate_percent: Too big: expected number to be <=30',
    fields: ['rate_percent'],
    errors: [{ field: 'rate_percent', message: 'Too big: expected number to be <=30' }],
  }),
  NotFound: problemResponse('Unknown resource or quarter'),
  PayloadTooLarge: problemResponse('Body larger than 8 KB'),
  TooManyRequests: {
    ...problemResponse('Rate limit reached (about 60 requests per minute per IP address)'),
    headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Seconds to wait' } },
  },
};

const ref = (name: keyof typeof RESPONSES) => ({ $ref: `#/components/responses/${name}` });

function calcDocs(r: CalcResource, today: Date) {
  const input = inputJsonSchema(r);
  const result = r.run(r.example as never, today);
  const resultName = r.schemaName.replace(/Input$/, 'Result');
  const ok = { description: 'Result', content: { 'application/json': { schema: { $ref: `#/components/schemas/${resultName}` }, example: result } } };
  const body = { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${r.schemaName}` }, example: r.example } } };
  const required = new Set(input.required ?? []);
  const parameters = Object.entries(input.properties ?? {}).map(([name, schema]) => {
    const { description, ...rest } = schema;
    return { name, in: 'query', required: required.has(name), description, schema: rest, example: r.example[name] };
  });

  const main = {
    get: {
      tags: [r.tag],
      operationId: r.operationId,
      summary: r.summary,
      description: `${r.description}\n\nInputs as query parameters. The same fields can be sent as a JSON body with POST.`,
      parameters,
      responses: { '200': ok, '400': ref('BadRequest'), '429': ref('TooManyRequests') },
    },
    post: {
      tags: [r.tag],
      operationId: `${r.operationId}Json`,
      summary: `${r.summary} (JSON body)`,
      description: `${r.description}\n\nSame as GET, with the inputs in a JSON body. Nothing is stored: the answer is 200 with the result.`,
      requestBody: body,
      responses: { '200': ok, '400': ref('BadRequest'), '413': ref('PayloadTooLarge'), '429': ref('TooManyRequests') },
    },
  };
  const legacy = r.legacyPath && {
    post: {
      tags: ['Deprecated'],
      operationId: `${r.operationId}Legacy`,
      deprecated: true,
      summary: `Deprecated: use /${r.path}`,
      description: 'First version of this endpoint, kept working. Answers with `Deprecation` and `Link: rel="successor-version"` headers.',
      requestBody: body,
      responses: { '200': ok, '400': ref('BadRequest'), '429': ref('TooManyRequests') },
    },
  };
  return { main, legacy, schemas: { [r.schemaName]: { ...input, additionalProperties: false }, [resultName]: inferSchema(result) } };
}

export function buildOpenApi(origin: string, today = new Date()) {
  const docs = CALC_RESOURCES.map((r) => ({ r, ...calcDocs(r, today) }));
  const usuryList = listUsuryRates(today);
  const usuryOne = getUsuryRates('current', today);
  return {
    openapi: '3.1.0',
    info: {
      title: 'Credisim calculation API',
      version: '1.1.0',
      description: [
        'French loan calculations from the engine behind [creditsimulator.web.app](https://creditsimulator.web.app): monthly payment, TAEG, insurance, usury and HCSF checks, offer checks, notary fees, and the usury rate tables.',
        'Public, free, no key. Rates are in percent as people say them (3.4 means 3.4 %); amounts in euros. Outputs are rounded to the cent and to 2 decimals for percentages.',
        '**Calculations** are read-only resources: `GET` with query parameters, or `POST` with the same fields as a JSON body. Nothing is stored. Unknown fields are rejected, so a typo is reported rather than ignored. Errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details.',
        `**Limits:** amount up to €${LIMITS.maxAmount.toLocaleString('en')}, ${LIMITS.maxMonths} months, rate ${LIMITS.maxRatePercent} %, insurance ${LIMITS.maxInsurancePercent} %; about 60 requests per minute per IP address (approximate).`,
        '**Privacy:** inputs are computed in memory and never written to a log or a database. The simulator website does not use this API and still computes everything in the browser.',
        'Results are estimates for information, not a loan offer.',
      ].join('\n\n'),
      license: { name: 'MIT', url: 'https://github.com/mazerila/credisim/blob/main/LICENSE' },
    },
    externalDocs: { description: 'How the numbers are calculated', url: 'https://github.com/mazerila/credisim/blob/main/docs/CALCULATIONS.md' },
    servers: [{ url: `${origin}/api/v1` }],
    // Public API: no authentication.
    security: [],
    tags: [
      { name: 'Loans', description: 'Loan simulations and offer checks' },
      { name: 'Property', description: 'Purchase costs' },
      { name: 'Reference data', description: 'Regulatory tables used by the calculations' },
      { name: 'Deprecated', description: 'First-version paths, kept working' },
    ],
    paths: {
      ...Object.fromEntries(docs.map((d) => [`/${d.r.path}`, d.main])),
      '/usury-rates': {
        get: {
          tags: ['Reference data'],
          operationId: 'listUsuryRates',
          summary: 'List usury rate tables',
          description: "Legal maximum TAEG (taux d'usure) per quarter, in percent, newest first (Banque de France).",
          responses: {
            '200': { description: 'Quarters', content: { 'application/json': { schema: inferSchema(usuryList), example: usuryList } } },
            '429': ref('TooManyRequests'),
          },
        },
      },
      '/usury-rates/{quarter}': {
        get: {
          tags: ['Reference data'],
          operationId: 'getUsuryRates',
          summary: 'Get one usury rate table',
          parameters: [
            { name: 'quarter', in: 'path', required: true, description: '`current`, or a quarter like `2026-Q4`', schema: { type: 'string', pattern: '^(current|\\d{4}-Q[1-4])$' }, example: 'current' },
          ],
          responses: {
            '200': { description: 'Quarter', content: { 'application/json': { schema: inferSchema(usuryOne), example: usuryOne } } },
            '404': ref('NotFound'),
            '429': ref('TooManyRequests'),
          },
        },
      },
      ...Object.fromEntries(docs.filter((d) => d.legacy).map((d) => [`/${d.r.legacyPath}`, d.legacy])),
    },
    components: {
      schemas: { ...Object.assign({}, ...docs.map((d) => d.schemas)), Problem: problemSchema },
      responses: RESPONSES,
    },
  };
}
