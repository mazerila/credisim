/**
 * The REST resources, described once and shared by the HTTP handler and the OpenAPI document.
 * Calculation resources are read-only: GET with query parameters, or POST with the same fields
 * as a JSON body. Nothing is created or stored, so both answer 200.
 */
import { z } from 'zod';
import { usuryData, usuryTable } from './engine';
import { checkOffer, checkOfferInput, notaryFees, notaryFeesInput, simulateLoan, simulateLoanInput } from './tools';
import { compareSimulations, comparisonInput, fullSimulation, simulationInput } from './simulation';
import {
  bridgeLoanInput, bridgeLoanTool, carLeaseInput, carLeaseTool, consolidationInput, consolidationTool, earlyRepaymentInput, earlyRepaymentTool,
  instalmentInput, instalmentTool, insuranceSwitchInput, insuranceSwitchTool, renegotiationInput, renegotiationTool, rentalInput, rentalTool,
  rentVsBuyInput, rentVsBuyTool, revolvingInput, revolvingTool,
} from './calculators';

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
  example: Record<string, unknown>;
  /** Further inputs whose results are merged into the response schema (fields that are null in the main example). */
  schemaExamples?: Record<string, unknown>[];
  /** The page on the website that does the same thing */
  website?: string;
}

/** Resources whose input holds a list can only be sent as a JSON body. */
export const isPostOnly = (r: CalcResource) =>
  Object.values(r.schema.shape).some((f) => {
    let t = f as z.ZodType;
    // Look through optional() and default(); a ZodArray has its own unwrap() (its element), so stop there.
    while (!(t instanceof z.ZodArray) && (t instanceof z.ZodOptional || t instanceof z.ZodDefault)) t = t.unwrap() as z.ZodType;
    return t instanceof z.ZodArray;
  });

const SITE = 'https://creditsimulator.web.app';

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

  // --- The full simulator --------------------------------------------------------------
  {
    path: 'simulations',
    tag: 'Simulator',
    schemaName: 'SimulationInput',
    operationId: 'runSimulation',
    summary: 'Full simulation, every parameter of the website',
    description:
      'The whole simulator: home, personal, car and works loans; six countries; notary fees and works; PTZ; deferral and amortization; fixed, variable and capped rates; one or two borrowers; guarantees, fees and other loans. Returns everything the results page shows: monthly payment and phases, costs, TAEG and its breakdown, financing plan, legal checks, money left, borrowing capacity, the repayment schedule, and a link that opens the same simulation on the website; the two comparison tables (other durations, rate × duration grid) on request with `with_other_durations` and `with_rate_grid`.\n\nEvery field is optional: a field left out takes the website\'s example value for the loan type (GET /loan-types lists them), then the country preset. The exception is `monthly_income`, which defaults to 0: without it, the debt ratio, money left and borrowing capacity are null. Giving a value switches its option on (`other_loans_monthly` turns on `use_other_loans`, `guarantee_amount` turns off `guarantee_auto`…); an explicit `use_*` always wins. The answer echoes the resolved `inputs`.',
    schema: simulationInput.strict(),
    run: fullSimulation as CalcResource['run'],
    example: { loan_type: 'mortgage', price: 320000, down_payment: 50000, rate_percent: 3.2, months: 300, monthly_income: 6200, with_other_durations: true, with_rate_grid: true },
    schemaExamples: [
      { loan_type: 'mortgage', price: 250000, property_kind: 'new', down_payment: 20000, use_ptz: true, ptz_zone: 'B1', ptz_kind: 'new_flat', reference_tax_income: 30000, rate_type: 'capped', index_rate_percent: 2.8, margin_percent: 1, cap_points: 1, rate_scenario: 'up2', monthly_income: 4500, schedule: 'monthly', deferral_type: 'total', deferral_months: 12 },
    ],
    website: SITE,
  },
  {
    path: 'simulation-comparisons',
    tag: 'Simulator',
    schemaName: 'SimulationComparisonInput',
    operationId: 'compareSimulations',
    summary: 'Compare 2 to 4 scenarios',
    description:
      'Several versions of the same loan side by side, as the website\'s "Compare with another scenario": each scenario takes the fields of /simulations and returns the same figures (without the grids and schedule), plus its difference with scenario A and which one costs least. The link opens all of them on the website.',
    schema: comparisonInput.strict(),
    run: compareSimulations as CalcResource['run'],
    example: { scenarios: [{ price: 320000, down_payment: 50000, rate_percent: 3.2, months: 300 }, { price: 320000, down_payment: 50000, rate_percent: 3.0, months: 240 }] },
    website: SITE,
  },

  // --- Tools: your home loan -----------------------------------------------------------------
  {
    path: 'early-repayments',
    tag: 'Home loan tools',
    schemaName: 'EarlyRepaymentInput',
    operationId: 'earlyRepayment',
    summary: 'Repay part of a loan early',
    description: 'The penalty (capped by law), the interest saved, and the new duration or payment.',
    schema: earlyRepaymentInput.strict(),
    run: earlyRepaymentTool as CalcResource['run'],
    example: { amount_borrowed: 298826, rate_percent: 3.2, months: 300, payments_made: 60, amount_repaid: 30000, mode: 'shorten' },
    website: `${SITE}/#tools/early-repayment`,
  },
  {
    path: 'renegotiations',
    tag: 'Home loan tools',
    schemaName: 'RenegotiationInput',
    operationId: 'renegotiateLoan',
    summary: 'Renegotiate a loan or transfer it to another bank',
    description: 'Is a lower rate worth the costs? Penalty, fees and guarantee against the monthly saving: total saving and the month it pays off.',
    schema: renegotiationInput.strict(),
    run: renegotiationTool as CalcResource['run'],
    example: { capital_owed: 261203, remaining_months: 240, current_rate_percent: 4.2, current_monthly_insurance: 74.71, new_rate_percent: 3.2, fees: 1000, guarantee: 2259 },
    website: `${SITE}/#tools/renegotiation`,
  },
  {
    path: 'insurance-switches',
    tag: 'Home loan tools',
    schemaName: 'InsuranceSwitchInput',
    operationId: 'switchInsurance',
    summary: 'Change borrower insurance',
    description: 'Current borrower insurance against a new offer, until the end of the loan (loi Lemoine: you can switch at any time).',
    schema: insuranceSwitchInput.strict(),
    run: insuranceSwitchTool as CalcResource['run'],
    example: { amount_borrowed: 298826, capital_owed: 274244, remaining_months: 264, loan_rate_percent: 3.2, current_rate_percent: 0.3, new_rate_percent: 0.12 },
    website: `${SITE}/#tools/insurance-switch`,
  },

  // --- Tools: other credits ------------------------------------------------------------------
  {
    path: 'revolving-credits',
    tag: 'Other credits',
    schemaName: 'RevolvingCreditInput',
    operationId: 'revolvingCredit',
    summary: 'What a revolving credit really costs',
    description: 'Time to repay, interest and TAEG of a revolving credit (crédit renouvelable) at the payment you choose (raised to the legal minimum), compared with a personal loan.',
    schema: revolvingInput.strict(),
    run: revolvingTool as CalcResource['run'],
    example: { amount_used: 4000, rate_percent: 19, monthly_payment: 120, personal_loan_rate_percent: 6 },
    website: `${SITE}/#tools/revolving`,
  },
  {
    path: 'instalment-plans',
    tag: 'Other credits',
    schemaName: 'InstalmentPlanInput',
    operationId: 'instalmentPlan',
    summary: 'Pay in 3 or 4 instalments',
    description: 'Real cost and TAEG of splitting a purchase into instalments (paiement en 3x/4x), the first one on the day of purchase.',
    schema: instalmentInput.strict(),
    run: instalmentTool as CalcResource['run'],
    example: { price: 600, instalments: 4, fee_percent: 2.2, fixed_fee: 0 },
    website: `${SITE}/#tools/bnpl`,
  },
  {
    path: 'car-lease-comparisons',
    tag: 'Other credits',
    schemaName: 'CarLeaseComparisonInput',
    operationId: 'compareCarLease',
    summary: 'Car: lease (LOA/LLD) or loan',
    description: 'Net cost of a car loan, a lease with purchase option (LOA) and a lease you return (LLD), and the implied rate of the lease.',
    schema: carLeaseInput.strict(),
    run: carLeaseTool as CalcResource['run'],
    example: { car_price: 30000, first_payment: 3000, monthly_rent: 350, months: 48, purchase_option: 12000, value_at_end: 13000, loan_rate_percent: 5.5 },
    website: `${SITE}/#tools/car-lease`,
  },
  {
    path: 'debt-consolidations',
    tag: 'Other credits',
    schemaName: 'DebtConsolidationInput',
    operationId: 'consolidateDebts',
    summary: 'Group several loans into one',
    description: 'New monthly payment and total cost of a debt consolidation (rachat de crédits), and the debt ratio before and after. JSON body only (it takes a list of loans).',
    schema: consolidationInput.strict(),
    run: consolidationTool as CalcResource['run'],
    example: {
      loans: [{ capital_owed: 8000, monthly_payment: 280, rate_percent: 7 }, { capital_owed: 3000, monthly_payment: 150, rate_percent: 19 }, { capital_owed: 12000, monthly_payment: 320, rate_percent: 5.5 }],
      new_rate_percent: 6.5, new_months: 84, fees: 800, monthly_income: 3500,
    },
    website: `${SITE}/#tools/consolidation`,
  },

  // --- Tools: property projects ----------------------------------------------------------------
  {
    path: 'bridge-loans',
    tag: 'Property',
    schemaName: 'BridgeLoanInput',
    operationId: 'bridgeLoan',
    summary: 'Bridge loan: buy before you sell',
    description: 'How much the bank advances on the home you sell, what it costs, and what is left from the sale (also if it sells 10 % lower).',
    schema: bridgeLoanInput.strict(),
    run: bridgeLoanTool as CalcResource['run'],
    example: { home_value: 300000, share_percent: 70, still_owed: 50000, rate_percent: 4.8, months: 18, interest: 'monthly' },
    website: `${SITE}/#tools/bridge-loan`,
  },
  {
    path: 'rental-investments',
    tag: 'Property',
    schemaName: 'RentalInvestmentInput',
    operationId: 'rentalInvestment',
    summary: 'Rental investment: yield, cash flow, tax and return',
    description:
      'Simple mode: gross and net yield, monthly cash flow. Advanced mode (`mode: "advanced"`): year by year under each French tax regime (micro-foncier, réel, micro-BIC, LMNP réel) with income tax, resale and capital-gains tax, the IRR, and the gain against a placement; `best_regime` is the available one with the largest gain. JSON body only (it can take a list of extra costs).',
    schema: rentalInput.strict(),
    run: rentalTool as CalcResource['run'],
    example: {
      mode: 'advanced', price: 200000, purchase_costs: 16432, down_payment: 20000, rate_percent: 3.4, months: 240, monthly_insurance: 50,
      monthly_rent: 900, empty_months_per_year: 1, owner_charges_monthly: 60, property_tax: 1000, management_percent: 7, landlord_insurance: 150,
      extra_costs: [{ label: 'Works', amount: 6000, kind: 'once', year: 10 }, { label: 'Accountant', amount: 360, kind: 'yearly', year: 0 }],
    },
    website: `${SITE}/#tools/rental`,
  },
  {
    path: 'rent-vs-buy-comparisons',
    tag: 'Property',
    schemaName: 'RentVsBuyInput',
    operationId: 'compareRentVsBuy',
    summary: 'Rent or buy?',
    description: 'Net worth over time if you buy or keep renting: the buyer owns the home minus the loan and selling costs; the renter invests the down payment and every month the buyer pays more than the rent.',
    schema: rentVsBuyInput.strict(),
    run: rentVsBuyTool as CalcResource['run'],
    example: { price: 320000, down_payment: 50000, rate_percent: 3.2, years_of_loan: 25, monthly_insurance: 60, monthly_rent: 1100 },
    website: `${SITE}/#tools/rent-vs-buy`,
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
