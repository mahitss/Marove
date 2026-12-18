# MAROVE Deployment Runbook

- **Status:** Prepared in M003.1 (CI and deployment preparation). **Not executed.** Live deployment is M003.2 and requires explicit approval.
- **Target stack (₹0-compatible free tiers only):** Vercel Hobby (`apps/web`) + Render Free Docker web service `marove-sync` (`apps/server`) + Supabase Free (PostgreSQL + Auth), deploying from GitHub `main`.
- **Preparation artifacts:** `.github/workflows/ci.yml`, `apps/server/Dockerfile`, `apps/server/.dockerignore`, `render.yaml`, `apps/web/vercel.json`.
- **Placeholders:** Every `<...>` value below is a placeholder. No real credentials, project references, or production URLs belong in this repository. Never paste a real secret into a tracked file, commit, pull request, issue, or chat log.

## 1. Guardrails (read before deploying)

- **Never use `ALLOWED_ORIGINS=*`.** The server requires a comma-separated list of exact `scheme://host[:port]` origins. Production accepts `https://` only; wildcards/globs, credentials, paths, queries, fragments, trailing slashes, empty entries, and duplicates are rejected at startup. `http://` is allowed only for loopback hosts when `APP_ENV=development`.
- **Never put server-side values in `NEXT_PUBLIC_*`.** Next.js inlines every `NEXT_PUBLIC_*` value into browser JavaScript and build output. Values that must never use that prefix include `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_JWKS_URL` (public key material, but server configuration only), and any database password, token, or signing secret. `SUPABASE_SERVICE_ROLE_KEY` is not required by this baseline and must never reach the browser or Vercel client configuration.
- **Migrations are explicit only and never automatic.** The Go server never runs migrations on boot. The container's default entrypoint is `/marove`; `/migrate` is a separate binary invoked explicitly with `MIGRATION_DATABASE_URL` against a direct or session connection. Never point migrations at the transaction pooler (port `6543`), and never define `MIGRATION_DATABASE_URL` on Render or Vercel.
- **Secrets stay in secret stores or untracked local files.** Use the Render Dashboard, Vercel project environment variables, Supabase secrets, or git-ignored `.env.*` files. The repository is public: any secret committed to Git must be treated as permanently compromised. Rotate it immediately; history rewriting is cleanup, not remediation.
- **Free tiers are ₹0-compatible but have no SLA.** Do not enable paid plans, paid add-ons, paid backups, or paid compute for this deployment. Free-tier behavior is documented in Section 5.
- **CI uses no secrets and read-only repository access.** `.github/workflows/ci.yml` runs on `push` and `pull_request` targeting `main` with top-level `permissions: contents: read`.

## 2. Exact Environment Variables

### 2.1 Web app (`apps/web`, Vercel project with Root Directory `apps/web`)

| Variable | Required | Value / format | Visibility | Notes |
|---|---|---|---|---|
| `NEXT_PUBLIC_SYNC_URL` | Yes, at **build time** | `wss://<render-host>/ws` | Public (inlined) | Must be the exact Render WebSocket URL from Step 2. No credentials, query string, or fragment; `wss://` is required in production (`ws://` only for local development). Also feeds the CSP `connect-src`. Changing it requires a new deployment, not just saving the variable. |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes for login and `/admin` | `https://<project-ref>.supabase.co` | Public | Supabase project base URL without trailing slash. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes for login and `/admin` | Supabase anon / publishable key from Dashboard → Project Settings → API | Public by design; RLS-constrained | Never use the `service_role` / secret key. |
| `NEXT_PUBLIC_APP_URL` | No (currently not read by app code) | `https://<vercel-domain>` | Public | Present in baseline `.env.example`; optional/informational until application code consumes it. |
| `NODE_VERSION` (optional Vercel env) | No | `24.11.0` or project setting Node.js `24.x` | Build-only | Matches root `.nvmrc` (`24.11.0`). pnpm `12.18.0` is selected from `apps/web/package.json` `packageManager`. |

Vercel sets `NODE_ENV=production`; do not override it. Preview deployment URLs are different origins and are rejected by Render unless each exact origin is explicitly added to `ALLOWED_ORIGINS`.

### 2.2 Sync server (`apps/server`, Render `marove-sync`)

| Variable | Required | Value / format | Secret? | Notes |
|---|---|---|---|---|
| `APP_ENV` | Yes | `production` | No | Pinned in `render.yaml`. Accepts only `development` or `production`. |
| `PORT` | No | `8080` | No | Pinned in `render.yaml`; server defaults to `8080` if unset/empty. Listens on all interfaces. |
| `DB_POOL_MAX` | No | `6` | No | Pinned in `render.yaml`. Runtime pool default is `6`; hard cap is `8`; values above the cap are clamped. Keep `6` on Render Free. |
| `ALLOWED_ORIGINS` | Yes | `https://<vercel-domain>` | No (exact origin, not wildcard) | `sync: false` in `render.yaml`. Exact web origin; comma-separated exact origins only if multiple are genuinely needed. Updated to the real Vercel production origin in Step 4. Startup fails if missing, malformed, wildcard, non-HTTPS in production, or duplicated. |
| `DATABASE_URL` | Yes in production | Supabase Dashboard → Connect → **Transaction pooler** connection string (`<pooler-host>`, port `6543`, database `postgres`, user `postgres.<project-ref>`, TLS `sslmode=require`) | **Yes — server-only** | `sync: false` in `render.yaml`. Missing in production fails startup (`DATABASE_URL is required in production`); unreachable database fails closed at startup. Never expose in `NEXT_PUBLIC_*`, browser code, logs, or docs. Runtime uses transaction-pooler-safe query mode. |
| `SUPABASE_JWKS_URL` | Yes when database-enabled (mandatory in production) | `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json` | Public key material, server config only | `sync: false` in `render.yaml` because it is environment-specific. Still keep it server-side and never in `NEXT_PUBLIC_*`. |
| `SUPABASE_JWT_AUDIENCE` | Yes when database-enabled (mandatory in production) | `authenticated` | No | `sync: false` in `render.yaml`. Required explicitly at startup; there is no runtime fallback. Must match tokens issued by the Supabase project. |
| `SUPABASE_JWT_ISSUER` | Yes when database-enabled (mandatory in production) | `https://<project-ref>.supabase.co/auth/v1` | No | `sync: false` in `render.yaml`. Required explicitly; must exactly match the JWT `iss` claim. |

Do **not** define `MIGRATION_DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, or `SUPABASE_DB_PASSWORD` on Render.

### 2.3 Migration runner (`apps/server/cmd/migrate`, workstation or trusted CI only)

| Variable | Required | Value / format | Secret? | Notes |
|---|---|---|---|---|
| `MIGRATION_DATABASE_URL` | Yes, for each explicit migration run | Supabase **direct** connection (port `5432`) or **session pooler** connection (port `5432`) URI including `sslmode=require` and the database password | **Yes — operator/CI-only** | Copy from Dashboard → Connect. Never use the transaction pooler (port `6543`) because migrations need DDL transactions and a session advisory lock. Never set on Render/Vercel. Clear from the shell and delete any local env file after use. |
| `SUPABASE_PROJECT_REF`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` | No | Baseline keys in `.env.example` | Access token and DB password are **secrets** if used | The repo-owned migrator does not read these; it only reads `MIGRATION_DATABASE_URL`. Keep any values untracked. |

`SUPABASE_SERVICE_ROLE_KEY` is not used by this stack. The Go server talks PostgreSQL directly, and the web BFF uses the anon key plus the signed-in user's token under RLS.

## 3. Ordered Deployment Procedure

Follow these steps in order. Do not skip ahead to Vercel before the database schema is migrated, and do not run the live smoke test until Step 4 has locked `ALLOWED_ORIGINS` to the real Vercel production origin.

### Step 1 — Supabase project, explicit migrations, and seeded users

1. **Create the Supabase project** on the Free plan in a region close to your Render region. Record the project reference `<project-ref>` and the database password in a password manager. Never commit them.
2. **Confirm asymmetric JWT signing keys.** In Supabase Dashboard → Authentication → Signing Keys (or JWT Keys), ensure asymmetric signing keys are enabled and current (ECC P-256 / ES256 or RSA / RS256). The Go verifier accepts only asymmetric JWTs verified through JWKS; it rejects `alg:none`, symmetric `HS256`/`HS384`/`HS512`, and `anon`/`service_role` tokens. Expected claims: `iss = https://<project-ref>.supabase.co/auth/v1`, `aud = authenticated`, `role = authenticated`. If the project still only has a legacy symmetric JWT secret, enable/rotate to asymmetric keys before deploying.
3. **Create smoke-test users** in Supabase Dashboard → Authentication → Users, for example `<admin-email>` and `<listener-email>`, with strong passwords stored outside the repository. Note each user's UUID.
4. **Apply migrations explicitly from the repository root** on your workstation (or trusted CI). Use a direct or session connection, never the transaction pooler. The migrator reads `db/migrations` relative to the current working directory, so run it from `C:\dev\marove` (or the equivalent repository root).

   PowerShell (from `C:\dev\marove`):

   ```powershell
   $env:MIGRATION_DATABASE_URL = '<direct-or-session-connection-string>'
   go -C apps/server build -o ../../migrate.exe ./cmd/migrate
   .\migrate.exe status
   .\migrate.exe up
   .\migrate.exe up
   .\migrate.exe verify
   Remove-Item .\migrate.exe
   Remove-Item Env:\MIGRATION_DATABASE_URL
   ```

   Expected result: `status` lists the two files as pending before the first `up`; the first `up` applies `20261217000100_initial_schema.sql` and `20261217000200_rls_and_audit_immutability.sql`; the second `up` logs `no pending migrations`; `verify` logs `migration checksums verified`; every command exits `0`. The built binary is git-ignored (`*.exe`) and should still be removed after use.

   Bash equivalent (from the repository root):

   ```bash
   go -C apps/server build -o ../../migrate ./cmd/migrate
   ./migrate status
   ./migrate up
   ./migrate verify
   rm -f ./migrate
   ```

   Optional Docker recipe (only if the image was built and Docker is available). The runtime image's working directory is `/`, so bind-mount `db/migrations` to `/db/migrations`; the image itself never runs `/migrate` on start:

   ```powershell
   # .env.migrate is git-ignored (.env.*) and contains only MIGRATION_DATABASE_URL.
   docker run --rm --env-file .env.migrate `
     -v "${PWD}/db/migrations:/db/migrations:ro" `
     --entrypoint /migrate marove:latest up
   ```

   Run the same command with `status` or `verify` for the other subcommands.

   **On migration failure:** the runner stops on the first error and that migration's transaction rolls back. Never edit an already-applied migration file or the `private.schema_migrations` ledger. Fix forward with a new timestamped migration and re-run `up` and `verify`. Never point the migrator at port `6543`.
5. **Seed `profiles` rows for the smoke-test users.** The current migrations do not install an automatic profile-provisioning trigger, and the Go verifier requires an active `public.profiles` row. Without one, tokens are treated as unauthenticated (401). Run in Supabase SQL Editor as the database owner (not as `anon` or `authenticated`):

   ```sql
   insert into public.profiles (id, display_name, platform_role, status)
   select id, 'MAROVE Admin', 'platform_admin', 'active'
   from auth.users
   where email = '<admin-email>'
   on conflict (id) do update
   set platform_role = 'platform_admin',
       status = 'active',
       updated_at = now();

   insert into public.profiles (id, display_name, platform_role, status)
   select id, 'MAROVE Listener', 'user', 'active'
   from auth.users
   where email = '<listener-email>'
   on conflict (id) do nothing;
   ```

   Verify both rows exist with the expected roles/status. RLS and revoked grants block direct browser writes.

### Step 2 — Deploy Render sync server and verify `/healthz`

1. Confirm the reviewed, approved commit is on `main` with `render.yaml` at the repository root. In Render Dashboard → **New +** → **Blueprint**, connect the repository and apply the Blueprint. It creates the Free Docker web service `marove-sync` with Root Directory `apps/server`, `dockerfilePath: ./Dockerfile`, `dockerContext: .`, health check path `/healthz`, `APP_ENV=production`, `PORT=8080`, `DB_POOL_MAX=6`, and `autoDeployTrigger: "off"`.
2. Enter the `sync: false` values in the Render Dashboard:
   - `ALLOWED_ORIGINS`: For the first boot, enter the exact production origin you intend to use (for example `https://<intended-vercel-project>.vercel.app`) or another valid placeholder HTTPS origin. It must be a syntactically valid HTTPS origin because production startup fails closed. Replace it with the actual Vercel production domain in Step 4 before smoke testing. Never use `*`.
   - `DATABASE_URL`: Copy the **Transaction pooler** connection string from Supabase Dashboard → Connect (port `6543`, TLS `sslmode=require`). Do not use the direct or session connection string here.
   - `SUPABASE_JWKS_URL`: `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json`.
   - `SUPABASE_JWT_AUDIENCE`: `authenticated`.
   - `SUPABASE_JWT_ISSUER`: `https://<project-ref>.supabase.co/auth/v1`.
   - Do not add `MIGRATION_DATABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY`.
3. Trigger the deploy manually (automatic git deploys are disabled so schema changes are always applied explicitly before a server release). Startup logs should report `MAROVE sync server listening` with `env=production` and `db=true`, and must never contain credentials. Missing production `DATABASE_URL`, invalid origins, missing JWT settings when the database is enabled, or an unreachable database make the process exit fail-closed.
4. Copy the assigned Render HTTPS URL `https://<render-host>` (its WebSocket URL is `wss://<render-host>/ws`).
5. Verify liveness:

   ```powershell
   curl.exe -i https://<render-host>/healthz
   ```

   Expected: HTTP `200`, body `{"status":"ok"}`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and no credentials. On a cold start, allow roughly 30-60 seconds and retry; a transient 502/504 while the Free instance wakes is expected.

6. Verify WebSocket Origin rejection before the browser test (an unlisted origin must be denied before upgrade):

   ```powershell
   curl.exe -i -H "Origin: https://evil.example" `
     -H "Connection: Upgrade" -H "Upgrade: websocket" `
     -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" `
     https://<render-host>/ws
   ```

   Expected: HTTP `403` with `{"error":"origin_not_allowed"}` and no `101 Switching Protocols`.

7. Render's configured health check path is `/healthz`. Keep the service on the Free plan; no persistent disk or paid instance is needed.

### Step 3 — Deploy Vercel web app with build-time environment variables

1. In Vercel Dashboard → **Add New** → **Project**, import the repository and choose the **Hobby** plan.
2. Configure the project:
   - **Root Directory:** `apps/web`.
   - **Framework Preset:** Next.js (pinned by `apps/web/vercel.json` with `"framework": "nextjs"`).
   - **Install Command:** `pnpm install --frozen-lockfile`; **Build Command:** `pnpm build` (both pinned in `apps/web/vercel.json`).
   - **Node.js Version:** `24.x` (matches `.nvmrc` `24.11.0`; optionally set `NODE_VERSION=24.11.0`). pnpm `12.18.0` is resolved from `packageManager` in `apps/web/package.json`.
3. Add these **Production** environment variables before the first build:
   - `NEXT_PUBLIC_SYNC_URL` = `wss://<render-host>/ws` (the exact Render host from Step 2). No credentials, query string, or fragment; use `wss://`, not `ws://`.
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://<project-ref>.supabase.co`.
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `<supabase-anon-publishable-key>` from Supabase Dashboard → Project Settings → API. This value is client-visible by design and constrained by RLS. Never use or expose the `service_role` key.
   - Optional: `NEXT_PUBLIC_APP_URL` = `https://<vercel-domain>` (baseline `.env.example` key; not currently read by application code).
   - Do **not** add `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, or `SUPABASE_JWKS_URL` to Vercel, and never create any `NEXT_PUBLIC_*` variant of a server secret.
4. Deploy and copy the assigned production domain `https://<vercel-domain>`. Do not use preview deployment URLs for smoke testing; they have different origins and are rejected by Render.
5. Verify `https://<vercel-domain>/` returns HTTP `200` and inspect response headers: a `Content-Security-Policy` header with no `'unsafe-eval'` in production and `connect-src` including the configured sync origin, plus `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and no `X-Powered-By`. If any `NEXT_PUBLIC_*` variable changes, trigger a new deployment so the new values are inlined and the CSP is regenerated.

### Step 4 — Lock Render `ALLOWED_ORIGINS` to the exact Vercel origin

1. In Render Dashboard → `marove-sync` → **Environment**, set `ALLOWED_ORIGINS` to the exact production origin `https://<vercel-domain>` copied from Step 3. It must be lowercase `https://` with no trailing slash, path, query, fragment, wildcard, glob, or credentials. If multiple exact origins are truly required, separate them with commas; duplicates fail startup. Never use `*`.
2. Save the change. Render redeploys/restarts the service (environment changes restart the service even with git auto-deploy off). If the deploy is not triggered automatically, start a Manual Deploy. Startup fails if any origin is invalid in production (including `http://`).
3. Verify CORS health echo and rejection:

   ```powershell
   curl.exe -i -H "Origin: https://<vercel-domain>" https://<render-host>/healthz
   # Expected: 200, Access-Control-Allow-Origin: https://<vercel-domain>, Vary: Origin

   curl.exe -i -H "Origin: https://evil.example" https://<render-host>/healthz
   # Expected: 200 without Access-Control-Allow-Origin
   ```

4. If the Vercel production domain later changes, update `ALLOWED_ORIGINS` and redeploy/restart Render before testing. If the Render host changes, update `NEXT_PUBLIC_SYNC_URL` in Vercel and redeploy the web app.

### Step 5 — Live smoke test (two browsers, auth, `/admin`)

Run this only after Step 4. Use two separate browser profiles (or a normal window plus a private window) so cookies and sessions do not overlap. Use only the seeded smoke accounts, never real end-user credentials. On the first request after idle, allow roughly 30-60 seconds for Render Free cold start and retry.

1. **Two-browser guest sync check**
   - Browser A (signed out): open `https://<vercel-domain>/`. The home page should show the sync server as reachable (it checks `GET /healthz` with CORS). If not, see Section 6.
   - Create a room and confirm navigation to `/room/<code>`, a telemetry badge such as `Synced · <n>ms RTT`, role `Host`, and 1 participant. Unauthenticated guests are intentionally read-only for playback/queue mutations; server-side rejection is expected.
   - Browser B (separate profile, signed out): open `https://<vercel-domain>/room/<code>`. Confirm `Synced · <n>ms RTT`, role `Listener`, 2 participants, and disabled listener controls.
   - In DevTools → Network → WS, confirm the socket connects to `wss://<render-host>/ws` with no token or query string in the URL, and exchanges `session:ready`, `room:join`/`room:state`, and `time:ping`/`time:pong` frames.
2. **Authentication and collaborative queue check**
   - Browser A: open `/login` and sign in as `<admin-email>`. Confirm `POST /api/auth/login` returns `200`, the `marove_session` cookie is `HttpOnly`, `Secure`, and `SameSite=Lax`, it is not readable from `document.cookie`, and `GET /api/auth/session` returns `authenticated: true` without raw tokens.
   - Create a new room as the signed-in admin in Browser A. In Browser B, sign in as `<listener-email>` and join that room code. Both browsers should remain synced.
   - In Browser A as Host, add a YouTube video by accepted URL or strict 11-character ID; confirm only the validated video ID appears in both browsers (never a raw URL in the iframe). In Browser B as Listener, add another item and vote; confirm `queue:state` updates ordering and vote counts in both browsers. Confirm a non-host skip/remove attempt is rejected with `error:forbidden`, while the host can skip/remove. Optionally trigger the per-client rate limit and confirm the top-level rate-limit alert appears.
3. **`/admin` authorization check**
   - Browser B (non-admin listener): open `/admin`. Expect an honest access-denied state and HTTP `403` from `/api/admin/overview`. Signed-out Browser (or after logout): `/admin` requires sign-in and `/api/admin/overview` returns `401`.
   - Browser A (seeded Platform Admin): open `/admin`. Expect the Platform Admin console to load overview metrics and audit logs. Perform one low-risk audited action against disposable smoke data (for example, close a test room with a mandatory reason) and confirm it succeeds, the audit log lists the entry, and there is no edit/delete path for audit entries.
   - **Pre-live verification note (M003.1):** `apps/web/lib/supabase/rest.ts` currently reads camelCase fields (`platformRole`, `displayName`) from PostgREST rows whose columns are `platform_role` and `display_name`. Until this is fixed under a separately approved application change (M003.1 is configuration/documentation only and must not modify `apps/web/lib/`), `/api/auth/session` may report `platformRole: "user"` and the `/admin` UI can show access denied for a real database `platform_admin`. Go-side `/api/admin/*` RBAC still enforces the database role. Verify this during M003.2 and treat `/admin` UI access as unverified until resolved.
4. **Reconnect and ephemeral-state check (optional but recommended)**
   - Close the listener tab and confirm the participant count drops. Close the host tab and confirm the remaining participant is promoted to `Host`. Close all tabs and reopen the code to confirm a fresh room.
   - After a Render restart/redeploy (or Free spin-down), in-memory rooms and tickets are lost. Confirm clients reconnect and resync, and authenticated users can obtain a new one-time ticket and rejoin.
5. Record the results (pass/fail, timestamp, no secrets) in the M003.2 evidence report.

## 4. Rollback and Recovery

### 4.1 Web application (Vercel)

- Use Vercel Dashboard → Deployments → the last known-good production deployment → **Promote** / **Rollback** (or instant rollback), then verify `/`. Rolling back does not re-run migrations.
- Environment variable changes require a new deployment. After a rollback, confirm `NEXT_PUBLIC_SYNC_URL` matches the active Render host.

### 4.2 Sync server (Render)

- Use Render Dashboard → `marove-sync` → Deploys → **Rollback** to a previous successful deploy, or revert the offending commit on `main` and trigger a Manual Deploy (automatic git deploys are off in `render.yaml`).
- Any restart or rollback destroys in-memory rooms, WebSocket tickets, presence, and rate-limit buckets. Clients reconnect and rebuild room state; this is expected.

### 4.3 Database (forward-only, fix-forward)

- **No down migrations.** Never edit an applied migration file, never edit `private.schema_migrations`, and never reset or recreate production. Supabase Free backup/PITR availability is not assumed.
- **Expand → migrate → contract:** add new nullable columns/tables and deploy compatible server code first; backfill and switch reads in a later release; drop old structures only in a final migration after verification. Avoid destructive DDL in the same release as an application cutover.
- **Before destructive or data-moving migrations,** take a verified logical export of affected tables. Verify the restore path into a clean project while on the Free plan.
- **Failed migration:** the transaction rolls back and the migrator exits non-zero. Correct the problem with a new forward-only migration, then re-run `up` and `verify`.
- **Emergency recovery:** stop deploys and writes, preserve logs, export if possible, restore the latest verified logical export into a clean database/project, run `migrate up` and `migrate verify`, then repoint Render's `DATABASE_URL`. Rotate credentials if exposure is suspected and record the incident in `docs/ENGINEERING-LEDGER.md`.
- Roll back application code first when the schema is backward-compatible; never "roll back" the database by editing the migration ledger. If a bad migration is already applied and incompatible with the previous app version, either deploy a compatible server fix or write a forward corrective migration.

## 5. Free-Tier Behavior and Limits (₹0 Guardrails)

- **Render Free:** web service spins down after **15 minutes of inactivity**. The first request after spin-down is a cold start that may take roughly **30-60 seconds** (sometimes longer; treat transient 502/504 as starting, not necessarily a crash). 512 MB RAM, one instance baseline, ephemeral filesystem, no SLA. In-memory rooms, tickets, presence, and rate-limit buckets are lost on spin-down, restart, or redeploy.
- **Supabase Free:** finite connection, compute, and storage limits. Runtime `DB_POOL_MAX` defaults to **6** and is hard-capped at **8**; keep `6` with one Render instance and leave headroom for the migration runner/operator tooling (keep pool size plus roughly 2 below the project's effective connection limit, re-verified in the Supabase Dashboard at deploy time). Backups/PITR on Free are not assumed; verify exports before destructive changes. Runtime uses the transaction pooler (`6543`); migrations use direct/session connections (`5432`) only.
- **Vercel Hobby:** intended for personal, non-commercial use under Vercel's terms; no SLA. `NEXT_PUBLIC_*` values are inlined at build time (`NEXT_PUBLIC_SYNC_URL` also shapes CSP), so environment changes require a redeploy. Stay on Node.js 24.x and pnpm `12.18.0`.
- **Do not "fix" free-tier cold starts or connection limits by enabling paid plans/add-ons** without separate Product Owner approval outside the ₹0 budget.

## 6. Troubleshooting Quick Checks

- **Home page reports sync offline:** confirm `NEXT_PUBLIC_SYNC_URL` was set before the build and redeploy if changed; wake Render and check `GET /healthz`; confirm the Vercel production origin is in `ALLOWED_ORIGINS`.
- **WebSocket returns `403` / `origin_not_allowed`:** the browser `Origin` must exactly match an entry in `ALLOWED_ORIGINS` (scheme, host, and non-default port; no trailing slash). Update `ALLOWED_ORIGINS` on Render and redeploy/restart. Preview URLs are not allowed unless added explicitly.
- **Sync server exits at startup:** missing `APP_ENV`, `PORT` out of range, missing/invalid `ALLOWED_ORIGINS`, missing production `DATABASE_URL`, unreachable database, or missing `SUPABASE_JWKS_URL` / `SUPABASE_JWT_AUDIENCE` / `SUPABASE_JWT_ISSUER` when the database is enabled. Logs identify the error without printing secrets.
- **Login returns `503 auth_service_not_configured`:** `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` was missing at build time; set both and redeploy.
- **Login succeeds but auth/admin calls return `401`/`403`:** confirm the user has an active `public.profiles` row; confirm Supabase asymmetric signing keys are enabled; confirm `SUPABASE_JWKS_URL`, `SUPABASE_JWT_AUDIENCE` (`authenticated`), and `SUPABASE_JWT_ISSUER` match the project and tokens.
- **Render cold start:** wait ~30-60 seconds and retry `/healthz`; check Render deploy logs for startup failure versus spin-down wake.
- **Vercel 404 or wrong build:** confirm Root Directory is `apps/web`, Node.js is 24.x, and pnpm `12.18.0` is used (not repo root).

## 7. Appendix — Local Validation Commands (M003.1)

These commands validate the preparation artifacts locally. They are not a substitute for the ordered live steps above.

```powershell
# From C:\dev\marove
python -c "import yaml, json; yaml.safe_load(open(r'.github/workflows/ci.yml', encoding='utf-8')); yaml.safe_load(open('render.yaml', encoding='utf-8')); json.load(open(r'apps/web/vercel.json', encoding='utf-8')); print('YAML/JSON parse: OK')"

# CI-equivalent commands (already verified on main at 025c7ab; no app code changed in M003.1)
cd apps\server
$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH
$env:CGO_ENABLED = '1'
go version
gofmt -l .
go vet ./...
go test -race -count=1 ./...
go build ./cmd/marove
go build ./cmd/migrate
Remove-Item .\marove.exe, .\migrate.exe -ErrorAction SilentlyContinue
```

```powershell
# Web checks (from C:\dev\marove\apps\web)
pnpm install --frozen-lockfile
pnpm test
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm audit --audit-level moderate
```

```powershell
# Optional container checks (only when Docker daemon is running)
docker build -f apps/server/Dockerfile -t marove:latest apps/server
docker inspect --format '{{.Config.User}}' marove:latest
docker run --rm --entrypoint /migrate marove:latest
docker run --rm -p 8080:8080 -e APP_ENV=development -e ALLOWED_ORIGINS=http://localhost:3000 marove:latest
```

The image must run as non-root (`nonroot:nonroot`), expose `8080`, start `/marove` by default, and include `/migrate` only for explicit invocation. If Docker is unavailable on the preparation host, record the container build as unverified for M003.1 and validate it in M003.2.
