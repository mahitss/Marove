# MAROVE

MAROVE is a real-time synchronized social listening web application. A Host/DJ runs a shared listening room, listeners tune in together, and playback state plus lightweight social interactions stay aligned in real time. Audio/video playback runs client-side through the YouTube IFrame Player API.

> **Current status: M001.2 web foundation.** `apps/web` contains the Next.js 16.5.2 App Router scaffold, a pure-white landing shell, and a static `/health` route. The sync server (`apps/server`), database (`db/migrations`), authentication, playback, and WebSocket client are **not** implemented yet. The M001.2 work sits on `feat/m001-2-web-scaffold` pending independent review before merge to `main`.

## Hosting Topology (₹0 Tiers)

| Layer | Planned platform / tier | Cost | Notes |
|---|---|---|---|
| Web app (`apps/web`) | Vercel Hobby | ₹0 | Next.js 16.5.2 (App Router, TypeScript) + Tailwind CSS + shadcn/ui + pnpm 12.18.0. Web foundation implemented in M001.2; not deployed. |
| Sync server (`apps/server`) | Render Free | ₹0 | Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16. Planned for M001.3. |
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
│   ├── server/          # Go 1.27.5 sync server (M001.3; placeholder)
│   └── web/             # Next.js 16.5.2 App Router web foundation (M001.2)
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
| Go | 1.27.5 | **Required before M001.3.** Bootstrap host currently has Go 1.27.0; the upgrade is queued before server scaffolding. |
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
- The landing shell shows an honest offline status for the sync engine. No backend, auth, playback, or WebSocket connection exists yet.
- Equivalent explicit typecheck command: `pnpm exec tsc --noEmit`.

## Security Summary

- **Secret hygiene:** [`.gitignore`](.gitignore) is committed first and blocks `.env*`, credentials, private keys, tokens, local Supabase/Vercel state, dependencies, build artifacts, Go binaries, logs, and OS/editor files. Only non-secret templates such as `.env.example` are allowed. The repository is public, so any accidentally committed secret must be treated as permanently compromised.
- **No server secrets in the browser:** server-only values (`DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, and any service-role key) must **never** use the `NEXT_PUBLIC_` prefix. Next.js inlines `NEXT_PUBLIC_*` values into client bundles.
- **WebSocket origin policy:** the sync server will use an explicit pre-upgrade Origin allowlist middleware plus exact `OriginPatterns` as defense-in-depth, with no wildcard and no `InsecureSkipVerify`. Origin validation is CSRF protection, not authentication.
- **Server-side RBAC:** Guest, Listener, Host/DJ, and Platform Admin permissions are enforced on the server with default-deny behavior. Client-supplied roles are never trusted.
- **Database defense-in-depth:** RLS will be enabled on exposed tables, and privileged/admin actions will produce immutable audit records. See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).
- **Web shell hygiene:** `next.config.ts` disables `X-Powered-By` and adds baseline response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`). The shell reads no server environment variables. A Content Security Policy is deferred to a later security milestone.

## Documentation

- [Product Requirements Document](docs/PRD.md) — problem, personas, synchronized listening flows, roles, non-goals, and free-tier/YouTube constraints.
- [ADR-001: Approved Baseline Stack](docs/ADR-001-stack.md) — approved technologies, rejected alternatives, and consequences.
- [Threat Model](docs/THREAT-MODEL.md) — trust boundaries, RBAC matrix, WebSocket origin controls, secret handling, RLS, rate limiting, and admin audit logging.
- [Engineering Ledger](docs/ENGINEERING-LEDGER.md) — milestone decisions, toolchain baseline, risks, and verification evidence.

## License

No `LICENSE` file is included. Licensing is pending a separate Product Owner decision.
