/**
 * The website's tools (Tools page), one function each: a zod schema in the API's conventions
 * (snake_case, units in the names, rates in percent) and a call to the same engine function the
 * page uses. Core figures are required; assumptions and options default to the website's values,
 * written in each field's description.
 */
import { z } from 'zod';
import {
  bnpl, bridgeLoan, consolidate, earlyRepayment, insuranceSwitch, leaseVsLoan, notaryFees, rentalAdvanced, rentalInvestment,
  renegotiate, rentVsBuy, revolving, revolvingMinimumCapital,
} from './engine';
import { InputError } from './errors';
import { LIMITS } from './tools';

const money = (v: number) => Math.round(v * 100) / 100;
/** decimal → percent: 0.03871 → 3.87 */
const pct = (v: number, digits = 2) => Number((v * 100).toFixed(digits));
/** Infinity and NaN are not JSON: null instead. */
const finite = (v: number) => (Number.isFinite(v) ? money(v) : null);

const euros = (max: number, what: string) => z.number().min(0).max(max).describe(what);
const positiveEuros = (max: number, what: string) => z.number().positive().max(max).describe(what);
const ratePercent = (what: string, max: number = LIMITS.maxRatePercent) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((v) => v === 0 || v >= 0.1, 'is in percent: 3.4 means 3.4 %. Values between 0 and 0.1 are refused (did you send a decimal like 0.034?)')
    .describe(what);
const sharePercent = (what: string, max = 100) => z.number().min(0).max(max).describe(what);
const months = (what: string, max: number = LIMITS.maxMonths) => z.number().int().min(1).max(max).describe(what);

// ---------------------------------------------------------------------------
// Early repayment
// ---------------------------------------------------------------------------

export const earlyRepaymentInput = z.object({
  amount_borrowed: positiveEuros(LIMITS.maxAmount, 'Amount borrowed at the start, in euros. Example: 280000'),
  rate_percent: ratePercent('Nominal annual rate of the loan, in percent. Example: 3.2'),
  months: months('Total duration of the loan in months. Example: 300'),
  payments_made: z.number().int().min(0).max(LIMITS.maxMonths).describe('Monthly payments already made when repaying. Example: 60'),
  amount_repaid: positiveEuros(LIMITS.maxAmount, 'Amount repaid early, in euros. More than the capital owed repays the whole loan. Example: 30000'),
  mode: z.enum(['shorten', 'lower']).default('shorten').describe('shorten = keep the payment and finish sooner (default); lower = keep the end date and pay less each month'),
  no_penalty: z.boolean().default(false).describe('No early-repayment penalty (sale after a job move, death, or waived by the contract)'),
});

export function earlyRepaymentTool(raw: z.input<typeof earlyRepaymentInput>) {
  const x = earlyRepaymentInput.parse(raw);
  if (x.payments_made >= x.months) throw new InputError('payments_made', `must be less than months (${x.months})`);
  const r = earlyRepayment({
    principal: x.amount_borrowed, rate: x.rate_percent / 100, months: x.months, paidMonths: x.payments_made,
    amount: x.amount_repaid, mode: x.mode, noPenalty: x.no_penalty,
  });
  return {
    inputs: x,
    capital_owed_before: money(r.balanceBefore),
    amount_repaid: money(r.repaid),
    fully_repaid: r.full,
    /** capped by law at 6 months of interest on the amount repaid and 3 % of the capital owed */
    penalty: money(r.penalty),
    monthly_payment_before: money(r.payment),
    monthly_payment_after: money(r.newPayment),
    remaining_months_before: r.remainingMonths,
    remaining_months_after: r.newRemainingMonths,
    months_saved: r.remainingMonths - r.newRemainingMonths,
    interest_before: money(r.interestBefore),
    interest_after: money(r.interestAfter),
    interest_saved: money(r.interestSaved),
    /** interest saved − penalty */
    net_saving: money(r.netSaving),
  };
}

// ---------------------------------------------------------------------------
// Renegotiation or transfer to another bank
// ---------------------------------------------------------------------------

export const renegotiationInput = z.object({
  capital_owed: positiveEuros(LIMITS.maxAmount, 'Capital still owed on the current loan, in euros. Example: 261203'),
  remaining_months: months('Months left on the current loan. Example: 240'),
  current_rate_percent: ratePercent('Rate of the current loan, in percent. Example: 4.2'),
  current_monthly_insurance: euros(10_000, 'Borrower insurance paid today, per month, in euros. Default 0').default(0),
  new_rate_percent: ratePercent('Rate of the new offer, in percent. Example: 3.2'),
  new_months: months('Duration of the new loan in months. Default: the remaining months').optional(),
  new_monthly_insurance: euros(10_000, 'Borrower insurance with the new loan, per month. Default: same as today').optional(),
  fees: euros(50_000, 'Application and broker fees of the new loan, in euros. Default 0').default(0),
  guarantee: euros(200_000, 'Cost of the new guarantee, in euros (0 for a renegotiation with the same bank). Default 0').default(0),
  early_repayment_penalty: z.boolean().default(true).describe('Charge the early-repayment penalty (true for a transfer to another bank, the default; usually false for a renegotiation with your own bank)'),
  finance_costs: z.boolean().default(false).describe('Add the penalty, fees and guarantee to the new loan instead of paying them upfront'),
});

export function renegotiationTool(raw: z.input<typeof renegotiationInput>) {
  const x = renegotiationInput.parse(raw);
  const newMonths = x.new_months ?? x.remaining_months;
  const newIns = x.new_monthly_insurance ?? x.current_monthly_insurance;
  const r = renegotiate({
    balance: x.capital_owed, remainingMonths: x.remaining_months, currentRate: x.current_rate_percent / 100,
    newRate: x.new_rate_percent / 100, newMonths, currentInsurance: x.current_monthly_insurance, newInsurance: newIns,
    fees: x.fees, guarantee: x.guarantee, penalty: x.early_repayment_penalty, financeCosts: x.finance_costs,
  });
  return {
    inputs: { ...x, new_months: newMonths, new_monthly_insurance: newIns },
    penalty: money(r.penaltyAmount),
    /** penalty + fees + guarantee */
    costs: money(r.costs),
    new_loan_amount: money(r.newPrincipal),
    /** loan payment, insurance excluded */
    monthly_payment_before: money(r.currentPayment),
    monthly_payment_after: money(r.newPayment),
    /** payment + insurance, before − after: positive = you pay less each month */
    monthly_saving: money(r.monthlyDifference),
    /** payments and insurance until the end (after: upfront costs included) */
    still_to_pay_before: money(r.currentTotal),
    still_to_pay_after: money(r.newTotal),
    /** positive: the operation saves money overall, costs included */
    total_saving: money(r.saving),
    /** month when the monthly savings have paid back the upfront costs (0: at once, null: never) */
    break_even_month: r.breakEvenMonth,
  };
}

// ---------------------------------------------------------------------------
// Borrower-insurance switch (loi Lemoine)
// ---------------------------------------------------------------------------

export const insuranceSwitchInput = z.object({
  amount_borrowed: positiveEuros(LIMITS.maxAmount, 'Amount borrowed at the start, in euros (base of an insurance on the initial capital). Example: 298826'),
  capital_owed: positiveEuros(LIMITS.maxAmount, 'Capital still owed today, in euros. Example: 274244'),
  remaining_months: months('Months left on the loan. Example: 264'),
  loan_rate_percent: ratePercent('Nominal rate of the loan, in percent (to follow the capital month by month). Example: 3.2'),
  cover_percent: sharePercent('Coverage in percent. Default 100').default(100),
  current_rate_percent: z.number().min(0).max(3).describe('Current insurance, annual rate in percent. Example: 0.34'),
  current_base: z.enum(['initial', 'remaining']).default('initial').describe('Base of the current insurance: initial capital (bank contract, default) or remaining capital'),
  new_rate_percent: z.number().min(0).max(3).describe('New insurance, annual rate in percent. Example: 0.12'),
  new_base: z.enum(['initial', 'remaining']).default('remaining').describe('Base of the new insurance: remaining capital (default, most outside contracts) or initial capital'),
});

export function insuranceSwitchTool(raw: z.input<typeof insuranceSwitchInput>) {
  const x = insuranceSwitchInput.parse(raw);
  if (x.capital_owed > x.amount_borrowed) throw new InputError('capital_owed', 'cannot be more than amount_borrowed');
  const r = insuranceSwitch({
    initialPrincipal: x.amount_borrowed, balance: x.capital_owed, remainingMonths: x.remaining_months,
    loanRate: x.loan_rate_percent / 100, cover: x.cover_percent / 100,
    current: { rate: x.current_rate_percent / 100, base: x.current_base }, next: { rate: x.new_rate_percent / 100, base: x.new_base },
  });
  return {
    inputs: x,
    current: { first_month: money(r.current.first), total_until_end: money(r.current.total) },
    new: { first_month: money(r.next.first), total_until_end: money(r.next.total) },
    /** until the end of the loan */
    total_saving: money(r.saving),
    first_month_saving: money(r.monthlySaving),
  };
}

// ---------------------------------------------------------------------------
// Revolving credit
// ---------------------------------------------------------------------------

export const revolvingInput = z.object({
  amount_used: positiveEuros(75_000, 'Amount drawn on the revolving credit, in euros. Example: 4000'),
  rate_percent: ratePercent('Annual rate of the revolving credit, in percent. Example: 19'),
  monthly_payment: positiveEuros(75_000, 'Monthly payment you choose, in euros. Raised to the legal minimum if lower. Example: 120'),
  personal_loan_rate_percent: ratePercent('Rate of a personal loan to compare with, in percent. Default 6').default(6),
});

export function revolvingTool(raw: z.input<typeof revolvingInput>, today = new Date()) {
  const x = revolvingInput.parse(raw);
  const r = revolving(x.amount_used, x.rate_percent / 100, x.monthly_payment, x.personal_loan_rate_percent / 100, today);
  return {
    inputs: x,
    /** the payment used: yours, or the legal minimum when yours is lower */
    monthly_payment: money(r.payment),
    /** interest + 1/36 of the amount (1/60 above €3,000) */
    legal_minimum_payment: money(r.minimumPayment),
    minimum_capital_per_month: money(revolvingMinimumCapital(x.amount_used)),
    payment_raised_to_minimum: r.payment > x.monthly_payment,
    months_to_repay: r.months,
    total_interest: money(r.totalInterest),
    total_paid: money(r.totalPaid),
    taeg_percent: pct(r.taeg),
    usury_limit_percent: pct(r.usuryLimit),
    usury_ok: r.taeg <= r.usuryLimit,
    personal_loan: { rate_percent: x.personal_loan_rate_percent, monthly_payment: money(r.loan.payment), months: r.months, total_interest: money(r.loan.totalInterest) },
    /** revolving interest − personal-loan interest, same amount and duration */
    extra_cost_vs_personal_loan: money(r.extraCost),
  };
}

// ---------------------------------------------------------------------------
// Pay in instalments (3x, 4x…)
// ---------------------------------------------------------------------------

export const instalmentInput = z.object({
  price: positiveEuros(100_000, 'Purchase price in euros. Example: 600'),
  instalments: z.number().int().min(2).max(12).describe('Number of instalments, the first one paid on the day of purchase. The website offers 2, 3, 4, 6 and 10. Example: 4'),
  fee_percent: sharePercent('Fees as a percent of the price. Default 0. Example: 2.2', 30).default(0),
  fixed_fee: euros(1_000, 'Fixed fees in euros. Default 0').default(0),
});

export function instalmentTool(raw: z.input<typeof instalmentInput>, today = new Date()) {
  const x = instalmentInput.parse(raw);
  const r = bnpl(x.price, x.instalments, x.fee_percent / 100, x.fixed_fee, today);
  return {
    inputs: x,
    instalment: money(r.instalment),
    fees: money(r.fees),
    /** first instalment + fees */
    paid_on_day_one: money(r.today),
    later_instalments: { count: x.instalments - 1, amount: money(r.instalment) },
    total_paid: money(r.total),
    /** credit actually granted: price − day-one payment */
    credit: money(r.credit),
    taeg_percent: pct(r.taeg),
    usury_limit_percent: pct(r.usuryLimit),
    usury_ok: r.taeg <= r.usuryLimit,
  };
}

// ---------------------------------------------------------------------------
// Car: lease (LOA / LLD) or loan
// ---------------------------------------------------------------------------

export const carLeaseInput = z.object({
  car_price: positiveEuros(1_000_000, 'Price of the car in euros. Example: 30000'),
  first_payment: euros(1_000_000, 'First larger rent of the lease, or down payment of the loan, in euros. Default 0. Example: 3000').default(0),
  monthly_rent: positiveEuros(50_000, 'Monthly rent of the lease, in euros. Example: 350'),
  months: months('Duration of the lease and of the loan, in months. Example: 48', 120),
  purchase_option: euros(1_000_000, 'Purchase option at the end of an LOA, in euros (0 for an LLD you must return). Example: 12000').default(0),
  value_at_end: euros(1_000_000, 'What the car is worth at the end (market value), in euros. Example: 13000'),
  loan_rate_percent: ratePercent('Rate of a car loan for the same car, in percent. Example: 5.5'),
});

export function carLeaseTool(raw: z.input<typeof carLeaseInput>) {
  const x = carLeaseInput.parse(raw);
  if (x.first_payment >= x.car_price) throw new InputError('first_payment', 'must be less than car_price');
  const r = leaseVsLoan({
    price: x.car_price, firstPayment: x.first_payment, rent: x.monthly_rent, months: x.months,
    option: x.purchase_option, valueAtEnd: x.value_at_end, loanRate: x.loan_rate_percent / 100,
  });
  const options = {
    loan: { monthly_payment: money(r.loanPayment), total_paid: money(r.loanTotal), net_cost: money(r.net.loan) },
    lease_then_buy: { monthly_payment: x.monthly_rent, total_paid: money(r.leaseBuy), net_cost: money(r.net.leaseBuy) },
    lease_then_return: { monthly_payment: x.monthly_rent, total_paid: money(r.leaseReturn), net_cost: money(r.net.leaseReturn) },
  };
  const cheapest = (Object.keys(options) as Array<keyof typeof options>).reduce((a, b) => (options[b].net_cost < options[a].net_cost ? b : a));
  return {
    inputs: x,
    /** net cost = what you paid − what the car is worth if you own it at the end */
    ...options,
    cheapest,
    /** implied annual rate of the lease (LOA with a purchase option only) */
    lease_implied_rate_percent: r.leaseRate === null ? null : pct(r.leaseRate),
  };
}

// ---------------------------------------------------------------------------
// Debt consolidation
// ---------------------------------------------------------------------------

export const consolidationInput = z.object({
  loans: z
    .array(
      z.object({
        capital_owed: positiveEuros(LIMITS.maxAmount, 'Capital still owed, in euros. Example: 8000'),
        monthly_payment: positiveEuros(100_000, 'Monthly payment, in euros. Example: 280'),
        rate_percent: ratePercent('Annual rate, in percent. Example: 7'),
      }).strict(),
    )
    .min(1)
    .max(10)
    .describe('The loans to group, 1 to 10'),
  new_rate_percent: ratePercent('Rate of the consolidation loan, in percent. Example: 6.5'),
  new_months: months('Duration of the consolidation loan, in months. Example: 84'),
  fees: euros(100_000, 'Fees and early-repayment penalties added to the new loan, in euros. Default 0').default(0),
  monthly_income: euros(1_000_000, 'Net monthly income, for the debt ratio before and after. Optional').optional(),
});

export function consolidationTool(raw: z.input<typeof consolidationInput>) {
  const x = consolidationInput.parse(raw);
  const r = consolidate(
    x.loans.map((l) => ({ balance: l.capital_owed, payment: l.monthly_payment, rate: l.rate_percent / 100 })),
    x.new_rate_percent / 100, x.new_months, x.fees, x.monthly_income ?? 0,
  );
  return {
    inputs: x,
    loans: r.lines.map((l) => ({
      capital_owed: money(l.balance),
      monthly_payment: money(l.payment),
      rate_percent: pct(l.rate),
      /** null when the payment does not even cover the interest: the loan is never repaid */
      months_left: Number.isFinite(l.months) ? l.months : null,
      still_to_pay: finite(l.stillToPay),
    })),
    total_capital_owed: money(r.balance),
    new_loan_amount: money(r.principal),
    monthly_before: money(r.monthlyBefore),
    monthly_after: money(r.monthlyAfter),
    still_to_pay_before: finite(r.totalBefore),
    still_to_pay_after: money(r.totalAfter),
    /** positive: grouping costs more in total (it usually does) */
    extra_cost: finite(r.extraCost),
    debt_ratio_before_percent: r.ratioBefore === null ? null : pct(r.ratioBefore, 1),
    debt_ratio_after_percent: r.ratioAfter === null ? null : pct(r.ratioAfter, 1),
    longest_months_before: Number.isFinite(r.longestBefore) ? r.longestBefore : null,
    new_months: x.new_months,
  };
}

// ---------------------------------------------------------------------------
// Bridge loan
// ---------------------------------------------------------------------------

export const bridgeLoanInput = z.object({
  home_value: positiveEuros(LIMITS.maxPrice, 'Estimated value of the home you sell, in euros. Example: 300000'),
  share_percent: sharePercent('Share of the value the bank advances, in percent. Usually 60 to 80. Default 70', 100).default(70),
  still_owed: euros(LIMITS.maxPrice, 'Capital still owed on that home, in euros. Default 0').default(0),
  rate_percent: ratePercent('Rate of the bridge loan, in percent. Example: 4.8'),
  months: months('Duration in months, usually 12 to 24. Example: 18', 36),
  interest: z.enum(['monthly', 'at_sale']).default('monthly').describe('monthly = interest paid every month (default); at_sale = interest added and paid at the sale'),
});

export function bridgeLoanTool(raw: z.input<typeof bridgeLoanInput>) {
  const x = bridgeLoanInput.parse(raw);
  const r = bridgeLoan({
    value: x.home_value, share: x.share_percent / 100, owed: x.still_owed, rate: x.rate_percent / 100,
    months: x.months, mode: x.interest === 'monthly' ? 'partial' : 'total',
  });
  return {
    inputs: x,
    bridge_loan: money(r.amount),
    monthly_interest: money(r.monthly),
    repaid_at_sale: money(r.repaidAtSale),
    total_interest: money(r.interest),
    /** sale price − old loan − bridge loan repaid */
    left_from_sale: money(r.leftFromSale),
    left_if_sold_10_percent_lower: money(r.leftIfTenPctLower),
    usury_limit_percent: pct(r.usuryLimit),
    usury_ok: x.rate_percent / 100 <= r.usuryLimit,
  };
}

// ---------------------------------------------------------------------------
// Rental investment (simple and advanced)
// ---------------------------------------------------------------------------

const REGIME_API = { 'micro-foncier': 'micro_foncier', reel: 'reel', 'micro-bic': 'micro_bic', 'lmnp-reel': 'lmnp_reel' } as const;

export const rentalInput = z.object({
  mode: z.enum(['simple', 'advanced']).default('simple').describe('simple = yield and cash flow (default); advanced = year by year with income tax under each regime, resale, and the return compared with a placement'),
  // Project
  price: positiveEuros(LIMITS.maxPrice, 'Purchase price, in euros. Example: 200000'),
  purchase_costs: euros(LIMITS.maxPrice, 'Notary fees and works at purchase, in euros. Default: French notary fees for an existing home').optional(),
  down_payment: euros(LIMITS.maxPrice, 'Down payment, in euros. Default 0').default(0),
  rate_percent: ratePercent('Loan rate, in percent. Example: 3.4'),
  months: months('Loan duration in months. Example: 240'),
  monthly_insurance: euros(10_000, 'Borrower insurance per month, in euros. Default 0').default(0),
  // Rent and charges
  monthly_rent: positiveEuros(100_000, 'Monthly rent (unfurnished), in euros. Example: 900'),
  empty_months_per_year: z.number().min(0).max(12).default(0).describe('Months a year without a tenant. Default 0'),
  owner_charges_monthly: euros(10_000, 'Non-recoverable owner charges per month, in euros. Default 0').default(0),
  property_tax: euros(100_000, 'Property tax (taxe foncière) per year, in euros. Default 0').default(0),
  management_percent: sharePercent('Management fee, in percent of the rents. Default 0', 30).default(0),
  landlord_insurance: euros(10_000, 'Landlord insurance (PNO) per year, in euros. Default 0').default(0),
  // Advanced
  years: z.number().int().min(1).max(40).default(20).describe('Advanced: holding period in years, then resale. Default 20'),
  rent_growth_percent: z.number().min(-5).max(10).default(1.5).describe('Advanced: rent growth per year, in percent. Default 1.5'),
  price_growth_percent: z.number().min(-10).max(15).default(1.5).describe('Advanced: property price growth per year, in percent. Default 1.5'),
  cost_growth_percent: z.number().min(-5).max(10).default(2).describe('Advanced: growth of charges and taxes per year, in percent. Default 2'),
  selling_costs_percent: sharePercent('Advanced: agency and other costs when selling, in percent of the sale price. Default 5', 20).default(5),
  placement_return_percent: z.number().min(0).max(20).default(3).describe('Advanced: what the same money would earn elsewhere, per year, in percent. Default 3'),
  marginal_tax_rate_percent: z.union([z.literal(0), z.literal(11), z.literal(30), z.literal(41), z.literal(45)]).default(30).describe('Advanced: marginal income-tax rate (TMI): 0, 11, 30 (default), 41 or 45'),
  furnished_premium_percent: sharePercent('Advanced: extra rent when furnished (micro-BIC, LMNP), in percent. Default 10', 100).default(10),
  furniture: euros(1_000_000, 'Advanced: furniture bought at the start for a furnished rental, in euros. Default 5000').default(5000),
  land_share_percent: sharePercent('Advanced: share of the price that is land, not depreciated (LMNP réel), in percent. Default 15').default(15),
  extra_costs: z
    .array(
      z.object({
        label: z.string().max(80).default('').describe('Free text, echoed back'),
        amount: euros(LIMITS.maxPrice, 'Amount in euros'),
        kind: z.enum(['once', 'monthly', 'yearly']).describe('once = paid in `year`; monthly or yearly = every year, growing with costs'),
        year: z.number().int().min(0).max(40).default(0).describe('For once: the year it is paid (0 = at purchase, in cash)'),
      }).strict(),
    )
    .max(20)
    .default([])
    .describe('Advanced: other costs (works planned later, accountant…). Default none'),
});

export function rentalTool(raw: z.input<typeof rentalInput>) {
  const x = rentalInput.parse(raw);
  const purchaseCosts = x.purchase_costs ?? Math.round(notaryFees(x.price, 'old', 'raised', false));
  const total = x.price + purchaseCosts;
  if (x.down_payment > total) throw new InputError('down_payment', 'is more than the price and purchase costs');
  const s = rentalInvestment({
    totalCost: total, price: x.price, loanAmount: Math.max(0, total - x.down_payment), rate: x.rate_percent / 100,
    months: x.months, insurance: x.monthly_insurance, rent: x.monthly_rent, vacancyMonths: x.empty_months_per_year,
    charges: x.owner_charges_monthly, propertyTax: x.property_tax, managementPct: x.management_percent / 100, ownerInsurance: x.landlord_insurance,
  });
  const inputs = x.mode === 'simple'
    ? Object.fromEntries(Object.entries({ ...x, purchase_costs: purchaseCosts }).filter(([k]) => !ADVANCED_ONLY.has(k)))
    : { ...x, purchase_costs: purchaseCosts };
  const simple = {
    gross_yield_percent: pct(s.grossYield),
    net_yield_percent: pct(s.netYield),
    rents_per_year: money(s.rentsPerYear),
    costs_per_year: money(s.costsPerYear),
    net_rent_per_year: money(s.netRentPerYear),
    loan_amount: money(Math.max(0, total - x.down_payment)),
    monthly_loan_payment: money(s.payment),
    /** before income tax; negative = what you add each month */
    monthly_cash_flow: money(s.cashFlow),
  };
  if (x.mode === 'simple') return { inputs, ...simple, regimes: null, best_regime: null };

  const all = rentalAdvanced({
    price: x.price, purchaseCosts, downPayment: x.down_payment, rate: x.rate_percent / 100, months: x.months, insurance: x.monthly_insurance,
    rent: x.monthly_rent, vacancyMonths: x.empty_months_per_year, charges: x.owner_charges_monthly, propertyTax: x.property_tax,
    managementPct: x.management_percent / 100, ownerInsurance: x.landlord_insurance,
    extras: x.extra_costs.filter((e) => e.amount > 0), years: x.years, rentGrowth: x.rent_growth_percent / 100, costGrowth: x.cost_growth_percent / 100,
    priceGrowth: x.price_growth_percent / 100, sellingCosts: x.selling_costs_percent / 100, opportunityRate: x.placement_return_percent / 100,
    taxRate: x.marginal_tax_rate_percent / 100, furnishedPremium: x.furnished_premium_percent / 100, furniture: x.furniture, landShare: x.land_share_percent / 100,
  });
  const regimes = all.map((a) => ({
    regime: REGIME_API[a.regime],
    furnished: a.regime === 'micro-bic' || a.regime === 'lmnp-reel',
    /** false when the rents are above the regime's ceiling (micro-foncier, micro-BIC) */
    available: a.available,
    money_put_in: money(a.equity),
    total_income_tax: money(a.totalTax),
    /** what you added from your pocket over the years (sum of negative cash flows) */
    topped_up: money(a.rows.reduce((s2, y) => s2 + Math.max(0, -y.cashFlow), 0)),
    sale_value: money(a.saleValue),
    capital_gains_tax: money(a.capitalGainTax),
    /** sale price − selling costs − remaining loan − capital-gains tax */
    net_from_sale: money(a.netSale),
    /** yearly return on the money put in (IRR); null when it cannot be computed */
    irr_percent: a.irr === null ? null : pct(a.irr),
    /** final wealth with the investment − with the same money in the placement */
    gain_vs_placement: money(a.gainVsPlacement),
    placement_interest: money(a.opportunityCost),
    years: a.rows.map((y) => ({
      year: y.year, rents: money(y.rents), costs: money(y.costs), interest: money(y.interest), loan_payments: money(y.loanPayments),
      taxable: money(y.taxable), tax: money(y.tax), cash_flow: money(y.cashFlow), placement_interest: money(y.opportunityCost), loan_balance: money(y.balance),
    })),
  }));
  const best = regimes.filter((r) => r.available).reduce<(typeof regimes)[number] | null>((b, r) => (!b || r.gain_vs_placement > b.gain_vs_placement ? r : b), null);
  return { inputs, ...simple, regimes, best_regime: best ? best.regime : null };
}

const ADVANCED_ONLY = new Set([
  'years', 'rent_growth_percent', 'price_growth_percent', 'cost_growth_percent', 'selling_costs_percent', 'placement_return_percent',
  'marginal_tax_rate_percent', 'furnished_premium_percent', 'furniture', 'land_share_percent', 'extra_costs',
]);

// ---------------------------------------------------------------------------
// Rent or buy
// ---------------------------------------------------------------------------

export const rentVsBuyInput = z.object({
  price: positiveEuros(LIMITS.maxPrice, 'Price of the home, in euros. Example: 320000'),
  buying_costs: euros(LIMITS.maxPrice, 'Notary fees and works at purchase, in euros. Default: French notary fees for an existing home + 3000').optional(),
  down_payment: euros(LIMITS.maxPrice, 'Down payment, in euros. The renter invests the same amount. Example: 50000'),
  rate_percent: ratePercent('Loan rate, in percent. Example: 3.2'),
  years_of_loan: z.number().int().min(1).max(30).describe('Loan duration in years. Example: 25'),
  monthly_insurance: euros(10_000, 'Borrower insurance per month, in euros. Default 0').default(0),
  owner_costs_per_year: euros(100_000, 'Owner costs per year (property tax, charges, upkeep), in euros. Default 2500').default(2500),
  price_growth_percent: z.number().min(-10).max(15).default(2).describe('Home price growth per year, in percent. Default 2'),
  selling_costs_percent: sharePercent('Costs when selling, in percent of the price. Default 5', 20).default(5),
  monthly_rent: positiveEuros(100_000, 'Current rent per month, in euros. Example: 1100'),
  rent_growth_percent: z.number().min(-5).max(10).default(1.5).describe('Rent growth per year, in percent (owner costs follow it). Default 1.5'),
  savings_return_percent: z.number().min(0).max(20).default(3).describe('Return on the savings the renter invests, per year, in percent. Default 3'),
  years: z.number().int().min(1).max(40).default(20).describe('How many years to compare. Default 20'),
});

export function rentVsBuyTool(raw: z.input<typeof rentVsBuyInput>) {
  const x = rentVsBuyInput.parse(raw);
  const costs = x.buying_costs ?? Math.round(notaryFees(x.price, 'old', 'raised', false) + 3000);
  const r = rentVsBuy({
    price: x.price, buyingCosts: costs, downPayment: x.down_payment, rate: x.rate_percent / 100, months: x.years_of_loan * 12,
    insurance: x.monthly_insurance, ownerCostsPerYear: x.owner_costs_per_year, priceGrowth: x.price_growth_percent / 100,
    sellingCosts: x.selling_costs_percent / 100, rent: x.monthly_rent, rentGrowth: x.rent_growth_percent / 100,
    savingsReturn: x.savings_return_percent / 100, years: x.years,
  });
  return {
    inputs: { ...x, buying_costs: costs },
    loan_amount: money(r.loan),
    /** net worth at the end: home value minus loan and selling costs (buyer), or savings invested (renter) */
    final: { year: r.final.year, if_you_buy: money(r.final.buyer), if_you_rent: money(r.final.renter) },
    better_at_the_end: r.final.buyer >= r.final.renter ? 'buy' : 'rent',
    /** first year when buying is ahead; null if never within the horizon */
    buying_better_from_year: r.breakEvenYear,
    years: r.years.map((y) => ({ year: y.year, if_you_buy: money(y.buyer), if_you_rent: money(y.renter) })),
  };
}
