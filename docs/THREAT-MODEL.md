# MAROVE — Threat Model (Baseline)

- **Status:** Baseline v0.1, established in M001.1. Controls below are requirements for upcoming implementation gates; no application code exists yet.
- **Date:** 2026-12-17
- **Owners:** Product Owner / Architect
- **Related documents:** [PRD](PRD.md), [ADR-001](ADR-001-stack.md), [Engineering Ledger](ENGINEERING-LEDGER.md)

## 1. Scope and Assumptions

This baseline covers the planned MAROVE system:

- Public Next.js web application on Vercel Hobby (`apps/web`).
- Public Go sync server on Render Free (`apps/server`), using `net/http` and `github.com/coder/websocket` v1.8.16.
- PostgreSQL on Supabase Free (`db/migrations`), protected in depth by Row Level Security (RLS).
- Client-side YouTube IFrame Player API for playback.
- Public GitHub repository `mahitss/Marove`.

Assumptions:

- All browsers and API clients are untrusted.
- The public repository is permanently readable by anyone; anything committed must be assumed public forever.
- Free tiers offer no security SLA, WAF guarantee, or uptime guarantee. Some controls must be implemented in the application itself.
- Authentication provider and session format are not yet selected; requirements below constrain that future decision.

## 2. Assets

| Asset | Why it matters |
|---|---|
| User identities and sessions | Impersonation, account takeover, unauthorized room actions |
| Room authority (Host/DJ ownership and grants) | Playback hijacking, queue vandalism, disruption of shared sessions |
| Platform Admin authority | Highest-impact compromise; user/room moderation and platform-wide actions |
| Authoritative room playback state and queue | Integrity and availability of the core synchronized listening experience |
| Database credentials and service-role keys | Full data access, data loss, privilege bypass |
| Supabase access tokens and DB password | Migration/deployment compromise |
| Audit logs | Accountability and non-repudiation for privileged actions |
| Public repository contents | Permanent disclosure of any accidentally committed secret |
| Service availability | Free-tier exhaustion, connection flooding, denial of service |
| User privacy data (minimal) | Regulatory and trust impact; data model not yet finalized |

## 3. Actors

- Anonymous internet users and unauthenticated Guests.
- Authenticated Listeners.
- Malicious or compromised Listeners (spam, flooding, attempted privilege escalation).
- Rogue or compromised Host/DJ accounts.
- Compromised or insider Platform Admin accounts.
- Automated bots and scrapers.
- Attackers targeting the public GitHub repository or CI/deployment configuration.
- Compromised third-party dependencies or external services (YouTube, Vercel, Render, Supabase, GitHub).

## 4. Trust Boundaries

| Boundary | Components | Notes |
|---|---|---|
| TB1: Untrusted client ↔ public edge | Browser / arbitrary HTTP+WS clients ↔ Render sync server; browser ↔ Vercel web app | All headers, Origin, tokens, identifiers, and messages are attacker-controlled. |
| TB2: Sync server ↔ database | Go sync server ↔ Supabase PostgreSQL | Server holds DB credentials; browser must never receive direct privileged DB access. |
| TB3: Browser ↔ YouTube | Browser ↔ YouTube IFrame Player API | Third-party content and availability are outside MAROVE's control; client playback is not trusted for authorization. |
| TB4: Developer/CI ↔ public repository | Workstation / CI ↔ GitHub `mahitss/Marove` | Public repo; secrets must stay in untracked local env files or platform secret stores. |
| TB5: Privileged operator ↔ admin surface | Platform Admin ↔ server admin endpoints / audit store | Highest privilege; requires strong auth, server-side checks, and immutable logging. |

## 5. RBAC Matrix (Server-Enforced, Default Deny)

Every HTTP handler and WebSocket command must authorize against the authenticated session and trusted server-side role data. Client-supplied role names, user IDs, room ownership flags, or host tokens are not authoritative. Platform Admin is a platform-level role and does not automatically grant room-scoped social/DJ actions.

| Capability | Guest | Listener | Host/DJ | Platform Admin |
|---|---|---|---|---|
| View public room metadata | Only if public read access is explicitly enabled; otherwise deny | Yes for accessible rooms | Yes for own/accessible rooms | Via audited admin path |
| Join room / subscribe to state | Default deny; public read-only guest access requires explicit product approval | Accessible rooms | Own/granted rooms and accessible rooms | Via audited admin path |
| Queue / vote / reaction actions | No | Only as permitted by room policy | As permitted by room policy | No implicit room-level actions |
| Control playback (play, pause, seek, skip, mode) | No | No | Yes, scoped to owned/granted room only | Only through explicit audited break-glass/admin endpoint, not normal Host commands |
| Manage queue / room settings | No | No | Owned room or active DJ grant only | Via audited admin path |
| Assign/revoke room DJ grants | No | No | Room owner only, where product permits | Via audited admin path |
| Platform-wide user/room moderation and role management | No | No | No | Yes, with immutable audit record |

Implementation requirements:

- Default deny: an unrecognized command, role, or room association is rejected.
- Authorization occurs at command execution time, not only at connection time.
- Role changes, bans, and room revocations invalidate or downgrade active room privileges promptly.
- Server tests must cover cross-room access, horizontal privilege escalation, and forged role claims.

## 6. Required Security Controls

### 6.1 WebSocket Origin Validation (Pre-Upgrade Middleware + `OriginPatterns` Defense-in-Depth)

Origin validation protects browser users against cross-site WebSocket hijacking and cross-origin abuse. It is **not authentication**.

**Library behavior to account for:** `github.com/coder/websocket` v1.8.16's `Accept` validates `Origin` when `InsecureSkipVerify` is false, but its authentication function also:

- allows requests with **no `Origin` header**, and
- automatically authorizes requests whose `Origin` host equals the request `Host`.

Therefore, `OriginPatterns` alone is not a strict cross-origin allowlist for MAROVE.

**Required layered design for M001.3+:**

1. **Configuration:** `ALLOWED_ORIGINS` contains exact scheme-qualified origins (for example, an exact HTTPS web origin). Startup validation must fail closed if the value is missing, empty, malformed, contains credentials/paths, or contains wildcard patterns. Production allows `https://` only; `http://localhost:<port>` is allowed only when `APP_ENV=development`.
2. **Pre-upgrade middleware (primary strict check):** before calling `websocket.Accept`, reject any request with:
   - a missing or empty `Origin` header,
   - an unparseable `Origin`,
   - an `Origin` that does not exactly match the configured allowlist,
   - a non-HTTPS origin in production.
   Return a clear denial response before upgrading. Do not derive trusted origins from `X-Forwarded-Host`, `Host`, or other client-influenced headers.
3. **`OriginPatterns` defense-in-depth:** pass the same explicit, validated scheme-qualified origins to `websocket.AcceptOptions.OriginPatterns`. Do not include `*` or glob patterns. `InsecureSkipVerify` must remain `false`.
4. **No same-host shortcut:** the pre-upgrade middleware runs first, so the library's automatic same-`Host` allowance cannot bypass the allowlist.
5. **WebSocket-specific authentication:** after upgrade (or via a short-lived ticket validated during handshake), authenticate the session and bind connection identity server-side. Reject commands until authenticated. Never place long-lived tokens in URLs.
6. **Tests required in M001.3:** allowed exact origin accepted; attacker origin rejected before upgrade; missing Origin rejected; deceptive suffix/subdomain origins rejected; production HTTP origin rejected; wildcard/empty configuration rejected at startup.

### 6.2 Authentication and Session Risks

Authentication/session design is not yet approved and must be captured in a follow-up ADR. Until then:

- Do not trust authentication or roles supplied in WebSocket message payloads.
- Prefer secure, `HttpOnly`, `Secure`, appropriately `SameSite` cookies for browser sessions, or short-lived WebSocket tickets exchanged over authenticated HTTPS. Avoid storing long-lived bearer tokens in `localStorage` or URLs, where XSS and log leakage expose them.
- If cookies authenticate state-changing HTTP requests, implement CSRF defenses in addition to WebSocket Origin validation.
- If Supabase Auth/JWT is used, verify signature, issuer, audience, and expiry server-side. Never derive Platform Admin or Host/DJ roles from user-editable metadata; use trusted server-side role records or protected claims.
- Re-check authorization on every meaningful action; handle logout, ban, and role revocation by terminating or downgrading active WebSocket sessions promptly.
- Prevent session fixation, protect login/logout flows, rate-limit authentication attempts, and redact cookies/tokens from logs and error messages.
- Use a Content Security Policy appropriate for Next.js and the required YouTube IFrame origins to reduce XSS impact.

### 6.3 Secret Leakage on a Public Repository

The repository is public. **Any secret committed to Git must be treated as permanently compromised.** Deleting it in a later commit does not erase copies, forks, caches, or automated scrapers. Incident response: revoke/rotate immediately, then assess exposure; history rewriting is cleanup, not remediation.

Required controls:

- `.gitignore` is created before staging and blocks `.env*`, credential files, private keys, tokens, local Supabase/Vercel state, logs, and build artifacts. Only empty/placeholder templates such as `.env.example` may be tracked.
- Stage explicit file paths only; never use blind `git add -A` or `git add .`. Scan staged content for secret patterns before every commit.
- **Server-side keys must never use the `NEXT_PUBLIC_` prefix.** Next.js inlines every `NEXT_PUBLIC_*` variable into browser JavaScript. `DATABASE_URL`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, service-role keys, and signing secrets are server/CI-only.
- A Supabase anon key, if used later, is client-visible by design and is not a secret; it must still be constrained by RLS.
- Store deployment secrets in Vercel/Render/GitHub secret stores, not in repository files or documentation. CI must use least-privilege tokens and must not expose secrets to untrusted fork pull requests.
- Keep `.env.example` values empty or clearly non-secret placeholders. No real keys, passwords, project URLs containing credentials, or personal tokens.
- Enable GitHub secret scanning and push protection where repository settings permit (free for public repositories).

### 6.4 Database Access and RLS Defense-in-Depth

- Enable RLS on every exposed table; default deny when no policy applies.
- Policies should scope access by authenticated identity and explicit room membership/role records. Guest access, if any, must be limited to intentionally public read data.
- The sync server must still enforce RBAC even when connecting with elevated credentials. RLS protects against direct client/API access mistakes; it does not replace application authorization.
- Avoid exposing a service-role key to the browser or edge/client code. Any privileged server operation must be narrowly scoped and audited.
- Use least-privilege database roles for migrations versus runtime where feasible. Review migration SQL for accidental `SECURITY DEFINER` misuse, broad grants, or disabled RLS.
- Test RLS policies for cross-room reads/writes and role escalation before enabling any browser-direct Supabase access.

### 6.5 Rate Limiting, Resource Abuse, and DoS

Free-tier resources are easy to exhaust. Relevant threats include connection floods, handshake exhaustion, oversized WebSocket messages, message flooding, reconnect storms, queue spam, slow readers, and excessive REST polling.

Required controls from M001.3 onward:

- Limit concurrent connections per IP and per session/user, and cap room membership.
- Bound WebSocket message size (for example, a strict server-side read limit), validate schema and allowed command types, and reject malformed or oversized payloads before processing.
- Apply token-bucket or sliding-window rate limits to connections, room joins, room creation, chat/queue/vote/reaction actions, and authentication attempts. Use stricter limits for unauthenticated Guests.
- Use bounded server queues/buffers with backpressure and write deadlines; disconnect slow or dead clients with ping/pong timeouts.
- Validate all identifiers and apply server-side authorization before expensive work or database queries. Keep maximum room state and queue sizes bounded.
- Clients reconnect with exponential backoff and jitter to avoid synchronized reconnect storms after a Render restart. The server provides a fresh snapshot after reconnect.
- Expose minimal health/readiness endpoints with cheap checks and protect admin operations with stricter rate limits.
- Log security-relevant rate-limit events without storing secrets.

Residual risk: application-level limits cannot fully prevent volumetric DDoS on free tiers. The system accepts this residual risk and should degrade safely rather than rely on paid DDoS protection.

### 6.6 Immutable Platform Admin Audit Logging

Every Platform Admin action and every role/privilege change must produce an append-only audit record. Examples: Platform Admin role grants/revocations, user suspension/ban, room takedown, content removal, break-glass access, and security-setting changes.

Minimum record fields:

- UTC timestamp
- Authenticated actor user ID
- Actor role/authority basis at time of action
- Action type and target resource ID
- Outcome (success/denied/error)
- Request/correlation ID and source metadata needed for investigation
- Reason/justification (required for high-impact actions)
- Minimal safe before/after metadata, with no secrets or sensitive tokens

Storage and integrity requirements:

- Store audit records in an append-only table or external immutable sink. The application runtime must have insert/append capability without `UPDATE` or `DELETE` privileges. RLS must deny client writes.
- Platform Admins must not be able to silently edit or delete audit entries through the application.
- Write the audit record atomically with, or before, the privileged change. If the audit write fails, high-risk actions must fail closed.
- Alert on audit write failures and suspicious sequences (for example, repeated denied admin attempts or role changes).
- Define retention and export/backup handling before admin features ship. On ₹0 tiers, verify what append-only storage and retention are actually available and document any residual risk.

## 7. Threat Summary

| Threat | Primary controls | Enforcement gate |
|---|---|---|
| Cross-site WebSocket hijacking / CSWSH | Pre-upgrade exact Origin middleware + exact `OriginPatterns`; no wildcard | M001.3 |
| Forged Host/DJ/Admin commands | Server-side RBAC; trusted session/role lookup; per-command authorization; default deny | M001.3+ |
| Session hijacking / XSS token theft | Safe cookie/ticket strategy, CSP, no tokens in URL/localStorage, short-lived credentials | Auth ADR + web/server milestones |
| Secret leaked to public GitHub | `.gitignore` first, explicit staging, secret scan, no `NEXT_PUBLIC_` server secrets, rotation runbook | M001.1 and every commit |
| Direct PostgREST/DB privilege bypass | RLS default deny, least privilege, server-side authorization, policy tests | M001.4 |
| Free-tier resource exhaustion / message flood | Connection/rate limits, message size limits, backpressure, reconnect backoff | M001.3+ |
| Silent or repudiated admin abuse | Immutable append-only admin audit, fail-closed logging, least-privilege admin path | Admin milestone |
| YouTube embed/abuse or third-party failure | Client-side IFrame only; no media extraction; graceful unavailable state; CSP allowlist | Web/audio milestone |
| Dependency compromise | Minimal deps (`coder/websocket` only for WS), review before adding deps, lockfile pinning | Each gate |

## 8. Residual Risks and Review Triggers

Residual risks accepted at baseline:

- No paid WAF/DDoS protection or uptime SLA on free tiers.
- Third-party YouTube, Supabase, Render, Vercel, and GitHub outages or policy changes.
- Browser/player differences that prevent frame-accurate sync.
- Security controls are documented requirements, not yet implemented or tested in M001.1.

Review this threat model before: implementing the WebSocket endpoint, selecting auth/session design, enabling any browser-direct Supabase access, adding admin/moderation features, adding third-party dependencies, changing hosting tiers, or exposing any new WebSocket message type.

## 9. Current M001.1 Status

- `.gitignore` and non-secret `.env.example` are in place; no credentials exist in the repository.
- No application code, WebSocket endpoint, auth flow, database schema, or admin feature is implemented yet.
- Later gates must satisfy the controls in this document and record verification evidence in [ENGINEERING-LEDGER.md](ENGINEERING-LEDGER.md).
