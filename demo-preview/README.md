# SIL public demo preview

This directory is intentionally limited to the fictional, client-side Agency Desk tour.

- Root route: `index.html`
- Direct demo route: `demo.html`
- Assets: `demo.css`, `demo.js`, `demo-data.js`, `demo-analytics.js` (pure, local comparison calculations, decision briefs, CSV export and Markdown brief handoff)
- No sign-up, sign-in, Neon client, API route, credential or persistent workspace write is included.
- Every sample observation is marked synthetic and must not be used as client evidence.

## Static hosting configuration

- Root directory: `demo-preview`
- Build command: `echo "Static demo: no build step required"`
- Publish directory: `.`

Keep the full authenticated Agency Desk in its separately protected preview environment. Do not publish `agency-preview/` as an unprotected static site.
