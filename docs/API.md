# Public calculation API

A small JSON API over the Credisim engine, for agents and other apps. It is a **separate, opt-in surface**. The website does not call it and still computes everything in the browser.

- **Base URL:** `https://credisim-api.credisim-calc.workers.dev/api/v1`
- **Docs:** `GET /api/v1/openapi.json` (OpenAPI 3.1, generated from the validation schemas, with examples computed by the engine)
- **Code:** `packages/calc/` (`@credisim/calc`): the three tools as zod schemas and plain functions (shared with the MCP server in `credisim-assistant`), a runtime-neutral fetch handler and the Cloudflare Worker entry
- **Hosting:** Cloudflare Workers **free plan** (no paid subscription, no billing), Worker `credisim-api` on the owner's Cloudflare account. The Firebase project stays on the free Spark plan.
- **Cost: €0, by design.** The free plan allows 100,000 requests a day. Beyond that, Cloudflare refuses requests until the next day instead of charging. Do not subscribe to Workers Paid without the owner's approval.

## Endpoints

| Method | Path | What it does |
|---|---|---|
| POST | `/api/v1/simulate-loan` | Monthly payment, insurance, total cost, TAEG, and the usury, 35 % debt-ratio and 25-year checks |
| POST | `/api/v1/check-offer` | Recomputes an offer's payment, rate, TAEG and total cost and compares them with the stated figures |
| POST | `/api/v1/notary-fees` | Transfer taxes, notary emoluments with VAT, and other costs for a purchase in France |
| GET | `/api/v1` | Index of the endpoints |
| GET | `/api/v1/openapi.json` | OpenAPI document |

Field names and outputs are those of the MCP tools: rates are in percent (`rate_percent: 3.4`), amounts are in euros, and durations are in `months`. Outputs are rounded to the cent, and percentages to 2 decimals.

```bash
curl -s -X POST https://credisim-api.credisim-calc.workers.dev/api/v1/simulate-loan \
  -H 'Content-Type: application/json' \
  -d '{"amount":280000,"rate_percent":3.4,"months":300,"insurance_rate_percent":0.3,"monthly_income":5000}'
```

## Errors

| Status | When | Body |
|---|---|---|
| 400 | Invalid JSON, missing, out-of-range or unknown field | `{"error": "amount: Too big: expected number to be <=5000000", "fields": ["amount"]}` |
| 404 / 405 | Unknown path, or the wrong method | `{"error": "..."}` |
| 413 | Body over 8 KB | `{"error": "..."}` |
| 429 | Over the rate limit (`Retry-After: 60`) | `{"error": "..."}` |

The `error` message names the field and is safe to show to a model or a user. Unknown fields are rejected rather than ignored, so a typo like `rate` instead of `rate_percent` is reported.

## Safety and privacy

- **Input limits:** amount up to €5,000,000, at most 360 months, a rate up to 30 %, insurance up to 2 %, a price up to €20,000,000. The body can be at most 8 KB.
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

Test it locally with `npx wrangler@4 dev`. Engine data changes, such as a new usury quarter, also need a Worker deploy so the API stays in step with the website.

## Pre-filled simulator links

An answer can link to the live simulator with the values filled in, with no server involved:

```
https://creditsimulator.web.app/#c=j<base64url(JSON)>
```

with JSON such as `{"v":3,"s":[{"type":"mortgage","amountOnly":true,"amount":280000,"rate":3.4,"months":300,"insuranceRate":0.3}],"m":"q","l":"fr"}`.

- `type`: `mortgage`, `personal`, `car` or `works`. For a home loan from the amount alone, add `amountOnly: true`.
- `rate` and `insuranceRate` are in percent. Add `useInsurance: false` when there is no insurance.
- `m`: `q` (quick) or `e` (expert). `l`: `en`, `fr`, `de`, `es` or `it`.
- Fields you leave out keep the simulator's defaults. Unknown or badly typed fields are ignored.

WealthBoard uses the same format. A contract test in `src/lib/share.test.ts` keeps it working.
