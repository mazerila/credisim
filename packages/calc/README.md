# @credisim/calc

Credisim's loan engine as JSON tools and a public REST API: everything the website calculates.

| What | Function | Input schema | REST resource |
|---|---|---|---|
| Full simulator, every field of the website | `fullSimulation` | `simulationInput` | `/api/v1/simulations` |
| 2 to 4 scenarios side by side | `compareSimulations` | `comparisonInput` | `/api/v1/simulation-comparisons` (POST) |
| simulate_loan (short form, MCP) | `simulateLoan` | `simulateLoanInput` | `/api/v1/loan-simulations` |
| check_offer (MCP) | `checkOffer` | `checkOfferInput` | `/api/v1/offer-checks` |
| notary_fees (MCP) | `notaryFees` | `notaryFeesInput` | `/api/v1/notary-fees` |
| Early repayment | `earlyRepaymentTool` | `earlyRepaymentInput` | `/api/v1/early-repayments` |
| Renegotiation or transfer | `renegotiationTool` | `renegotiationInput` | `/api/v1/renegotiations` |
| Borrower-insurance switch | `insuranceSwitchTool` | `insuranceSwitchInput` | `/api/v1/insurance-switches` |
| Revolving credit | `revolvingTool` | `revolvingInput` | `/api/v1/revolving-credits` |
| Pay in instalments | `instalmentTool` | `instalmentInput` | `/api/v1/instalment-plans` |
| Car lease or loan | `carLeaseTool` | `carLeaseInput` | `/api/v1/car-lease-comparisons` |
| Debt consolidation | `consolidationTool` | `consolidationInput` | `/api/v1/debt-consolidations` (POST) |
| Bridge loan | `bridgeLoanTool` | `bridgeLoanInput` | `/api/v1/bridge-loans` |
| Rental investment | `rentalTool` | `rentalInput` | `/api/v1/rental-investments` (POST) |
| Rent or buy | `rentVsBuyTool` | `rentVsBuyInput` | `/api/v1/rent-vs-buy-comparisons` |

Plus `GET /api/v1/usury-rates[/{quarter}]`, `/countries[/{code}]` and `/loan-types`, Swagger UI at `/api/v1/docs` and OpenAPI 3.1 at `/api/v1/openapi.json`. Resources without (POST) answer GET with query parameters too.

- `src/tools.ts`: the three short tools of the MCP server (`credisim-assistant`), with the input limits (`LIMITS`). Their field names and results are a contract with that server.
- `src/simulation.ts`: the full simulator: every website field in the API's conventions, the website's defaults and implied switches (`resolveInputs`), the results page as JSON, the comparison, and the pre-filled website link.
- `src/calculators.ts`: the website's tools, one function each, calling the same engine functions as the pages.
- `src/reference.ts`: countries and loan types. `src/errors.ts`: `InputError`, a 400 for rules across fields.
- `src/resources.ts`: the REST resources (paths, schemas, examples) and the usury-rate tables, described once.
- `src/tools.ts`: zod schemas, input limits (`LIMITS`) and the plain functions. This is the one implementation the public API and the MCP server (`credisim-assistant`) both use.
- `src/resources.ts`: the REST resources (paths, schemas, examples) and the usury-rate tables, described once.
- `src/http.ts`: `handleRequest(request, { rateLimit, now, docsUrl, openapi })`, a fetch handler (Request → Response) that runs on any modern runtime. It returns RFC 9457 problem details naming the field, handles CORS and logs nothing.
- `src/openapi.ts` and `src/docs.ts`: an OpenAPI 3.1 document generated from the schemas, with examples computed by the engine, and the Swagger UI page. `scripts/build-openapi.ts` builds it at deploy time for the Worker.
- `worker/index.ts` and `wrangler.toml`: the Cloudflare Worker that serves the public API at https://api.creditsimulator.workers.dev/api/v1 (free plan), with a rate limit of about 60 requests per minute per IP (in-memory counter per instance plus the Workers binding, both approximate) and logs off.

The engine is imported from `../../src/lib/engine` (`src/engine.ts`), so the numbers are the website's own.

```ts
import { simulateLoan } from '@credisim/calc';
simulateLoan({ amount: 280000, rate_percent: 3.4, months: 300 }).monthly_payment; // 1386.77
```

Tests: `npm test` from the repo root. Type check: `npx tsc -p packages/calc`. Deploy and API details: [docs/API.md](../../docs/API.md).
