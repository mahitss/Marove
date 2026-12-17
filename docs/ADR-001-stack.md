# ADR-001: Approved Baseline Stack

- **Status:** Accepted
- **Date:** 2026-12-17
- **Decision owners:** Product Owner / Architect
- **Related documents:** [PRD](PRD.md), [Threat Model](THREAT-MODEL.md), [Engineering Ledger](ENGINEERING-LEDGER.md)

## Context

MAROVE is a real-time synchronized social listening web application that must be built and operated on strictly ₹0-compatible tooling and hosting tiers. It needs a browser frontend, a low-overhead realtime sync server, a managed relational database, and client-side audio/video playback through YouTube. The repository starts empty; M001.1 establishes only the baseline skeleton and governance documents.

## Decision

Adopt the following approved stack.

| Layer | Approved technology | Location | Hosting / cost | Implementation gate |
|---|---|---|---|---|
| Web frontend | **Next.js 16.5.2** (App Router, TypeScript), **Tailwind CSS**, **shadcn/ui**; package manager **pnpm 12.18.0** | `apps/web` | Vercel Hobby — ₹0 | M001.2 |
| Sync server | **Go 1.27.5**, standard library `net/http`, **`github.com/coder/websocket` v1.8.16** | `apps/server` | Render Free — ₹0 | M001.3 |
| Database | **PostgreSQL via Supabase Free** | `db/migrations` | Supabase Free — ₹0 | M001.4 |
| Audio engine | **YouTube IFrame Player API** (client-side) | `apps/web` | YouTube client-side API — ₹0 | With web playback work |
| Source control | Public GitHub repository `https://github.com/mahitss/Marove.git`; local workspace `C:\dev\marove`; default branch `main` | repository root | GitHub — ₹0 | M001.1 |

### Toolchain notes

- Local bootstrap host verified: Node.js `24.11.0`, pnpm `12.18.0`, npm `11.6.1`, Git `2.52.0.windows.1`, Go `1.27.0`.
- **Go 1.27.5 is required before M001.3.** Upgrading the local Go toolchain from `1.27.0` to `1.27.5` is an approved, queued prerequisite. This does not block M001.1, which contains no Go code or module.
- Node.js `24.11.0` is pinned in `.nvmrc` and satisfies the approved Next.js 16.5.2 toolchain requirements.
- pnpm `12.18.0` is the approved package manager. It will be pinned via `packageManager` when `apps/web/package.json` is created in M001.2; no npm/yarn lockfiles are permitted.
- No third-party packages or lockfiles are introduced in M001.1.

### Server dependency policy

- Prefer the Go standard library.
- The single approved WebSocket dependency is `github.com/coder/websocket` at `v1.8.16`. Its module has no external dependencies (verified during M001.0 discovery).
- Do not introduce `github.com/gorilla/websocket` or `golang.org/x/net/websocket`.
- Database access from Go will require a driver or client decision (for example `pgx` versus another access strategy). That choice is **not yet approved** and requires a follow-up ADR before M001.4. The "zero dependencies" statement applies to the HTTP/WebSocket transport core, not an unreviewed database driver.
- Any new runtime dependency requires an update to this ADR (or a new ADR) and the Engineering Ledger.

### Frontend notes

- Next.js 16.5.2 App Router with TypeScript, Tailwind CSS, and shadcn/ui.
- Exact supporting pins and generated scaffold files will be reviewed in M001.2. Discovery verified that the official `create-next-app@16.5.2` template targets React `19.3.1`, TypeScript `^5`, and Tailwind CSS `4.3.3`; the M001.2 gate must use the reviewed scaffold output rather than silently drifting to different majors.
- Audio playback uses the YouTube IFrame Player API on the client. No server-side media hosting or extraction is permitted.

### Database notes

- PostgreSQL is provided by Supabase Free.
- Migrations live under `db/migrations` as forward-only SQL.
- RLS is required as defense-in-depth on exposed tables.
- Supabase CLI convention normally uses `supabase/migrations`; alignment with `db/migrations` and the migration runner/CI workflow will be decided before M001.4 (see Open Items).

## Rejected Alternatives

| Alternative | Decision | Rationale |
|---|---|---|
| **`github.com/gorilla/websocket`** | Rejected | The approved architecture standardizes on `coder/websocket`; adding a second WebSocket stack would expand the dependency and security review surface without an approved need. |
| **`golang.org/x/net/websocket`** | Rejected | Deprecated WebSocket package; not suitable for new production-oriented code. |
| **Node.js sync server** | Rejected | Go was selected for the realtime hub because it provides a small static binary, strong concurrency primitives, and a minimal-dependency `net/http` + `coder/websocket` stack suitable for Render Free. Node.js remains the frontend runtime only. |
| **Paid realtime/hosting platforms** | Rejected | Violates the strict ₹0 budget constraint. |
| **WebSocket library with avoidable transitive dependencies** | Rejected | `coder/websocket` covers the required server functionality with zero external modules. |
| **Multiple package managers / lockfiles** | Rejected | pnpm 12.18.0 is the approved package manager; mixed lockfiles create non-reproducible installs. |

## Consequences

### Positive

- Strict ₹0 hosting and tooling footprint.
- Minimal server dependency surface: Go standard library plus `coder/websocket` for the sync transport.
- A single language for realtime concurrency and a strongly typed TypeScript frontend.
- Independent deployment of web (Vercel) and sync server (Render), with managed PostgreSQL (Supabase).
- Explicit security baseline: Origin validation, server-side RBAC, RLS, and admin audit requirements are captured before code exists.

### Negative and trade-offs

- Two toolchains (Node/pnpm and Go) must be maintained.
- The local Go toolchain must be upgraded to `1.27.5` before M001.3.
- Render Free restarts and WebSocket disconnects require reconnect/resync logic rather than assuming persistent in-memory state.
- Free tiers provide no SLA and impose limits that must be re-verified at deployment time.
- YouTube IFrame availability, embedding restrictions, and autoplay policies are outside MAROVE's control.
- `db/migrations` differs from Supabase CLI defaults until tooling is decided.
- Database access from Go will likely add a reviewed dependency later; the transport core remains minimal.

## Guardrails and Acceptance Criteria

1. **No secrets in Git.** `.gitignore` is created before staging; explicit-file staging and secret scanning are mandatory. Server-only secrets never use the `NEXT_PUBLIC_` prefix.
2. **Strict WebSocket Origin handling.** Every WebSocket endpoint uses explicit pre-upgrade Origin validation plus exact `OriginPatterns` defense-in-depth. No `InsecureSkipVerify`; no wildcard origins. See [THREAT-MODEL.md](THREAT-MODEL.md).
3. **Server-side RBAC.** Guest, Listener, Host/DJ, and Platform Admin permissions are enforced on the server, default deny, with room-scoped ownership checks.
4. **Database defense-in-depth.** RLS is enabled on exposed tables; privileged keys remain server-side; admin actions generate immutable audit records.
5. **No premature implementation.** M001.1 contains zero application code, zero scaffolds, zero Go modules, zero SQL migrations, zero third-party packages, and zero lockfiles.
6. **Free-tier honesty.** No architecture or product claim may assume paid-tier uptime or quotas that do not exist.
7. **License omitted** pending a separate Product Owner decision.

## Open Follow-Up Decisions

- Authentication/session provider and token strategy (follow-up ADR).
- Go database driver/access layer and migration execution workflow (before M001.4).
- Sync protocol details: revisioning, clock strategy, drift tolerance, command idempotency.
- Platform Admin capabilities and immutable audit storage design (before admin features).
- Exact supporting web package pins at scaffold review in M001.2.
