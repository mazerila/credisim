# Public calculation API

A REST API over the Credisim engine, for agents and other apps. It is a **separate, opt-in surface**. The website does not call it and still computes everything in the browser.

- **Base URL:** `https://api.creditsimulator.workers.dev/api/v1`
- **Docs (Swagger UI):** https://creditsimulator.web.app/api (on the website, in the site's light and dark themes; `public/api/index.html`), where every endpoint has a working "Try it out" button. The same docs are also served by the API at `/api/v1/docs`, and `https://api.creditsimulator.workers.dev/` redirects to the website page.
- **OpenAPI 3.1:** `GET /api/v1/openapi.json`. It's generated from the validation schemas, with example responses computed by the engine. It passes `redocly lint` (recommended rules) with no errors or warnings, and works in Postman, Insomnia and client generators.
- **Code:** `packages/calc/` (`@credisim/calc`): the tools as zod schemas and plain functions (shared with the MCP server in `credisim-assistant`), the resources, a runtime-neutral fetch handler and the Cloudflare Worker entry
- **Hosting:** Cloudflare Workers **free plan** (no paid subscription, no billing), Worker `api` on the owner's Cloudflare account (workers.dev subdomain `creditsimulator`). The Firebase project stays on the free Spark plan.
- **Why not `creditsimulator.web.app/api/v1`?** Firebase Hosting can only run code or proxy requests through Cloud Functions or Cloud Run, and both need the Blaze plan: a billing account with no hard spending cap, which is risky for a public, unauthenticated endpoint. A shared custom domain (e.g. `credisim.com` and `api.credisim.com`) is the clean next step if a domain is ever bought.
- **Cost: €0, by design.** The free plan allows 100,000 requests a day. Beyond that, Cloudflare refuses requests until the next day instead of charging. Do not subscribe to Workers Paid without the owner's approval.

## Resources

| Method | Path | What it returns |
|---|---|---|
| GET, POST | `/loan-simulations` | Monthly payment, insurance, total cost, TAEG, and the usury, 35 % debt-ratio and 25-year checks |
| GET, POST | `/offer-checks` | An offer's payment, rate, TAEG and total cost, recomputed and compared with the stated figures |
| GET, POST | `/notary-fees` | Transfer taxes, notary emoluments with VAT, and other costs for a purchase in France |
| GET | `/usury-rates` | Usury rate tables (legal maximum TAEG) per quarter, newest first |
| GET | `/usury-rates/{quarter}` | One table: `current` or a quarter like `2026-Q4` (404 if unknown) |
| GET | `/` (that is, `/api/v1`) | Index of the resources |
| GET | `/docs`, `/openapi.json` | Swagger UI and the OpenAPI document |

Paths are relative to the base URL.

**Calculations are read-only resources.** Send the inputs as query parameters with `GET`, or as a JSON body with `POST`. Both return `200` with the result, and nothing is created or stored. Field names and outputs are those of the MCP tools: rates are in percent (`rate_percent=3.4`), amounts are in euros, and durations are in `months`. Outputs are rounded to the cent, and percentages to 2 decimals. Unknown fields are rejected, so a typo like `rate` instead of `rate_percent` is reported rather than ignored.

```bash
# GET with query parameters
curl -s 'https://api.creditsimulator.workers.dev/api/v1/loan-simulations?amount=280000&rate_percent=3.4&months=300&insurance_rate_percent=0.3'

# POST with a JSON body (same result)
curl -s -X POST https://api.creditsimulator.workers.dev/api/v1/loan-simulations \
  -H 'Content-Type: application/json' \
  -d '{"amount":280000,"rate_percent":3.4,"months":300,"insurance_rate_percent":0.3}'

curl -s 'https://api.creditsimulator.workers.dev/api/v1/usury-rates/current'
```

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
| 400 | Invalid JSON; a missing, out-of-range, non-numeric or unknown field |
| 404 | Unknown resource or quarter |
| 405 | Wrong method (see the `Allow` header) |
| 413 | Body over 8 KB |
| 429 | Over the rate limit (`Retry-After: 60`) |

`detail` names the field and is safe to show to a model or a user. `error` repeats it for clients of the first version.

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
