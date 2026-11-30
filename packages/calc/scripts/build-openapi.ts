/**
 * Builds the OpenAPI document once, before each `wrangler deploy` or `wrangler dev` (see [build] in
 * wrangler.toml), so the Worker serves it as text instead of computing every example per request:
 * on the free plan a request has about 10 ms of CPU, and building the document takes far more.
 * The examples use the usury table of the build day: redeploy after each quarterly update.
 */
import { writeFileSync } from 'node:fs';
import { buildOpenApi } from '../src/openapi';
import { PUBLIC_ORIGIN } from '../worker/origin';

const out = new URL('../worker/openapi.generated.txt', import.meta.url);
writeFileSync(out, JSON.stringify(buildOpenApi(PUBLIC_ORIGIN), null, 2));
console.log(`OpenAPI document written to worker/openapi.generated.txt for ${PUBLIC_ORIGIN}`);
