# MAROVE — Engineering Ledger

- **Purpose:** Single source of truth for milestone status, approved decisions, toolchain baseline, open risks, and verification evidence.
- **Last updated:** 2026-12-17 (M001.1)
- **Related documents:** [PRD](PRD.md), [ADR-001](ADR-001-stack.md), [Threat Model](THREAT-MODEL.md)

> Note: A commit cannot contain its own SHA. The M001.1 commit SHA and post-push remote verification are recorded in the M001.1 completion report and can be appended in the next documentation update.

## 1. Current Repository State

| Item | Value |
|---|---|
| Local workspace | `C:\dev\marove` (relocated outside OneDrive by approved decision) |
| Original OneDrive directory | `C:\Users\pc\OneDrive\Desktop\Marove` — left untouched and empty |
| Branch | `main` |
| Remote `origin` | `https://github.com/mahitss/Marove.git` (public, empty before M001.1) |
| Current milestone | M001.1 — baseline bootstrap implemented; awaiting independent review |
| Next gated implementation milestone | M001.2 — Next.js 16.5.2 web scaffold (not started) |
| License | Omitted pending separate Product Owner decision |

## 2. Toolchain Baseline

Verified during M001.0 discovery on the bootstrap host (2026-12-17):

| Tool | Verified output / version | Notes |
|---|---|---|
| Go | `go version go1.27.0 windows/amd64` | **Below approved Go 1.27.5.** Upgrade queued before M001.3. |
| Node.js | `v24.11.0` | Matches `.nvmrc`; satisfies Next.js 16.5.2 and shadcn CLI engine requirements verified in discovery. |
| npm | `11.6.1` | Present; not the approved package manager. |
| pnpm | `12.18.0` | Approved package manager; pin in M001.2. |
| Corepack | `0.34.0` | Present. |
| Git | `git version 2.52.0.windows.1` | Author identity configured globally. `init.defaultBranch` unset; repository initialized explicitly with `-b main`. |
| GitHub CLI | Authenticated as `mahitss` (HTTPS) | Token scopes include `repo`; used only for remote verification/push. |
| Supabase CLI | Not installed | Decide migration tooling before M001.4. |
| `psql` | Not installed | Decide migration tooling before M001.4. |

Remote verification before M001.1: GitHub API reported public repository, default branch `main`, size `0`; `git ls-remote` advertised no refs.

## 3. Approved Decisions

| ID | Decision | Status |
|---|---|---|
| D-001 | Relocate the workspace from OneDrive to `C:\dev\marove`; do not touch `C:\Users\pc\OneDrive\Desktop\Marove`. | Approved — executed in M001.1 |
| D-002 | Use `pnpm@12.18.0` as the package manager. | Approved — effective M001.2 |
| D-003 | Target Go `1.27.5`; upgrade local Go from `1.27.0` before M001.3. | Approved — queued |
| D-004 | Initial push to `origin main` is approved for M001.1. | Approved — executed after commit |
| D-005 | M001.1 is baseline-only: exactly 13 files, zero application code, zero scaffolds, zero Go module, zero SQL migrations, zero third-party packages, zero lockfiles. | Approved — executed in M001.1 |
| D-006 | Omit `LICENSE`; licensing is a separate Product Owner decision. | Approved — open decision |
| D-007 | Stack: Next.js 16.5.2 + pnpm 12.18.0 on Vercel Hobby; Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16 on Render Free; Supabase Free PostgreSQL in `db/migrations`; YouTube IFrame Player API client-side. | Approved — recorded in ADR-001 |
| D-008 | Security baseline: pre-upgrade exact Origin middleware + exact `OriginPatterns`; server-side RBAC; `.gitignore` first; public-repo secret rule; RLS defense-in-depth; immutable admin audit logging. | Approved — documented in THREAT-MODEL; enforced in later gates |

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

- **Status:** IMPLEMENTED — AWAITING INDEPENDENT REVIEW.
- **Scope executed:** Created empty workspace `C:\dev\marove`; initialized Git (`git init -b main`); added `origin`; created exactly the approved 13 baseline files; staged explicit paths; verified ignore rules, staged secret scan, and commit content; committed `chore(bootstrap): initialize Marove repository baseline`; pushed `main` to `origin` (approved).
- **Created files (13):**
  - `.editorconfig`
  - `.env.example`
  - `.gitattributes`
  - `.gitignore`
  - `.nvmrc`
  - `README.md`
  - `apps/server/.gitkeep`
  - `apps/web/.gitkeep`
  - `db/migrations/.gitkeep`
  - `docs/ADR-001-stack.md`
  - `docs/ENGINEERING-LEDGER.md`
  - `docs/PRD.md`
  - `docs/THREAT-MODEL.md`
- **Not created (intentional):** application source, Next.js scaffold, `package.json`, lockfiles, `go.mod`, Go code, SQL migrations, `LICENSE`, CI workflows.
- **Secret hygiene evidence (pre-commit):**
  - `.gitignore` created and verified before staging any other file.
  - `.env`, `.env.local`, `apps/web/.env.local`, and `apps/server/.env.production` matched ignore rules.
  - `.env.example` confirmed not ignored (`git check-ignore .env.example` exits 1; `git check-ignore -v` reports a negated `!` rule).
  - Staged-content secret-pattern scan returned zero matches; `.env.example` contains only the 9 approved keys with empty values.
- **Commit SHA / push verification:** Not embeddable here; recorded in the M001.1 completion report and `git log -1`. Push to `origin main` approved and verified via remote ref lookup; see completion report for exact stdout.
- **Next gate:** STOP and await M001.1 independent review before M001.2.

## 5. Open Risks and Follow-Ups

| ID | Risk / follow-up | Severity | Owner / trigger | Status |
|---|---|---|---|---|
| R-001 | Local Go is `1.27.0`; approved server toolchain is `1.27.5`. | Medium | Upgrade before M001.3; verify `go version`. | Queued |
| R-002 | OneDrive workspace sync conflicts and `.git`/build locking risk. | Mitigated | Relocated to `C:\dev\marove`; original OneDrive folder untouched. | Closed for now; verify original remains empty |
| R-003 | YouTube IFrame API embedding restrictions, autoplay policies, third-party availability, and quota/terms limits. | Medium | PRD/threat model; refine during web/audio gate. | Open |
| R-004 | `coder/websocket` v1.8.16 allows missing Origin and same-Host automatically. | High | Pre-upgrade exact Origin middleware + exact `OriginPatterns`; tests required. | Documented; implement/test in M001.3 |
| R-005 | Free-tier limits/restarts (Render Free, Supabase Free, Vercel Hobby); no uptime SLA. | Medium | Reconnect/snapshot design; re-verify quotas at deploy time. | Open |
| R-006 | `db/migrations` differs from Supabase CLI default; Supabase CLI and `psql` not installed; Go DB driver undecided. | Medium | Follow-up ADR before M001.4. | Open |
| R-007 | Auth/session provider and RBAC role storage not yet selected. | Medium | Follow-up ADR before auth/server implementation. | Open |
| R-008 | Public repository secret exposure risk. | High impact | `.gitignore`, explicit staging, staged secret scan, prefixed-key prohibition, rotation runbook. | Ongoing |
| R-009 | No `LICENSE` file while repository is public. | Low | Product Owner separate decision. | Open |
| R-010 | Web supporting package pins (React/TypeScript/Tailwind/shadcn) not yet locked; lockfile does not exist. | Low | Review exact scaffold output in M001.2. | Open until M001.2 |
| R-011 | Platform Admin audit storage/retention not yet designed. | Medium | Admin audit ADR before admin features. | Open |

## 6. Verification Commands for This Baseline

Run from `C:\dev\marove`:

```powershell
git check-ignore -v .env .env.local apps/web/.env.local apps/server/.env.production
git check-ignore -v .env.example   # reports negated rule; see note below
git check-ignore .env.example      # must exit 1 (not ignored)
git status --short
git log -1 --stat
```

Note: with `git check-ignore -v`, Git exits 0 when a negated rule matches and prints the rule prefixed with `!`; the separate `git check-ignore .env.example` command exits 1, confirming the file is not ignored.
