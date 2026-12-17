# MAROVE

MAROVE is a real-time synchronized social listening web application. A Host/DJ runs a shared listening room, listeners tune in together, and playback state plus lightweight social interactions stay aligned in real time. Audio/video playback runs client-side through the YouTube IFrame Player API.

> **Current status: M001.1 repository baseline only.** This repository intentionally contains no application code, no Next.js scaffold, no Go module, no SQL migrations, no third-party packages, and no lockfiles yet. Implementation starts after independent review and approval of later milestones.

## Hosting Topology (₹0 Tiers)

| Layer | Planned platform / tier | Cost | Notes |
|---|---|---|---|
| Web app (`apps/web`) | Vercel Hobby | ₹0 | Next.js 16.5.2 (App Router, TypeScript) + Tailwind CSS + shadcn/ui. Scaffold planned for M001.2. |
| Sync server (`apps/server`) | Render Free | ₹0 | Go 1.27.5 + `net/http` + `github.com/coder/websocket` v1.8.16. Planned for M001.3. |
| Database (`db/migrations`) | Supabase Free (PostgreSQL) | ₹0 | Managed PostgreSQL. RLS is required as defense-in-depth. |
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
│   ├── server/          # Go 1.27.5 sync server (M001.3)
│   └── web/             # Next.js 16.5.2 App Router frontend (M001.2)
├── db/
│   └── migrations/      # Forward-only PostgreSQL migrations (M001.4)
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
| Node.js | 24.11.0, pinned in `.nvmrc` | Verified on bootstrap host. Required for M001.2. |
| pnpm | 12.18.0 | Approved package manager and verified on bootstrap host. Will be pinned through `packageManager` in `apps/web/package.json` during M001.2. |
| Go | 1.27.5 | **Required before M001.3.** Bootstrap host currently has Go 1.27.0; the upgrade is queued before server scaffolding. |
| GitHub CLI | Optional | Used for repository authentication if needed; Git over HTTPS is sufficient. |

No application install or build commands exist yet. M001.2 will introduce the web scaffold and lockfile; M001.3 will introduce `apps/server/go.mod`.

## Security Summary

- **Secret hygiene:** [`.gitignore`](.gitignore) is committed first and blocks `.env*`, credentials, private keys, tokens, local Supabase/Vercel state, dependencies, build artifacts, Go binaries, logs, and OS/editor files. Only non-secret templates such as `.env.example` are allowed. The repository is public, so any accidentally committed secret must be treated as permanently compromised.
- **No server secrets in the browser:** server-only values (`DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, and any service-role key) must **never** use the `NEXT_PUBLIC_` prefix. Next.js inlines `NEXT_PUBLIC_*` values into client bundles.
- **WebSocket origin policy:** the sync server will use an explicit pre-upgrade Origin allowlist middleware plus exact `OriginPatterns` as defense-in-depth, with no wildcard and no `InsecureSkipVerify`. Origin validation is CSRF protection, not authentication.
- **Server-side RBAC:** Guest, Listener, Host/DJ, and Platform Admin permissions are enforced on the server with default-deny behavior. Client-supplied roles are never trusted.
- **Database defense-in-depth:** RLS will be enabled on exposed tables, and privileged/admin actions will produce immutable audit records. See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Documentation

- [Product Requirements Document](docs/PRD.md) — problem, personas, synchronized listening flows, roles, non-goals, and free-tier/YouTube constraints.
- [ADR-001: Approved Baseline Stack](docs/ADR-001-stack.md) — approved technologies, rejected alternatives, and consequences.
- [Threat Model](docs/THREAT-MODEL.md) — trust boundaries, RBAC matrix, WebSocket origin controls, secret handling, RLS, rate limiting, and admin audit logging.
- [Engineering Ledger](docs/ENGINEERING-LEDGER.md) — milestone decisions, toolchain baseline, risks, and verification evidence.

## License

No `LICENSE` file is included. Licensing is pending a separate Product Owner decision.
