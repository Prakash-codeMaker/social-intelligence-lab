# SIL V1 Intelligence Engine

**Turn social data into measurable business advantage.**

A source-agnostic, evidence-first analysis module for Social Intelligence Lab. It converts normalized, authorized aggregate observations into business insight cards with provenance, confidence, implications, recommended actions and measurement plans.

## Included

- Source-, platform-, segment-, metric-, unit- and scope-isolated trend analysis.
- Historical median baseline and strictly validated minimum periods / change thresholds.
- Deterministic insight timestamps through an injectable report clock for reproducible builds.
- Confidence grading checks the sample-size floor across every period in the comparison, not just the latest point.
- Strict numeric input handling: booleans and malformed values are not coerced into metrics or sample sizes.
- Evidence periods, sample information, source scope and quality flags.
- Agency Desk client briefs with business questions, evidence coverage and exact-dimension competitor comparisons.
- Internal analyst approval / changes-requested review and append-only client KPI outcome tracking.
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

## Product experience

See [the product experience and interaction model](./docs/product-experience.md) for the object hierarchy, navigation, terminology, trust contract, accessibility expectations and product quality gates.

## Client workflow

See [the end-to-end client workflow](./docs/client-workflow.md) for brief definition, evidence coverage, comparison constraints, analyst review, outcome tracking and persistence boundaries. The Agency Desk inserts tenant-scoped `saved_reports` and `audit_events` records; no new database role or production collection path is introduced. The UI records corrections as new events, but database-level audit immutability has not been independently verified.

## Data retention and deletion governance

New datasets require an explicit retention period. Future imports stamp that deadline on each observation and import batch; expired observations are excluded from new report evidence. Workspace administrators can create and cancel metadata-only deletion requests for manual operator review; pending requests block new imports and report workflows while preserving export. Automatic purging, one-click deletion and backup/log erasure are not enabled. See [the data lifecycle contract](./docs/data-lifecycle.md).

## Independent dataset portability

Data Studio can export every normalized observation in a selected dataset as a complete CSV plus a checksummed JSON archive. The archive includes safe import, source-connection and metric-definition metadata and can be verified offline at `/verify.html`; it is fetched in workspace-scoped pages and fails closed above 50,000 records. See [complete dataset portability](./docs/data-portability.md) for its format and integrity limitations.

## Persistent monitoring

The authenticated Agency Desk includes workspace-scoped monitoring rules, manual rule evaluation, threshold-crossing alert records, analyst review and resolution events. See [monitoring architecture and operational limits](./docs/monitoring.md).

Rules use existing tenant-scoped `saved_reports` rows; rule-run and alert history use append-only `audit_events`. The evaluator keeps entity, platform, metric, unit, scope, method and dimensions separate, excludes synthetic/restricted/expired/policy-held records, and refuses incomplete sample windows.

Daily and weekly cadence preferences can be saved, but automatic background execution is not enabled. Only manual evaluation is active until a separate staging scheduler and least-privilege runner are provisioned and verified. No new database schema, role, production collection switch or production deployment is introduced by this feature.

## Reproducible reports

`generateInsights(observations, config, now)` accepts an optional `Date` as its third argument. Supply the same clock when rebuilding a report to keep each insight's `generatedAt` stable. Configuration keys are explicit; period counts and evidence limits must be valid integers, and the minimum series length must cover the full baseline plus the current period.

## Important limitations

A social signal is not automatically representative market demand, positive sentiment, purchase intent or revenue impact. Search-result counts and platform activity are platform-specific measures. Validate business decisions with customer research and authorized first-party search, CRM, support, advertising, product or transaction data.

The engine is shared with `research-api/src/lib/decision-brief.js`, which adds V1 `insights` while retaining the existing `signals` field for compatibility. The `/api/data` route still serves published snapshots; this change does not publish snapshots, trigger collection, or alter the live Vercel deployment. The engine does not collect data, scrape platforms, invoke external APIs or read production credentials. Demo inputs are synthetic.

## Authenticated staging handoff

The Agency Desk includes a separate, synthetic-only staging handoff. Its bridge verifies the caller's Neon JWT against the existing workspace membership table through the RLS-protected Data API, permits only workspace admins and analysts, and writes only a fixed synthetic watch rule into the isolated staging schema. The bridge database role cannot read dataset records and cannot update or delete anything. The UI submit control stays disabled until the separate Vercel runner project is deployed. See [monitoring architecture and staging bridge](docs/monitoring.md).


## Authenticated handoff import

The Agency Desk has a separate Data Studio import control for the local `sil.evidence-review-pack/1.0` JSON file. The file checksum and schema are verified in the browser, then accepted observations are remapped into the current workspace's metric dictionary and rerun through the normal import preflight. The destination dataset is chosen by the signed-in user. Source usage notes remain unverified context; imports retain workspace-analysis permission only. A successful import creates no report or analyst approval.
