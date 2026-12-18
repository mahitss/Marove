# MAROVE — Engineering Ledger

- **Purpose:** Single source of truth for milestone status, approved decisions, toolchain baseline, open risks, and verification evidence.
- **Last updated:** 2026-12-18 (M003.1 + M003.1a + M003.1b + M003.1c + M003.2b + M003.2c)
- **Related documents:** [PRD](PRD.md), [ADR-001](ADR-001-stack.md), [ADR-002](ADR-002-database-and-migrations.md), [ADR-003](ADR-003-auth-rbac-and-admin-audit.md), [Threat Model](THREAT-MODEL.md)

> Note: A commit cannot contain its own SHA. The M001.1 commit/push evidence was recorded in the M001.1 completion report; its approval SHA is recorded below. The M001.2 (`1228ae7…`), M001.3 (`9377f12…`), M001.4a (`cb0c2b1`), M001.4b (`bdca8f9` + ledger `a920fd6`), M002.1 (`94c7fa5…`), M002.2 (`971c540` + ledger `4fcee66`), M002.3 (`510ce2f…`), and M002.4 (`025c7ab…`) commit SHAs are recorded below after approval/merge. The M003.1 (`432ba14…`) commit SHA is recorded in the M003.1 completion report; the M003.1a (`6039f29…`, initial R-022 mapping), M003.1b (`e074c35…`, strict R-022 fail-closed remediation, merged/pushed), and M003.1c (`e452e4d…`, CI route-type generation fix) commit SHAs are recorded in their completion reports. M003.2b (`898c8d9…`, `schema_migrations` version constraint fix) and M003.2c (pending migration 002 RLS/audit trigger remediation + completed live migrations) are recorded in their completion reports.

## 1. Current Repository State

| Item | Value |
|---|---|
| Local workspace | `C:\dev\marove` (relocated outside OneDrive by approved decision) |
| Original OneDrive directory | `C:\Users\pc\OneDrive\Desktop\Marove` — left untouched and empty |
| Approved baseline on `main` | M003.1 + M003.1a + M003.1c + M003.1b — M003.1 commit `432ba14` (includes M002.3 `510ce2f` and M002.4 `025c7ab`), initial R-022 mapping fix M003.1a `6039f29`, CI typegen fix M003.1c `e452e4d`, and strict fail-closed R-022 fix M003.1b `e074c35`; merged and pushed to `origin/main` |
| Local `main` | `e074c35667da6caba9cb852f118d25271df6f01c` — matches `origin/main`; M003.1, M003.1a, M003.1c, and M003.1b merged and pushed |
| Active working branch | `fix/m003-2b-migrator-version-check` (created from `main` at `e074c35`; contains M003.2b constraint fix `898c8d9` + M003.2c migration 002 remediation; not merged, not pushed) |
| Remote `origin` | `https://github.com/mahitss/Marove.git` (public) |
| Remote `main` | `e074c35` — M003.1, M003.1a, M003.1c, and M003.1b merged (pushed) |
| Current milestone | M003.2c — migration 002 RLS/audit immutability remediation & live migrations; **COMPLETE locally/live** (2/2 applied, checksums verified; awaiting review/merge) |
| Next gated implementation milestone | Review/merge M003.2b+M003.2c, then remaining M003.2 live Supabase profile seeding, Render/Vercel deployment, origin loop, and two-browser smoke test |
| License | Omitted pending separate Product Owner decision |

## 2. Toolchain Baseline

Verified during M001.0 discovery on the bootstrap host (2026-12-17); updated where noted:

| Tool | Verified output / version | Notes |
|---|---|---|
| Go | Global: `go version go1.27.0 windows/amd64`; inside `apps/server`: `go version go1.27.5 windows/amd64` | **Module uses approved Go 1.27.5.** `apps/server/go.mod` declares `go 1.27.5`; with `GOTOOLCHAIN=auto` (default) Go automatically selects the official `go1.27.5` toolchain from the module cache. The system-wide Go install remains `1.27.0`; a system-level upgrade requires admin/approval and was not performed. See R-001. |
| GCC (race detector only) | `gcc.exe (GCC) 16.2.0` from `C:\Users\pc\w64devkit\w64devkit\bin` | Needed for `CGO_ENABLED=1 go test -race` on Windows. The default `C:\Users\pc\.cargo\bin\gcc.exe` shim on this host fails with `cannot execute 'cc1'`; prepend the w64devkit `bin` directory to `PATH` for race tests. |
| Node.js | `v24.11.0` | Matches `.nvmrc`; used for M001.2 web scaffold. |
| npm | `11.6.1` | Present; not the approved package manager. |
| pnpm | `12.18.0` | Approved package manager; pinned in `apps/web/package.json` (`packageManager`) and lockfile. |
| Corepack | `0.34.0` | Present. |
| Git | `git version 2.52.0.windows.1` | Author identity configured globally. Repository uses `main`. |
| GitHub CLI | Authenticated as `mahitss` (HTTPS) | Token scopes include `repo`; used for M001.1 remote verification/push and M001.2 merge/push verification. |
| Supabase CLI | Not installed | Decide migration tooling before M001.4. |
| `psql` | Not installed | Decide migration tooling before M001.4. |

## 3. Approved Decisions

| ID | Decision | Status |
|---|---|---|
| D-001 | Relocate the workspace from OneDrive to `C:\dev\marove`; do not touch `C:\Users\pc\OneDrive\Desktop\Marove`. | Approved — executed in M001.1 |
| D-002 | Use `pnpm@12.18.0` as the package manager. | Approved — implemented in M001.2 (`packageManager` field + `apps/web/pnpm-lock.yaml`) |
| D-003 | Target Go `1.27.5`; upgrade local Go from `1.27.0` before M001.3. | Approved — M001.3 module pins `go 1.27.5` and resolves it via `GOTOOLCHAIN=auto`; system-wide global upgrade from `1.27.0` still pending (R-001) |
| D-004 | Initial push to `origin main` is approved for M001.1. | Approved — executed |
| D-005 | M001.1 is baseline-only: exactly 13 files, zero application code, zero scaffolds, zero Go module, zero SQL migrations, zero third-party packages, zero lockfiles. | Approved — executed in M001.1; APPROVED at SHA `98108b8587c0e632a1f85eba0b4605428e3175e3` |
| D-006 | Omit `LICENSE`; licensing is a separate Product Owner decision. | Approved — open decision |
| D-007 | Stack: Next.js 16.5.2 + pnpm 12.18.0 on Vercel Hobby; Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16 on Render Free; Supabase Free PostgreSQL in `db/migrations`; YouTube IFrame Player API client-side. | Approved — recorded in ADR-001 |
| D-008 | Security baseline: pre-upgrade exact Origin middleware + exact `OriginPatterns`; server-side RBAC; `.gitignore` first; public-repo secret rule; RLS defense-in-depth; immutable admin audit logging. | Approved — documented in THREAT-MODEL; Origin controls implemented and tested in M001.3; RBAC/RLS/audit controls remain for later gates |
| D-009 | M001.2 web foundation: Next.js 16.5.2 App Router under `apps/web` with self-contained pnpm 12.18.0 lockfile; Tailwind CSS v4 + shadcn/ui (`base-nova`, neutral tokens) restyled to a light-only `#ffffff` theme; static landing shell with honest offline status and static `/health` route; `poweredByHeader: false` plus baseline response headers. No backend, auth, YouTube, WebSocket client, or `/admin` code. | **APPROVED** — merged into `main` at `1228ae79370b3f91add623bd90d4e8b0e94b08bd`, pushed to `origin/main` |
| D-010 | M001.3 Go sync server foundation: standalone `apps/server` module on `feat/m001-3-go-sync-hub` using Go 1.27.5 and only `github.com/coder/websocket` v1.8.16 beyond the standard library; fail-closed `APP_ENV`/`PORT`/`ALLOWED_ORIGINS` config; exact pre-upgrade Origin middleware + exact `OriginPatterns` defense-in-depth with `InsecureSkipVerify: false`; minimal `GET /healthz`; Origin-protected `GET /ws`; `time:ping`/`time:pong`; on-demand rooms with first-joiner temporary host; host-only `playback:control` → scheduled `playback:sync`; bounded queues, strict read limit, empty-room cleanup, and SIGINT/SIGTERM graceful shutdown. No changes to `apps/web/` or `db/migrations/`; no compiled binaries committed. | **APPROVED** — merged into `main` at `9377f12c263376758c4c650c0ddc840fa44bed0a`, pushed to `origin/main` |
| D-011 | M002.1 web sync room: typed native-WebSocket sync client mirrored to the Go protocol with three `time:ping` NTP probes per connect, lowest-RTT clock offset selection, bounded exponential-backoff reconnect, and clean `socket.close()` teardown; strict 11-character `[A-Za-z0-9_-]{11}` YouTube ID validation; official YouTube IFrame Player wrapper with scheduled playback and ~3s / >250ms drift correction; pure-white `/` (honest Create Room, Join with Code, live `GET /healthz` status) and `/room/[code]` two-column room UI with host/listener role derived only from server `sessionId === roomState.hostId`; minimal additive server changes only: optional validated `videoId` on playback protocol messages (host selects YouTube video) and exact-allowlisted-Origin CORS headers on public `/healthz`. No `db/migrations/` changes, no auth/persistence/RBAC, no new web dependencies, no CSP yet. | **APPROVED** — approval conveyed by the M001.4a directive; fast-forward merged into `main` at `94c7fa5f26f207b1a9bdf23f9bee81fc76d18b43`, pushed to `origin/main` |
| D-012 | M001.4a database architecture (ADR-002): use `github.com/jackc/pgx/v5` + `pgxpool` with conservative pool sizing (`MaxConns` default 6, hard cap 8) for Render Free/Supabase Free; keep `db/migrations` canonical forward-only SQL applied by a repo-owned Go migrator (`apps/server/cmd/migrate` in M001.4b) using checksum/advisory lock/one transaction per migration and no `psql` or Supabase CLI migration-history dependency; schema for `profiles`, `rooms`, `room_dj_grants`, `room_queue_items`, `room_queue_votes`, `moderation_bans`, and append-only `admin_audit_logs`; live ticks, sockets, presence, NTP probes, and rate-limit counters stay ephemeral in Go memory. | **APPROVED** — approved in M001.4a; implemented in M001.4b at commit `bdca8f9` (`feat/m001-4b-db-auth-rbac`) |
| D-013 | M001.4a auth/RBAC/audit architecture (ADR-003): Supabase Auth for identity, Next.js BFF holding sessions in `HttpOnly`/`Secure`/`SameSite=Lax` cookies, Go independently verifying asymmetric Supabase JWTs via JWKS; 30s single-use opaque WebSocket ticket minted over authenticated HTTPS and delivered in the first `auth:exchange` frame (never URLs/query strings/localStorage); complete default-deny RBAC matrix resolved from PostgreSQL; Platform Admin only from `profiles.platform_role` with no implicit room powers; RLS defense-in-depth on exposed tables; append-only audit logs enforced by revokes + RLS + trigger + fail-closed atomic writes. | **APPROVED** — approved in M001.4a; implemented in M001.4b at commit `bdca8f9` (`feat/m001-4b-db-auth-rbac`) |

## 4. Milestone Log

### M001.0 — Repository Discovery & Baseline Architecture Setup

- **Status:** APPROVED (approval conveyed by the M001.1 directive).
- **Type:** Discovery only; no files modified.
- **Findings:**
  - `C:\Users\pc\OneDrive\Desktop\Marove` existed and contained 0 items (including hidden files); `.git` absent.
  - `git status` returned: `fatal: not a git repository (or any of the parent directories): .git` (exit 1).
  - No local branch, remote, or starting commit SHA existed.
  - Remote `https://github.com/mahitss/Marove.git` existed, was public and empty, with default branch `main`.
  - Toolchain verified: Go 1.27.0, Node v24.11.0, npm 11.6.1, pnpm 12.18.0, Git 2.52.0.windows.1.
  - Identified Go 1.27.0 versus approved Go 1.27.5 mismatch and OneDrive workspace risk.
  - Verified registry targets in discovery: `next@16.5.2`, `react@19.3.1`, `react-dom@19.3.1`, `github.com/coder/websocket` latest `v1.8.16`; shadcn CLI `4.24.1` requires Node `>=20.18.1`; `create-next-app@16.5.2` template pins TypeScript `^5` and Tailwind `4.3.3`.
- **Outcome:** Proposed M001.1 baseline plan approved with amendments (relocate to `C:\dev\marove`, pnpm 12.18.0, Go 1.27.5 deferred until before M001.3, initial push approved).

### M001.1 — Repository Bootstrap, Secret Hygiene & Baseline Documentation

- **Status:** **APPROVED** — approval recorded in the M001.2 directive.
- **Approved SHA:** `98108b8587c0e632a1f85eba0b4605428e3175e3` (`main`, pushed to `origin/main`).
- **Scope executed:** Created empty workspace `C:\dev\marove`; initialized Git (`git init -b main`); added `origin`; created exactly the approved 13 baseline files; staged explicit paths; verified ignore rules, staged secret scan, and commit content; committed `chore(bootstrap): initialize Marove repository baseline`; pushed `main` to `origin` (approved).
- **Created files (13):** `.editorconfig`, `.env.example`, `.gitattributes`, `.gitignore`, `.nvmrc`, `README.md`, `apps/server/.gitkeep`, `apps/web/.gitkeep`, `db/migrations/.gitkeep`, `docs/ADR-001-stack.md`, `docs/ENGINEERING-LEDGER.md`, `docs/PRD.md`, `docs/THREAT-MODEL.md`.
- **Secret hygiene evidence:** `.gitignore` verified before staging; `.env`, `.env.local`, `apps/web/.env.local`, `apps/server/.env.production` ignored; `.env.example` not ignored (`git check-ignore` exit 1); staged-content secret scan zero matches; `.env.example` contains only 9 approved keys with empty values.
- **Next gate:** M001.2 implementation authorized by Product Owner directive; no merge or push of the feature branch authorized in M001.2.

### M001.2 — Next.js 16.5.2 Web Scaffold & UI Foundation

- **Status:** **APPROVED** — approval recorded in the M001.3 directive; merged into `main` and pushed.
- **Branch:** `feat/m001-2-web-scaffold`, started from `main` at `98108b8587c0e632a1f85eba0b4605428e3175e3`.
- **Commit SHA / push / merge:** `1228ae79370b3f91add623bd90d4e8b0e94b08bd` (`feat(web): scaffold Next.js 16.5.2 web foundation`). Pushed to `origin/feat/m001-2-web-scaffold`, fast-forward merged into `main`, and `main` pushed to `origin/main`; no PR was created. Remote state verified: local `main`, `origin/main`, `origin/feat/m001-2-web-scaffold`, and local `feat/m001-2-web-scaffold` all point to `1228ae7` at approval time.
- **Scope executed:**
  - Created feature branch and removed `apps/web/.gitkeep`.
  - Scaffolded `apps/web` with `create-next-app@16.5.2` (`--ts --tailwind --eslint --app --empty --use-pnpm --disable-git`), using root `app/` (no `src/`), App Router, TypeScript strict mode, Tailwind CSS v4, ESLint.
  - Kept `apps/web` self-contained: `package.json` (`@marove/web`, `packageManager: pnpm@12.18.0`, `dev`/`build`/`start`/`lint`/`typecheck` scripts) and `pnpm-lock.yaml`; no root workspace package or lockfile.
  - Initialized shadcn/ui with `shadcn@4.24.1 init -d --no-monorepo`: `components.json` (`base-nova`, RSC, TSX, CSS variables), `lib/utils.ts` (`cn()`), generated `components/ui/button.tsx` primitive (not rendered anywhere), and base dependencies.
  - Replaced generated starter with a minimalist, light-only pure-white (`#ffffff`) landing shell: MAROVE brand mark, accurate product description, and offline status text `Sync engine offline — awaiting M001.3 server connection`. No fake rooms, listener counts, playback controls, or non-functional buttons.
  - Added static `app/health/page.tsx` with honest static-route explanation and no environment/secret reads.
  - Added `components/brand-mark.tsx` and `app/icon.svg`; updated `app/layout.tsx` metadata, light color scheme, and Geist font variable.
  - Configured `next.config.ts`: `poweredByHeader: false` and baseline response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
  - Removed generic generated `apps/web/README.md`; updated root `README.md` with web commands/status; updated this ledger.
- **Installed versions (lockfile `apps/web/pnpm-lock.yaml`):**
  - Runtime: `next@16.5.2`, `react@19.3.1`, `react-dom@19.3.1`, `shadcn@4.24.1`, `@base-ui/react@1.9.0`, `class-variance-authority@0.7.1`, `cn@0.5.2`, `lucide-react@1.93.0`, `tw-animate-css@1.5.0`.
  - Dev: `tailwindcss@4.3.3`, `@tailwindcss/turbopack@4.3.3`, `typescript@5.9.3`, `eslint@10.17.0`, `eslint-config-next@16.5.2`, `@types/node@20.19.43`, `@types/react@19.3.4`, `@types/react-dom@19.3.0`.
- **Verification evidence (pre-commit):**
  - `pnpm --version` → `12.18.0`; `node -v` → `v24.11.0`.
  - `pnpm lint` → exit `0`.
  - `pnpm exec tsc --noEmit` → exit `0`; `tsconfig.json` has `"strict": true`.
  - `pnpm build` → exit `0`; static routes `/`, `/_not-found`, `/health`, and `/icon.svg` generated.
  - Runtime smoke via `next start` on local port: `/` returned `200` with the offline status text and no `X-Powered-By` header; `/health` returned `200` with static notice; `/icon.svg` returned `200` (`image/svg+xml`); baseline security headers present.
  - `pnpm audit` → `No known vulnerabilities found` (exit `0`).
  - Ignore verification: `apps/web/.env.local`, `apps/web/node_modules`, and `apps/web/.next` all ignored (via `apps/web/.gitignore` plus root `.gitignore`).
  - `pnpm peers check` reports ESLint 10.17.0 outside the declared peer ranges of `eslint-plugin-import@2.32.0`, `eslint-plugin-jsx-a11y@6.10.2`, and `eslint-plugin-react@7.37.5`; ESLint 9 is deprecated upstream, so supported ESLint 10.17.0 (official scaffold pin) is retained and lint passes. Tracked as R-012.
- **Not changed (intentional):** `apps/server/`, `db/migrations/`, global `.env.example`; no backend, auth, YouTube IFrame player, WebSocket client, `/admin` route, SQL migration, or deployment.
- **Next gate:** M001.3 implementation (completed locally on `feat/m001-3-go-sync-hub`; awaiting independent review).

### M001.3 — Go Sync Server Foundation

- **Status:** **APPROVED** — approval recorded in the M002.1 directive; fast-forward merged into `main` and pushed to `origin/main`.
- **Approval / merge evidence:** At approval time, local `main`, `origin/main`, and local `feat/m001-3-go-sync-hub` all pointed to `9377f12c263376758c4c650c0ddc840fa44bed0a` (`feat(server): implement Go sync server foundation`). `main` was pushed to `origin/main`; the feature branch was left in place. No changes were made to the M001.3 tree during the merge.
- **Branch:** `feat/m001-3-go-sync-hub`, started from `main` at `1228ae79370b3f91add623bd90d4e8b0e94b08bd`.
- **Go toolchain note:** `apps/server/go.mod` declares `go 1.27.5`. Inside `apps/server`, `go version` reports `go version go1.27.5 windows/amd64` and `go env GOVERSION` reports `go1.27.5` because `GOTOOLCHAIN=auto` automatically fetches the official Go 1.27.5 toolchain into the user module cache (`GOROOT` under `C:\Users\pc\go\pkg\mod\golang.org\toolchain@v0.0.1-go1.27.5.windows-amd64`). The system-wide `go version` outside the module remains `go1.27.0 windows/amd64`; no admin/system-level Go upgrade was performed. See R-001.
- **Scope executed:**
  - Removed `apps/server/.gitkeep`; added self-contained Go module `github.com/mahitss/Marove/apps/server` with only `github.com/coder/websocket v1.8.16` beyond the standard library.
  - `internal/config`: fail-closed `Load`/`LoadFrom` for `APP_ENV` (`development`/`production` only), `PORT` (default `8080`, integer `1..65535`), and `ALLOWED_ORIGINS` (required, comma-separated, non-empty, normalized, duplicate-free).
  - `internal/security`: exact-origin normalization and policy. Rejects empty/missing origins, wildcards/glob metacharacters, credentials, paths, queries, fragments, bracketed IPv6 literals, invalid labels/ports, `http://` in production, and non-loopback `http://` in development. Requires exactly one `Origin` header and exact allowlist match in a pre-upgrade middleware returning `403` JSON `{"error":"origin_not_allowed"}`. Passes the same exact allowlist as `OriginPatterns` defense-in-depth; never trusts `Host` or `X-Forwarded-Host`.
  - `internal/hub`: concurrency-safe in-memory hub and protocol with `session:ready`, `time:ping` → `time:pong` (`clientSentAt`, `serverRecvAt`, `serverSentAt` Unix ms), `room:join` / `room:leave` / `room:left` / `room:state`, host-authorized `playback:control` (`play|pause|seek`, finite non-negative float64 `position`) → broadcast `playback:sync` scheduled `250ms` ahead in `startAtServerTs`, and `error:forbidden` for non-host control attempts. Connection-bound identity ignores client-supplied sender/host/role fields. Enforces `SetReadLimit(4096)`, bounded per-client send queue (`32`), `5s` write timeout, room-ID validation, automatic host promotion on host disconnect, automatic deletion of empty rooms, and `CloseAll` for shutdown.
  - `internal/server`: wires `GET /healthz` (minimal `{"status":"ok"}` + `no-store` + `nosniff`) and Origin-protected `GET /ws`, calling `websocket.Accept` with exact `OriginPatterns` and `InsecureSkipVerify: false`.
  - `cmd/marove`: validates config and policy at startup, logs with `slog`, handles `SIGINT`/`SIGTERM` via `signal.NotifyContext`, closes active WebSockets, and performs bounded `5s` graceful HTTP shutdown.
  - Tests added in `internal/config`, `internal/security`, `internal/hub`, `internal/server`, and `cmd/marove`, including an end-to-end `run(ctx, logger)` serve + graceful-shutdown test with a live WebSocket.
- **Dependency evidence:** `go list -m all` → only `github.com/mahitss/Marove/apps/server` and `github.com/coder/websocket v1.8.16`. `go.sum` contains only the two `coder/websocket v1.8.16` checksum lines. No `gorilla/websocket`, `x/net/websocket`, third-party router, or secrets.
- **Verification evidence (run from `apps/server` with Go 1.27.5):**
  - `gofmt -l .` → no output (exit `0`).
  - `go vet ./...` → no output (exit `0`).
  - `go test -v -count=1 ./...` → exit `0`; 33 top-level tests and 167 subtests passed, 0 failed; all 5 packages `ok`.
  - `$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH; $env:CGO_ENABLED='1'; go test -v -race -count=1 ./...` → exit `0`; same 33 top-level tests and 167 subtests passed, 0 failed, no data races reported; all 5 packages `ok`.
  - `go build -o marove.exe ./cmd/marove` → exit `0`; binary built (`10,972,160` bytes); removed after smoke testing (`Test-Path .\marove.exe` → `False`).
  - `git check-ignore -v marove.exe` → `.gitignore:74:*.exe` (exit `0`).
  - Process smoke (production config, `ALLOWED_ORIGINS=https://app.example.com`): `/healthz` → `200`, body `{"status":"ok"}`, `Cache-Control: no-store`; `/ws` with `Origin: https://evil.example` → `403`; missing `ALLOWED_ORIGINS` at startup → exit `1` with `invalid configuration` error.
- **Required security test coverage:**
  - Missing/empty/wildcard/malformed `ALLOWED_ORIGINS` and production `http://` fail startup: `internal/config` validation tests + `cmd/marove` `TestRunFailsClosedOnInvalidConfig`.
  - Attacker/missing/deceptive suffix+subdomain origins rejected pre-upgrade: `internal/server` `TestWebSocketRejectsDisallowedOriginsBeforeUpgrade` (20 rejected-origin cases, each asserting `403`, denial JSON, no `Upgrade`/`Sec-WebSocket-Accept` headers), `TestPlainHTTPRequestToWSRejectedByOriginMiddleware` (proves middleware runs before `websocket.Accept`), and `internal/security` middleware/policy tests.
  - Exact allowed origin accepted: `TestWebSocketAcceptsExactAllowedOrigin` (`101 Switching Protocols`, `session:ready`, initial `room:state`).
  - Two concurrent clients joining the same room receive consistent `room:state`: `internal/hub` `TestConcurrentJoinReceivesConsistentRoomState`.
  - Non-host `playback:control` receives `error:forbidden` (including forged `senderId`/`hostId`/`host`/`role` claims) and no broadcast/revision change: `TestNonHostPlaybackControlForbidden`.
  - Host `playback:control` broadcasts scheduled `playback:sync` for `play`, `pause`, and `seek` with `startAtServerTs = serverNow + 250ms`: `TestHostPlaybackControlBroadcastsScheduledSync`.
  - `time:ping` returns valid `time:pong` with echoed `clientSentAt` and ordered `serverRecvAt`/`serverSentAt` Unix ms: `TestTimePingReturnsValidPong`.
  - Disconnect leaves zero room entries and deletes empty rooms; host disconnect promotes remaining member; shutdown closes clients and cleans rooms: `TestDisconnectDeletesEmptyRoom`, `TestHostDisconnectPromotesRemainingMember`, `TestCloseAllDisconnectsClientsAndCleansRooms`.
  - Strict read limit closes oversized messages and cleans up membership: `TestOversizedMessageClosedAndCleanedUp` (`StatusMessageTooBig`).
  - `OriginPatterns` exact and `InsecureSkipVerify == false`: `TestAcceptOptionsUseExactOriginPatternsWithoutInsecureSkipVerify`.
  - Graceful shutdown via `run(ctx, logger)`: `cmd/marove` `TestRunServesAndShutsDownGracefully` (live `/healthz`, WebSocket `session:ready`, context cancellation, bounded completion, active WebSocket closed).
- **Not changed (intentional):** `apps/web/`, `db/migrations/`, root `.env.example`; no database/persistence, authentication/session provider, full RBAC, YouTube player, browser WebSocket client, rate limiting, deployment, or compiled binaries.
- **Commit SHA / push / merge:** `9377f12c263376758c4c650c0ddc840fa44bed0a` (`feat(server): implement Go sync server foundation`). Fast-forward merged into `main` and pushed to `origin/main` as recorded above; **not merged by M002.1**.
- **Next gate:** M002.1 implementation (recorded below). M001.4 requires the database tooling/driver decision (R-006) and migration workflow.

### M002.1 — Web Sync Client, Live Room UI & YouTube Player

- **Status:** **APPROVED** — approval conveyed by the M001.4a directive; fast-forward merged into `main` and pushed to `origin/main`.
- **Approval / merge evidence:** At approval time, local `main`, `origin/main`, and local `feat/m002-1-web-sync-room` all pointed to `94c7fa5f26f207b1a9bdf23f9bee81fc76d18b43` (`feat(web): add live sync room and YouTube player`). `main` was fast-forwarded from `9377f12` to `94c7fa5` and pushed to `origin/main`; the feature branch was left in place. No changes were made to the M002.1 tree during the merge.
- **Branch:** `feat/m002-1-web-sync-room`, started from `main` at `9377f12c263376758c4c650c0ddc840fa44bed0a`.
- **Scope executed (web — `apps/web`):**
  - `lib/env.ts`: validates `NEXT_PUBLIC_SYNC_URL` as `ws://`/`wss://` (rejects credentials, queries, fragments, malformed values) and derives the `GET /healthz` URL for the honest home status; unset/invalid URL fails gracefully in the UI with no connection attempt.
  - `lib/sync-protocol.ts`: typed mirror of `apps/server/internal/hub/protocol.go`; runtime parser drops unknown/malformed frames and validates optional `videoId` against the strict 11-character YouTube pattern; bounded exponential backoff helper (`500 → 1000 → 2000 → 4000 → 8000 ms`, max 5 attempts).
  - `lib/sync-client.ts`: native WebSocket client that waits for `session:ready`, sends `room:join`, runs 3 `time:ping` probes on every (re)connect, selects the lowest-RTT clock sample, reconnects with bounded exponential backoff, exposes `sendControl`, and tears down cleanly with `socket.close()` + timer cleanup.
  - `lib/ntp.ts` / `lib/playback.ts`: pure clock math (`offsetMs = serverTime - localTime`, RTT, best-sample selection, server/local conversion) and playback math (expected position, drift flag above 250ms, 3s drift-check interval).
  - `lib/youtube.ts`: strict `^[A-Za-z0-9_-]{11}$` validation plus extraction from supported YouTube URL forms (`watch`, `youtu.be`, `shorts`, `embed`, `live`, `music`, `nocookie`) and raw IDs; rejects non-YouTube hosts, credentials, duplicate/missing `v`, control characters, and injection-like inputs.
  - `components/youtube-player.tsx`: lazily loads the official YouTube IFrame API script; cues/seeks/plays/pauses against the authoritative room snapshot scheduled with `startAtServerTs` + calibrated clock offset; re-checks drift every ~3s and calls `seekTo(expected, true)` when drift exceeds 250ms; preserves local playing state on `seek`; surfaces an autoplay activation button when the browser blocks playback. Only validated 11-character IDs are passed to the player; raw user URLs are never rendered in an iframe.
  - `lib/use-sync-room.ts`: React adapter around `SyncClient`; creates one client per room and destroys it on unmount/room change; resets `sessionId`/room snapshot on disconnect; applies both `room:state` and `playback:sync` to the playback snapshot; keeps host role strictly derived from live `sessionId === roomState.hostId`.
  - `app/page.tsx` + `components/home-actions.tsx`: pure-white honest home with Create Room (valid generated code → navigate), Join with Code (normalized/validated room code → navigate), and live `GET /healthz` status with Re-check button; zero fake room lists, counts, or controls.
  - `app/room/[code]/page.tsx` (Suspense + async params for `cacheComponents`) + `room-client.tsx`: two-column white room UI with YouTube player, telemetry badge (`Synced · Nms RTT`), Host/Listener badge, host-only Play/Pause/Seek and YouTube URL loader, disabled listener controls with honest explanation, participant list, connection state, server error display, and Reconnect now after automatic attempts stop. Invalid room codes show a clear invalid-link state and make no connection attempt.
  - Updated `app/layout.tsx` metadata, `app/health/page.tsx` static wording, `tsconfig.json` (`allowImportingTsExtensions` for Node test imports), and `package.json` `test` script. No new runtime dependencies.
  - Unit tests added under `apps/web/lib/`: `env.test.ts`, `ntp.test.ts`, `playback.test.ts`, `room-code.test.ts`, `sync-protocol.test.ts`, `youtube.test.ts`.
- **Scope executed (server — minimal, necessary, additive, documented):**
  - `apps/server/internal/hub/protocol.go`: optional `videoId` JSON field (`omitempty`) on incoming `playback:control`, `PlaybackState`, and `PlaybackSyncMessage`.
  - `apps/server/internal/hub/hub.go`: validates exact 11-character video IDs (`invalid_video_id`), stores the room's active validated video ID, preserves it when subsequent controls omit `videoId`, and broadcasts it in `playback:sync`. Without this additive field the protocol had no way for a host to select a YouTube video for listeners.
  - `apps/server/internal/server/server.go`: public `/healthz` echoes `Access-Control-Allow-Origin` + `Vary: Origin` only when the request carries exactly one exact-allowlisted `Origin`, so the browser home page can read health directly without a proxy or wildcard. WebSocket Origin protection is unchanged.
  - Server tests added: `TestHostPlaybackControlSharesVideoID` (hub) and `TestHealthzEchoesOnlyAllowlistedOriginsForCORS` (server).
- **Verification evidence (run from `apps/web`):**
  - `pnpm test` → exit `0`; 23 tests passed, 0 failed (env, NTP math, playback/drift math, room codes, protocol parser/backoff, YouTube extraction/rejection).
  - `pnpm lint` → exit `0`.
  - `pnpm exec tsc --noEmit` → exit `0`.
  - `pnpm build` → exit `0`; routes `/`, `/_not-found`, `/health`, `/icon.svg` static and `/room/[code]` partial prerender.
  - `pnpm audit --audit-level moderate` → `No known vulnerabilities found` (exit `0`).
- **Verification evidence (run from `apps/server`):**
  - `gofmt -l .` → no output (exit `0`); `go vet ./...` → exit `0`.
  - `go test -count=1 ./...` → exit `0`; 35 top-level tests and 172 subtests passed, 0 failed; all 5 packages `ok`.
  - `$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH; $env:CGO_ENABLED='1'; go test -race -count=1 ./...` → exit `0`; all 5 packages `ok`, no data races.
- **Live two-tab integration evidence (Go server `APP_ENV=development ALLOWED_ORIGINS=http://localhost:3000` + Next production `pnpm build && pnpm start` with temporary `NEXT_PUBLIC_SYNC_URL=ws://localhost:8080/ws`):**
  - `GET /healthz` with `Origin: http://localhost:3000` → `200`, `{"status":"ok"}`, `Access-Control-Allow-Origin: http://localhost:3000`, `Vary: Origin`; non-allowlisted origin received no ACAO header.
  - Home page showed `Sync server reachable`; Create Room navigated to `/room/2A7Q-3X82`; host tab showed `Synced · 9ms RTT`, `Host`, 1 participant, and disabled Play until a video loaded.
  - Join with Code flow normalized and navigated to `/room/JOIN-ABC`; `/room/bad%20code!` rendered the invalid-room state without connecting.
  - Second tab joining `/room/2A7Q-3X82` showed `Synced · 12ms RTT`, `Listener`, read-only labels, all transport/loader controls disabled, and 2 participants; both tabs listed participants with `You`/`Host` markers.
  - Host loaded `https://www.youtube.com/watch?v=dQw4w9WgXcQ`; both tabs updated to `Video: dQw4w9WgXcQ` / `pause at 0.0s`. The YouTube IFrame Player API loaded and created the cross-origin iframe; no console errors were reported.
  - Host Play → listener updated to `play at`; host Seek 42.5 → listener updated to `seek at 42.5s`; host Pause → both tabs updated to `pause at 0.3s` (position read from the live player).
  - Closing the listener tab returned host count to 1. With a new listener joined, closing the host tab promoted the remaining listener to `Host` (controls enabled, video state preserved). Closing the last tab and reopening the code yielded a fresh room (`Host`, 1 participant, no video, `pause at 0.0s`), confirming empty-room cleanup.
  - Temporary `apps/web/.env.local` was git-ignored and removed after the test; no environment files or secrets are committed.
- **Required security test coverage:**
  - Host/listener UI role derives only from live server-assigned `session:ready.clientId` matching `room:state.hostId`; URL parameters and client flags never set role. Disconnect clears `sessionId` and room snapshot until fresh server state arrives.
  - Listener controls are disabled with honest labels; server remains authoritative and rejects non-host `playback:control` with `error:forbidden` (Go tests).
  - Raw URLs are never placed in the iframe; only strict 11-character IDs validated on both client and server reach the player/protocol. YouTube API script is loaded client-side from the official `https://www.youtube.com/iframe_api` origin.
  - `NEXT_PUBLIC_SYNC_URL` carries only the public sync endpoint; no server secrets use `NEXT_PUBLIC_*`; `poweredByHeader: false` and baseline headers unchanged; no CSP yet (R-013).
- **Not changed (intentional):** `db/migrations/`, root `.env.example`, auth/persistence/RBAC, deployment configs; no new web runtime dependencies; no compiled binaries committed.
- **Commit SHA / push / merge:** `94c7fa5f26f207b1a9bdf23f9bee81fc76d18b43` (`feat(web): add live sync room and YouTube player`). Fast-forward merged into `main` and pushed to `origin/main` as recorded above; no PR was created; feature branch left in place.
- **Next gate:** M001.4 database, auth, RBAC, and audit architecture (M001.4a ADRs recorded below); M001.4b implementation remains gated on Product Owner approval.

### M001.4a — Database, Auth, RBAC & Immutable Audit Log Architecture (ADR)

- **Status:** **APPROVED** — approval conveyed by the M001.4b directive; fast-forward merged into `main` and pushed to `origin/main`.
- **Approval / merge evidence:** At approval time, local `main`, `origin/main`, and local `docs/m001-4a-db-auth-adr` all pointed to `cb0c2b17005b732a0b757043905dabcd339f64c5` (`docs(adr): add M001.4a database, auth, RBAC & audit architecture`). `main` was fast-forwarded and pushed to `origin/main`.
- **Branch:** `docs/m001-4a-db-auth-adr`, started from `main` at `94c7fa5f26f207b1a9bdf23f9bee81fc76d18b43`.
- **Deliverables:**
  - `docs/ADR-002-database-and-migrations.md` — selects `pgx/v5` + `pgxpool` with Render Free/Supabase Free pool sizing; resolves R-006 by keeping `db/migrations` canonical forward-only SQL applied by a repo-owned Go migrator (checksum/advisory lock/one transaction per file, no `psql` requirement) with Supabase CLI optional and non-canonical; defines rollback/recovery (fix-forward, expand–migrate–contract, verified exports, no assumed PITR) and local verification without `psql`; defines schema for `profiles`, `rooms`, `room_dj_grants`, `room_queue_items`, `room_queue_votes`, `moderation_bans`, append-only `admin_audit_logs`, and `private.schema_migrations`; separates ephemeral Go state from persisted PostgreSQL state.
  - `docs/ADR-003-auth-rbac-and-admin-audit.md` — selects Supabase Auth with Next.js BFF `HttpOnly`/`Secure`/`SameSite=Lax` cookie sessions; Go independently verifies asymmetric Supabase JWTs via JWKS (issuer/audience/expiry/skew, reject `anon`/`service_role`/`alg:none`/HS256, DB profile/ban checks, no role from metadata/payloads); WebSocket auth uses a 30s single-use opaque ticket minted over authenticated HTTPS and delivered in the first `auth:exchange` frame (no tokens in URLs/query strings/localStorage); ratifies complete default-deny HTTP/WebSocket RBAC command matrix; defines per-table RLS/grants; specifies append-only admin audit controls with fail-closed atomic writes.
  - Updated this ledger: M002.1 marked APPROVED/merged at `94c7fa5`; M001.4a recorded; decisions D-012/D-013 added; R-006/R-007/R-011 updated; risks R-020/R-021 added.
- **Commit SHA / push / merge:** `cb0c2b17005b732a0b757043905dabcd339f64c5`. Fast-forward merged into `main` and pushed to `origin/main`; no PR created.
- **Decisions D-012/D-013:** **APPROVED** — implemented in M001.4b.

### M001.4b — Database Migrations, Go Migrator, Auth/JWKS, RBAC & Audit Log API

- **Status:** **APPROVED** — approval conveyed by the M002.2 directive; fast-forward merged into `main` and pushed to `origin/main`.
- **Approval / merge evidence:** At approval time, local `main`, `origin/main`, and local `feat/m001-4b-db-auth-rbac` all pointed to `a920fd6fc0fa9238339c40401292d8ddb067054e`. `main` was fast-forwarded and pushed to `origin/main`; no PR was created.
- **Type:** Implementation of ADR-002 and ADR-003.
- **Branch:** `feat/m001-4b-db-auth-rbac`, started from `main` at `cb0c2b17005b732a0b757043905dabcd339f64c5`.
- **Commit SHA / push / merge:** `bdca8f9f914ce461796293d8c8fb826b0be32497` (`feat(server): add database, auth, RBAC & immutable audit log`) plus `a920fd6fc0fa9238339c40401292d8ddb067054e` (ledger). Merged into `main` and pushed to `origin/main`; no PR created.
- **Scope executed (server — `apps/server`):**
  - `db/migrations/`: removed `.gitkeep`; added forward-only timestamped migrations `20261217000100_initial_schema.sql` (`profiles`, `rooms` public/unlisted, `room_dj_grants`, `room_queue_items`, `room_queue_votes`, `moderation_bans`, `private.schema_migrations`) and `20261217000200_rls_and_audit_immutability.sql` (append-only `admin_audit_logs`, mutation-rejecting triggers, RLS enabled on exposed tables, default-deny revokes for `anon`/`authenticated`).
  - `apps/server/cmd/migrate`: repo-owned Go migrator CLI (`up`, `status`, `verify`) using pgx/v5, PostgreSQL advisory lock, SHA-256 checksum verification of applied files, single-transaction-per-file execution, never runs on server boot.
  - `apps/server/internal/db`: pgxpool runtime pool (MaxConns default 6, hard cap 8, MinConns 0, acquire timeout 3s, transaction-pooler-safe, no session state/LISTEN-NOTIFY) and migration pool.
  - `apps/server/internal/db/store`: profile (ProfileRepository), ban, room, DJ-grant, queue, and audit-log queries; atomic fail-closed writes (state change + audit INSERT in one transaction).
  - `apps/server/internal/auth`: Supabase asymmetric JWT verification via JWKS (signature, iss, aud, exp, nbf, skew; rejects `alg:none`, HS256, `anon`, `service_role`); role from `profiles.platform_role` + `status='active'` only; 30s single-use opaque WebSocket ticket minting (`Mint`/`Consume`/`Sweep`) delivered in the first `auth:exchange` frame; never in URLs/query strings.
  - `apps/server/internal/admin`: `/v1/admin/overview`, `/v1/admin/audit-logs`, `/v1/admin/rooms/{code}/close`, `/v1/admin/users/{id}/ban`; Platform Admin RBAC (401 unauthenticated, 403 non-admin); atomic fail-closed audit writes; keyed IP/session hashes (no raw IPs).
  - `apps/server/internal/server`: wired `POST /v1/auth/ws-ticket` and `/v1/admin/*` routes; auth/admin optional (503 when DB not configured); `/healthz` and `/ws` unchanged.
  - `apps/server/cmd/marove`: optional DB wiring — ephemeral mode when `DATABASE_URL` absent, fail-closed required in production; background ticket sweep.
- **Verification evidence (run from `apps/server`):**
  - `gofmt -l .` → no output (exit `0`).
  - `go vet ./...` → exit `0`.
  - `go test -count=1 ./...` → exit `0`; all packages `ok`.
  - `$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH; $env:CGO_ENABLED='1'; go test -race -count=1 ./...` → exit `0`; all packages `ok`, no data races.
  - `go build ./cmd/marove` and `go build ./cmd/migrate` → exit `0`; binaries removed after build check.
  - Unit tests: JWT verifier rejects `alg:none`, HS256, expired, wrong iss/aud, `anon`/`service_role`; WS ticket single-use/30s expiry/replay; RBAC 401/403; admin audit store failure fails closed; pool `MaxConns` clamped at hard cap 8; migrator checksum mismatch detection and version ordering.
- **Not changed (intentional):** zero changes to `apps/web/`; root `.env.example`; `package.json`/`pnpm-lock.yaml`; no `NEXT_PUBLIC_*` server secrets; no credentials or secrets in code/docs.
- **Dependencies added:** `github.com/jackc/pgx/v5 v5.13.0` (+ pgxpool, pgpassfile, pgservicefile, puddle) in `apps/server/go.mod`/`go.sum`; standard library `crypto/*` for JWKS/RS256/ES256.
- **Open questions / unverified items:** migrations not yet executed against a live Supabase Postgres instance (verified logically; runner + tests present); `apps/web/` BFF cookie routes and admin UI pending M002.2; Supabase asymmetric JWT/JWKS to be verified live at deploy time.

### M002.2 — Next.js BFF Auth Cookies, WS Ticket Exchange & Protected /admin Console

- **Status:** `IMPLEMENTED` / locally verified — **AWAITING INDEPENDENT REVIEW** (on branch; not merged, not pushed).
- **Type:** Implementation of ADR-003 web layer.
- **Branch:** `feat/m002-2-web-bff-admin`, started from `main` at `a920fd6fc0fa9238339c40401292d8ddb067054e`.
- **Commit SHA:** `971c5406f1cd9858ec46b7415ca464999c18d361` (`feat(web): add BFF auth cookies, WS ticket exchange & protected admin console`).
- **Scope executed (web — `apps/web`):**
  - `lib/cookies.ts`: session cookie helpers — `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production only; never readable by browser JS.
  - `lib/supabase/rest.ts`: fetch-based Supabase REST helpers (verify user via `/auth/v1/user`, password-grant sign-in, sign-out, profile read via PostgREST with RLS); no raw tokens returned to the browser.
  - `lib/go-client.ts`: server-side forwarding to the Go sync server (ws→http(s) scheme conversion).
  - `lib/admin-validation.ts`: pure validation for moderation reason (required, ≤1000 chars), room code, user ID.
  - `app/api/auth/session/route.ts` (GET): returns safe public session state (`authenticated`, `userId`, `displayName`, `platformRole`, `status`); never raw JWTs/tokens.
  - `app/api/auth/login/route.ts` (POST): password sign-in via Supabase, establishes HttpOnly session cookie.
  - `app/api/auth/logout/route.ts` (POST): signs out and clears the HttpOnly cookie.
  - `app/api/auth/ws-ticket/route.ts` (POST): proxies the authenticated session server-side to Go `POST /v1/auth/ws-ticket`; returns the 30s opaque ticket; never tokens in URLs.
  - `app/api/admin/{overview,audit-logs,rooms/[code]/close,users/[id]/ban}/route.ts`: server-side proxies to Go `/v1/admin/*` forwarding the session access token as Bearer; Go enforces Platform Admin (401/403); mutating actions require a mandatory reason.
  - `lib/sync-client.ts`: supports the `auth:exchange` first-frame ticket flow when authenticated (ticket sent as first WebSocket frame, never in `?token=`); preserves read-only guest listening when unauthenticated; `error:unauthenticated` surfaces an `auth_required` state without auto-reconnect.
  - `lib/use-sync-room.ts`: fetches a WS ticket before connecting when authenticated; falls back to guest mode when unauthenticated; handles ticket re-issue on `onAuthRequired`.
  - `app/admin/page.tsx`: protected Platform Admin console — overview metrics strip, searchable/filterable audit-log viewer, force-close room and ban user controls (mandatory reason + confirmation step); honest 401/403 access-denied states for Guest/non-admin; no fake data.
  - `app/login/page.tsx`: minimal sign-in form (email/password) posting to `/api/auth/login`.
  - `lib/sync-protocol.ts`: added `auth:exchange` (client→server) and `error:unauthenticated` (server→client) message types.
  - No new web runtime dependencies (remains consistent with M002.1's no-new-deps principle).
- **Verification evidence (run from `apps/web`):**
  - `gofmt`/`go vet`: N/A (no Go changes).
  - `pnpm test` → exit `0`; 42 tests pass, 0 fail (env, NTP, playback, room-code, sync-protocol, sync-client, cookies, admin-validation, YouTube).
  - `pnpm lint` → exit `0` (0 errors).
  - `pnpm exec tsc --noEmit` → exit `0`.
  - `pnpm build` → exit `0` (static + prerendered + dynamic routes including `/admin`, `/login`, `/api/*`).
  - `pnpm audit --audit-level moderate` → `No known vulnerabilities found` (exit `0`).
  - Staged secret-pattern scan → `0` matches; `db/migrations/` changes → `0`; `.env*` files staged → `0`; binaries staged → `0`.
- **Not changed (intentional):** zero changes to `apps/server/` or `db/migrations/`; root `.env.example`; `go.mod`/`go.sum`; `pnpm-lock.yaml`; no `NEXT_PUBLIC_*` server secrets; no credentials or secrets in code/docs.
- **Dependencies added:** none (no new web runtime dependencies).
- **Open questions / unverified items:** live Supabase Auth login flow pending deployed project keys and `NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY` configuration; server-side `auth:exchange` hub handling in `apps/server` is not yet implemented at M002.2 time (implemented in M002.3); live Supabase Postgres migrations not yet executed.
- **Approval / merge evidence:** Local `main`, `origin/main`, and `feat/m002-2-web-bff-admin` converged at `4fcee66` (`docs(ledger): record M001.4b approval and M002.2 implementation evidence`); fast-forward merged and pushed to `origin/main`.

### M002.3 — Go Hub `auth:exchange`, Collaborative Queue & Per-Client Rate Limiting

- **Status:** **APPROVED** — merged into `main` at `510ce2f` and pushed to `origin/main` (together with M002.4; `main` at `025c7ab01c92beff38edd8d90f09b700eba1be0f`).
- **Commit SHA:** `510ce2fdf1d8a9a730476ae89d449bfd0b0da3d6` (`feat(hub): add WS auth:exchange, collaborative queue & per-client rate limiting`).
- **Approval / merge evidence:** Approval recorded in the M003.1 directive; fast-forward merged into `main` with M002.4 and pushed to `origin/main` at `025c7ab01c92beff38edd8d90f09b700eba1be0f`; local `main`, `origin/main`, and remote refs converged at `025c7ab`.
- **Scope executed (`apps/server`):**
  - `internal/hub/protocol.go`: added `auth:exchange`, `queue:add`, `queue:vote`, `queue:remove`, `queue:skip`, `queue:state`, `error:rate_limited`, `error:unauthorized`; queue item/state messages mirroring the DB schema fields.
  - `internal/hub/hub.go`: consumes single-use WS tickets via `auth:exchange` and rebinds verified identity (`session:ready` with `authenticated`, `userId`, `displayName`, `platformRole`); denies guest playback/queue writes (`error:forbidden`); enforces host authorization for playback/remove/skip; collaborative queue with strict 11-char `videoId` validation, 50-item cap, one vote per user per item with direction changes, removed items filtered from broadcasts; per-client message rate limiter returning `{"type":"error:rate_limited","code":"rate_limited",...}`.
  - `internal/security/ratelimit.go` (new): token-bucket per-key `RateLimiter` (lazy sweep) and `ConnectionTracker` helper.
  - `cmd/marove/main.go`: wires `hub.WithTicketStore`, `hub.WithRateLimiter` (10 tokens/sec, burst 20 per key).
  - `internal/hub/auth_queue_test.go` (new), `hub_test.go`, `protocol.go`: unit/WebSocket tests for auth exchange, replay/expiry rejection, guest denial, queue add/vote/remove/skip/cap/validation, rate limiting.
- **Verification evidence (`apps/server`):** `gofmt -l .` clean, `go vet ./...` exit 0, `go build ./...` exit 0, `go test -count=1 ./...` exit 0. `go test -race` clearance was deferred because cgo/`cc1` was initially unavailable; cleared in M002.4 below.
- **Not changed:** zero `db/migrations/` changes; no new Go or npm dependencies; no secrets.

### M002.4 — Live Queue UI Wiring, CSP Hardening & Race-Detector Verification

- **Status:** **APPROVED** — merged into `main` at `025c7ab` and pushed to `origin/main`.
- **Type:** Implementation & security hardening.
- **Branch:** `feat/m002-4-queue-ui-csp`, started from `main` at `510ce2fdf1d8a9a730476ae89d449bfd0b0da3d6`; fast-forward merged into `main` and pushed to `origin/main`.
- **Commit SHA:** `025c7ab01c92beff38edd8d90f09b700eba1be0f` (`feat(web): wire collaborative queue UI, strict CSP & rate-limit alignment`).
- **Approval / merge evidence:** Approval recorded in the M003.1 directive; local `main`, `origin/main`, and remote refs verified at `025c7ab`; working tree clean; no PR created.
- **Scope executed:**
  - `apps/web/lib/sync-protocol.ts`: typed `queue:state` parser with strict item validation (11-char `videoId`, statuses `queued|playing|played|removed`, ids/addedBy/position/voteCount); client message types for `queue:add`, `queue:vote`, `queue:remove`, `queue:skip`; `error:rate_limited` / `error:unauthorized` aligned with `protocol.go`; optional authenticated identity fields on `session:ready`; `isRateLimitedError` helper.
  - `apps/web/lib/sync-client.ts`: senders `sendQueueAdd` (strict `isValidYouTubeVideoId`), `sendQueueVote`, `sendQueueRemove`, `sendQueueSkip`; `onQueueState` and `onReady` callbacks; `session:ready` identity refresh no longer resends `room:join`/clock probes; `error:unauthorized` handled as auth-required.
  - `apps/web/lib/use-sync-room.ts`: exposes queue state, verified identity, and queue command senders with offline/validation errors; clears state on room changes; resets auth identity on disconnect.
  - `apps/web/app/room/[code]/room-client.tsx`: white `#ffffff` Queue / Listeners tabbed panel on the right; two-column layout preserved; Guest read-only prompt with `/login` link; Listener add (raw YouTube link or ID validated via `extractYouTubeVideoId`), upvote/downvote; Host skip/remove; loading/empty states with zero placeholder songs; top-level error alert distinguishing `error:rate_limited` ("Rate limited") and `error:forbidden` ("Action not allowed").
  - `apps/web/lib/csp.ts` (new) + `apps/web/next.config.ts`: build-time Content Security Policy (R-013) with no `'unsafe-eval'` in production; documented `'unsafe-inline'` for Next.js inline bootstrap scripts and Tailwind/Next inline styles; YouTube IFrame API origins allowlisted; `connect-src` limited to `'self'` plus exact configured sync origin (ws/wss + matching http/https for `/healthz`).
  - `apps/server/internal/hub/hub.go` + `auth_queue_test.go`: rate-limit errors now emitted as `type: "error:rate_limited"` (matching `protocol.go`).
  - `apps/web/lib/sync-protocol.test.ts`, `sync-client.test.ts`, `csp.test.ts` (new): unit tests for queue:state parsing, invalid YouTube ID rejection, `error:rate_limited` handling, auth-ready identity refresh, and CSP generation.
  - `docs/ENGINEERING-LEDGER.md`: recorded M002.3 (`510ce2f`), R-013 resolution, and this M002.4 entry.
- **Verification evidence (`apps/web`):** `pnpm test` → 52 passed / 0 failed (exit 0); `pnpm lint` → 0 errors, 1 pre-existing unused-parameter warning in `sync-client.test.ts` (exit 0); `pnpm exec tsc --noEmit` → exit 0; `pnpm build` → exit 0 (14 routes compiled); `pnpm audit --audit-level moderate` → `No known vulnerabilities found` (exit 0).
- **Verification evidence (`apps/server`):** `C:\Users\pc\w64devkit\w64devkit\bin` prepended to `PATH`, `CGO_ENABLED=1`; `gcc.exe (GCC) 16.2.0`; `go version go1.27.5 windows/amd64`; `gofmt -l .` clean; `go vet ./...` exit 0; `go test -count=1 ./...` all packages `ok` (exit 0); `go test -race -count=1 ./...` all packages `ok` (exit 0) — **M002.3 race conditional cleared**.
- **Security & CSP summary:** `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline' https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.ytimg.com https://www.youtube.com https://www.youtube-nocookie.com https://s.ytimg.com; font-src 'self' data:; frame-src https://www.youtube.com https://www.youtube-nocookie.com; connect-src 'self' <derived sync origins>; manifest-src 'self'` (dev-only additionally allows `'unsafe-eval'` and `ws:`/`wss:` for HMR). Only validated 11-char YouTube IDs reach the player/queue item rendering; zero localStorage tokens; no secrets in `NEXT_PUBLIC_*`; staged secret scan 0 matches.
- **Not changed:** zero `db/migrations/` changes; no new npm dependencies; no committed `.env*` or binaries.
- **Known limitations / unverified items:** live two-tab browser E2E against a running hub not automated (R-014); queue shows validated video IDs (no fetched titles — no extra third-party origin or fake metadata); DJ grants/room settings remain future milestones; deployment pending M003.
- **Next gate (at implementation time):** independent review of M002.4, then explicit merge/push authorization — completed at `025c7ab`. Next: M003.1 CI/deployment preparation (recorded below); live deployment M003.2 remains separately gated.

### M003.1 — CI Quality Gates & Deployment Preparation

- **Status:** **APPROVED** — merge into `main` and push to `origin/main` authorized; merged together with M003.1a (R-022 remediation).
- **Type:** CI, container, and deployment configuration plus runbook/ledger documentation only.
- **Branch:** `chore/m003-1-ci-deploy-prep`, started from `main` at `025c7ab01c92beff38edd8d90f09b700eba1be0f`.
- **Commit SHA:** `432ba14be2279ad966e15e9d78ff8ea3f69e97c5` (`chore(deploy): add CI gates, non-root container, Render/Vercel config & runbook`); merged into `main` and pushed to `origin/main`.
- **Scope executed:**
  - `.github/workflows/ci.yml`: triggers `push` and `pull_request` targeting `main`; top-level `permissions: contents: read`; zero secrets; read-only least-privilege checkout. Job `server` (Go `1.27.5`, working directory `apps/server`): `go version`, `gofmt -l .` gate failing on any output, `go vet ./...`, `CGO_ENABLED=1 go test -race -count=1 ./...`, `go build ./cmd/marove`, `go build ./cmd/migrate`. Job `web` (Node `24.11.0`, pnpm `12.18.0` via `pnpm/action-setup@v4`, working directory `apps/web`): `pnpm install --frozen-lockfile`, `pnpm test`, `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm build`, `pnpm audit --audit-level moderate`.
  - `apps/server/Dockerfile` + `apps/server/.dockerignore`: multi-stage build using `golang:1.27.5-alpine` builder with `CGO_ENABLED=0` static binaries `/marove` and `/migrate`, copied into `gcr.io/distroless/static-debian12:nonroot`; runs as non-root (`USER nonroot:nonroot`), `WORKDIR /`, `EXPOSE 8080`, default `ENTRYPOINT ["/marove"]`; `/migrate` is never run on container boot and must be invoked explicitly with `--entrypoint /migrate ... up`. `.dockerignore` excludes `.git`, env files, binaries/test artifacts, `tmp/`, and `bin/` from the `apps/server` build context.
  - `render.yaml`: Render Blueprint for Render Free Docker web service `marove-sync` (`rootDir: apps/server`, `dockerfilePath: ./Dockerfile`, `dockerContext: .`, health check `/healthz`, `autoDeployTrigger: "off"` so migrations stay explicit); pins non-secret `APP_ENV=production`, `PORT=8080`, `DB_POOL_MAX=6`; `sync: false` placeholders for `ALLOWED_ORIGINS`, `DATABASE_URL`, `SUPABASE_JWKS_URL`, `SUPABASE_JWT_AUDIENCE`, and `SUPABASE_JWT_ISSUER`; zero hardcoded credentials or real URLs.
  - `apps/web/vercel.json`: minimal Vercel project config (`framework: nextjs`, `installCommand: pnpm install --frozen-lockfile`, `buildCommand: pnpm build`); Root Directory `apps/web`, Node 24.x, and pnpm `12.18.0` (from `packageManager`) documented in the runbook.
  - `docs/DEPLOYMENT-RUNBOOK.md`: exact environment variable tables for Vercel, Render, and the migration runner; ordered procedure — (1) Supabase project, asymmetric auth keys, explicit migrations (`go -C apps/server build ...` from repo root or optional Docker `--entrypoint /migrate` with mounted `db/migrations`), profile seeding — (2) Render deploy + `/healthz` and rejected-Origin checks — (3) Vercel deploy with build-time `NEXT_PUBLIC_SYNC_URL=wss://<render-host>/ws`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` — (4) Render `ALLOWED_ORIGINS` set to the exact `https://<vercel-domain>` — (5) two-browser live smoke test covering guest sync, auth cookies, collaborative queue, and `/admin` 401/403/200 checks; Free-tier notes (Render Free 15-minute idle spin-down and ~30-60s cold start; Supabase Free pooling with default `6`/hard cap `8`; Vercel build-time env inlining); rollback via Vercel promote/rollback and Render rollback/manual redeploy; forward-only fix-forward DB policy with expand→migrate→contract and verified logical exports; explicit warnings against `ALLOWED_ORIGINS=*`, `NEXT_PUBLIC_*` server secrets, real values in docs, and automatic migrations.
- **Verification evidence (run from `C:\dev\marove`):**
  - YAML syntax/semantics (`python` 3.13 + PyYAML 6.0.2): `ci.yml` valid YAML — triggers `push`/`pull_request` on `main`, top-level `permissions: contents: read`, jobs `server`/`web`, all required commands present, zero `secrets.` references; `render.yaml` valid YAML — `marove-sync` Free Docker web service, `rootDir: apps/server`, health check `/healthz`, `autoDeployTrigger` string `"off"`, 3 pinned non-secret values, 5 `sync: false` placeholders.
  - Official schema validation (Python `jsonschema` 4.26.0): `render.yaml` validates against `https://render.com/schema/render.yaml.json`; `apps/web/vercel.json` validates against `https://openapi.vercel.sh/vercel.json` (JSON parse valid, keys `$schema`, `framework`, `installCommand`, `buildCommand`).
  - `apps/server/cmd/migrate` runbook build recipe `go -C apps/server build -o ../../migrate-check.exe ./cmd/migrate` → exit `0`; artifact present and removed; no binaries committed.
  - Staged secret-pattern scan → `0` credential-like matches; staged files limited to the 7 scoped config/docs files; zero changes under `apps/web/app/`, `apps/web/lib/`, `apps/server/internal/`, `db/migrations/`; `git diff --cached --check` → exit `0`.
  - **Docker:** CLI installed (`docker 29.9.3`) but daemon unavailable (`dockerDesktopLinuxEngine` pipe not found; `com.docker.service` Stopped/Manual) → `docker build` and container smoke were **not executed**; image remains unverified and is recorded in the M003.1 report for M003.2 validation.
- **Not changed (intentional):** zero changes to `apps/web/app/`, `apps/web/lib/`, `apps/web/next.config.ts`, `apps/web/package.json`, `apps/web/pnpm-lock.yaml`, `apps/server/internal/`, `apps/server/cmd/`, `apps/server/go.mod`, `apps/server/go.sum`, `db/migrations/`, root `.env.example`; no application logic or dependency changes; no live deployment; no secrets or real URLs; at implementation time, no commit to `main`, merge, or push (merge/push approved later and recorded above).
- **Known limitations / unverified items:** Docker image build/non-root runtime smoke unverified on this host (daemon unavailable); GitHub Actions workflow execution pending first push to `main`; live Supabase migrations, auth/JWKS login, Render/Vercel deploys, and two-browser smoke test are deferred to M003.2. R-022 (profile mapping mismatch identified during M003.1 prep) received an initial mapping fix in M003.1a and strict fail-closed remediation in M003.1b; live verification remains part of M003.2.
- **Next gate (at implementation time):** independent review of M003.1 and explicit merge/push approval — completed by the merge directive; merged/pushed together with M003.1a. Next: M003.2 live deployment with real environment values configured only in platform secret stores.

### M003.1a — R-022 Profile Field Mapping Remediation

- **Status:** `IMPLEMENTED` / locally verified — merged into `main` and pushed to `origin/main` together with M003.1 (fast-forward from branch `fix/r-022-profile-mapping`).
- **Type:** Tiny, surgical web BFF bug fix + regression test; only R-022 remediation.
- **Branch:** `fix/r-022-profile-mapping`, started from `chore/m003-1-ci-deploy-prep` at `432ba14be2279ad966e15e9d78ff8ea3f69e97c5`.
- **Commit SHA:** recorded in the M003.1a completion report (branch commit; merged into `main` and pushed).
- **Scope executed:**
  - `apps/web/lib/supabase/rest.ts`: added the raw PostgREST row shape (`platform_role`, `display_name`, `status`) and mapped those snake_case columns to `SupabaseProfile`'s camelCase `platformRole`/`displayName`/`status` in `getProfile`. This fixes R-022 so `/api/auth/session` reports the database `platform_role` and `/admin` UI gating recognizes a seeded `platform_admin`. No query/select changes, no auth/RBAC weakening, no new network calls.
  - `apps/web/lib/supabase/rest.test.ts` + `apps/web/package.json`: added two regression tests verifying snake_case PostgREST profile rows map to camelCase (including `platform_admin`/display name/status) and empty rows still return `supabase_profile_failed:no_row`; wired the test file into `pnpm test`.
  - `docs/DEPLOYMENT-RUNBOOK.md`: replaced the stale M003.1 pre-live R-022 warning with the remediation note; live Supabase verification remains in the M003.2 smoke test.
  - `docs/ENGINEERING-LEDGER.md`: recorded M003.1 approval/merge/push, initial M003.1a mapping fix, and R-022 status; strict fail-closed remediation recorded under M003.1b.
- **Verification evidence (run from `C:\dev\marove\apps\web`):**
  - `pnpm test` → 54 tests, 54 pass, 0 fail (52 prior + 2 new `rest.test.ts` tests).
  - `pnpm lint` → 0 errors, 1 pre-existing warning (`_url` unused in `sync-client.test.ts:51`).
  - `pnpm exec tsc --noEmit` → exit `0` (no output).
  - `pnpm build` → exit `0` (Next.js 16.5.2 production build compiled/generated 14 pages).
  - `pnpm audit --audit-level moderate` → `No known vulnerabilities found`, exit `0`.
  - `git diff --cached --check` → exit `0`; staged secret scan → 0 matches; `main` pushed to `origin/main` with SHA verified; GitHub Actions CI triggered on `main`.
- **Not changed:** no changes to `apps/web/app/`, `apps/server/`, `db/migrations/`, Auth/RBAC policy, cookies, CSP, dependencies, or `pnpm-lock.yaml`; no secrets or real URLs; root `.env.example` unchanged.
- **Next gate:** verify R-022 live in M003.2 against the seeded `platform_admin`/listener accounts (admin loads `/admin`; non-admin sees access denied/403); M003.2 live deployment remains separately gated.

### M003.1b — R-022 Snake-Case Profile Mapping Remediation (Strict Fail-Closed)

- **Status:** `IMPLEMENTED` / locally verified — **AWAITING REVIEW** (on branch `fix/m003-1b-profile-mapping`; not merged, not pushed).
- **Type:** Web BFF parser/mapper remediation + regression tests.
- **Branch:** `fix/m003-1b-profile-mapping`, created from `main` at `e452e4df130c8af989f1312d179eff48567e22ff` (after M003.1 merge plus M003.1a/M003.1c follow-ups).
- **Commit SHA:** recorded in the M003.1b completion report (branch commit; not merged, not pushed).
- **Schema inspected:** `db/migrations/20261217000100_initial_schema.sql` `public.profiles`: `display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 50)`, `platform_role text NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user', 'platform_admin'))`, `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'banned'))`; zero changes to `db/migrations/`.
- **Scope executed:**
  - `apps/web/lib/supabase/rest.ts`: active profile parser validates runtime PostgREST row values and maps `platform_role`/`display_name`/`status` to camelCase `platformRole`/`displayName`/`status`. `platformRole` is `"platform_admin"` only when `platform_role === "platform_admin"`, `status === "active"`, and `display_name` is a valid non-blank string of 1–50 trimmed chars; missing/null/unknown roles, missing/unknown/suspended/banned statuses, and missing/blank/overlong display names fail closed to `platformRole: "user"` (non-admin). Valid status values remain mapped; non-array/empty/malformed rows still return `supabase_profile_failed:no_row`.
  - `apps/web/lib/supabase/rest.test.ts`: existing snake_case mapping test proves `platform_role: "platform_admin"` + `status: "active"` + valid `display_name` maps to `platformRole: "platform_admin"`; added table-driven fail-closed test proving missing/null/unknown `platform_role`, missing/unknown `status`, suspended/banned admins, and missing/blank/overlong `display_name` never elevate to `platform_admin`; retained empty-row test.
  - `docs/ENGINEERING-LEDGER.md`: marks M003.1 **APPROVED**, records the strict M003.1b remediation, and marks R-022 **RESOLVED** (live Supabase smoke verification remains M003.2).
- **Verification evidence (run from `C:\dev\marove\apps\web`):**
  - `pnpm test` → 55 tests, 55 pass, 0 fail.
  - `pnpm lint` → 0 errors, 1 pre-existing warning (`_url` unused in `sync-client.test.ts:51`).
  - `pnpm exec tsc --noEmit` → exit `0`.
  - `pnpm build` → exit `0` (Next.js 16.5.2 production build, 14 pages generated).
  - `git diff --cached --check` → exit `0`; staged secret scan → 0 matches.
- **Not changed:** zero changes to `apps/server/`, `db/migrations/`, `apps/web/app/`, Auth/RBAC policy, cookies, CSP, dependencies, or lockfile; no secrets/real URLs; **`main` was not merged or pushed in M003.1b** (remains at `e452e4d`).
- **Next gate:** review and explicit merge/push approval for `fix/m003-1b-profile-mapping`, then M003.2 live Supabase/Render/Vercel deployment and `/admin` smoke verification with seeded accounts.

### M003.1c — CI Next.js Route-Type Generation Fix

- **Status:** `IMPLEMENTED` / locally verified — merged into `main` and pushed to `origin/main`; GitHub Actions CI re-run triggered on `main` (result recorded in completion report).
- **Type:** CI workflow-only fix; no application code changes.
- **Branch:** `fix/ci-next-typegen`, started from `main` at `6039f298ed839b39b0fd3b5c93af4b29fe60c40c` (includes M003.1 + M003.1a).
- **Commit SHA:** recorded in the M003.1c completion report.
- **Failure found by first CI run:** GitHub Actions run `50337777081` on `main` — `server` job passed (Go 1.27.5 format/vet/race tests/build in 55s); `web` job passed install, tests (54/54), and lint, then failed at `Typecheck` with `Cannot find name 'LayoutProps'` (`app/layout.tsx:25`). Root cause: `LayoutProps` lives in Next.js-generated `.next/types/routes.d.ts`, which is absent in a fresh checkout before `next typegen`/`next build`; local tsc had passed only because a prior local build had left `.next/types` in place.
- **Fix:** `.github/workflows/ci.yml` web job adds a `Generate Next.js route types` step (`pnpm exec next typegen`) immediately before `Typecheck` (`pnpm exec tsc --noEmit`). No app code, tests, dependencies, or other CI steps changed.
- **Verification evidence:**
  - From a clean `apps/web/.next` (removed locally to mirror fresh CI checkout): `pnpm exec next typegen` → `Types generated successfully`, then `pnpm exec tsc --noEmit` → exit `0`.
  - `pnpm test` → 54/54 passing; `pnpm lint` → 0 errors (same pre-existing `_url` warning); `pnpm build` → exit `0`; `pnpm audit --audit-level moderate` → no known vulnerabilities.
  - `ci.yml` parsed as valid YAML; `git diff --cached --check` → exit `0`; staged secret scan → 0 matches; `main` pushed to `origin/main`; CI re-run triggered.
- **Known note:** GitHub Actions emits a non-fatal warning that `actions/checkout@v4`, `actions/setup-node@v4`, and `pnpm/action-setup@v4` target Node.js 20 and are forced onto Node.js 24; jobs still execute on the pinned Node `24.11.0`. Upgrading action majors can be handled in a later maintenance gate.

### M003.2b — `schema_migrations` Version Check Fix & Live Migration Execution

- **Status:** **PARTIAL / APPROVED FIX** — constraint fix accepted in review; live migration 001 applied; migration 002 rolled back on SQLSTATE 42P17 and its remediation/live completion is recorded in M003.2c below; branch not merged, not pushed.
- **Type:** Go migrator ledger constraint fix + unit regression test + live Supabase migration operations + ledger documentation.
- **Branch:** `fix/m003-2b-migrator-version-check`, created from `main` at `e074c35667da6caba9cb852f118d25271df6f01c`.
- **Commit SHA:** `898c8d933314061cdec2fdcf76fe25481f4d6ae2` (branch commit; not merged, not pushed).
- **Root cause fixed:** `private.schema_migrations.version` enforced `^[0-9]{14}_[a-z0-9_]+$`, while `applyOne` stores the 14-digit timestamp prefix in `version` and descriptive slug in `name`.
- **Scope executed:**
  - `apps/server/cmd/migrate/main.go`: changed migrator-owned ledger CHECK to `version ~ '^[0-9]{14}$'`.
  - `db/migrations/20261217000100_initial_schema.sql`: changed migration-owned ledger CHECK to `version ~ '^[0-9]{14}$'`; migration still stores 14-digit `version` and descriptive `name` (no parsing/struct changes).
  - `apps/server/cmd/migrate/migrate_test.go`: added `TestParsedMigrationVersionsMatchLedgerConstraint` asserting parsed migration versions match `^[0-9]{14}$`.
  - Live DB cleanup: confirmed `.env.migrate` git-ignored; verified `private.schema_migrations` existed with 0 rows and old constraint, then dropped the empty table inside a transaction and confirmed removal. No secrets logged.
  - `docs/ENGINEERING-LEDGER.md`: recorded M003.2b constraint fix, live migration evidence, and blocker.
- **Local verification:** `gofmt -l .` → 0 unformatted files; `go vet ./...` → exit `0`; `go test -count=1 ./cmd/migrate/...` → `ok github.com/mahitss/Marove/apps/server/cmd/migrate` exit `0`; `git diff --cached --check` → exit `0`; staged secret scan → 0 matches.
- **Live migration result (redacted, direct IPv6 connection on port 5432):**
  - `migrate.exe status` before `up` → exit `0`, 2 pending.
  - `migrate.exe up` (1st run) → applied `20261217000100_initial_schema` (`version=20261217000100`, `name=initial_schema`), then exited `1` on `20261217000200`: `apply 20261217000200: execute migration SQL: ERROR: function private.reject_audit_mutation must return type trigger (SQLSTATE 42P17)`. Migration 002 transaction rolled back (`admin_audit_logs` absent).
  - `migrate.exe up` (2nd run) and `migrate.exe verify` → not run because the migration failed.
  - Post-failure state: ledger constraint verified as `CHECK ((version ~ '^[0-9]{14}$'::text))`; 1 applied row (`20261217000100` / `initial_schema`), `public.profiles` present, `public.admin_audit_logs` absent; `migrate.exe status` → exit `0`, 1 applied + 1 pending (`20261217000200_rls_and_audit_immutability`).
- **Blocker / next gate:** `db/migrations/20261217000200_rls_and_audit_immutability.sql` is not executable as written. `private.reject_audit_mutation()` is declared `RETURNS event_trigger` but attached to row triggers requiring `RETURNS trigger` (SQLSTATE 42P17); the triggers are `AFTER UPDATE`/`AFTER DELETE` constraint triggers rather than ADR-003 §8.3 `BEFORE UPDATE OR DELETE` row trigger + `BEFORE TRUNCATE` statement trigger; and `profiles_update_own_display_name` references `NEW`/`OLD` in RLS `WITH CHECK` and includes `OR TRUE`, requiring reconciliation with ADR-003 §7.2. M003.2b made zero changes to migration 002 pending reviewed remediation. **Resolution:** remediated and applied in M003.2c below.
- **Not changed:** zero changes to `apps/web/` or `apps/server/internal/`; no secrets or `.env.migrate` committed; `main` was not modified, merged, or pushed.

### M003.2c — Migration 002 RLS & Audit Immutability Remediation + Live Migration Completion

- **Status:** **COMPLETE** — pending migration 002 fixed inside its own file, both live migrations applied and verified on Supabase Free, security behaviors tested; committed on `fix/m003-2b-migrator-version-check`, awaiting review (not merged, not pushed).
- **Type:** Pending migration SQL remediation (audit trigger + RLS policy + privilege reconciliation) + live Supabase migration execution + ledger documentation.
- **Branch:** `fix/m003-2b-migrator-version-check` (continued from M003.2b commit `898c8d933314061cdec2fdcf76fe25481f4d6ae2`; branch created from `main` at `e074c35`).
- **Commit SHA:** recorded in the M003.2c completion report (branch commit; not merged, not pushed).
- **Scope executed — `db/migrations/20261217000200_rls_and_audit_immutability.sql` only (plus ledger):**
  - `private.reject_audit_mutation()`: changed `RETURNS event_trigger` → `RETURNS trigger`; raises SQLSTATE `insufficient_privilege` (`42501`) with append-only message.
  - `public.admin_audit_logs` triggers: replaced `AFTER UPDATE` / `AFTER DELETE` constraint triggers with `BEFORE UPDATE` (row), `BEFORE DELETE` (row), and `BEFORE TRUNCATE` (statement) triggers executing `private.reject_audit_mutation()` per ADR-003 §8.3.
  - `profiles_update_own_display_name`: removed `NEW`/`OLD` references and `OR TRUE`; policy is now `USING (id = auth.uid()) WITH CHECK (id = auth.uid())`.
  - Privilege reconciliation per ADR-003 §7.2 after the `REVOKE ALL` block: granted `SELECT` to `authenticated` on `profiles`, `rooms`, `room_dj_grants`, `room_queue_items`, `room_queue_votes` (RLS still scopes rows), and `UPDATE (display_name)` only on `profiles`; `anon` keeps no privileges; `moderation_bans` and `admin_audit_logs` keep no `authenticated` privileges. This preserves the BFF's `authenticated` PostgREST own-profile SELECT while making `platform_role`/`status`/`is_banned`/timestamp writes impossible at the privilege layer.
  - `docs/ENGINEERING-LEDGER.md`: recorded M003.2b review/resolution and M003.2c fixes, live migration evidence, and security verification.
- **Live migration evidence (redacted, direct IPv6 port 5432; `.env.migrate` confirmed git-ignored before reading):**
  - `migrate.exe status` before: `20261217000100 [applied]`, `20261217000200 [pending]`, pending count 1 → exit `0`.
  - `migrate.exe up` (1st run): `applied migration version=20261217000200 name=rls_and_audit_immutability ms=927`, `migrations applied count=1` → exit `0`.
  - `migrate.exe up` (2nd run): `no pending migrations count=2` → exit `0`.
  - `migrate.exe verify`: `migration checksums verified count=2` → exit `0`.
  - `migrate.exe status` after: both `20261217000100` and `20261217000200` `[applied]`, `all migrations applied count=2` → exit `0`.
  - DB ledger check: 2 applied rows (`20261217000100`/`initial_schema`, `20261217000200`/`rls_and_audit_immutability`); `public.profiles` and `public.admin_audit_logs` exist.
- **Security verification (all test mutations executed inside an outer transaction that was rolled back; ephemeral test rows remaining = 0):**
  - Trigger catalog confirmed `admin_audit_logs_no_update` (`BEFORE UPDATE FOR EACH ROW`), `admin_audit_logs_no_delete` (`BEFORE DELETE FOR EACH ROW`), `admin_audit_logs_no_truncate` (`BEFORE TRUNCATE FOR EACH STATEMENT`), function return type `trigger`.
  - `UPDATE`, `DELETE`, and `TRUNCATE` on `public.admin_audit_logs` each rejected with SQLSTATE `42501` and message `admin_audit_logs is append-only: mutation is not permitted`.
  - As `authenticated`: `UPDATE public.profiles SET platform_role = 'platform_admin'` rejected SQLSTATE `42501`; `UPDATE public.profiles SET status = 'suspended'` rejected SQLSTATE `42501`; `UPDATE public.profiles SET display_name = 'M0032c Updated'` on own row allowed (`rows=1`).
  - Privilege checks: `authenticated` has `SELECT` on `public.profiles`, no table `UPDATE`/`INSERT`/`DELETE`; column privileges: `display_name` UPDATE `true`, `platform_role`/`status`/`is_banned`/`created_at`/`updated_at` UPDATE `false`; `anon` profiles SELECT `false`; `authenticated` on `admin_audit_logs` (SELECT/INSERT/UPDATE/DELETE/TRUNCATE) all `false`; `authenticated` on `moderation_bans` SELECT `false`.
  - Profile policies catalog: `profiles_select_own` + `profiles_update_own_display_name` only, with `id = auth.uid()` expressions and no `NEW`/`OLD`/`OR TRUE`.
- **Not changed in M003.2c:** `20261217000100_initial_schema.sql` untouched (applied checksum locked); zero changes to `apps/web/` or `apps/server/` in this mission; no secrets or `.env.migrate` committed; `main` untouched (remains `e074c35`); no merge/push.
- **Next gate:** review and merge/push `fix/m003-2b-migrator-version-check`, rotate the Supabase DB password exposed in chat and update `.env.migrate`, seed smoke-test profiles, then complete M003.2 Render/Vercel deployment + `ALLOWED_ORIGINS` loop + two-browser smoke test (including authenticated `/admin` and R-022 live check).

## 5. Open Risks and Follow-Ups

| ID | Risk / follow-up | Severity | Owner / trigger | Status |
|---|---|---|---|---|
| R-001 | Global Go install is `1.27.0`; approved server toolchain is `1.27.5`. | Medium | System-wide upgrade requires admin/approval; module commands already resolve Go 1.27.5 automatically. | **Mitigated in-module for M001.3** (`go.mod` `go 1.27.5` + `GOTOOLCHAIN=auto`); system-wide upgrade pending |
| R-002 | OneDrive workspace sync conflicts and `.git`/build locking risk. | Medium | Relocated to `C:\dev\marove`; original OneDrive folder untouched. | Closed for now |
| R-003 | YouTube IFrame API embedding restrictions, autoplay policies, third-party availability, and quota/terms limits. | Medium | PRD/threat model; refine during audio/web integration gate. | Open — M002.1 surfaces embed errors and an activation button for blocked autoplay; deployed browser/device matrix still pending |
| R-004 | `coder/websocket` v1.8.16 allows missing Origin and same-Host automatically. | High | Pre-upgrade exact Origin middleware + exact `OriginPatterns`; tests required. | Closed in M001.3 — enforced in `internal/security` + `internal/server` with `InsecureSkipVerify: false` and covered by tests |
| R-005 | Free-tier limits/restarts (Render Free, Supabase Free, Vercel Hobby); no uptime SLA. | Medium | Reconnect/snapshot design; re-verify quotas at deploy time. | Open |
| R-006 | `db/migrations` differs from Supabase CLI default; Supabase CLI and `psql` not installed; Go DB driver undecided. | Medium | Follow-up ADR before M001.4. | Resolved by design — ADR-002 selects `pgx/v5` + `pgxpool` and canonical `db/migrations` with a repo-owned Go migrator (pending Product Owner approval); M001.4b implements |
| R-007 | Auth/session provider and RBAC role storage not yet selected. | Medium | Follow-up ADR before auth/server implementation. | Resolved by design — ADR-003 selects Supabase Auth + BFF cookies + JWKS verification + first-frame WS tickets + DB-backed RBAC matrix (pending Product Owner approval); M001.4b implements |
| R-008 | Public repository secret exposure risk. | High impact | `.gitignore`, explicit staging, staged secret scan, no server keys in `NEXT_PUBLIC_*`, rotation runbook. | Ongoing |
| R-009 | No `LICENSE` file while repository is public. | Low | Product Owner separate decision. | Open |
| R-010 | Web supporting package pins were not locked. | Low | Locked in `apps/web/pnpm-lock.yaml` during M001.2; review exact pins in D-009/M001.2 entry. | Closed in M001.2 |
| R-011 | Platform Admin audit storage/retention not yet designed. | Medium | Admin audit ADR before admin features. | Resolved by design — ADR-003 specifies append-only `admin_audit_logs` with revokes/RLS/trigger/fail-closed writes (pending approval); retention/export policy still open |
| R-012 | ESLint 10.17.0 is outside peer dependency ranges declared by `eslint-plugin-import@2.32.0`, `eslint-plugin-jsx-a11y@6.10.2`, and `eslint-plugin-react@7.37.5`; `pnpm peers check` reports warnings. ESLint 9 is deprecated upstream. | Low | Monitor upstream releases; lint verified passing on current code; revisit dependency versions when plugins support ESLint 10. | Open — accepted for M001.2 |
| R-013 | No Content Security Policy (CSP) yet; only baseline response headers are configured. | Medium | Add a reviewed CSP (including YouTube IFrame requirements where needed) before production release. | **Resolved in M002.4** - strict build-time CSP in `apps/web/lib/csp.ts` + `next.config.ts`; no `'unsafe-eval'` in production; `'unsafe-inline'` documented for Next.js inline bootstrap scripts and Tailwind/Next styles; YouTube IFrame hosts allowlisted; `connect-src` limited to `'self'` + configured sync origin |
| R-014 | Web app is not deployed to Vercel and has no automated E2E/a11y browser test suite. Automated unit tests cover pure client env/clock/playback/room-code/protocol/YouTube parsing (23 tests in M002.1); live two-tab sync was verified manually against the local Go server. | Medium | Deploy only with authorization; expand automated browser coverage in a later gate. | Open — Vercel config + deployment runbook prepared in M003.1; live deployment and two-browser smoke test pending M003.2 |
| R-015 | Sync hub state is ephemeral in-memory; restart loses rooms/playback. Host authority is a temporary connection-bound first-joiner role with automatic promotion, not authenticated or durable ownership. M002.1 UI follows this: a reconnecting former host receives a new `clientId` and appears as a listener until the server promotes them. | Medium | Persistence/auth/room ownership milestones; reconnect snapshot design. | Open — accepted for M001.3/M002.1; ADR-002/ADR-003 design durable ownership/playback snapshot, runtime integration still pending M001.4b+ |
| R-016 | Sync server has no per-IP/session connection or message rate limits, room member cap, or application ping/pong keepalive yet; current protections are a 4 KiB read limit, bounded send queue (32), 5s write timeout, and room-ID validation. | Medium | Rate limiting/hardening gate (THREAT-MODEL §6.5) before production. | **Partially mitigated in M002.3** — per-client message token-bucket rate limiter wired in hub (`error:rate_limited`, 10/sec, burst 20); per-IP connection cap, room member cap, and keepalive still open |
| R-017 | Sync server is not deployed to Render and has not been load-tested; verification is local unit/integration tests plus a local binary smoke test. | Medium | Deployment/load-test gate with explicit authorization. | Open — Dockerfile, Render Blueprint, and runbook prepared in M003.1 (container build unverified on prep host); live Render deploy and load test pending M003.2 |
| R-018 | Race-detector tests on the bootstrap Windows host need `CGO_ENABLED=1` and a GCC with `cc1`; the default `.cargo\bin\gcc.exe` shim fails, so w64devkit GCC 16.2.0 must be prepended to `PATH`. | Low | Developer environment note; no runtime impact. | Documented |
| R-019 | M002.1 added an optional `videoId` field to the playback protocol so hosts can select YouTube videos; server support is additive and validated, but video selection remains ephemeral with in-memory room state and older clients would ignore the field. | Low | Persistence milestone or protocol versioning when long-lived rooms are added. | Open — accepted for M002.1; ADR-002 persists validated `current_video_id` in saved rooms when M001.4b+ integrates storage |
| R-020 | Repo-owned Go migrator replaces Supabase CLI migration history; Supabase Free backup/PITR availability is not assumed, so destructive migrations depend on verified logical exports and operator discipline. | Medium | ADR-002; verify backups/restore during M001.4b and before any destructive production migration. | Open — accepted with documented backup/export and expand–migrate–contract policy |
| R-021 | Audit immutability on Supabase Free relies on grants, RLS, and triggers; a table owner/superuser can still disable triggers and no WORM storage is assumed. Audit retention/export and optional external digest are not yet approved. | Medium | ADR-003; Product Owner retention/export decision before admin features ship. | Open — accepted residual risk pending sign-off |
| R-022 | Web BFF `/api/auth/session` read camelCase `platformRole`/`displayName` from snake_case PostgREST profile rows (`apps/web/lib/supabase/rest.ts`), so the `/admin` UI gate could deny a real database `platform_admin` even though Go `/api/admin/*` RBAC resolves the DB role correctly. | High (pre-live) | Verify in M003.2 live smoke test (seeded `platform_admin` loads `/admin`; non-admin denied). | **RESOLVED — M003.1b** (supersedes initial M003.1a mapping): `getProfile` maps `platform_role`/`display_name`/`status` to camelCase and fails closed to `platformRole: "user"` unless `platform_role === "platform_admin"`, `status === "active"`, and `display_name` is valid (1–50 trimmed chars); missing/unknown/suspended/banned/overlong cases covered in `lib/supabase/rest.test.ts`; live Supabase verification pending M003.2 |

## 6. Verification Commands

Run from `C:\dev\marove` for M001.4a docs-only gate (branch `docs/m001-4a-db-auth-adr`; no runtime tests required):

```powershell
git status --short
git diff --cached --stat
git log -1 --stat
git diff --check
git diff --cached --check
# Secret-pattern scan over added lines must return 0 matches; confirm docs/ only:
git diff --cached --name-only
```

Run from `C:\dev\marove\apps\server` for M001.4b implementation (branch `feat/m001-4b-db-auth-rbac`):

```powershell
# Required on the bootstrap host so -race can find a working GCC/cc1.
$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH
$env:CGO_ENABLED = '1'

go version
gofmt -l .
go vet ./...
go test -v -count=1 ./...
go test -v -race -count=1 ./...
go build -o marove.exe ./cmd/marove
go build -o migrate.exe ./cmd/migrate
git check-ignore -v marove.exe migrate.exe
Remove-Item .\marove.exe, .\migrate.exe
```

Run from `C:\dev\marove\apps\server` for server verification (M001.3, extended in M002.1 on `feat/m002-1-web-sync-room`):

```powershell
# Required on the bootstrap host so -race can find a working GCC/cc1.
$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH

go version
gofmt -l .
go vet ./...
go test -v -count=1 ./...
$env:CGO_ENABLED = '1'
go test -v -race -count=1 ./...
go build -o marove.exe ./cmd/marove
git check-ignore -v marove.exe
Remove-Item .\marove.exe
```

Run from `C:\dev\marove\apps\web` for M002.1 (branch `feat/m002-1-web-sync-room`):

```powershell
pnpm test
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm audit --audit-level moderate
```

Run from `C:\dev\marove\apps\web` for M002.2 (branch `feat/m002-2-web-bff-admin`):

```powershell
pnpm test
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm audit --audit-level moderate
# Secret-pattern scan over staged diff must return 0 matches; confirm apps/web/ only:
git diff --cached --name-only | Where-Object { $_ -like 'apps/web/*' }
```

Run from `C:\dev\marove\apps\web` for M002.4 (branch `feat/m002-4-queue-ui-csp`):

```powershell
pnpm test
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm audit --audit-level moderate
# Secret-pattern scan over staged diff must return 0 matches; confirm scoped files:
git diff --cached --name-only
```

Run from `C:\dev\marove\apps\server` for M002.3/M002.4 race-detector verification (branch base `510ce2f`):

```powershell
$env:PATH = 'C:\Users\pc\w64devkit\w64devkit\bin;' + $env:PATH
$env:CGO_ENABLED = '1'
gcc --version
go version
gofmt -l .
go vet ./...
go test -count=1 ./...
go test -race -count=1 ./...
```

Run from `C:\dev\marove` for M003.1 CI/deployment preparation (branch `chore/m003-1-ci-deploy-prep`):

```powershell
# YAML/JSON parse validation.
python -c "import yaml, json; yaml.safe_load(open(r'.github/workflows/ci.yml', encoding='utf-8')); yaml.safe_load(open('render.yaml', encoding='utf-8')); json.load(open(r'apps/web/vercel.json', encoding='utf-8')); print('YAML/JSON parse: OK')"
# Official JSON schemas (Render + Vercel) were also validated with Python jsonschema 4.26.0:
#   https://render.com/schema/render.yaml.json
#   https://openapi.vercel.sh/vercel.json
# Optional only when the Docker daemon is running:
docker build -f apps/server/Dockerfile -t marove:latest apps/server
docker inspect --format '{{.Config.User}}' marove:latest
docker run --rm --entrypoint /migrate marove:latest
# Scoped staging + hygiene:
git add .github/workflows/ci.yml apps/server/Dockerfile apps/server/.dockerignore render.yaml apps/web/vercel.json docs/DEPLOYMENT-RUNBOOK.md docs/ENGINEERING-LEDGER.md
git diff --cached --name-only
git diff --cached --check
# Staged secret scan over added lines must report 0 credential-like matches.
```

Run from `C:\dev\marove\apps\web` for M003.1a/M003.1b R-022 remediation (branches `fix/r-022-profile-mapping` and `fix/m003-1b-profile-mapping`) and M003.1c CI typegen check (branch `fix/ci-next-typegen`):

```powershell
pnpm test
pnpm lint
pnpm exec next typegen
pnpm exec tsc --noEmit
pnpm build
pnpm audit --audit-level moderate
# From the repository root: staged hygiene/secret scan and main push verification.
git diff --cached --check
git push origin main
```

Run from `C:\dev\marove` for the M002.1 live two-terminal check (temporary `apps/web/.env.local` is git-ignored; remove after testing):

```powershell
# Terminal 1 (from apps/server)
$env:APP_ENV = 'development'; $env:ALLOWED_ORIGINS = 'http://localhost:3000'; $env:PORT = '8080'
go run ./cmd/marove

# Terminal 2 (from apps/web)
Set-Content .env.local 'NEXT_PUBLIC_SYNC_URL=ws://localhost:8080/ws'
pnpm build
pnpm start
# Open http://localhost:3000 in two tabs, Create Room, join the code from the second tab.
```

Run from `C:\dev\marove` for M001.2 (historical branch `feat/m001-2-web-scaffold`; merged into `main` at `1228ae7`):

```powershell
git status --short --branch
git log -1 --stat
git check-ignore -v apps/web/.env.local apps/web/node_modules apps/web/.next

Set-Location apps\web
pnpm --version
pnpm lint
pnpm exec tsc --noEmit
pnpm build
pnpm peers check
pnpm audit
```

Run from `C:\dev\marove` for the M001.1 secret-hygiene baseline:

```powershell
git check-ignore -v .env .env.local apps/web/.env.local apps/server/.env.production
git check-ignore -v .env.example   # reports negated rule; see note below
git check-ignore .env.example      # must exit 1 (not ignored)
```

Note: with `git check-ignore -v`, Git exits 0 when a negated rule matches and prints the rule prefixed with `!`; the separate `git check-ignore .env.example` command exits 1, confirming the file is not ignored.
