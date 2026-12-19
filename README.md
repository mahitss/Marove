# MAROVE

MAROVE is a real-time synchronized social listening web application. A Host/DJ runs a shared listening room, listeners tune in together, and playback state plus lightweight social interactions stay aligned in real time. Audio/video playback runs client-side through the YouTube IFrame Player API.

> **Current status: M002.1 Web sync client, live room UI & YouTube player (local, pending review).** `main` contains the merged M001.3 Go sync server (`9377f12`): HTTP `/healthz`, Origin-protected WebSocket `/ws`, in-memory rooms, time sync, host-authoritative playback sync, and graceful shutdown. Branch `feat/m002-1-web-sync-room` (local, pending independent review) wires the Next.js 16.5.2 web app to that server with a typed WebSocket sync client, NTP-style clock calibration, a YouTube IFrame player with drift correction, an honest home page, and a live two-column `/room/[code]` studio. The database (`db/migrations`), authentication, and full RBAC are **not** implemented yet.

## Hosting Topology (₹0 Tiers)

| Layer | Planned platform / tier | Cost | Notes |
|---|---|---|---|
| Web app (`apps/web`) | Vercel Hobby | ₹0 | Next.js 16.5.2 (App Router, TypeScript) + Tailwind CSS + shadcn/ui + pnpm 12.18.0. M002.1 sync client, live room UI, and YouTube player implemented on `feat/m002-1-web-sync-room`; not deployed. |
| Sync server (`apps/server`) | Render Free | ₹0 | Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16. Implemented in M001.3 and merged into `main` at `9377f12`; not deployed. |
| Database (`db/migrations`) | Supabase Free (PostgreSQL) | ₹0 | Managed PostgreSQL. RLS is required as defense-in-depth. Planned for M001.4. |
| Audio engine | YouTube IFrame Player API | ₹0 | Runs entirely client-side via the official IFrame API wrapper added in M002.1; subject to YouTube embedding rules, availability, autoplay policies, and quotas. |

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
│   ├── server/          # Go 1.27.5 sync server (M001.3; merged into main)
│   └── web/             # Next.js 16.5.2 web app with live sync room (M002.1; local branch)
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
pnpm test
pnpm lint
pnpm typecheck
pnpm build
pnpm start
```

- `pnpm dev` serves `http://localhost:3000`; `pnpm start` serves the production build after `pnpm build`.
- **Configuration:** set `NEXT_PUBLIC_SYNC_URL` to the sync server WebSocket URL (for example `ws://localhost:8080/ws` in `apps/web/.env.local`, which is git-ignored, or in the process environment). Only `ws://` and `wss://` URLs without credentials, query, or fragment are accepted. Because Next.js inlines `NEXT_PUBLIC_*` at build time, set it before `pnpm build`/`pnpm start`. If unset or unreachable, the UI shows an honest unconfigured/offline state rather than failing silently.
- **Routes:** `/` provides honest Create Room (generates a valid code and navigates), Join with Code (normalized/validated code → navigate), and a live `GET /healthz` reachability badge with Re-check. `/room/[code]` is the live two-column studio: YouTube player + telemetry badge (`Synced · Nms RTT`) + Host/Listener badge + host-only Play/Pause/Seek and YouTube URL loader on the left, and connection state + participant list on the right. `/health` remains a static web-shell status page.
- **Sync client:** native browser WebSocket, no added runtime dependency. After `session:ready` the client joins the room and sends three `time:ping` probes, selects the lowest-RTT sample, and computes the server clock offset. Unexpected disconnects retry with bounded exponential backoff (500 ms → 8000 ms, max 5 attempts); unmount tears down with `socket.close()`. Host/listener UI role derives strictly from the server-assigned session ID matching `room:state.hostId`; the server remains authoritative for every playback command.
- **YouTube playback:** official IFrame Player API script loaded client-side on demand. Only strict 11-character YouTube video IDs (`[A-Za-z0-9_-]{11}`) are accepted from URLs/IDs, validated on both client and server, and passed to the player; arbitrary user URLs are never rendered in an iframe. Scheduled playback uses the calibrated server clock, and a drift check runs every ~3 seconds, seeking when drift exceeds 250 ms. Browser autoplay blocks surface an explicit activation button.
- **Unit tests:** `pnpm test` runs Node's test runner over pure helpers (`lib/env.ts`, `lib/ntp.ts`, `lib/playback.ts`, `lib/room-code.ts`, `lib/sync-protocol.ts`, `lib/youtube.ts`).
- **Not yet implemented:** authentication, persisted rooms, full RBAC, deployment, and a Content Security Policy.

### Two-Terminal Local Development

Run the Go sync server and the Next.js web app in two terminals:

```powershell
# Terminal 1 — from C:\dev\marove\apps\server
$env:APP_ENV = 'development'
$env:ALLOWED_ORIGINS = 'http://localhost:3000'
$env:PORT = '8080'

# Required for signed-in rooms (WS tickets) and the admin API. Set these from
# your untracked local environment; never commit credentials.
# Without DATABASE_URL the server starts in DB-less ephemeral mode (`db=false`),
# POST /v1/auth/ws-ticket returns 501 "endpoint not configured", and the web
# room falls back to guest read-only even when the browser is signed in.
$env:DATABASE_URL = '<Supabase Postgres runtime connection string>'
$env:SUPABASE_JWKS_URL = 'https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json'
$env:SUPABASE_JWT_AUDIENCE = 'authenticated'
$env:SUPABASE_JWT_ISSUER = 'https://<project-ref>.supabase.co/auth/v1'

go run ./cmd/marove
```

Check the startup log: it must report `db=true`. If it reports `db=false`, the auth configuration above is missing.

```powershell
# Terminal 2 — from C:\dev\marove\apps\web
Set-Content .env.local 'NEXT_PUBLIC_SYNC_URL=ws://localhost:8080/ws'
pnpm install --frozen-lockfile
pnpm build
pnpm start
# Development alternative: pnpm dev
```

Open `http://localhost:3000`, click **Create Room**, then open a second browser tab at the same `/room/<code>` URL as a listener. Close the tabs to clean up; remove `apps/web/.env.local` when finished (it must never be committed).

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
- **Endpoints:** `GET /healthz` returns `{"status":"ok"}`. As a minimal additive M002.1 change, it echoes `Access-Control-Allow-Origin` and `Vary: Origin` only when the request carries exactly one exact-allowlisted `Origin`, so the browser home page can read health directly without a wildcard. `GET /ws` is a WebSocket endpoint protected by pre-upgrade exact Origin middleware plus exact `OriginPatterns`; missing, duplicate, malformed, or non-allowlisted `Origin` headers are rejected with `403`, and `OriginPatterns` alone is never trusted.
- **Protocol:** `time:ping` → `time:pong`; `session:ready` carries the server-assigned client ID; `room:join` joins/creates an in-memory room and returns `room:state`; the first joiner is the temporary host; only the host may send `playback:control` (`play|pause|seek` with finite non-negative `position`), which broadcasts `playback:sync` with a future `startAtServerTs`; non-hosts receive `error:forbidden`; empty rooms are deleted on disconnect and the earliest remaining member is promoted when the host leaves.
- **M002.1 additive video selection:** because the original protocol had no way to share a YouTube selection, `playback:control`, `PlaybackState`, and `playback:sync` gained an optional `videoId` field (`omitempty`). The server validates it as an exact 11-character YouTube ID (`invalid_video_id` otherwise), stores it on the room, preserves the stored ID when later controls omit it, and includes it in snapshots/broadcasts. The host loads a video by sending `playback:control` with `action: "pause"`, `position: 0`, and `videoId`. Existing message types and clients that omit the field remain compatible. The Home `/healthz` CORS header above is the only other M002.1 server change.
- **Not yet implemented:** persistence, authenticated identity/session management, full RBAC, rate limiting, heartbeat keepalive, and deployment. State is intentionally ephemeral for this milestone.
- **Race tests on Windows** require `CGO_ENABLED=1` and a GCC with `cc1` on `PATH` (on the bootstrap host, prepend `C:\Users\pc\w64devkit\w64devkit\bin`).

## Security Summary

- **Secret hygiene:** [`.gitignore`](.gitignore) is committed first and blocks `.env*`, credentials, private keys, tokens, local Supabase/Vercel state, dependencies, build artifacts, Go binaries, logs, and OS/editor files. Only non-secret templates such as `.env.example` are allowed. The repository is public, so any accidentally committed secret must be treated as permanently compromised.
- **No server secrets in the browser:** server-only values (`DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, and any service-role key) must **never** use the `NEXT_PUBLIC_` prefix. Next.js inlines `NEXT_PUBLIC_*` values into client bundles.
- **WebSocket origin policy:** the sync server enforces a pre-upgrade exact Origin allowlist middleware plus exact `OriginPatterns` as defense-in-depth, with no wildcard and no `InsecureSkipVerify`. `Host` and `X-Forwarded-Host` are never trusted for origin decisions. Origin validation is CSRF protection, not authentication.
- **Server-side RBAC:** Guest, Listener, Host/DJ, and Platform Admin permissions must be enforced on the server with default-deny behavior, and client-supplied roles must never be trusted. The server enforces connection-bound temporary host authority for `playback:control` (M001.3) and validates the additive `videoId` field (M002.1); the web room derives its Host/Listener badge strictly from the server-assigned session ID matching `room:state.hostId`. Full authenticated RBAC is a later gate.
- **Database defense-in-depth:** RLS will be enabled on exposed tables, and privileged/admin actions will produce immutable audit records. See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
- **Web shell hygiene:** `next.config.ts` disables `X-Powered-By` and adds baseline response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`). The browser reads only the public `NEXT_PUBLIC_SYNC_URL`; no server secrets use the `NEXT_PUBLIC_` prefix. Only validated 11-character YouTube video IDs reach the player, and raw user URLs are never rendered in an iframe. A Content Security Policy (including YouTube IFrame requirements) is deferred to a later security milestone.

## Documentation

- [Product Requirements Document](docs/PRD.md) — problem, personas, synchronized listening flows, roles, non-goals, and free-tier/YouTube constraints.
- [ADR-001: Approved Baseline Stack](docs/ADR-001-stack.md) — approved technologies, rejected alternatives, and consequences.
- [Threat Model](docs/THREAT-MODEL.md) — trust boundaries, RBAC matrix, WebSocket origin controls, secret handling, RLS, rate limiting, and admin audit logging.
- [Engineering Ledger](docs/ENGINEERING-LEDGER.md) — milestone decisions, toolchain baseline, risks, and verification evidence.

## License

No `LICENSE` file is included. Licensing is pending a separate Product Owner decision.
