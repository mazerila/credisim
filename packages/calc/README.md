# @credisim/calc

Credisim's loan engine as three JSON tools, built for small models and other apps:

| Tool | Function | Input schema | HTTP |
|---|---|---|---|
| simulate_loan | `simulateLoan` | `simulateLoanInput` | `POST /api/v1/simulate-loan` |
| check_offer | `checkOffer` | `checkOfferInput` | `POST /api/v1/check-offer` |
| notary_fees | `notaryFees` | `notaryFeesInput` | `POST /api/v1/notary-fees` |

- `src/tools.ts`: zod schemas, input limits (`LIMITS`) and the plain functions. This is the one implementation the public API and the MCP server (`credisim-assistant`) both use.
- `src/http.ts`: `handleRequest(request, { rateLimit, now })`, a fetch handler (Request → Response) that runs on any modern runtime. It returns 400 `{"error", "fields"}` for bad input, handles CORS and logs nothing.
- `src/openapi.ts`: an OpenAPI 3.1 document generated from the schemas, with examples computed by the engine.
- `worker/index.ts` and `wrangler.toml`: the Cloudflare Worker that serves the public API at https://credisim-api.credisim-calc.workers.dev/api/v1 (free plan), with a rate limit of about 60 requests per minute per IP (in-memory counter per instance plus the Workers binding, both approximate) and logs off.

The engine is imported from `../../src/lib/engine` (`src/engine.ts`), so the numbers are the website's own.

```ts
import { simulateLoan } from '@credisim/calc';
simulateLoan({ amount: 280000, rate_percent: 3.4, months: 300 }).monthly_payment; // 1386.77
```

Tests: `npm test` from the repo root. Type check: `npx tsc -p packages/calc`. Deploy and API details: [docs/API.md](../../docs/API.md).
