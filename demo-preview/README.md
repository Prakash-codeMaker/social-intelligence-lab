# SIL public demo preview

This directory is intentionally limited to the fictional, client-side Agency Desk tour.

- Root route: `index.html`
- Direct demo route: `demo.html`
- Assets: `demo.css`, `demo.js`, `demo-data.js`, `demo-analytics.js` (pure, local comparison calculations, decision briefs, CSV export and Markdown brief handoff)
- No sign-up, sign-in, Neon client, API route, credential or persistent workspace write is included.
- Every sample observation is marked synthetic and must not be used as client evidence.
- The Instant Evidence Check accepts a focused aggregate CSV locally in the browser (5 MB / 5,000 row limit), suggests column mappings, and summarizes structural, duplicate, unit, period, source-reference and permitted-use metadata gaps. Inconsistent row widths and value-conflicting duplicate observations are rejected rather than guessed. The selected file is not uploaded or persisted; its summary does not establish authenticity, legal rights or analyst approval.
- The row-level correction checklist identifies rejected records, exact duplicates, conflicting duplicates and accepted records with metadata gaps. It exports record numbers and recommended fixes only; original CSV cell values are never included in the checklist.
- Signal Monitor: configure a percentage threshold by entity, metric and direction; manually run the rule against the current sample observations; review candidate signals; and export the result CSV.
- Signal rules are deterministic threshold checks, not statistical anomaly detection. Incomplete periods are marked not evaluable instead of being filled with zero.
- Candidate-review state is in-memory for the current page session only. The public demo does not poll social platforms, schedule background checks, persist alerts or write to a database.

## Static hosting configuration

- Root directory: `demo-preview`
- Build command: `echo "Static demo: no build step required"`
- Publish directory: `.`

Keep the full authenticated Agency Desk in its separately protected preview environment. Do not publish `agency-preview/` as an unprotected static site.
