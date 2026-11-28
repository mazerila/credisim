/**
 * The tools, as plain functions: a zod schema for the input, a function that calls the
 * credisim engine and returns a small JSON object. No MCP here, so they are easy to test.
 *
 * Conventions, chosen for small models:
 * - units are in the field names (`rate_percent`, `months`, `monthly_income`)
 * - rates are in percent as people say them (3.4, not 0.034)
 * - outputs are rounded (euros to the cent, percentages to 2 decimals) and only hold what an answer needs
 */
import { z } from 'zod';
import { checkOffer as engineCheckOffer, DEFAULTS, monthlyPayment, notaryBreakdown, RULES, simulate, usuryTable, type Inputs } from './engine';

export const LIMITS = {
  maxAmount: 5_000_000,
  maxMonths: 360,
  maxRatePercent: 30,
  maxInsurancePercent: 2,
  maxPrice: 20_000_000,
};

const money = (v: number) => Math.round(v * 100) / 100;
/** decimal → percent with 2 decimals: 0.03871 → 3.87 */
const pct = (v: number, digits = 2) => Number((v * 100).toFixed(digits));

// ---------------------------------------------------------------------------
// Shared fields
// ---------------------------------------------------------------------------

const amount = z.number().positive().max(LIMITS.maxAmount).describe('Amount borrowed, in euros. Example: 280000');

// A rate under 0.1 % is almost always a decimal typed by mistake (0.034 meaning 3.4 %).
const ratePercent = z
  .number()
  .min(0.1, 'rate_percent is in percent: 3.4 means 3.4 %. Values under 0.1 are not accepted (did you send a decimal like 0.034?)')
  .max(LIMITS.maxRatePercent)
  .describe('Nominal annual interest rate in percent. Example: 3.4 for 3.4 %');

const months = z
  .number()
  .int()
  .min(3)
  .max(LIMITS.maxMonths, `months must be at most ${LIMITS.maxMonths} (30 years)`)
  .describe('Duration in months. Example: 300 for 25 years');

const insuranceRatePercent = z
  .number()
  .min(0)
  .max(LIMITS.maxInsurancePercent)
  .refine((v) => v === 0 || v >= 0.01, 'insurance_rate_percent is in percent: 0.30 means 0.30 % a year')
  .describe('Borrower insurance, annual rate in percent of the amount. Example: 0.30 for 0.30 %. 0 = no insurance');

const loanType = z
  .enum(['mortgage', 'personal', 'car', 'works'])
  .describe('mortgage = home loan; personal, car and works are consumer loans');

const monthlyIncome = z
  .number()
  .positive()
  .max(1_000_000)
  .describe("Household's net monthly income in euros, for the 35 % debt-ratio check");

const otherLoansMonthly = z.number().min(0).max(100_000).describe('Monthly payments of other loans still running, in euros');

// ---------------------------------------------------------------------------
// simulate_loan
// ---------------------------------------------------------------------------

export const simulateLoanInput = z.object({
  amount,
  rate_percent: ratePercent,
  months,
  insurance_rate_percent: insuranceRatePercent.default(0),
  insurance_base: z
    .enum(['initial', 'remaining'])
    .default('initial')
    .describe('initial = insurance on the amount borrowed (constant); remaining = on the capital still owed (decreasing)'),
  loan_type: loanType.default('mortgage'),
  fees: z.number().min(0).max(50_000).default(0).describe('Application and broker fees in euros, paid upfront'),
  guarantee: z.number().min(0).max(100_000).default(0).describe('Guarantee cost in euros (caution, mortgage deed), if known'),
  monthly_income: monthlyIncome.optional(),
  other_loans_monthly: otherLoansMonthly.default(0),
});

export function simulateLoan(raw: z.input<typeof simulateLoanInput>, today = new Date()) {
  const x = simulateLoanInput.parse(raw);
  const inputs: Inputs = {
    ...DEFAULTS[x.loan_type],
    country: 'FR',
    // Home loan: simulate the amount directly, without price, notary or down payment.
    amountOnly: true,
    amount: x.amount,
    // A car loan is built from a price in credisim: price = amount, nothing down.
    price: x.amount,
    downPayment: 0,
    rate: x.rate_percent,
    months: x.months,
    rateType: 'fixed',
    amortization: 'annuity',
    deferralType: 'none',
    usePtz: false,
    useNotary: false,
    useWorks: false,
    useInsurance: x.insurance_rate_percent > 0,
    insuranceRate: x.insurance_rate_percent,
    insuranceBase: x.insurance_base,
    insuranceCover: 100,
    borrowers: 1,
    useFileFee: x.fees > 0,
    fileFee: x.fees,
    useBrokerFee: false,
    useGuarantee: x.guarantee > 0,
    guaranteeAuto: false,
    guaranteeAmount: x.guarantee,
    income: x.monthly_income ?? 0,
    useOtherLoans: x.other_loans_monthly > 0,
    otherLoans: x.other_loans_monthly,
  };
  const r = simulate(inputs, today);
  const totalPaid = r.rows.reduce((s, row) => s + row.payment + row.insurance, 0);

  return {
    loan: { loan_type: x.loan_type, amount: x.amount, rate_percent: x.rate_percent, months: x.months, years: Number((x.months / 12).toFixed(2)) },
    monthly_payment: money(r.payment),
    monthly_insurance: money(r.insuranceMonthly),
    monthly_total: money(r.monthlyTotal),
    total_interest: money(r.totalInterest),
    total_insurance: money(r.totalInsurance),
    fees: money(r.fees),
    guarantee: money(r.guarantee),
    /** interest + insurance + fees + guarantee */
    total_cost_of_credit: money(r.creditCost),
    /** every monthly payment and insurance premium added up (amount + interest + insurance) */
    total_paid_back: money(totalPaid),
    taeg_percent: pct(r.taeg),
    checks: {
      usury: {
        ok: r.usury.ok,
        taeg_percent: pct(r.usury.value),
        limit_percent: pct(r.usury.limit),
        quarter: r.usury.quarter,
        table_out_of_date: r.usury.stale,
      },
      debt_ratio: r.debtRatio
        ? { ok: r.debtRatio.ok, ratio_percent: pct(r.debtRatio.value), limit_percent: pct(r.debtRatio.limit) }
        : null,
      duration: r.duration ? { ok: r.duration.ok, months: r.duration.value, limit_months: r.duration.limit } : null,
    },
  };
}

// ---------------------------------------------------------------------------
// check_offer
// ---------------------------------------------------------------------------

export const checkOfferInput = z.object({
  amount,
  rate_percent: ratePercent,
  months,
  monthly_payment: z
    .number()
    .positive()
    .max(LIMITS.maxAmount)
    .optional()
    .describe('Monthly payment excluding insurance, as written in the offer. Leave out if the offer does not give it'),
  monthly_insurance: z.number().min(0).max(10_000).optional().describe('Monthly insurance premium in euros, as written in the offer'),
  insurance_rate_percent: insuranceRatePercent
    .optional()
    .describe('Insurance as an annual rate in percent of the amount, if the offer gives a rate instead of a monthly premium. Example: 0.30'),
  fees: z.number().min(0).max(50_000).default(0).describe('Application and broker fees in euros'),
  guarantee: z.number().min(0).max(100_000).default(0).describe('Guarantee cost in euros'),
  taeg_percent: z
    .number()
    .min(0.1)
    .max(LIMITS.maxRatePercent)
    .optional()
    .describe('TAEG (APR, all-in annual rate) in percent, as written in the offer'),
  total_cost: z.number().positive().max(LIMITS.maxAmount).optional().describe('Total cost of credit in euros, as written in the offer'),
  loan_type: loanType.default('mortgage'),
  monthly_income: monthlyIncome.optional(),
  other_loans_monthly: otherLoansMonthly.default(0),
});

type Status = 'ok' | 'warn' | 'bad';

export function checkOffer(raw: z.input<typeof checkOfferInput>, today = new Date()) {
  const x = checkOfferInput.parse(raw);
  const rate = x.rate_percent / 100;
  // Works loans above €75k use the home-loan (duration) usury bands.
  const home = x.loan_type === 'mortgage' || (x.loan_type === 'works' && x.amount > RULES.consumerCreditMaxForMortgageBands);
  const insurance =
    x.monthly_insurance ?? (x.insurance_rate_percent ? money((x.amount * x.insurance_rate_percent) / 100 / 12) : 0);

  // When the offer leaves a figure out, compute it and skip the check that compares against it.
  const notChecked: string[] = [];
  const expectedPayment = money(monthlyPayment(x.amount, rate, x.months));
  const payment = x.monthly_payment ?? expectedPayment;
  if (x.monthly_payment === undefined) notChecked.push('payment and rate (no monthly payment given)');
  if (x.taeg_percent === undefined) notChecked.push('TAEG (no TAEG given)');
  if (x.total_cost === undefined) notChecked.push('total cost (no total cost given)');

  const res = engineCheckOffer(
    {
      amount: x.amount, rate, months: x.months, payment, insurance, fees: x.fees, guarantee: x.guarantee,
      taeg: (x.taeg_percent ?? 0) / 100, totalCost: x.total_cost ?? 0, home,
    },
    today,
  );

  const checks: Array<Record<string, unknown> & { check: string; status: Status }> = [];
  for (const c of res.checks) {
    if ((c.key === 'payment' || c.key === 'rate') && x.monthly_payment === undefined) continue;
    if (c.key === 'taeg' && x.taeg_percent === undefined) continue;
    if (c.key === 'payment') checks.push({ check: 'payment', status: c.status, expected_payment: money(c.expected), stated_payment: money(c.stated) });
    if (c.key === 'rate') checks.push({ check: 'rate', status: c.status, implied_rate_percent: pct(c.expected, 3), stated_rate_percent: x.rate_percent });
    if (c.key === 'taeg') checks.push({ check: 'taeg', status: c.status, computed_taeg_percent: pct(c.expected), stated_taeg_percent: x.taeg_percent });
    if (c.key === 'cost') checks.push({ check: 'total_cost', status: c.status, computed_total_cost: money(c.expected), stated_total_cost: x.total_cost });
    if (c.key === 'usury') checks.push({ check: 'usury', status: c.status, taeg_percent: pct(c.stated), limit_percent: pct(c.expected) });
  }

  const monthlyTotal = money(payment + insurance);
  if (x.monthly_income !== undefined) {
    const ratio = (monthlyTotal + x.other_loans_monthly) / x.monthly_income;
    checks.push({
      check: 'debt_ratio',
      status: ratio <= RULES.hcsf.maxDebtRatio ? 'ok' : 'bad',
      ratio_percent: pct(ratio),
      limit_percent: pct(RULES.hcsf.maxDebtRatio),
    });
  } else {
    notChecked.push('debt ratio (no income given)');
  }

  if (x.loan_type === 'mortgage') {
    const limit = RULES.hcsf.maxYears * 12;
    const newBuildLimit = RULES.hcsf.maxYearsNewBuildWithDeferral * 12;
    // 25 years, or 27 for a new build with a deferral while it is being built.
    const status: Status = x.months <= limit ? 'ok' : x.months <= newBuildLimit ? 'warn' : 'bad';
    checks.push({ check: 'duration', status, months: x.months, limit_months: limit, new_build_limit_months: newBuildLimit });
  }

  const count = (s: Status) => checks.filter((c) => c.status === s).length;
  return {
    offer: { loan_type: x.loan_type, amount: x.amount, rate_percent: x.rate_percent, months: x.months },
    computed: {
      monthly_payment: expectedPayment,
      monthly_insurance: money(insurance),
      monthly_total: money(expectedPayment + insurance),
      taeg_percent: pct(res.computedTaeg),
      total_cost: money(res.computedCost),
    },
    checks,
    summary: { ok: count('ok'), warn: count('warn'), bad: count('bad') },
    not_checked: notChecked,
    usury_quarter: res.quarter,
    usury_table_out_of_date: usuryTable(today).stale,
  };
}

// ---------------------------------------------------------------------------
// notary_fees
// ---------------------------------------------------------------------------

export const notaryFeesInput = z.object({
  price: z.number().positive().max(LIMITS.maxPrice).describe('Purchase price of the property in euros. Example: 300000'),
  property_kind: z.enum(['old', 'new']).default('old').describe('old = existing home (ancien); new = new build (neuf, VEFA)'),
  transfer_tax_zone: z
    .enum(['raised', 'standard', 'indre'])
    .default('raised')
    .describe("Département rate: raised = most départements since 2025; standard = the few that kept the old rate; indre = Indre"),
  first_time_buyer: z.boolean().default(false).describe('First-time buyers are exempt from the 2025–2028 raised rate'),
});

export function notaryFees(raw: z.input<typeof notaryFeesInput>) {
  const x = notaryFeesInput.parse(raw);
  const b = notaryBreakdown(x.price, x.property_kind, x.transfer_tax_zone, x.first_time_buyer);
  return {
    property: { price: x.price, property_kind: x.property_kind, transfer_tax_zone: x.transfer_tax_zone, first_time_buyer: x.first_time_buyer },
    total: money(b.total),
    transfer_taxes: money(b.taxes),
    notary_emoluments_incl_vat: money(b.emoluments),
    other_costs: money(b.other),
    percent_of_price: pct(b.total / x.price),
  };
}
