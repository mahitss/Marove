# MAROVE

MAROVE is a real-time synchronized social listening web application. A Host/DJ runs a shared listening room, listeners tune in together, and playback state plus lightweight social interactions stay aligned in real time. Audio/video playback runs client-side through the YouTube IFrame Player API.

> **Current status: M001.3 Go sync server foundation (local, pending review).** `main` contains the merged M001.2 web foundation (`1228ae7`): the Next.js 16.5.2 App Router scaffold, a pure-white landing shell, and a static `/health` route under `apps/web`. `apps/server` now contains the standalone Go 1.27.5 sync server (HTTP `/healthz`, Origin-protected WebSocket `/ws`, in-memory rooms, time sync, host-authorized playback sync, and graceful shutdown) on `feat/m001-3-go-sync-hub` pending independent review. The database (`db/migrations`), authentication, YouTube playback, and browser WebSocket client are **not** implemented yet.

## Hosting Topology (₹0 Tiers)

| Layer | Planned platform / tier | Cost | Notes |
|---|---|---|---|
| Web app (`apps/web`) | Vercel Hobby | ₹0 | Next.js 16.5.2 (App Router, TypeScript) + Tailwind CSS + shadcn/ui + pnpm 12.18.0. Web foundation implemented in M001.2; not deployed. |
| Sync server (`apps/server`) | Render Free | ₹0 | Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16. Implemented in M001.3 (local branch, pending review); not deployed. |
| Database (`db/migrations`) | Supabase Free (PostgreSQL) | ₹0 | Managed PostgreSQL. RLS is required as defense-in-depth. Planned for M001.4. |
| Audio engine | YouTube IFrame Player API | ₹0 | Runs entirely client-side; subject to YouTube embedding rules, availability, and quotas. |

Free tiers do not provide an uptime SLA. Render Free can spin down or restart services, Supabase Free has resource and inactivity limits, and Vercel Hobby is subject to usage and fair-use limits. See [docs/PRD.md](docs/PRD.md) and [docs/ADR-001-stack.md](docs/ADR-001-stack.md).

## Monorepo Layout

```text
marove/
├── .editorconfig
├── .env.example
├── .gitattributes
├── .gitignore
├── .nvmrc
├── README.md
├── apps/
│   ├── server/          # Go 1.27.5 sync server foundation (M001.3; local, pending review)
│   └── web/             # Next.js 16.5.2 App Router web foundation (M001.2; merged)
├── db/
│   └── migrations/      # Forward-only PostgreSQL migrations (M001.4; placeholder)
└── docs/
    ├── ADR-001-stack.md
    ├── ENGINEERING-LEDGER.md
    ├── PRD.md
    └── THREAT-MODEL.md
```

- Local workspace: `C:\dev\marove` (outside OneDrive, by approved M001.1 decision).
- Remote: `https://github.com/mahitss/Marove.git` (public repository; default branch `main`).

## Prerequisites

| Tool | Version | Status |
|---|---|---|
| Git | 2.52.0.windows.1 (verified on bootstrap host) | Required now. |
| Node.js | 24.11.0, pinned in `.nvmrc` | Verified on bootstrap host. Required for the web app. |
| pnpm | 12.18.0 | Approved package manager, pinned via `packageManager` in `apps/web/package.json`; lockfile `apps/web/pnpm-lock.yaml`. |
| Go | 1.27.5 | `apps/server/go.mod` pins Go 1.27.5 and module commands auto-select it via `GOTOOLCHAIN=auto`. The bootstrap host's global install is still 1.27.0; a system-wide upgrade is pending. |
| GitHub CLI | Optional | Used for repository authentication if needed; Git over HTTPS is sufficient. |

## Web App (`apps/web`)

The web app is self-contained for now (`apps/web/package.json` + `apps/web/pnpm-lock.yaml`). No root workspace package or lockfile exists yet. From `apps/web`:

```powershell
pnpm install --frozen-lockfile
pnpm dev
pnpm lint
pnpm typecheck
pnpm build
pnpm start
```

- `pnpm dev` serves `http://localhost:3000`.
- Static routes: `/` (MAROVE landing shell) and `/health` (static web-shell status; does not test the sync server or database).
- The landing shell shows an honest offline status for the sync engine. No backend connection, auth, playback, or WebSocket connection is wired into the web app yet.
- Equivalent explicit typecheck command: `pnpm exec tsc --noEmit`.

## Sync Server (`apps/server`)

The sync server is a self-contained Go module (`github.com/mahitss/Marove/apps/server`) with one dependency beyond the standard library: `github.com/coder/websocket v1.8.16`. From `apps/server`:

```powershell
go version   # go1.27.5 via go.mod toolchain selection
gofmt -l .
go vet ./...
go test -v -race ./...
go build -o marove.exe ./cmd/marove
```

- **Environment:** `APP_ENV` (`development` or `production`, required); `PORT` (default `8080`); `ALLOWED_ORIGINS` (required comma-separated exact origins such as `https://app.example.com`). Production accepts `https://` origins only; `http://` is accepted only for `localhost`/`127.0.0.1` in development. Invalid, empty, malformed, duplicate, or wildcard values fail startup.
- **Endpoints:** `GET /healthz` returns `{"status":"ok"}`. `GET /ws` is a WebSocket endpoint protected by pre-upgrade exact Origin middleware plus exact `OriginPatterns`; missing, duplicate, malformed, or non-allowlisted `Origin` headers are rejected with `403`, and `OriginPatterns` alone is never trusted.
- **Protocol:** `time:ping` → `time:pong`; `room:join` joins/creates an in-memory room and returns `room:state`; the first joiner is the temporary host; only the host may send `playback:control` (`play|pause|seek`), which broadcasts `playback:sync` with a future `startAtServerTs`; non-hosts receive `error:forbidden`; empty rooms are deleted on disconnect.
- **Not yet implemented:** persistence, authenticated identity/session management, full RBAC, rate limiting, heartbeat keepalive, deployment, and the browser WebSocket client. State is intentionally ephemeral for this milestone.
- **Race tests on Windows** require `CGO_ENABLED=1` and a GCC with `cc1` on `PATH` (on the bootstrap host, prepend `C:\Users\pc\w64devkit\w64devkit\bin`).

## Security Summary

- **Secret hygiene:** [`.gitignore`](.gitignore) is committed first and blocks `.env*`, credentials, private keys, tokens, local Supabase/Vercel state, dependencies, build artifacts, Go binaries, logs, and OS/editor files. Only non-secret templates such as `.env.example` are allowed. The repository is public, so any accidentally committed secret must be treated as permanently compromised.
- **No server secrets in the browser:** server-only values (`DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, and any service-role key) must **never** use the `NEXT_PUBLIC_` prefix. Next.js inlines `NEXT_PUBLIC_*` values into client bundles.
- **WebSocket origin policy:** the sync server enforces a pre-upgrade exact Origin allowlist middleware plus exact `OriginPatterns` as defense-in-depth, with no wildcard and no `InsecureSkipVerify`. `Host` and `X-Forwarded-Host` are never trusted for origin decisions. Origin validation is CSRF protection, not authentication.
- **Server-side RBAC:** Guest, Listener, Host/DJ, and Platform Admin permissions must be enforced on the server with default-deny behavior, and client-supplied roles must never be trusted. M001.3 enforces connection-bound temporary host authority for `playback:control`; full authenticated RBAC is a later gate.
- **Database defense-in-depth:** RLS will be enabled on exposed tables, and privileged/admin actions will produce immutable audit records. See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
- **Web shell hygiene:** `next.config.ts` disables `X-Powered-By` and adds baseline response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`). The shell reads no server environment variables. A Content Security Policy is deferred to a later security milestone.

## Documentation

- [Product Requirements Document](docs/PRD.md) — problem, personas, synchronized listening flows, roles, non-goals, and free-tier/YouTube constraints.
- [ADR-001: Approved Baseline Stack](docs/ADR-001-stack.md) — approved technologies, rejected alternatives, and consequences.
- [Threat Model](docs/THREAT-MODEL.md) — trust boundaries, RBAC matrix, WebSocket origin controls, secret handling, RLS, rate limiting, and admin audit logging.
- [Engineering Ledger](docs/ENGINEERING-LEDGER.md) — milestone decisions, toolchain baseline, risks, and verification evidence.

## License

No `LICENSE` file is included. Licensing is pending a separate Product Owner decision.
