# SIL V1 Intelligence Engine

**Turn social data into measurable business advantage.**

A source-agnostic, evidence-first analysis module for Social Intelligence Lab. It converts normalized, authorized aggregate observations into business insight cards with provenance, confidence, implications, recommended actions and measurement plans.

## Included

- Source-, platform-, segment-, metric-, unit- and scope-isolated trend analysis.
- Historical median baseline and configurable minimum periods / change thresholds.
- Evidence periods, sample information, source scope and quality flags.
- Demand-discovery, market-visibility and general market-intelligence guidance.
- Policy-hold and invalid-source quality flag exclusion.
- PostgreSQL DATE normalization for dates serialized as ISO-midnight timestamps.
- Synthetic demonstration data and automated tests.

## Run locally

Requires Node.js 20 or newer.

```sh
npm test
npm run demo
```

## Important limitations

A social signal is not automatically representative market demand, positive sentiment, purchase intent or revenue impact. Search-result counts and platform activity are platform-specific measures. Validate business decisions with customer research and authorized first-party search, CRM, support, advertising, product or transaction data.

The engine is shared with `research-api/src/lib/decision-brief.js`, which adds V1 `insights` while retaining the existing `signals` field for compatibility. The `/api/data` route still serves published snapshots; this change does not publish snapshots, trigger collection, or alter the live Vercel deployment. The engine does not collect data, scrape platforms, invoke external APIs or read production credentials. Demo inputs are synthetic.
