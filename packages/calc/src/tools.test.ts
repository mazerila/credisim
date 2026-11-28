import { describe, expect, it } from 'vitest';
import { monthlyPayment, notaryFees as engineNotaryFees } from './engine';
import { checkOffer, notaryFees, simulateLoan } from './tools';

// A fixed day inside 2026-Q4, so the usury limits don't move under the tests.
const TODAY = new Date('2026-11-02');
const cents = (v: number) => Math.round(v * 100) / 100;

describe('simulate_loan', () => {
  const r = simulateLoan({ amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3, monthly_income: 5000 }, TODAY);

  it('gives the engine payment and insurance', () => {
    expect(r.monthly_payment).toBe(cents(monthlyPayment(280000, 0.034, 300)));
    expect(r.monthly_payment).toBe(1386.77);
    expect(r.monthly_insurance).toBe(70); // 280,000 × 0.30 % / 12
    expect(r.monthly_total).toBe(1456.77);
  });
  it('adds up the totals', () => {
    expect(r.total_insurance).toBe(21000);
    expect(r.total_cost_of_credit).toBeCloseTo(r.total_interest + r.total_insurance, 2);
    expect(r.total_paid_back).toBeCloseTo(280000 + r.total_interest + r.total_insurance, 2);
  });
  it('matches the textbook case: €100k, 3 %, 20 years → €554.60', () => {
    expect(simulateLoan({ amount: 100000, rate_percent: 3, months: 240 }, TODAY).monthly_payment).toBe(554.6);
  });
  it('runs the French checks', () => {
    expect(r.checks.usury).toMatchObject({ ok: true, limit_percent: 5.4, quarter: '2026-Q4', table_out_of_date: false });
    expect(r.checks.debt_ratio?.ok).toBe(true);
    expect(r.checks.duration).toMatchObject({ ok: true, limit_months: 300 });
  });
  it('flags a rate over the usury limit, a 30-year home loan and a high debt ratio', () => {
    const bad = simulateLoan({ amount: 280000, rate_percent: 6, months: 360, monthly_income: 3000 }, TODAY);
    expect(bad.checks.usury.ok).toBe(false);
    expect(bad.checks.duration?.ok).toBe(false);
    expect(bad.checks.debt_ratio?.ok).toBe(false);
  });
  it('uses the consumer bands for a personal loan, without the 25-year rule', () => {
    const p = simulateLoan({ amount: 15000, rate_percent: 5.9, months: 60, loan_type: 'personal' }, TODAY);
    expect(p.monthly_payment).toBe(cents(monthlyPayment(15000, 0.059, 60)));
    expect(p.checks.usury.limit_percent).toBe(8.56);
    expect(p.checks.duration).toBeNull();
    expect(p.checks.debt_ratio).toBeNull();
  });
  it('simulates a car loan from the amount, nothing down', () => {
    expect(simulateLoan({ amount: 22000, rate_percent: 5.5, months: 60, loan_type: 'car' }, TODAY).monthly_payment)
      .toBe(cents(monthlyPayment(22000, 0.055, 60)));
  });
});

describe('input validation', () => {
  const ok = { amount: 280000, rate_percent: 3.4, months: 300 };
  it.each([
    ['a 0 % rate', { ...ok, rate_percent: 0 }],
    ['a rate sent as a decimal', { ...ok, rate_percent: 0.034 }],
    ['600 months', { ...ok, months: 600 }],
    ['a negative amount', { ...ok, amount: -1000 }],
    ['a zero amount', { ...ok, amount: 0 }],
    ['months that are not whole', { ...ok, months: 299.5 }],
    ['insurance sent as a decimal', { ...ok, insurance_rate_percent: 0.003 }],
    ['an unknown loan type', { ...ok, loan_type: 'boat' }],
  ])('rejects %s', (_, input) => {
    expect(() => simulateLoan(input as never, TODAY)).toThrow();
  });
  it('explains the percent convention', () => {
    expect(() => simulateLoan({ ...ok, rate_percent: 0.034 }, TODAY)).toThrow(/in percent: 3.4 means 3.4 %/);
  });
});

describe('check_offer', () => {
  const pay = cents(monthlyPayment(250000, 0.032, 300));
  const base = { amount: 250000, rate_percent: 3.2, months: 300, monthly_payment: pay, monthly_insurance: 62.5, fees: 1000, guarantee: 2175 };
  const status = (r: ReturnType<typeof checkOffer>) => Object.fromEntries(r.checks.map((c) => [c.check, c.status]));

  it('accepts a consistent offer', () => {
    const first = checkOffer(base, TODAY);
    const r = checkOffer({ ...base, taeg_percent: first.computed.taeg_percent, total_cost: first.computed.total_cost, monthly_income: 5000 }, TODAY);
    expect(r.summary).toEqual({ ok: 7, warn: 0, bad: 0 });
    expect(r.not_checked).toEqual([]);
  });
  it('flags a payment that does not match the rate, and a TAEG over the legal maximum', () => {
    const s = status(checkOffer({ ...base, monthly_payment: pay + 40, taeg_percent: 5.6 }, TODAY));
    expect(s.payment).toBe('bad');
    expect(s.rate).toBe('bad');
    expect(s.usury).toBe('bad');
  });
  it('checks the 35 % debt ratio with other loans', () => {
    expect(status(checkOffer({ ...base, monthly_income: 4500 }, TODAY)).debt_ratio).toBe('ok');
    expect(status(checkOffer({ ...base, monthly_income: 4500, other_loans_monthly: 400 }, TODAY)).debt_ratio).toBe('bad');
  });
  it('applies the 25-year rule, with 27 years allowed for a new build', () => {
    expect(status(checkOffer({ ...base, months: 312, monthly_payment: undefined }, TODAY)).duration).toBe('warn');
    expect(status(checkOffer({ ...base, months: 336, monthly_payment: undefined }, TODAY)).duration).toBe('bad');
  });
  it('computes what the offer leaves out and says what it did not check', () => {
    const r = checkOffer({ amount: 280000, rate_percent: 3.4, months: 300, insurance_rate_percent: 0.3 }, TODAY);
    expect(r.computed).toMatchObject({ monthly_payment: 1386.77, monthly_insurance: 70, taeg_percent: 3.93 });
    expect(r.checks.map((c) => c.check)).toEqual(['usury', 'duration']);
    expect(r.not_checked).toHaveLength(4);
  });
  it('uses the home-loan bands for a works loan above €75k', () => {
    const big = checkOffer({ amount: 90000, rate_percent: 4, months: 180, loan_type: 'works' }, TODAY);
    const small = checkOffer({ amount: 30000, rate_percent: 4, months: 96, loan_type: 'works' }, TODAY);
    expect(big.checks.find((c) => c.check === 'usury')?.limit_percent).toBe(4.68);
    expect(small.checks.find((c) => c.check === 'usury')?.limit_percent).toBe(8.56);
  });
});

describe('notary_fees', () => {
  it('gives the engine figure and its parts', () => {
    const r = notaryFees({ price: 300000 });
    expect(r.total).toBe(cents(engineNotaryFees(300000, 'old', 'raised', false)));
    expect(r.transfer_taxes + r.notary_emoluments_incl_vat + r.other_costs).toBeCloseTo(r.total, 1);
    expect(r.percent_of_price).toBe(7.94);
  });
  it('is lower for first-time buyers and much lower for a new build', () => {
    const old = notaryFees({ price: 300000 }).total;
    expect(notaryFees({ price: 300000, first_time_buyer: true }).total).toBeLessThan(old);
    expect(notaryFees({ price: 300000, property_kind: 'new' }).percent_of_price).toBeLessThan(3);
  });
  it('rejects a price of 0', () => {
    expect(() => notaryFees({ price: 0 })).toThrow();
  });
});
