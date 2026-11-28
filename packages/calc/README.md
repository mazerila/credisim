# @credisim/calc

Credisim's loan engine as three JSON tools, built for small models and other apps:

| Tool | Function | Input schema | REST resource (GET query or POST JSON) |
|---|---|---|---|
| simulate_loan | `simulateLoan` | `simulateLoanInput` | `/api/v1/loan-simulations` |
| check_offer | `checkOffer` | `checkOfferInput` | `/api/v1/offer-checks` |
| notary_fees | `notaryFees` | `notaryFeesInput` | `/api/v1/notary-fees` |

Plus `GET /api/v1/usury-rates[/{quarter}]`, Swagger UI at `/api/v1/docs` and OpenAPI 3.1 at `/api/v1/openapi.json`.

- `src/tools.ts`: zod schemas, input limits (`LIMITS`) and the plain functions. This is the one implementation the public API and the MCP server (`credisim-assistant`) both use.
- `src/resources.ts`: the REST resources (paths, schemas, examples) and the usury-rate tables, described once.
- `src/http.ts`: `handleRequest(request, { rateLimit, now })`, a fetch handler (Request → Response) that runs on any modern runtime. It returns RFC 9457 problem details naming the field, handles CORS and logs nothing.
- `src/openapi.ts` and `src/docs.ts`: an OpenAPI 3.1 document generated from the schemas, with examples computed by the engine, and the Swagger UI page.
- `worker/index.ts` and `wrangler.toml`: the Cloudflare Worker that serves the public API at https://credisim-api.credisim-calc.workers.dev/api/v1 (free plan), with a rate limit of about 60 requests per minute per IP (in-memory counter per instance plus the Workers binding, both approximate) and logs off.

The engine is imported from `../../src/lib/engine` (`src/engine.ts`), so the numbers are the website's own.

```ts
import { simulateLoan } from '@credisim/calc';
simulateLoan({ amount: 280000, rate_percent: 3.4, months: 300 }).monthly_payment; // 1386.77
```

Tests: `npm test` from the repo root. Type check: `npx tsc -p packages/calc`. Deploy and API details: [docs/API.md](../../docs/API.md).
