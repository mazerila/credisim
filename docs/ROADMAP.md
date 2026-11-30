# Roadmap & architecture

## Positioning
**A neutral, free, multilingual credit simulator that shows the true cost of a loan, all in one view, with no sign-up and no sales call.**
Audience: first-time buyers in France, expats/cross-border workers (English), people comparing or checking a bank offer.

## Phases

Each phase ends with a **review gate**: the phase is demoed, the owner confirms, and only then does the next phase start.

### Phase 0 — Prototype ✅ (`docs/planning/prototype/index.html`)
Single HTML file: project budget, loan, insurance (initial vs remaining capital), fees, guarantee, TAEG, usury + HCSF checks, 3 charts, schedule, duration comparison, EN/FR, share link.

### Phase 1 — Foundation & MVP ✅ confirmed 2026-09-23
- Project scaffold (Vite + Svelte + TypeScript), Firebase Hosting config
- Engine as tested pure TypeScript (A1–A3, B1, B3–B9, C1–C2)
- **Credit type selector** (K1): mortgage, personal loan, car loan, works loan; each type sets its own defaults, visible fields and usury band
- **Optional components** (K2): turn on/off borrower insurance, guarantee, application fee, broker fee, notary fees, works, other loans; everything recalculates without them
- Quick / Expert modes, ⓘ tooltips (G1, G2, G5)
- Charts F1–F4, compare 2 scenarios (F5)
- EN/FR with detection (H1–H3), share link (I1)
- Versioned regulatory data (J3), disclaimer

### Phase 2 — "How it works" (Learn) ✅ confirmed 2026-09-23
- **Short, simple explainers** (L1–L4), EN/FR: what a loan is, how the monthly payment is calculated, interest vs capital (amortization), what the TAEG includes, insurance, guarantee, notary fees, usury rate, 35 % rule, PTZ basics
- "How this calculator works": what it computes, the assumptions, the limits, data sources and dates
- Small live examples inside the explainers (e.g. "€100k at 3 % for 20 years")
- ⓘ tooltips link to the matching explainer; glossary page
- Later phases add an explainer for each new feature
- Also delivered in this phase: lighter dark theme with visible card edges; home-loan "amount only" mode

### Phase 3 — France advanced ✅ confirmed 2026-09-23
- **PTZ as an optional component** + multi-loan package with lissage (A10, B10)
- Deferral, linear, in-fine (A4, A5)
- Early repayment, renegotiation, Lemoine switch, **check my offer** (B12–B15)
- Per-borrower insurance (B2), reste à vivre (C3)
- 4 scenarios, sensitivity grid (F5, F6), PDF / CSV export, saved scenarios (I2–I4)
- Delivered as: simulator options (repayment type, deferral, 2 borrowers, PTZ with band check and smoothing, money left), a **Tools** section (early repayment, renegotiation, insurance switch, check my offer), print/PDF report, CSV export, saved simulations, and 4 new explainers

### Phase 4 — More credit types ✅ confirmed 2026-09-24
- Revolving credit, LOA/LLD vs loan, BNPL real cost, debt consolidation (D2–D5)
- Bridge loan, rental investment (B11, B16), rent vs buy (C4)
- Variable / capped rates + Euribor stress (A7, A8)
- Delivered as: rate type Fixed / Variable / Capped in the home-loan simulator (index + margin, cap, index scenario, yearly revision, worst case); 7 new tools grouped as Other credits (revolving, pay in 3×/4×, car lease vs loan, debt consolidation) and Property projects (bridge loan, rental investment, rent or buy); 6 new explainers

### Phase 5 — Europe & reach ✅ confirmed 2026-09-24
- Country presets BE, DE, ES, IT, NL (E1): typical rate, purchase taxes by region, notary, local guarantee, debt guideline; country detected from `?country`, time zone or language
- Interface in German, Spanish and Italian (H4), with a language menu; explainers stay in English/French for now
- Embeddable widget at `/embed` with a one-line loader (`embed.js`) — see [EMBED.md](EMBED.md) (I5)
- Analytics: PostHog, cookieless (J5)
- Moved to the next step: SEO landing pages and AI-search optimisation; optional account (I6) stays open

### Rental investment, advanced mode ✅ built 2026-09-24 (requested after Phase 5)
- Four French tax regimes side by side: unfurnished micro-foncier / real, furnished (LMNP) micro-BIC / real, with deficits, depreciation and 2026 social charges
- Resale with capital-gains tax (holding-period allowances; LMNP depreciation added back since 2025)
- Money tied up compared with a placement: return on your money (IRR) and gain vs. placement
- User-added one-off and recurring costs

### Optional account ✅ built 2026-10-11 (I6)
- Sign in with Google or email + password; never required. Saved simulations follow the account (Firestore `users/<uid>/sims`, owner-only rules); simulations saved in the browser can be copied over
- Delete account (with all its simulations) from the account panel; password reset by email
- Free: Firebase Spark plan (no billing account). Auth SDK loaded only when used
- Phone header: links moved to a second row so every button fits at 390 px

### Public calculation API ✅ built 2026-11-28 (J8, requested for the assistant demo)
- `packages/calc`: the MCP tools (simulate_loan, check_offer, notary_fees) moved here as the single implementation; HTTP handler, OpenAPI 3.1, 400 errors naming the field
- Served by a Cloudflare Worker (free plan, €0: about 60 requests/min per IP via an in-memory counter plus the Workers binding, logs off); Firebase stays on Spark. The website still computes in the browser
- Pre-filled simulator links (`#c=j<base64url JSON>`) documented for agents, with a contract test
- 2026-11-29, at the owner's request: standard REST design. Resources `/loan-simulations`, `/offer-checks`, `/notary-fees` (GET query parameters or POST JSON), `/usury-rates[/{quarter}]`; Swagger UI at `/api/v1/docs`; RFC 9457 problem details; the first-version paths are kept as deprecated aliases
- 2026-11-29: cleaner address `api.creditsimulator.workers.dev` (Worker `api`, subdomain `creditsimulator`), docs page on the website at `/api` with a footer link. Firebase Blaze was ruled out: no hard spending cap
- 2026-11-30, at the owner's request: the complete API. `/simulations` takes every field of the website's form (all loan types, six countries, notary fees, works, PTZ, deferral, variable and capped rates, two borrowers, guarantees, fees, other loans) with the website's defaults, and returns the whole results page plus a link that opens it on the website; `/simulation-comparisons` for 2 to 4 scenarios; one resource per tool (early repayment, renegotiation, insurance switch, revolving credit, instalments, car lease, debt consolidation, bridge loan, rental investment simple and advanced, rent or buy); `/countries` and `/loan-types`. Additive: the existing resources answer byte for byte as before. The OpenAPI document is now built at deploy time (CPU limit of the free plan)
- 2026-11-30, at the owner's request: `/simulations` no longer assumes an income. `monthly_income` defaults to 0 instead of the website's example (€6,200 / €3,200 / €4,200), so a caller who gives none gets `null` debt ratio, money left and borrowing capacity rather than figures for an invented household. `/loan-types` lists 0 as the default, and `simulator_url` carries it. API 1.2.1.
- Later, if wanted: a remote MCP endpoint (streamable HTTP) on the same Worker; a deploy step in CI; remove the deprecated paths after the 1 December demo

### Phone layout fixes ✅ 2026-11-29 (owner's report from an iPhone)
- Info bubbles stay on screen: placed before they show (a bubble sticking out made phones zoom out), open upwards above the summary bar, bigger tap area
- Wide tables (other durations, rate × duration grid, schedule, comparison, car lease) scroll sideways with the row labels pinned, a shadow showing there is more, and the current duration scrolled into view
- Header fits one row down to 320 px; segmented controls wrap instead of being cut off; the share panel's Copy button stays inside; the footer no longer hides under the summary bar
- Missing spaces after `{#if}` (Svelte trims them): "Money left … · per person", "Pre-filled…", "(3.1 years earlier)", saved count, glossary links
- Rental tool: the yearly net rent was labelled "Net yield"; "/ month" was built by cutting the plural ("/ moi" in French)
- Checked at 320 px (FR, light), 375 px (EN, dark) and 390 px (DE, dark) on every page

### Next
1. **SEO and AI-search optimisation:** prerendered landing pages per language and calculator, per-page meta / JSON-LD (site-wide Open Graph image done), hreflang, sitemap, robots.txt, llms.txt, Core Web Vitals and code splitting
2. Small corrections from the owner's review
3. Later: Dutch interface, explainers in DE/ES/IT

## Suggested stack

| Layer | Choice | Why |
|---|---|---|
| Engine | TypeScript, pure functions, no deps | Testable, reusable in UI, workers and a future API |
| Tests | Vitest + golden files (reference schedules) | Numbers must be right to the cent |
| UI | Svelte 5 + Vite (static SPA); prerendered SEO pages planned next | Fast, small bundle, simple Firebase deploy |
| Charts | Custom SVG Svelte components | No dependency, theme-aware, full control; table fallback for accessibility |
| i18n | TypeScript dictionaries `en.ts` `fr.ts` `de.ts` `es.ts` `it.ts` (typed against English), `t(key, vars)` like Suncast | Missing keys fail the type check |
| Hosting | Firebase Hosting, site `creditsimulator` (https://creditsimulator.web.app) | Deployed by GitHub Actions on every push to `main`; PR previews |
| Data | `data/<country>/*.json` with `validFrom`, `validTo`, `source` | Quarterly usury refresh without code change |
| PDF | Client-side (jsPDF / print stylesheet) | Keeps data in the browser |
| Analytics | PostHog EU, cookieless (shared "armo products" project) | Same as Suncast and Mont Valier; no consent banner needed |

## Repo layout
A single Vite app for now; the engine is kept dependency-free in `src/lib/engine/` so it can move to its own package (`packages/engine`) when a second consumer appears (API, widget).
```
credisim/
  src/
    lib/engine/           # loan math, TAEG, schedules, rules (+ tests)
    lib/data/fr/          # versioned regulatory data (usury, HCSF, notary, guarantee, PTZ, rental tax)
    lib/data/eu/          # country presets (BE, DE, ES, IT, NL)
    lib/i18n/             # en, fr, de, es, it, t(), formatting, language detection
    lib/learn/            # "How it works" articles (en, fr)
    lib/share.ts          # share-link encoding (+ tests)
    components/           # Svelte UI; ui/ = controls, tools/, learn/
    Embed.svelte          # embeddable widget (/embed)
  packages/shortlink/     # reusable short-link module (Firestore)
  public/                 # static files copied as-is, incl. embed.js (widget loader)
  docs/                   # research, features, calculations, roadmap, naming
    planning/             # planning report + Phase 0 prototype
```

## SEO pages (one engine, many entry points)
`/fr/simulateur-pret-immobilier`, `/fr/calcul-taeg`, `/fr/capacite-emprunt`, `/fr/frais-de-notaire`, `/fr/ptz`, `/fr/remboursement-anticipe`, `/fr/verifier-offre-de-pret`, and English equivalents `/en/france-mortgage-calculator` … Each page opens the same app with a preset.

## Risks
| Risk | Mitigation |
|---|---|
| Wrong numbers → loss of trust | Golden-file tests against real offers; show formulas; "report an error" link |
| Stale regulation (usury quarterly) | Versioned data + validity date in UI + calendar reminder |
| Legal: looking like advice / IOBSP rules | Clear "simulation only" disclaimer, no rate promises, no lead reselling without registration |
| Name conflict | Check INPI / EUIPO before buying domains (see NAMING.md) |
