# Public calculation API

A REST API over the Credisim engine, for agents and other apps. It is a **separate, opt-in surface**. The website does not call it and still computes everything in the browser.

- **Base URL:** `https://api.creditsimulator.workers.dev/api/v1`
- **Docs (Swagger UI):** https://creditsimulator.web.app/api (on the website, in the site's light and dark themes; `public/api.html`), where every endpoint has a working "Try it out" button. The same docs are also served by the API at `/api/v1/docs`, and `https://api.creditsimulator.workers.dev/` redirects to the website page.
- **OpenAPI 3.1:** `GET /api/v1/openapi.json`. It's generated from the validation schemas at deploy time, with example responses computed by the engine; every field has a description with its unit and default. It passes `redocly lint` (recommended rules) with no errors or warnings, and works in Postman, Insomnia and client generators.
- **Code:** `packages/calc/` (`@credisim/calc`): the short tools (shared with the MCP server in `credisim-assistant`), the full simulator and the website's tools as zod schemas and plain functions, the resources, a runtime-neutral fetch handler and the Cloudflare Worker entry
- **Hosting:** Cloudflare Workers **free plan** (no paid subscription, no billing), Worker `api` on the owner's Cloudflare account (workers.dev subdomain `creditsimulator`). The Firebase project stays on the free Spark plan.
- **Why not `creditsimulator.web.app/api/v1`?** Firebase Hosting can only run code or proxy requests through Cloud Functions or Cloud Run, and both need the Blaze plan: a billing account with no hard spending cap, which is risky for a public, unauthenticated endpoint. A shared custom domain (e.g. `credisim.com` and `api.credisim.com`) is the clean next step if a domain is ever bought.
- **Cost: €0, by design.** The free plan allows 100,000 requests a day. Beyond that, Cloudflare refuses requests until the next day instead of charging. Do not subscribe to Workers Paid without the owner's approval.

## Resources

The API covers **everything the website calculates**: the full simulator with every field of its form, a comparison of scenarios, each tool of the Tools page, and the reference tables. Paths are relative to the base URL.

### Simulator

| Method | Path | What it returns |
|---|---|---|
| GET, POST | `/simulations` | The whole simulator: every field of the website's form (Quick and Detailed modes) and every figure of the results page |
| POST | `/simulation-comparisons` | 2 to 4 scenarios side by side, the difference with scenario A, and the cheapest |
| GET, POST | `/loan-simulations` | Short form: amount, rate, duration, insurance, fees, guarantee, income → payment, cost, TAEG and the legal checks |

### Tools (one per page of the website's Tools section)

| Method | Path | Website tool |
|---|---|---|
| GET, POST | `/offer-checks` | Check my offer |
| GET, POST | `/early-repayments` | Early repayment |
| GET, POST | `/renegotiations` | Renegotiate or transfer |
| GET, POST | `/insurance-switches` | Change borrower insurance |
| GET, POST | `/revolving-credits` | Revolving credit |
| GET, POST | `/instalment-plans` | Pay in 3 or 4 instalments |
| GET, POST | `/car-lease-comparisons` | Car: lease (LOA/LLD) or loan |
| POST | `/debt-consolidations` | Debt consolidation (takes a list of loans) |
| GET, POST | `/bridge-loans` | Bridge loan |
| POST | `/rental-investments` | Rental investment, simple and advanced (advanced takes a list of extra costs) |
| GET, POST | `/rent-vs-buy-comparisons` | Rent or buy? |
| GET, POST | `/notary-fees` | Notary fees of a purchase in France (also part of `/simulations`) |

### Reference data

| Method | Path | What it returns |
|---|---|---|
| GET | `/usury-rates`, `/usury-rates/{quarter}` | Usury rate tables (legal maximum TAEG) per quarter; `current` or a quarter like `2026-Q4` |
| GET | `/countries`, `/countries/{code}` | Country presets: regions, guarantee types, debt-ratio rule, typical rate, and what choosing the country sets |
| GET | `/loan-types` | Duration limits, options and the default value of every `/simulations` field, per loan type |
| GET | `/` (that is, `/api/v1`) | Index of the resources |
| GET | `/docs`, `/openapi.json` | Swagger UI and the OpenAPI document |

**Calculations are read-only resources.** Send the inputs as query parameters with `GET`, or as a JSON body with `POST`. Both return `200` with the result, and nothing is created or stored. Resources that take a list (`/simulation-comparisons`, `/debt-consolidations`, `/rental-investments`) accept `POST` only and answer `405` to a `GET`. Rates and shares are in percent (`rate_percent=3.4`), amounts are in euros, and durations are in `months` unless the name says years. Outputs are rounded to the cent, and percentages to 2 decimals. Unknown fields are rejected, so a typo like `rate` instead of `rate_percent` is reported rather than ignored. Every answer echoes the `inputs` it used, defaults included.

### The full simulator (`/simulations`)

- **Every field is optional.** A field left out takes the website's example value for the loan type (`GET /loan-types` lists them all), and, for a country other than France, the country preset (rate, insurance, guarantee; `GET /countries`). Posting `{}` gives the website's opening example: €1,523 a month, TAEG 3.85 %, cost of credit €161,632.
- **The income is never assumed.** `monthly_income` is the one field that does not take the website's example: it defaults to 0, and then the debt ratio, money left and borrowing capacity come back `null`. Send the household's income to get them.
- **A value switches its option on.** `other_loans_monthly: 400` turns on `use_other_loans`; `works` turns on `use_works`; `guarantee_amount` turns off `guarantee_auto`; `notary_percent` turns off `notary_auto`; `ptz_amount` turns on `use_ptz` and off `ptz_auto`; `index_rate_percent` selects a variable rate. A value of 0 switches the option off. An explicit `use_*` or `*_auto` always wins.
- **`amount` alone** simulates a home loan in amount-only mode (no price, notary fees or down payment), or a car bought with no down payment.
- **Rules across fields** answer `400` naming the field, as the website's form would: a duration outside the loan type's range, a region or guarantee of another country, a deferral leaving less than 12 months, a down payment larger than the project, a PTZ outside a French home loan.
- **The answer** holds the monthly payment and its phases, the loan (with PTZ), the costs, the TAEG and its breakdown, the financing plan, the legal checks (usury, debt ratio, 25 years, money left), the variable-rate path, the PTZ estimate, the borrowing capacity (when an income is given), the repayment schedule (`schedule`: `yearly` by default, `monthly` or `none`), and **`simulator_url`, a link that opens the same simulation on the website** in Detailed mode.
- **On request:** `with_other_durations: true` adds the "Same loan, other durations" table, and `with_rate_grid: true` adds the payment grid by rate and duration. They are off by default because they run 4 and up to 42 more simulations (see CPU below).

```bash
# A full home-loan simulation
curl -s -X POST https://api.creditsimulator.workers.dev/api/v1/simulations \
  -H 'Content-Type: application/json' \
  -d '{"price":320000,"down_payment":50000,"rate_percent":3.2,"months":300,"monthly_income":6200,"borrowers":2,"insurance_rate_2_percent":0.25}'

# Belgium (Flanders), with the comparison tables
curl -s 'https://api.creditsimulator.workers.dev/api/v1/simulations?country=BE&region=flanders&price=300000&down_payment=60000&with_other_durations=true&with_rate_grid=true'

# A tool
curl -s 'https://api.creditsimulator.workers.dev/api/v1/early-repayments?amount_borrowed=280000&rate_percent=3.2&months=300&payments_made=60&amount_repaid=30000'

curl -s 'https://api.creditsimulator.workers.dev/api/v1/usury-rates/current'
```

**Tools:** the core figures are required, and the assumptions and options default to the values the website starts with (each field's description in the docs gives its default). The results are the website's: for its example values, early repayment saves €23,521 net, the renegotiation saves €23,795 and pays off in month 65, and rent or buy turns in favour of buying after 8 years.

**Deprecated paths:** `POST /simulate-loan` and `POST /check-offer`, from the first version (28 Nov 2026), still work and return the same result. They also send `Deprecation` (RFC 9745) and `Link: </api/v1/loan-simulations>; rel="successor-version"` headers. Use the resources above instead.

## Errors

Errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details (`Content-Type: application/problem+json`):

```json
{
  "type": "about:blank",
  "title": "Invalid input",
  "status": 400,
  "detail": "amount: Too big: expected number to be <=5000000",
  "error": "amount: Too big: expected number to be <=5000000",
  "fields": ["amount"],
  "errors": [{ "field": "amount", "message": "Too big: expected number to be <=5000000" }]
}
```

| Status | When |
|---|---|
| 400 | Invalid JSON; a missing, out-of-range, non-numeric or unknown field; a rule across fields (`fields` names the one to change; in a comparison, `scenarios.1.region`) |
| 404 | Unknown resource or quarter |
| 405 | Wrong method (see the `Allow` header) |
| 413 | Body over 8 KB |
| 429 | Over the rate limit (`Retry-After: 60`) |

`detail` names the field and is safe to show to a model or a user. `error` repeats it for clients of the first version.

## Safety and privacy

- **Input limits:** amount up to €5,000,000, at most 360 months, a rate up to 30 %, a price up to €20,000,000; insurance up to 2 % in the short form and 3 % in `/simulations`, as on the website. The body can be at most 8 KB.
- **CPU:** the free plan allows about 10 ms of CPU per request. Most calls use 1 to 5 ms. A monthly schedule, a four-scenario comparison or an advanced rental use up to about 20 ms, and both comparison tables of `/simulations` about 35 ms. Cloudflare tolerates these occasional overruns today; if it ever refuses them (error 1102), make `with_rate_grid` lighter first. The OpenAPI document is built at deploy time (`scripts/build-openapi.ts`, run by `[build]` in `wrangler.toml`), because building it per request took 100 to 200 ms.
- **Rate limit:** about 60 requests per minute per IP address, after which you get `429` with `Retry-After: 60`. Two layers count requests: an in-memory counter in each Worker instance, and the Workers rate-limiting binding (free, per Cloudflare location). Both are approximate by design, so a client spreading parallel connections across Cloudflare machines can get somewhat more through. A strict global limit would need Durable Objects; it isn't worth it for a free, read-only API. Cloudflare's own DDoS protection applies on top. The IP is used only as a counter key.
- **No logs:** Workers observability is off, and the handler logs nothing. Amounts, rates and incomes are computed in memory and never stored.
- **CORS:** `Access-Control-Allow-Origin: *`. The API is public and read-only, with no cookies or credentials.
- **No key:** the API is free and unauthenticated. If abuse appears, tighten the rate limit in `packages/calc/wrangler.toml` and `RATE_LIMIT_PER_MINUTE` in `src/http.ts`.

## Deploy

CI does not deploy the API; deploy it by hand after changing the engine or `packages/calc`:

```bash
cd packages/calc
npx wrangler@4 login      # once
npx wrangler@4 deploy
```

Test it locally with `npx wrangler@4 dev`. Both commands first build the OpenAPI document (`worker/openapi.generated.txt`, not committed). Engine data changes, such as a new usury quarter, also need a Worker deploy so the API, and the examples in its docs, stay in step with the website.

To try a change without touching the live API, deploy a copy: `npx wrangler@4 deploy --name api-staging` (it serves at `https://api-staging.creditsimulator.workers.dev`, free), then remove it with `npx wrangler@4 delete --name api-staging`.

## Pre-filled simulator links

`/simulations` and `/simulation-comparisons` return this link ready-made in `simulator_url`. To build one yourself, link to the live simulator with the values filled in, with no server involved:

```
https://creditsimulator.web.app/#c=j<base64url(JSON)>
```

with JSON such as `{"v":3,"s":[{"type":"mortgage","amountOnly":true,"amount":280000,"rate":3.4,"months":300,"insuranceRate":0.3}],"m":"q","l":"fr"}`.

- `type`: `mortgage`, `personal`, `car` or `works`. For a home loan from the amount alone, add `amountOnly: true`.
- `rate` and `insuranceRate` are in percent. Add `useInsurance: false` when there is no insurance.
- `m`: `q` (quick) or `e` (expert). `l`: `en`, `fr`, `de`, `es` or `it`.
- Fields you leave out keep the simulator's defaults. Unknown or badly typed fields are ignored.

WealthBoard uses the same format. A contract test in `src/lib/share.test.ts` keeps it working.
