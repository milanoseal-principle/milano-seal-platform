# Local authenticated workspace access

Run from the repository root using a clean checkout, Docker, Supabase CLI 3.4.0, and a Playwright-compatible Chromium. Use a fresh disposable CLI directory named `acceptance` or `milano-acceptance-<suffix>`. Keep the generated environment file outside the repository.

In the disposable directory, run `supabase init` and `supabase start -x studio,imgproxy,edge-runtime,logflare,vector,mailpit,realtime,supavisor,postgres-meta`. Keep Auth, the API gateway, Storage, and PostgREST running. Use `umask 077` and save `supabase status -o env` to a temporary file.

From the repository root run:

```bash
MILANO_ACCEPTANCE_MODE=local MILANO_ACCEPTANCE_PROJECT_ID=acceptance \
  node --env-file=/absolute/path/to/local.env scripts/acceptance/workspace-auth.mjs
```

Set `CHROMIUM_PATH` if using system Chromium. The runner verifies Docker ownership and loopback URLs, checks for an empty database, applies the canonical migrations, starts the application, and exercises the real password login and protected workspace routes. Each role uses a separate browser context and an independently generated account. The runner deletes the accounts and private Storage fixture on exit. Destroy the disposable stack with `supabase stop --no-backup` from its project directory and delete the temporary environment file.

The JSON result at `/tmp/milano-workspace-acceptance.json` records authentication, routing, reload, cross-role route denial, one durable review-first intake after a replay, unrelated-client invoice denial, and a private Storage probe. Continuous checkout and persisted workspace business operations require their own acceptance runs.
