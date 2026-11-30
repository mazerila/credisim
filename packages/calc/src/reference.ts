/**
 * Reference data for clients: what each country and loan type accepts, and the example values the
 * website (and the API) use when a field is left out.
 */
import { COUNTRIES, COUNTRY_CODES, countryDefaults, CREDIT_TYPES, regionsOf, type Country, type CreditType } from './engine';
import { en } from '../../../src/lib/i18n/en';
import { API_DEFAULTS, inputsToApi } from './simulation';

const pct = (v: number) => Number((v * 100).toFixed(2));

const NAMES: Record<Country, string> = { FR: 'France', BE: 'Belgium', DE: 'Germany', ES: 'Spain', IT: 'Italy', NL: 'Netherlands' };
const GERMAN_LANDS: Record<string, string> = {
  BW: 'Baden-Württemberg', BY: 'Bayern', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg', HE: 'Hessen', MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen', NW: 'Nordrhein-Westfalen', RP: 'Rheinland-Pfalz', SL: 'Saarland', SN: 'Sachsen', ST: 'Sachsen-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thüringen',
};
const dict = en as unknown as Record<string, string>;
const regionName = (c: Country, r: string) => (c === 'DE' ? GERMAN_LANDS[r] : dict[`region_${r}`]) ?? r;

export function countryResource(code: Country) {
  const s = COUNTRIES[code];
  const regions = regionsOf(code).filter((r) => !(r === 'all' && regionsOf(code).length === 1));
  const d = countryDefaults(code);
  return {
    code,
    name: NAMES[code],
    detail: code === 'FR' ? 'full French rules: usury rate, HCSF, notary scale, PTZ' : 'preset: estimated purchase costs, typical rate and guarantee',
    typical_rate_percent: s.rate,
    debt_ratio: { limit_percent: pct(s.debt.limit), kind: s.debt.kind },
    max_years: s.maxYears,
    usury_check: s.usury,
    regions: regions.map((r) => ({ code: r, name: regionName(code, r) })),
    default_region: regions.length ? s.defaultRegion ?? null : null,
    guarantee_types: s.guarantees.map((g) => ({ code: g, name: dict[`g_${g}`] ?? g })),
    default_guarantee: s.defaultGuarantee,
    /** what choosing this country sets on a home loan, before the request's own fields */
    preset: {
      rate_percent: d.rate, use_insurance: d.useInsurance, insurance_rate_percent: d.insuranceRate, insurance_base: d.insuranceBase,
      guarantee_type: d.guarantee, use_file_fee: d.useFileFee,
    },
    sources: s.sources,
  };
}

export function listCountries() {
  return { countries: COUNTRY_CODES.map(countryResource) };
}

export function getCountry(code: string) {
  const c = code.toUpperCase();
  return (COUNTRY_CODES as string[]).includes(c) ? countryResource(c as Country) : null;
}

const OPTION_FLAGS = {
  insurance: 'use_insurance', guarantee: 'use_guarantee', fileFee: 'use_file_fee', brokerFee: 'use_broker_fee',
  notary: 'use_notary', works: 'use_works', otherLoans: 'use_other_loans', ptz: 'use_ptz',
} as const;

export function listLoanTypes() {
  return {
    loan_types: (Object.keys(CREDIT_TYPES) as CreditType[]).map((type) => {
      const s = CREDIT_TYPES[type];
      return {
        loan_type: type,
        amount_from: s.fromPrice ? (type === 'mortgage' ? 'price and down payment (or amount with amount_only)' : 'price and down payment') : 'amount',
        months: { min: s.months.min, max: s.months.max },
        fees_financed: s.feesFinanced,
        /** the `use_*` switches that apply to this loan type */
        options: s.components.map((c) => OPTION_FLAGS[c]),
        hcsf_rules: s.hcsf,
        /** the values POST /simulations uses for every field left out */
        defaults: inputsToApi(API_DEFAULTS[type]),
      };
    }),
  };
}
