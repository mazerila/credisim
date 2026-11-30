import { describe, expect, it } from 'vitest';
import { decodeShare } from '../../../src/lib/share';
import { DEFAULTS, earlyRepayment, simulate } from './engine';
import { handleRequest } from './http';
import { listLoanTypes } from './reference';
import { CALC_RESOURCES, isPostOnly } from './resources';
import { resolveInputs, simulationInput } from './simulation';

const TODAY = new Date('2026-11-02');
const req = (path: string, init: RequestInit = {}) => handleRequest(new Request('https://api.example/api/v1/' + path, init), { now: () => TODAY });
const post = async (path: string, body: unknown) => {
  const res = await req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const resolve = (x: unknown) => resolveInputs(simulationInput.parse(x));

describe('POST /simulations: the full simulator', () => {
  it('with no fields but the income gives the website example (€1,523/month, TAEG 3.85 %, cost €161,632)', async () => {
    const { status, body } = await post('simulations', { monthly_income: 6200, with_other_durations: true, with_rate_grid: true });
    expect(status).toBe(200);
    const r = simulate(DEFAULTS.mortgage, TODAY);
    expect(body.monthly.total).toBe(1523.06);
    expect(body.monthly.total).toBe(Math.round(r.monthlyTotal * 100) / 100);
    expect(body.taeg.taeg_percent).toBe(3.85);
    expect(Math.round(body.costs.credit_cost)).toBe(161632);
    expect(body.financing_plan).toMatchObject({ price: 320000, down_payment: 50000, amount_borrowed: 298826 });
    expect(body.checks).toMatchObject({ usury: { ok: true, limit_percent: 5.4 }, debt_ratio: { ratio_percent: 24.6, kind: 'law' }, duration: { ok: true } });
    expect(body.borrowing_capacity).toMatchObject({ max_loan: 425758, max_price: 441000 });
    expect(body.other_durations.map((d: { months: number }) => d.months)).toEqual([120, 180, 240, 300]);
    expect(body.rate_duration_grid.rows).toHaveLength(7);
    expect(body.schedule).toMatchObject({ period: 'year' });
    expect(body.schedule.rows).toHaveLength(25);
  });

  it('never assumes an income: without one, no debt ratio, money left or borrowing capacity', async () => {
    const { body } = await post('simulations', {});
    expect(body.inputs.monthly_income).toBe(0);
    expect(body.monthly.total).toBe(1523.06);
    expect(body.checks.debt_ratio).toBeNull();
    expect(body.checks.money_left).toBeNull();
    expect(body.borrowing_capacity).toBeNull();
    for (const type of ['mortgage', 'personal', 'car', 'works']) {
      expect((await post('simulations', { loan_type: type })).body.inputs.monthly_income).toBe(0);
    }
    expect(listLoanTypes().loan_types.every((t) => t.defaults.monthly_income === 0)).toBe(true);
    // The website link carries the 0, so the page opens without the example income too.
    expect((await decodeShare(new URL(body.simulator_url).hash))!.scenarios[0].income).toBe(0);
  });

  it('adds the comparison tables only on request', async () => {
    const { body } = await post('simulations', {});
    expect(body.other_durations).toBeNull();
    expect(body.rate_duration_grid).toBeNull();
    expect((await post('simulation-comparisons', { scenarios: [{}, { with_rate_grid: true }] })).body.fields).toEqual(['scenarios.1']);
  });

  it('answers GET with query parameters like POST', async () => {
    const q = 'loan_type=mortgage&price=250000&down_payment=30000&rate_percent=3.1&months=240&monthly_income=5000&use_works=true&works=20000';
    const get = await (await req(`simulations?${q}`)).json();
    const body = Object.fromEntries(new URLSearchParams(q));
    const typed = { ...body, price: 250000, down_payment: 30000, rate_percent: 3.1, months: 240, monthly_income: 5000, use_works: true, works: 20000 };
    expect(get).toEqual((await post('simulations', typed)).body);
    expect(get.financing_plan.works).toBe(20000);
  });

  it('a given value switches its option on; an explicit use_* wins', () => {
    expect(resolve({ other_loans_monthly: 400 }).useOtherLoans).toBe(true);
    expect(resolve({ other_loans_monthly: 400, use_other_loans: false }).useOtherLoans).toBe(false);
    expect(resolve({ guarantee_amount: 3000 })).toMatchObject({ guaranteeAuto: false, useGuarantee: true, guaranteeAmount: 3000 });
    expect(resolve({ broker_fee: 0 }).useBrokerFee).toBe(false);
    expect(resolve({ notary_percent: 8 })).toMatchObject({ notaryAuto: false, notaryPct: 8 });
    expect(resolve({ index_rate_percent: 2.5 }).rateType).toBe('variable');
  });

  it('amount alone: a home loan in amount-only mode, a car bought with no down payment', () => {
    expect(resolve({ amount: 200000 })).toMatchObject({ amountOnly: true, amount: 200000 });
    expect(resolve({ loan_type: 'car', amount: 20000 })).toMatchObject({ price: 20000, downPayment: 0 });
  });

  it('country presets, regions and guarantees', async () => {
    const be = await post('simulations', { country: 'BE', region: 'flanders', price: 300000, down_payment: 60000, monthly_income: 6000 });
    expect(be.status).toBe(200);
    expect(be.body.inputs).toMatchObject({ country: 'BE', region: 'flanders', rate_percent: 3.35, guarantee_type: 'mortgage' });
    expect(be.body.checks.usury).toBeNull();
    expect(be.body.checks.debt_ratio.kind).toBe('guideline');
    const bad = await post('simulations', { country: 'BE', region: 'NW' });
    expect(bad).toMatchObject({ status: 400, body: { fields: ['region'] } });
    expect(bad.body.detail).toMatch(/wallonia, flanders, brussels/);
    expect((await post('simulations', { country: 'DE', guarantee_type: 'caution' })).body.fields).toEqual(['guarantee_type']);
    expect((await post('simulations', { country: 'DE', loan_type: 'car' })).body.fields).toEqual(['country']);
  });

  it('cross-field limits answer 400 naming the field', async () => {
    const r = await post('simulations', { loan_type: 'personal', months: 300 });
    expect(r).toMatchObject({ status: 400, body: { fields: ['months'], detail: 'months: must be between 3 and 120 for a personal loan' } });
    expect(r.body.errors[0]).toEqual({ field: 'months', message: 'must be between 3 and 120 for a personal loan' });
    expect((await post('simulations', { deferral_months: 300 })).body.fields).toEqual(['deferral_months']);
    expect((await post('simulations', { price: 100000, down_payment: 500000 })).body.fields).toEqual(['down_payment']);
    expect((await post('simulations', { rate_percent: 0.034 })).body.fields).toEqual(['rate_percent']);
    expect((await post('simulations', { rate: 3 })).body.fields).toEqual(['rate']);
  });

  it('PTZ, variable rate, deferral and a monthly schedule', async () => {
    const { body } = await post('simulations', {
      price: 250000, property_kind: 'new', down_payment: 20000, use_ptz: true, ptz_zone: 'B1', ptz_kind: 'new_flat', reference_tax_income: 30000,
      rate_type: 'capped', index_rate_percent: 2.8, margin_percent: 1, cap_points: 1, rate_scenario: 'up2', monthly_income: 4500, schedule: 'monthly',
    });
    expect(body.ptz).toMatchObject({ eligible: true });
    expect(body.ptz.amount).toBeGreaterThan(0);
    expect(body.loan.ptz_amount).toBe(body.ptz.amount);
    expect(body.variable_rate.max_rate_percent).toBe(4.8);
    expect(body.variable_rate.worst_case_monthly).toBeGreaterThan(0);
    expect(body.schedule.period).toBe('month');
    expect(body.schedule.rows[0]).toHaveProperty('ptz');
    expect((await post('simulations', { schedule: 'none' })).body.schedule).toBeNull();
    expect((await post('simulations', { loan_type: 'personal', use_ptz: true })).body.fields).toEqual(['use_ptz']);
  });

  it('simulator_url opens the same simulation on the website', async () => {
    const x = { country: 'ES', region: 'cataluna', price: 280000, down_payment: 70000, months: 240, borrowers: 2, insurance_rate_2_percent: 0.2 };
    const { body } = await post('simulations', x);
    expect(body.simulator_url).toMatch(/^https:\/\/creditsimulator\.web\.app\/#c=j/);
    const state = await decodeShare(new URL(body.simulator_url).hash);
    expect(state!.mode).toBe('expert');
    expect(state!.scenarios[0]).toEqual(resolve(x));
  });
});

describe('POST /simulation-comparisons', () => {
  it('compares scenarios, shows the difference with A and the cheapest', async () => {
    const { status, body } = await post('simulation-comparisons', { scenarios: [{ rate_percent: 3.2, months: 300 }, { rate_percent: 3.2, months: 240 }] });
    expect(status).toBe(200);
    expect(body.scenarios.map((s: { name: string }) => s.name)).toEqual(['A', 'B']);
    expect(body.scenarios[1].difference_vs_a.months).toBe(-60);
    expect(body.cheapest).toBe('B');
    const state = await decodeShare(new URL(body.simulator_url).hash);
    expect(state!.scenarios).toHaveLength(2);
  });
  it('names the scenario and field at fault', async () => {
    expect((await post('simulation-comparisons', { scenarios: [{}, { country: 'BE', region: 'x' }] })).body.fields).toEqual(['scenarios.1.region']);
    expect((await post('simulation-comparisons', { scenarios: [{}, { loan_type: 'car' }] })).body.fields).toEqual(['scenarios']);
    expect((await post('simulation-comparisons', { scenarios: [{}] })).status).toBe(400);
  });
});

describe('the tools', () => {
  it('give the figures the website shows for its example values', async () => {
    const run = async (path: string) => (await post(path, CALC_RESOURCES.find((r) => r.path === path)!.example)).body;
    expect((await run('early-repayments')).net_saving).toBe(23520.58);
    expect(await run('renegotiations')).toMatchObject({ total_saving: 23794.94, monthly_saving: 135.58, break_even_month: 65 });
    expect((await run('insurance-switches')).total_saving).toBe(15668.99);
    expect(await run('revolving-credits')).toMatchObject({ monthly_payment: 130, months_to_repay: 43, taeg_percent: 20.75, usury_ok: false });
    expect(await run('instalment-plans')).toMatchObject({ paid_on_day_one: 163.2, taeg_percent: 19.61 });
    expect(await run('car-lease-comparisons')).toMatchObject({ cheapest: 'lease_then_buy', lease_implied_rate_percent: 2.3 });
    expect(await run('debt-consolidations')).toMatchObject({ monthly_after: 353.42, monthly_before: 750 });
    expect(await run('bridge-loans')).toMatchObject({ bridge_loan: 160000, total_interest: 11520, left_from_sale: 90000 });
    expect(await run('rent-vs-buy-comparisons')).toMatchObject({ final: { if_you_buy: 371665.02, if_you_rent: 250373.56 }, buying_better_from_year: 8 });
    const rental = await run('rental-investments');
    expect(rental.regimes.map((r: { regime: string }) => r.regime)).toEqual(['micro_foncier', 'reel', 'micro_bic', 'lmnp_reel']);
    expect(rental.regimes[0].years).toHaveLength(20);
    expect(rental.best_regime).not.toBeNull();
  });
  it('match the engine', async () => {
    const x = { amount_borrowed: 200000, rate_percent: 3.5, months: 240, payments_made: 36, amount_repaid: 20000, mode: 'lower', no_penalty: true };
    const e = earlyRepayment({ principal: 200000, rate: 0.035, months: 240, paidMonths: 36, amount: 20000, mode: 'lower', noPenalty: true });
    expect((await post('early-repayments', x)).body).toMatchObject({ penalty: 0, monthly_payment_after: e.newPayment, interest_saved: e.interestSaved });
  });
  it('rental investment: simple mode leaves out the advanced fields', async () => {
    const { body } = await post('rental-investments', { price: 200000, monthly_rent: 900, rate_percent: 3.4, months: 240 });
    expect(body.regimes).toBeNull();
    expect(body.inputs).not.toHaveProperty('years');
    expect(body.inputs.purchase_costs).toBeGreaterThan(14000);
  });
  it('a loan that is never repaid gives null, not Infinity', async () => {
    const { body } = await post('debt-consolidations', { loans: [{ capital_owed: 5000, monthly_payment: 10, rate_percent: 19 }], new_rate_percent: 6, new_months: 60 });
    expect(body.loans[0]).toMatchObject({ months_left: null, still_to_pay: null });
    expect(body.extra_cost).toBeNull();
  });
  it('resources that take a list are POST only', async () => {
    expect(CALC_RESOURCES.filter(isPostOnly).map((r) => r.path)).toEqual(['simulation-comparisons', 'debt-consolidations', 'rental-investments']);
    const res = await req('debt-consolidations');
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST, OPTIONS');
    expect((await req('early-repayments?amount_borrowed=200000&rate_percent=3&months=240&payments_made=24&amount_repaid=10000')).status).toBe(200);
  });
  it('cross-field errors name the field', async () => {
    expect((await post('early-repayments', { amount_borrowed: 1000, rate_percent: 3, months: 12, payments_made: 12, amount_repaid: 10 })).body.fields).toEqual(['payments_made']);
    expect((await post('car-lease-comparisons', { car_price: 1000, first_payment: 2000, monthly_rent: 10, months: 12, value_at_end: 0, loan_rate_percent: 5 })).body.fields).toEqual(['first_payment']);
  });
});

describe('reference data', () => {
  it('countries and loan types', async () => {
    const all = await (await req('countries')).json();
    expect(all.countries.map((c: { code: string }) => c.code)).toEqual(['FR', 'BE', 'DE', 'ES', 'IT', 'NL']);
    const de = await (await req('countries/de')).json();
    expect(de.regions).toContainEqual({ code: 'BY', name: 'Bayern' });
    expect((await req('countries/US')).status).toBe(404);
    const it2 = await (await req('countries/IT')).json();
    expect(it2.regions).toEqual([]);
    const types = await (await req('loan-types')).json();
    expect(types.loan_types[0]).toMatchObject({ loan_type: 'mortgage', months: { min: 12, max: 360 } });
    expect(types.loan_types[0].options).toContain('use_ptz');
    expect(types.loan_types[0].defaults.price).toBe(320000);
    expect((await post('countries', {})).status).toBe(405);
  });
});

describe('OpenAPI', () => {
  it('documents every resource; POST-only ones have no GET; nullable fields are nullable', async () => {
    const doc = await (await req('openapi.json')).json();
    for (const r of CALC_RESOURCES) {
      expect(doc.paths[`/${r.path}`], r.path).toBeDefined();
      expect(Boolean(doc.paths[`/${r.path}`].get), r.path).toBe(!isPostOnly(r));
    }
    expect(doc.paths['/countries/{code}'].get).toBeDefined();
    expect(doc.paths['/simulations'].post.externalDocs.url).toBe('https://creditsimulator.web.app');
    expect(doc.components.schemas.SimulationResult.properties.variable_rate.type).toEqual(['object', 'null']);
    expect(doc.components.schemas.SimulationInput.additionalProperties).toBe(false);
  });
});
