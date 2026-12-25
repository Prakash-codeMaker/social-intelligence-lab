# Protected Agency Desk browser smoke

The `SIL Agency Desk staging browser smoke` workflow uses Playwright to verify the protected Render pilot without modifying application data.

## One-time GitHub setup

In the repository, open **Settings → Secrets and variables → Actions** and create these repository secrets:

- `STAGING_USER`: the value already configured as the Render pilot's `STAGING_USER` environment variable.
- `STAGING_PASSWORD`: the value already configured as the Render pilot's `STAGING_PASSWORD` environment variable.

Copy the values directly from the trusted secret manager into GitHub. Do not put them in source files, commit messages, issues, pull-request comments or chat messages. The workflow never prints secret values.

## When it runs

After this workflow is merged into `feature/sil-data-engine-v1`, it runs automatically when matching Agency Desk files or the smoke test itself change on that branch. GitHub retains the run in **Actions**, where a completed or failed run can be inspected and rerun.

If either secret is missing, the workflow reports a warning and skips the browser checks rather than failing unrelated CI.

## What it verifies

- The public health endpoint returns HTTP 200 and `ok`.
- `/agency.html` and `/growth-workspace.html` reject requests without HTTP Basic credentials.
- Valid HTTP Basic credentials load both protected pages.
- The Agency Desk sign-in view and Growth Decision form render without uncaught JavaScript errors or missing same-origin assets.

## Deliberate limits

This is an HTTP Basic protection and frontend smoke test. It does **not** sign in to Neon Auth, inspect tenant-specific records, create clients, import datasets, create reports, save growth plans, submit outcomes, or prove database persistence. Full tenant-level acceptance requires a dedicated non-production test account and separately scoped test data.
