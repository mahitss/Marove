# MAROVE — Engineering Ledger

- **Purpose:** Single source of truth for milestone status, approved decisions, toolchain baseline, open risks, and verification evidence.
- **Last updated:** 2026-12-17 (M001.2)
- **Related documents:** [PRD](PRD.md), [ADR-001](ADR-001-stack.md), [Threat Model](THREAT-MODEL.md)

> Note: A commit cannot contain its own SHA. The M001.1 commit/push evidence was recorded in the M001.1 completion report; its approval SHA is recorded below. The M001.2 commit SHA is recorded in the M001.2 completion report and can be appended in the next documentation update.

## 1. Current Repository State

| Item | Value |
|---|---|
| Local workspace | `C:\dev\marove` (relocated outside OneDrive by approved decision) |
| Original OneDrive directory | `C:\Users\pc\OneDrive\Desktop\Marove` — left untouched and empty |
| Approved baseline on `main` | M001.1, commit `98108b8587c0e632a1f85eba0b4605428e3175e3` (pushed to `origin/main`) |
| Active working branch | `feat/m001-2-web-scaffold` (created from `main` at `98108b8`) |
| Remote `origin` | `https://github.com/mahitss/Marove.git` (public) |
| Remote `main` | `98108b8587c0e632a1f85eba0b4605428e3175e3` — unchanged by M001.2 |
| Current milestone | M001.2 — Next.js 16.5.2 web scaffold and UI foundation; implemented locally, awaiting independent review |
| Next gated implementation milestone | M001.3 — Go sync server foundation (not started; Go 1.27.5 upgrade required first) |
| License | Omitted pending separate Product Owner decision |

## 2. Toolchain Baseline

Verified during M001.0 discovery on the bootstrap host (2026-12-17); unchanged except where noted:

| Tool | Verified output / version | Notes |
|---|---|---|
| Go | `go version go1.27.0 windows/amd64` | **Below approved Go 1.27.5.** Upgrade queued before M001.3. |
| Node.js | `v24.11.0` | Matches `.nvmrc`; used for M001.2 web scaffold. |
| npm | `11.6.1` | Present; not the approved package manager. |
| pnpm | `12.18.0` | Approved package manager; pinned in `apps/web/package.json` (`packageManager`) and lockfile. |
| Corepack | `0.34.0` | Present. |
| Git | `git version 2.52.0.windows.1` | Author identity configured globally. Repository uses `main`. |
| GitHub CLI | Authenticated as `mahitss` (HTTPS) | Token scopes include `repo`; used for M001.1 remote verification/push. |
| Supabase CLI | Not installed | Decide migration tooling before M001.4. |
| `psql` | Not installed | Decide migration tooling before M001.4. |

## 3. Approved Decisions

| ID | Decision | Status |
|---|---|---|
| D-001 | Relocate the workspace from OneDrive to `C:\dev\marove`; do not touch `C:\Users\pc\OneDrive\Desktop\Marove`. | Approved — executed in M001.1 |
| D-002 | Use `pnpm@12.18.0` as the package manager. | Approved — implemented in M001.2 (`packageManager` field + `apps/web/pnpm-lock.yaml`) |
| D-003 | Target Go `1.27.5`; upgrade local Go from `1.27.0` before M001.3. | Approved — queued |
| D-004 | Initial push to `origin main` is approved for M001.1. | Approved — executed |
| D-005 | M001.1 is baseline-only: exactly 13 files, zero application code, zero scaffolds, zero Go module, zero SQL migrations, zero third-party packages, zero lockfiles. | Approved — executed in M001.1; APPROVED at SHA `98108b8587c0e632a1f85eba0b4605428e3175e3` |
| D-006 | Omit `LICENSE`; licensing is a separate Product Owner decision. | Approved — open decision |
| D-007 | Stack: Next.js 16.5.2 + pnpm 12.18.0 on Vercel Hobby; Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16 on Render Free; Supabase Free PostgreSQL in `db/migrations`; YouTube IFrame Player API client-side. | Approved — recorded in ADR-001 |
| D-008 | Security baseline: pre-upgrade exact Origin middleware + exact `OriginPatterns`; server-side RBAC; `.gitignore` first; public-repo secret rule; RLS defense-in-depth; immutable admin audit logging. | Approved — documented in THREAT-MODEL; enforced in later gates |
| D-009 | M001.2 web foundation: Next.js 16.5.2 App Router under `apps/web` with self-contained pnpm 12.18.0 lockfile; Tailwind CSS v4 + shadcn/ui (`base-nova`, neutral tokens) restyled to a light-only `#ffffff` theme; static landing shell with honest offline status and static `/health` route; `poweredByHeader: false` plus baseline response headers. No backend, auth, YouTube, WebSocket client, or `/admin` code. | Implemented on `feat/m001-2-web-scaffold` — awaiting independent review |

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

- **Status:** `IMPLEMENTED` / locally `VERIFIED` — **AWAITING INDEPENDENT REVIEW** (not merged, not pushed).
- **Branch:** `feat/m001-2-web-scaffold`, started from `main` at `98108b8587c0e632a1f85eba0b4605428e3175e3`.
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
- **Commit SHA / push:** Not embeddable here; recorded in the M001.2 completion report. Feature branch remains local pending review; **not merged into `main`; not pushed** (push not explicitly authorized).
- **Next gate:** M001.2 independent review, then explicit merge/push authorization. M001.3 requires Go `1.27.5` upgrade first.

## 5. Open Risks and Follow-Ups

| ID | Risk / follow-up | Severity | Owner / trigger | Status |
|---|---|---|---|---|
| R-001 | Local Go is `1.27.0`; approved server toolchain is `1.27.5`. | Medium | Upgrade before M001.3; verify `go version`. | Queued |
| R-002 | OneDrive workspace sync conflicts and `.git`/build locking risk. | Mitigated | Relocated to `C:\dev\marove`; original OneDrive folder untouched. | Closed for now |
| R-003 | YouTube IFrame API embedding restrictions, autoplay policies, third-party availability, and quota/terms limits. | Medium | PRD/threat model; refine during audio/web integration gate. | Open |
| R-004 | `coder/websocket` v1.8.16 allows missing Origin and same-Host automatically. | High | Pre-upgrade exact Origin middleware + exact `OriginPatterns`; tests required. | Documented; implement/test in M001.3 |
| R-005 | Free-tier limits/restarts (Render Free, Supabase Free, Vercel Hobby); no uptime SLA. | Medium | Reconnect/snapshot design; re-verify quotas at deploy time. | Open |
| R-006 | `db/migrations` differs from Supabase CLI default; Supabase CLI and `psql` not installed; Go DB driver undecided. | Medium | Follow-up ADR before M001.4. | Open |
| R-007 | Auth/session provider and RBAC role storage not yet selected. | Medium | Follow-up ADR before auth/server implementation. | Open |
| R-008 | Public repository secret exposure risk. | High impact | `.gitignore`, explicit staging, staged secret scan, no server keys in `NEXT_PUBLIC_*`, rotation runbook. | Ongoing |
| R-009 | No `LICENSE` file while repository is public. | Low | Product Owner separate decision. | Open |
| R-010 | Web supporting package pins were not locked. | Low | Locked in `apps/web/pnpm-lock.yaml` during M001.2; review exact pins in D-009/M001.2 entry. | Closed in M001.2 |
| R-011 | Platform Admin audit storage/retention not yet designed. | Medium | Admin audit ADR before admin features. | Open |
| R-012 | ESLint 10.17.0 is outside peer dependency ranges declared by `eslint-plugin-import@2.32.0`, `eslint-plugin-jsx-a11y@6.10.2`, and `eslint-plugin-react@7.37.5`; `pnpm peers check` reports warnings. ESLint 9 is deprecated upstream. | Low | Monitor upstream releases; lint verified passing on current code; revisit dependency versions when plugins support ESLint 10. | Open — accepted for M001.2 |
| R-013 | No Content Security Policy (CSP) yet; only baseline response headers are configured. | Medium | Add a reviewed CSP (including YouTube IFrame requirements where needed) before production release. | Open — later security gate |
| R-014 | Web foundation is not deployed to Vercel and has no automated unit/E2E/a11y test suite yet; verification is lint, typecheck, build, and local static smoke checks only. | Medium | Deploy only with authorization; add tests as features are implemented. | Open |

## 6. Verification Commands

Run from `C:\dev\marove` for M001.2 (branch `feat/m001-2-web-scaffold`):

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
