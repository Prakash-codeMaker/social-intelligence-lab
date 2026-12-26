# SIL local authenticated acceptance

This is the local-first alternative to the old secret-driven GitHub Actions browser journey.

## What it proves

The headed Playwright runner exercises the protected, non-production Agency Desk with two real Neon Auth identities:

1. The operator completes Vercel SSO, Neon sign-in or sign-up, and email OTP directly in the visible browser.
2. The runner captures the bearer token used by the Agency Desk and verifies its JWT signature against the staging Neon Auth JWKS endpoint. It also checks the key ID, issuer origin, subject and time claims. The token is never printed or written to the result file.
3. Identity A creates or opens only the explicitly named test organization/workspace, then creates a client and dataset, imports a clearly synthetic CSV, and creates a report brief.
4. The runner reads back the client, dataset observations, completed import manifest and report using A's real browser-issued token.
5. The report review must identify synthetic evidence, disable approval, record a changes-requested review, and block report delivery. No Evidence Passport or version receipt may be generated from the synthetic fixture.
6. Identity B signs in in a separate browser context. Its token must have a different subject; it must see no A-owned client or dataset, and its attempted cross-tenant client insert must be denied.

The runner is deliberately limited to `https://sil-agency-ui-preview.vercel.app`. It does not add a Vercel bypass header, read passwords or OTPs, require GitHub secrets, or change any Neon or Vercel security settings.

## Requirements

- Node.js 20 or later.
- Two dedicated, disposable, non-production Neon Auth accounts with access to their own verified email inboxes.
- Identity A must be a fresh account with no existing organization or workspace. Identity B must be a separate account.
- Access to the protected Agency Desk preview. Complete Vercel SSO manually when the browser opens.

Do not use customer identities or customer data. Do not type passwords or OTPs into a terminal, environment variable, source file or chat.

## Windows PowerShell

From the repository root:

```powershell
node --version
npm install --prefix ./.sil-playwright --no-save --no-package-lock playwright@1.63.0
.\.sil-playwright\node_modules\.bin\playwright.cmd install chromium
$env:NODE_PATH = (Resolve-Path ./.sil-playwright/node_modules).Path
node scripts/sil-local-authenticated-acceptance.cjs
```

When the first browser opens, complete Vercel SSO if prompted, then sign in or create the dedicated Identity A account through the Agency Desk. Complete email OTP in the browser. The runner creates its explicitly labelled test organization/workspace and synthetic records. When the second browser context opens, sign in or create Identity B and complete its OTP.

## macOS / Linux

```bash
node --version
npm install --prefix ./.sil-playwright --no-save --no-package-lock playwright@1.63.0
./.sil-playwright/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/.sil-playwright/node_modules" node scripts/sil-local-authenticated-acceptance.cjs
```

## Results and cleanup

A sanitized summary is written to `test-results/sil-local-authenticated-acceptance.json`. It contains test names and outcomes only; it does not contain JWTs, authorization headers, API keys, passwords, OTPs or email addresses.

The test creates persistent, explicitly synthetic records in the dedicated Identity A staging workspace. It does not automatically delete the test organization or Neon Auth user: automatic tenant/user deletion would be destructive and should be an explicit operator action. Keep these identities disposable, do not reuse them for a customer pilot, and complete cleanup through the approved staging operator procedure after preserving the result.

A successful run proves authenticated staging access, tenant isolation and the synthetic-evidence delivery safeguard. It does not prove a customer export is accurate, a real customer report is approved, or that the commercial pilot is ready.
