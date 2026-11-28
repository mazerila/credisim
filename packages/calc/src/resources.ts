/**
 * The REST resources, described once and shared by the HTTP handler and the OpenAPI document.
 * Calculation resources are read-only: GET with query parameters, or POST with the same fields
 * as a JSON body. Nothing is created or stored, so both answer 200.
 */
import { z } from 'zod';
import { usuryData, usuryTable } from './engine';
import { checkOffer, checkOfferInput, notaryFees, notaryFeesInput, simulateLoan, simulateLoanInput } from './tools';

export interface CalcResource {
  /** Path under /api/v1 */
  path: string;
  /** Pre-REST path, still answered (POST only) with a Deprecation header */
  legacyPath?: string;
  /** OpenAPI tag and component name */
  tag: string;
  schemaName: string;
  operationId: string;
  summary: string;
  description: string;
  /** Strict: an unknown field ("rate" instead of "rate_percent") is a 400, not silently dropped */
  schema: z.ZodObject;
  run: (input: never, today: Date) => unknown;
  example: Record<string, string | number | boolean>;
}

export const CALC_RESOURCES: CalcResource[] = [
  {
    path: 'loan-simulations',
    legacyPath: 'simulate-loan',
    tag: 'Loans',
    schemaName: 'LoanSimulationInput',
    operationId: 'simulateLoan',
    summary: 'Simulate a fixed-rate loan',
    description:
      'Monthly payment, insurance, total cost, TAEG, and the French checks: usury limit for the current quarter, 35 % debt ratio (when an income is given) and the 25-year limit for home loans.',
    schema: simulateLoanInput.strict(),
    run: simulateLoan as CalcResource['run'],
    example: { amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3, monthly_income: 5000 },
  },
  {
    path: 'offer-checks',
    legacyPath: 'check-offer',
    tag: 'Loans',
    schemaName: 'OfferCheckInput',
    operationId: 'checkOffer',
    summary: 'Check the figures of a loan offer',
    description:
      'Recomputes the payment, rate, TAEG and total cost of an offer and compares them with what it states, plus the usury, debt-ratio and duration checks. Figures left out are computed and listed in not_checked.',
    schema: checkOfferInput.strict(),
    run: checkOffer as CalcResource['run'],
    example: { amount: 280000, rate_percent: 3.4, months: 300, monthly_payment: 1386.77, monthly_insurance: 70, taeg_percent: 3.87 },
  },
  {
    path: 'notary-fees',
    tag: 'Property',
    schemaName: 'NotaryFeesInput',
    operationId: 'estimateNotaryFees',
    summary: 'Estimate notary fees for a purchase in France',
    description: 'Transfer taxes, notary emoluments (VAT included) and other costs, for an existing home or a new build.',
    schema: notaryFeesInput.strict(),
    run: ((x: z.output<typeof notaryFeesInput>) => notaryFees(x)) as CalcResource['run'],
    example: { price: 300000, property_kind: 'old', first_time_buyer: false },
  },
];

// ---------------------------------------------------------------------------
// Usury rates (read-only reference data)
// ---------------------------------------------------------------------------

type RawQuarter = (typeof usuryData.quarters)[number];
const pct = (v: number) => Number((v * 100).toFixed(2));
const toPercent = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, pct(v)]));

function quarterResource(q: RawQuarter, current: string) {
  return {
    quarter: q.quarter,
    valid_from: q.validFrom,
    valid_to: q.validTo,
    current: q.quarter === current,
    /** Legal maximum TAEG in percent, by band */
    mortgage_percent: toPercent(q.mortgage),
    consumer_percent: toPercent(q.consumer),
    source: usuryData.source,
  };
}

export function listUsuryRates(today = new Date()) {
  const { table, stale } = usuryTable(today);
  const quarters = [...usuryData.quarters].sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  return {
    current_quarter: table.quarter,
    table_out_of_date: stale,
    quarters: quarters.map((q) => quarterResource(q, table.quarter)),
  };
}

/** "current" or a quarter id like "2026-Q4"; null when unknown. */
export function getUsuryRates(id: string, today = new Date()) {
  const { table, stale } = usuryTable(today);
  const q = id === 'current' ? table : usuryData.quarters.find((x) => x.quarter === id);
  if (!q) return null;
  return { ...quarterResource(q, table.quarter), table_out_of_date: q.quarter === table.quarter ? stale : undefined };
}
