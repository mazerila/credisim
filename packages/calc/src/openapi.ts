/**
 * OpenAPI 3.1 document for the public API, generated from the same zod schemas that validate
 * requests, with example responses computed by the engine (so the docs never drift from the code).
 */
import { z } from 'zod';
import { checkOffer, checkOfferInput, LIMITS, notaryFees, notaryFeesInput, simulateLoan, simulateLoanInput } from './tools';

const schema = (s: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s, { io: 'input', target: 'draft-2020-12' }) as Record<string, unknown>;
  return { ...rest, additionalProperties: false };
};

export const EXAMPLES = {
  'simulate-loan': { amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3, monthly_income: 5000 },
  'check-offer': { amount: 280000, rate_percent: 3.4, months: 300, monthly_payment: 1386.77, monthly_insurance: 70, taeg_percent: 3.87 },
  'notary-fees': { price: 300000, property_kind: 'old', first_time_buyer: false },
} as const;

const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: { type: 'string', description: 'What is wrong, naming the field. Safe to show to a user or a model.' },
    fields: { type: 'array', items: { type: 'string' }, description: 'The fields at fault (400 only)' },
  },
};

const errors = {
  '400': { description: 'Invalid input: the message names the field', content: { 'application/json': { schema: errorSchema, example: { error: 'rate_percent: Too big: expected number to be <=30', fields: ['rate_percent'] } } } },
  '413': { description: 'Body larger than 8 KB', content: { 'application/json': { schema: errorSchema } } },
  '429': { description: 'Rate limit reached (about 60 requests per minute per IP address). See Retry-After.', content: { 'application/json': { schema: errorSchema } } },
};

function operation(id: string, summary: string, description: string, input: z.ZodType, example: object, response: unknown) {
  return {
    post: {
      operationId: id,
      summary,
      description,
      requestBody: { required: true, content: { 'application/json': { schema: schema(input), example } } },
      responses: {
        '200': { description: 'Result', content: { 'application/json': { example: response } } },
        ...errors,
      },
    },
  };
}

export function buildOpenApi(origin: string, today = new Date()) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Credisim calculation API',
      version: '1.0.0',
      description: [
        'French loan calculations from the engine behind https://creditsimulator.web.app: monthly payment, TAEG, insurance, usury and HCSF checks, offer checks and notary fees.',
        'Public, free, no key. Rates are in percent as people say them (3.4 means 3.4 %); amounts in euros. Outputs are rounded to the cent and to 2 decimals for percentages.',
        `Limits: amount up to €${LIMITS.maxAmount.toLocaleString('en')}, ${LIMITS.maxMonths} months, rate ${LIMITS.maxRatePercent} %, insurance ${LIMITS.maxInsurancePercent} %; about 60 requests per minute per IP address (approximate).`,
        'Privacy: inputs are computed in memory and never written to a log or a database. The simulator website does not use this API and still computes everything in the browser.',
        'Results are estimates for information, not a loan offer.',
      ].join('\n\n'),
      license: { name: 'MIT', url: 'https://github.com/mazerila/credisim/blob/main/LICENSE' },
    },
    servers: [{ url: `${origin}/api/v1` }],
    paths: {
      '/simulate-loan': operation(
        'simulate_loan',
        'Simulate a fixed-rate loan',
        'Monthly payment, insurance, total cost, TAEG, and the French checks (usury limit for the current quarter, 35 % debt ratio if an income is given, 25-year limit for home loans).',
        simulateLoanInput,
        EXAMPLES['simulate-loan'],
        simulateLoan(EXAMPLES['simulate-loan'], today),
      ),
      '/check-offer': operation(
        'check_offer',
        'Check the figures of a loan offer',
        'Recomputes the payment, rate, TAEG and total cost of an offer and compares them with what it states, plus the usury, debt-ratio and duration checks. Figures left out are computed and listed in not_checked.',
        checkOfferInput,
        EXAMPLES['check-offer'],
        checkOffer(EXAMPLES['check-offer'], today),
      ),
      '/notary-fees': operation(
        'notary_fees',
        'Estimate notary fees for a purchase in France',
        'Transfer taxes, notary emoluments (VAT included) and other costs, for an existing home or a new build.',
        notaryFeesInput,
        EXAMPLES['notary-fees'],
        notaryFees(EXAMPLES['notary-fees']),
      ),
    },
  };
}
