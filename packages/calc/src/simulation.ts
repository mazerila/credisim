/**
 * The full simulator: every field of the website's form (Quick and Detailed modes), and every
 * figure the results page shows. Same engine, same defaults as the website.
 *
 * Defaults: a field left out takes the website's example value for the loan type, then the
 * country preset (rate, insurance, guarantee) when a country other than France is chosen.
 * Giving a value switches its option on: `other_loans_monthly: 400` turns `use_other_loans` on,
 * `guarantee_amount` turns `guarantee_auto` off, and so on. An explicit `use_*` always wins.
 */
import { z } from 'zod';
import {
  borrowingCapacity, COUNTRIES, countryDefaults, CREDIT_TYPES, DEFAULTS, notaryOf, regionsOf, simulate, usesProject,
  type Inputs, type Result,
} from './engine';
import { InputError } from './errors';
import { LIMITS } from './tools';

const money = (v: number) => Math.round(v * 100) / 100;
const pct = (v: number, digits = 2) => Number((v * 100).toFixed(digits));
const round2 = (v: number) => Math.round(v * 100) / 100;

export const SIMULATOR_URL = 'https://creditsimulator.web.app';

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const euros = (max: number, what: string) => z.number().min(0).max(max).optional().describe(what);
const percent = (max: number, what: string) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((v) => v === 0 || v >= 0.01, 'is in percent: 3.4 means 3.4 %, not 0.034')
    .optional()
    .describe(what);
const ratePercent = (what: string) =>
  z
    .number()
    .min(0)
    .max(LIMITS.maxRatePercent)
    .refine((v) => v === 0 || v >= 0.1, 'is in percent: 3.4 means 3.4 %. Values between 0 and 0.1 are refused (did you send a decimal like 0.034?)')
    .optional()
    .describe(what);

export const simulationInput = z.object({
  // Loan type and country
  loan_type: z.enum(['mortgage', 'personal', 'car', 'works']).optional().describe('mortgage = home loan (default); personal, car and works are consumer loans. Sets the example values of every other field'),
  country: z.enum(['FR', 'BE', 'DE', 'ES', 'IT', 'NL']).optional().describe('Country preset for a home loan: purchase costs, guarantee, typical rate, debt-ratio rule. France (default) has the most detailed rules. See GET /countries'),
  region: z.string().max(20).optional().describe('Region code for the purchase taxes outside France (Belgian region, German Land, Spanish community). See GET /countries for the codes. Default: the country\'s usual one'),
  main_home: z.boolean().optional().describe('Buying your own main home (lower purchase taxes in BE, IT, NL). Default true'),

  // Project (home and car loans)
  price: euros(LIMITS.maxPrice, 'Purchase price in euros (home or car loan). Example: 320000'),
  down_payment: euros(LIMITS.maxPrice, 'Down payment (personal contribution) in euros. Example: 50000'),
  property_kind: z.enum(['old', 'new']).optional().describe('old = existing home (ancien), new = new build (neuf, VEFA): changes the notary fees and the PTZ'),
  first_time_buyer: z.boolean().optional().describe('First-time buyer: exempt from the raised transfer-tax rate in France (2025–2028), starter exemptions elsewhere'),
  transfer_tax_zone: z.enum(['raised', 'standard', 'indre']).optional().describe('France: département transfer-tax rate. raised = most départements since 2025 (default); standard = the few that kept the old rate; indre = Indre'),
  use_notary: z.boolean().optional().describe('Include notary fees and purchase taxes in the project (home loan). Default true'),
  notary_auto: z.boolean().optional().describe('Compute the notary fees from the official scale (true, default) or use notary_percent'),
  notary_percent: percent(15, 'Notary fees as a percent of the price, when notary_auto is false. Example: 7.5'),
  use_works: z.boolean().optional().describe('Include renovation works in the project (home loan)'),
  works: euros(LIMITS.maxAmount, 'Works budget in euros, financed by the loan (home loan)'),

  // Amount typed directly
  amount: euros(LIMITS.maxAmount, 'Amount borrowed in euros, for a personal or works loan, or a home loan in amount-only mode (no price or down payment). Example: 250000'),
  amount_only: z.boolean().optional().describe('Home loan: simulate `amount` directly, without price, notary fees or down payment. Turned on when `amount` is given without `price`'),

  // Loan
  rate_percent: ratePercent('Nominal annual rate in percent. Example: 3.2. Ignored for variable and capped rates (index + margin)'),
  months: z.number().int().optional().describe('Duration in months. Home loan 12–360, personal and car 3–120, works 12–240. Example: 300'),
  amortization: z.enum(['annuity', 'linear', 'in_fine']).optional().describe('Home loan: annuity = constant payments (default); linear = constant capital; in_fine = interest only, capital at the end'),
  deferral_type: z.enum(['none', 'partial', 'total']).optional().describe('Home loan deferral at the start: partial = interest only; total = nothing paid, interest added to the loan'),
  deferral_months: z.number().int().min(1).max(348).optional().describe('Length of the deferral in months (at most the duration minus 12)'),

  // Variable rate (home loan)
  rate_type: z.enum(['fixed', 'variable', 'capped']).optional().describe('Home loan: fixed (default), variable (index + margin, revised yearly), or capped (variable, limited to ± cap_points)'),
  index_rate_percent: z.number().min(-1).max(15).optional().describe('Variable rate: index today (Euribor 12 months), in percent. Example: 3.0'),
  margin_percent: z.number().min(0).max(10).optional().describe('Variable rate: bank margin over the index, in percent. Example: 1.0'),
  cap_points: z.number().min(0.5).max(5).optional().describe('Capped rate: largest move from the starting rate, in points, both ways. Example: 1'),
  rate_scenario: z.enum(['down1', 'stable', 'up1', 'up2', 'up3']).optional().describe('Variable rate: where the index goes over the next 2 years (down1 = −1 point, up2 = +2 points…), then stays'),

  // PTZ (France, home loan)
  use_ptz: z.boolean().optional().describe('France: add a prêt à taux zéro (0 % loan for first-time buyers). The main loan is reduced by its amount'),
  ptz_zone: z.enum(['A', 'B1', 'B2', 'C']).optional().describe('PTZ: zone of the home (A bis is A)'),
  ptz_kind: z.enum(['new_flat', 'new_house', 'old_with_works']).optional().describe('PTZ: kind of operation'),
  household_size: z.number().int().min(1).max(12).optional().describe('People in the household: PTZ income band and money left per person. Default 2'),
  reference_tax_income: euros(10_000_000, 'PTZ: revenu fiscal de référence of the household (tax notice from two years before), per year'),
  ptz_auto: z.boolean().optional().describe('PTZ: compute the amount from the rules (true, default) or use ptz_amount'),
  ptz_amount: euros(LIMITS.maxAmount, 'PTZ amount in euros, when ptz_auto is false'),
  smoothing: z.boolean().optional().describe('PTZ: smooth the main loan so the total monthly payment stays about the same when the PTZ starts (default true)'),

  // Borrower insurance
  use_insurance: z.boolean().optional().describe('Include borrower insurance. Default: on for home and works loans, off for personal and car loans'),
  insurance_rate_percent: percent(3, 'Insurance, annual rate in percent. Example: 0.30'),
  insurance_base: z.enum(['initial', 'remaining']).optional().describe('initial = on the amount borrowed (constant, bank contract); remaining = on the capital still owed (decreasing, most outside contracts)'),
  insurance_cover_percent: z.number().min(0).max(100).optional().describe('Coverage of the borrower in percent (100 for one borrower; 50 + 50 or 100 + 100 for two)'),
  borrowers: z.number().int().min(1).max(2).optional().describe('1 or 2 borrowers; the second has their own insurance rate and coverage'),
  insurance_rate_2_percent: percent(3, 'Second borrower: insurance rate in percent'),
  insurance_cover_2_percent: z.number().min(0).max(100).optional().describe('Second borrower: coverage in percent'),

  // Guarantee
  use_guarantee: z.boolean().optional().describe('Include the guarantee (home loan). Default true'),
  guarantee_type: z
    .enum(['caution', 'hypo', 'ppd', 'mortgage', 'grundschuld', 'valuation', 'ipoteca', 'nhg', 'none'])
    .optional()
    .describe('France: caution (guarantee company, default), hypo (mortgage), ppd (lien). Other countries: see GET /countries'),
  guarantee_auto: z.boolean().optional().describe('Estimate the guarantee from its type (true, default) or use guarantee_amount'),
  guarantee_amount: euros(200_000, 'Guarantee cost in euros, when known'),

  // Fees
  use_file_fee: z.boolean().optional().describe('Include the application fee'),
  file_fee: euros(50_000, 'Application fee (frais de dossier) in euros'),
  use_broker_fee: z.boolean().optional().describe('Include a broker fee'),
  broker_fee: euros(50_000, 'Broker fee in euros'),

  // Household
  monthly_income: euros(1_000_000, "Household's net monthly income in euros: debt ratio, money left, borrowing capacity. Default 0 = not given, and those checks come back null"),
  use_other_loans: z.boolean().optional().describe('Count other loans still running in the debt ratio'),
  other_loans_monthly: euros(100_000, 'Monthly payments of other loans still running, in euros'),

  // Output
  schedule: z.enum(['yearly', 'monthly', 'none']).optional().describe('Repayment schedule in the answer: yearly (default), monthly (every month), or none'),
  with_other_durations: z.boolean().optional().describe('Add `other_durations`: the same loan over the other usual durations (the website\'s "Same loan, other durations" table). Default false'),
  with_rate_grid: z.boolean().optional().describe('Add `rate_duration_grid`: the monthly payment by rate and duration (the website\'s coloured grid, 7 rates × 3 to 6 durations). Default false'),
});

export type SimulationInput = z.input<typeof simulationInput>;
type Parsed = z.output<typeof simulationInput>;

/** API field → engine field, for the fields that map one to one. */
const DIRECT: Array<[keyof Parsed, keyof Inputs]> = [
  ['region', 'region'], ['main_home', 'mainHome'], ['price', 'price'], ['down_payment', 'downPayment'],
  ['property_kind', 'propertyKind'], ['first_time_buyer', 'firstTimeBuyer'], ['transfer_tax_zone', 'transferTaxZone'],
  ['use_notary', 'useNotary'], ['notary_auto', 'notaryAuto'], ['notary_percent', 'notaryPct'], ['use_works', 'useWorks'], ['works', 'works'],
  ['amount', 'amount'], ['amount_only', 'amountOnly'], ['rate_percent', 'rate'], ['months', 'months'],
  ['deferral_type', 'deferralType'], ['deferral_months', 'deferralMonths'], ['rate_type', 'rateType'],
  ['index_rate_percent', 'indexRate'], ['margin_percent', 'margin'], ['cap_points', 'cap'], ['rate_scenario', 'scenario'],
  ['use_ptz', 'usePtz'], ['ptz_zone', 'ptzZone'], ['household_size', 'persons'], ['reference_tax_income', 'taxIncome'],
  ['ptz_auto', 'ptzAuto'], ['ptz_amount', 'ptzAmount'], ['smoothing', 'smoothing'],
  ['use_insurance', 'useInsurance'], ['insurance_rate_percent', 'insuranceRate'], ['insurance_base', 'insuranceBase'],
  ['insurance_cover_percent', 'insuranceCover'], ['borrowers', 'borrowers'], ['insurance_rate_2_percent', 'insuranceRate2'],
  ['insurance_cover_2_percent', 'insuranceCover2'], ['use_guarantee', 'useGuarantee'], ['guarantee_type', 'guarantee'],
  ['guarantee_auto', 'guaranteeAuto'], ['guarantee_amount', 'guaranteeAmount'], ['use_file_fee', 'useFileFee'], ['file_fee', 'fileFee'],
  ['use_broker_fee', 'useBrokerFee'], ['broker_fee', 'brokerFee'], ['monthly_income', 'income'],
  ['use_other_loans', 'useOtherLoans'], ['other_loans_monthly', 'otherLoans'],
];

const AMORTIZATION = { annuity: 'annuity', linear: 'linear', in_fine: 'inFine' } as const;
const PTZ_KIND = { new_flat: 'newFlat', new_house: 'newHouse', old_with_works: 'oldWithWorks' } as const;
const flip = <T extends Record<string, string>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k])) as Record<T[keyof T], keyof T>;
const AMORTIZATION_API = flip(AMORTIZATION);
const PTZ_KIND_API = flip(PTZ_KIND);

/** Giving a value switches its option on, unless the `use_*` / `*_auto` flag is given explicitly. */
const IMPLIES: Array<{ value: keyof Parsed; flag: keyof Parsed; set: Partial<Inputs> }> = [
  { value: 'works', flag: 'use_works', set: { useWorks: true } },
  { value: 'notary_percent', flag: 'notary_auto', set: { notaryAuto: false, useNotary: true } },
  { value: 'insurance_rate_percent', flag: 'use_insurance', set: { useInsurance: true } },
  { value: 'guarantee_amount', flag: 'guarantee_auto', set: { guaranteeAuto: false, useGuarantee: true } },
  { value: 'guarantee_type', flag: 'use_guarantee', set: { useGuarantee: true } },
  { value: 'file_fee', flag: 'use_file_fee', set: { useFileFee: true } },
  { value: 'broker_fee', flag: 'use_broker_fee', set: { useBrokerFee: true } },
  { value: 'other_loans_monthly', flag: 'use_other_loans', set: { useOtherLoans: true } },
  { value: 'ptz_amount', flag: 'ptz_auto', set: { ptzAuto: false, usePtz: true } },
  { value: 'index_rate_percent', flag: 'rate_type', set: { rateType: 'variable' } },
];

/**
 * The website's example values, except the income: the API never assumes one, so a caller who gives
 * none gets no debt ratio, money left or borrowing capacity rather than figures for an invented household.
 */
export const API_DEFAULTS = Object.fromEntries(
  Object.entries(DEFAULTS).map(([type, d]) => [type, { ...d, income: 0 }]),
) as typeof DEFAULTS;

/** API defaults for the loan type and country, then the request's fields. Throws InputError on cross-field problems. */
export function resolveInputs(x: Parsed): Inputs {
  const type = x.loan_type ?? 'mortgage';
  const country = x.country ?? 'FR';
  if (country !== 'FR' && type !== 'mortgage') throw new InputError('country', 'country presets apply to home loans (loan_type mortgage); consumer loans are simulated with French rules');
  const i: Inputs = { ...API_DEFAULTS[type], ...(country === 'FR' ? {} : countryDefaults(country)) };

  // Implied switches first, so explicit flags below override them.
  for (const r of IMPLIES) {
    const v = x[r.value];
    if (v === undefined || x[r.flag] !== undefined) continue;
    if (typeof v === 'number' && v === 0 && r.value !== 'index_rate_percent') {
      // A zero amount means "none": switch the option off rather than on.
      const off = Object.fromEntries(Object.entries(r.set).filter(([, s]) => typeof s === 'boolean' && s).map(([k]) => [k, false]));
      Object.assign(i, off);
    } else Object.assign(i, r.set);
  }
  for (const [api, engine] of DIRECT) {
    const v = x[api];
    if (v !== undefined) (i as unknown as Record<string, unknown>)[engine] = v;
  }
  if (x.amortization) i.amortization = AMORTIZATION[x.amortization];
  if (x.ptz_kind) i.ptzKind = PTZ_KIND[x.ptz_kind];
  if (x.deferral_months !== undefined && x.deferral_type === undefined) i.deferralType = 'partial';

  // `amount` alone: a home loan in amount-only mode; a car loan bought outright with no down payment.
  if (x.amount !== undefined && x.price === undefined) {
    if (type === 'mortgage' && x.amount_only === undefined) i.amountOnly = true;
    if (type === 'car') {
      i.price = x.amount;
      if (x.down_payment === undefined) i.downPayment = 0;
    }
  }

  // Cross-field rules, as the website's form enforces them.
  const spec = CREDIT_TYPES[type];
  if (i.months < spec.months.min || i.months > spec.months.max) {
    throw new InputError('months', `must be between ${spec.months.min} and ${spec.months.max} for a ${type} loan`);
  }
  const regions = regionsOf(country);
  if (x.region !== undefined && !(regions.length === 0 ? x.region === '' : regions.includes(x.region))) {
    throw new InputError('region', regions.length ? `must be one of ${regions.join(', ')} for ${country}` : `${country} has no regions; leave region out`);
  }
  if (x.guarantee_type !== undefined && x.guarantee_type !== 'none' && !COUNTRIES[country].guarantees.includes(x.guarantee_type)) {
    throw new InputError('guarantee_type', `must be one of ${COUNTRIES[country].guarantees.join(', ')} for ${country}`);
  }
  if (i.deferralType !== 'none' && i.deferralMonths > i.months - 12) {
    throw new InputError('deferral_months', `must leave at least 12 months of repayment (at most ${i.months - 12} here)`);
  }
  if (usesProject(i) && i.downPayment > i.price + notaryOf(i) + (i.useWorks ? i.works : 0)) {
    throw new InputError('down_payment', 'is larger than the whole project (price + notary fees + works): nothing to borrow');
  }
  if (!usesProject(i) && i.amount <= 0) throw new InputError('amount', 'must be more than 0');
  if (i.usePtz && (type !== 'mortgage' || country !== 'FR')) throw new InputError('use_ptz', 'the PTZ exists for French home loans only');
  return i;
}

/** Engine inputs → the API's field names, as echoed in every answer. */
export function inputsToApi(i: Inputs): Record<string, unknown> {
  const out: Record<string, unknown> = { loan_type: i.type, country: i.country };
  for (const [api, engine] of DIRECT) out[api] = i[engine];
  out.amortization = AMORTIZATION_API[i.amortization];
  out.ptz_kind = PTZ_KIND_API[i.ptzKind];
  return out;
}

// ---------------------------------------------------------------------------
// Website link
// ---------------------------------------------------------------------------

function base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Link that opens these scenarios in the simulator, in Detailed mode (plain-JSON `#c=j…` format). */
export function simulatorLink(scenarios: Inputs[], lang?: string): string {
  const diff = (i: Inputs) => {
    const d = DEFAULTS[i.type] as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = { type: i.type };
    for (const [k, v] of Object.entries(i)) if (v !== d[k]) out[k] = v;
    return out;
  };
  const payload: Record<string, unknown> = { v: 3, s: scenarios.map(diff), m: 'e', t: 0 };
  if (lang) payload.l = lang;
  return `${SIMULATOR_URL}/#c=j${base64Url(JSON.stringify(payload))}`;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function scheduleOf(r: Result, kind: 'yearly' | 'monthly' | 'none') {
  if (kind === 'none') return null;
  const hasPtz = !!r.ptz;
  if (kind === 'yearly') {
    const ptzByYear: number[] = [];
    for (const m of r.rows) ptzByYear[Math.floor((m.k - 1) / 12)] = (ptzByYear[Math.floor((m.k - 1) / 12)] ?? 0) + (m.ptz ?? 0);
    return {
      period: 'year',
      rows: r.years.map((y) => ({
        year: y.year,
        paid: money(y.payment + y.insurance),
        interest: money(y.interest),
        capital: money(y.capital),
        insurance: money(y.insurance),
        ...(hasPtz ? { ptz: money(ptzByYear[y.year - 1] ?? 0) } : {}),
        balance: money(y.balance),
      })),
    };
  }
  return {
    period: 'month',
    rows: r.rows.map((m) => ({
      month: m.k,
      paid: money(m.payment + m.insurance),
      interest: money(m.interest + (m.accrued ?? 0)),
      capital: money(m.capital),
      insurance: money(m.insurance),
      ...(m.accrued ? { interest_deferred: money(m.accrued) } : {}),
      ...(hasPtz ? { ptz: money(m.ptz ?? 0) } : {}),
      balance: money(m.balance),
    })),
  };
}

/** Same loan over other durations (website: "Same loan, other durations"). */
function otherDurations(i: Inputs, today: Date) {
  const spec = CREDIT_TYPES[i.type];
  const base = i.type === 'mortgage' ? [120, 180, 240, 300] : i.type === 'works' ? [36, 60, 96, 120] : [24, 36, 48, 60, 72];
  const options = [...new Set([...base, i.months])].filter((m) => m >= spec.months.min && m <= spec.months.max).sort((a, b) => a - b);
  return options.map((m) => {
    const r = simulate({ ...i, months: m }, today);
    return {
      months: m,
      current: m === i.months,
      monthly_total: money(r.monthlyTotal),
      total_interest: money(r.totalInterest),
      total_insurance: money(r.totalInsurance),
      credit_cost: money(r.creditCost),
      taeg_percent: pct(r.taeg),
      usury_ok: r.usury.ok,
      debt_ratio_percent: r.debtRatio ? pct(r.debtRatio.value, 1) : null,
      debt_ratio_ok: r.debtRatio ? r.debtRatio.ok : null,
    };
  });
}

/** Monthly payment by rate and duration (website: the coloured grid). `ok`: under the usury rate and the debt-ratio limit. */
function rateDurationGrid(i: Inputs, today: Date) {
  const spec = CREDIT_TYPES[i.type];
  const rates = [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6].map((d) => round2(i.rate + d)).filter((x) => x >= 0);
  const base = i.type === 'mortgage' ? [180, 240, 300] : i.type === 'works' ? [60, 96, 120, 180] : [24, 36, 48, 60, 72, 84];
  const durations = [...new Set([...base, i.months])].filter((m) => m >= spec.months.min && m <= spec.months.max).sort((a, b) => a - b);
  return {
    rates_percent: rates,
    months: durations,
    rows: rates.map((rate) => ({
      rate_percent: rate,
      current: rate === round2(i.rate),
      cells: durations.map((months) => {
        const r = simulate({ ...i, rate, months }, today);
        return { months, monthly_max: money(r.monthlyMax), ok: r.usury.ok && (!r.debtRatio || r.debtRatio.ok) };
      }),
    })),
  };
}

function capacityOf(i: Inputs) {
  if (!(i.income > 0)) return null;
  const maxLoan = borrowingCapacity(i);
  let maxPrice: number | null = null;
  if (usesProject(i)) {
    const budget = maxLoan + i.downPayment;
    let lo = 0;
    let hi = budget;
    for (let it = 0; it < 50; it++) {
      const mid = (lo + hi) / 2;
      if (mid + notaryOf({ ...i, price: mid }) <= budget) lo = mid;
      else hi = mid;
    }
    maxPrice = Math.floor(lo / 1000) * 1000;
  }
  return {
    max_loan: maxLoan,
    max_price: maxPrice,
    debt_ratio_limit_percent: pct(COUNTRIES[i.country].debt.limit),
    rate_percent: i.rate,
    months: i.months,
  };
}

/** Everything the results page shows for one scenario. */
export function describeResult(i: Inputs, r: Result) {
  const project = usesProject(i);
  const totalPaid = r.rows.reduce((s, row) => s + row.payment + row.insurance, 0);
  return {
    monthly: {
      /** first month: payment + insurance */
      total: money(r.monthlyTotal),
      payment: money(r.payment),
      insurance: money(r.insuranceMonthly),
      /** highest regular month, used for the debt ratio */
      highest: money(r.monthlyMax),
      phases: r.phases.map((p) => ({ from_month: p.from, to_month: p.to, amount: money(p.amount) })),
    },
    loan: {
      amount: money(r.principal),
      ptz_amount: r.ptz ? money(r.ptz.amount) : 0,
      total_borrowed: money(r.totalBorrowed),
      rate_percent: r.variable ? pct(r.variable.initialRate) : i.rate,
      months: i.months,
      years: Number((i.months / 12).toFixed(2)),
      smoothing_applied: r.smoothingApplied,
    },
    costs: {
      total_interest: money(r.totalInterest),
      total_insurance: money(r.totalInsurance),
      fees: money(r.fees),
      guarantee: money(r.guarantee),
      /** interest + insurance + fees + guarantee */
      credit_cost: money(r.creditCost),
      /** every payment and insurance premium added up */
      total_paid_back: money(totalPaid),
    },
    taeg: {
      taeg_percent: pct(r.taeg),
      /** all loans together (main loan + PTZ); equals taeg_percent without a PTZ */
      taeg_all_loans_percent: pct(r.taegGlobal),
      /** part of the TAEG that comes from insurance */
      taea_percent: pct(r.taea),
      breakdown_points: { interest: pct(r.taegParts.interest), insurance: pct(r.taegParts.insurance), fees_and_guarantee: pct(r.taegParts.fees) },
    },
    financing_plan: project
      ? {
          price: money(i.price),
          /** France: notary fees and transfer taxes; elsewhere: purchase taxes and notary/registration */
          notary_fees: money(r.notary),
          notary_percent_of_price: i.price > 0 ? pct(r.notary / i.price) : 0,
          works: money(r.works),
          fees: money(r.fees),
          guarantee: money(r.guarantee),
          project_total: money(r.projectTotal),
          down_payment: money(i.downPayment),
          amount_borrowed: money(r.totalBorrowed),
        }
      : null,
    checks: {
      usury: r.usury.applies
        ? { ok: r.usury.ok, taeg_percent: pct(r.usury.value), limit_percent: pct(r.usury.limit), category: r.usury.category, quarter: r.usury.quarter, table_out_of_date: r.usury.stale }
        : null,
      debt_ratio: r.debtRatio
        ? { ok: r.debtRatio.ok, ratio_percent: pct(r.debtRatio.value, 1), limit_percent: pct(r.debtRatio.limit), kind: r.debtRatio.kind }
        : null,
      duration: r.duration ? { ok: r.duration.ok, months: r.duration.value, limit_months: r.duration.limit } : null,
      money_left: r.moneyLeft ? { per_month: money(r.moneyLeft.total), per_person: money(r.moneyLeft.perPerson) } : null,
    },
    variable_rate: r.variable
      ? {
          initial_rate_percent: pct(r.variable.initialRate),
          max_rate_percent: pct(r.variable.maxRate),
          rate_by_year_percent: r.variable.yearRates.map((v) => pct(v)),
          highest_monthly: money(r.variable.maxMonthly),
          cost_if_stable: money(r.variable.costIfStable),
          worst_case_monthly: r.variable.worstMonthly === null ? null : money(r.variable.worstMonthly),
        }
      : null,
    ptz: r.ptzEstimate
      ? {
          eligible: r.ptzEstimate.eligible,
          issue: r.ptzEstimate.issue ?? null,
          income_band: r.ptzEstimate.band + 1,
          family_coefficient: r.ptzEstimate.coefficient,
          income_used: money(r.ptzEstimate.income),
          cost_retained: money(r.ptzEstimate.costRetained),
          cost_ceiling: money(r.ptzEstimate.ceiling),
          share_percent: pct(r.ptzEstimate.share, 0),
          amount: money(r.ptz ? r.ptz.amount : r.ptzEstimate.amount),
          deferral_months: r.ptzEstimate.deferralMonths,
          total_months: r.ptzEstimate.totalMonths,
        }
      : null,
  };
}

export function fullSimulation(raw: SimulationInput, today = new Date()) {
  const x = simulationInput.parse(raw);
  const i = resolveInputs(x);
  const r = simulate(i, today);
  return {
    inputs: inputsToApi(i),
    ...describeResult(i, r),
    borrowing_capacity: capacityOf(i),
    /** null unless with_other_durations is true */
    other_durations: x.with_other_durations ? otherDurations(i, today) : null,
    /** null unless with_rate_grid is true */
    rate_duration_grid: x.with_rate_grid ? rateDurationGrid(i, today) : null,
    schedule: scheduleOf(r, x.schedule ?? 'yearly'),
    simulator_url: simulatorLink([i]),
  };
}

// ---------------------------------------------------------------------------
// Comparison of 2 to 4 scenarios
// ---------------------------------------------------------------------------

export const comparisonInput = z.object({
  scenarios: z
    .array(simulationInput.omit({ schedule: true, with_other_durations: true, with_rate_grid: true }).strict())
    .min(2)
    .max(4)
    .describe('2 to 4 scenarios of the same loan type, each with the fields of POST /simulations. Fields left out take the website defaults, as in /simulations'),
});

const NAMES = ['A', 'B', 'C', 'D'];

export function compareSimulations(raw: z.input<typeof comparisonInput>, today = new Date()) {
  const x = comparisonInput.parse(raw);
  const list = x.scenarios.map((s, n) => {
    try {
      return resolveInputs(s);
    } catch (e) {
      if (e instanceof InputError) throw new InputError(`scenarios.${n}.${e.field}`, e.reason);
      throw e;
    }
  });
  if (list.some((i) => i.type !== list[0].type)) throw new InputError('scenarios', 'all scenarios must have the same loan_type');
  const results = list.map((i) => simulate(i, today));
  const line = (r: Result, i: Inputs) => ({
    total_borrowed: money(r.totalBorrowed),
    months: i.months,
    rate_percent: r.variable ? pct(r.variable.initialRate) : i.rate,
    monthly_highest: money(r.monthlyMax),
    total_interest: money(r.totalInterest),
    total_insurance: money(r.totalInsurance),
    credit_cost: money(r.creditCost),
    taeg_percent: pct(r.taeg),
    debt_ratio_percent: r.debtRatio ? pct(r.debtRatio.value, 1) : null,
  });
  const lines = results.map((r, n) => line(r, list[n]));
  const diff = (a: Record<string, number | null>, b: Record<string, number | null>) =>
    Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v === null || b[k] === null ? null : round2((v as number) - (b[k] as number))]));
  return {
    scenarios: list.map((i, n) => ({
      name: NAMES[n],
      inputs: inputsToApi(i),
      summary: lines[n],
      /** this scenario minus scenario A (negative = lower) */
      difference_vs_a: n === 0 ? null : diff(lines[n], lines[0]),
      ...describeResult(i, results[n]),
    })),
    /** lowest credit cost; ties go to the first */
    cheapest: NAMES[lines.reduce((best, l, n) => (l.credit_cost < lines[best].credit_cost ? n : best), 0)],
    simulator_url: simulatorLink(list),
  };
}
