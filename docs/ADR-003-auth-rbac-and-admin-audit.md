# ADR-003: Authentication, WebSocket Sessions, RBAC, RLS, and Immutable Admin Audit

- **Status:** Proposed — M001.4a architecture gate; awaiting Product Owner approval before M001.4b implementation
- **Date:** 2026-12-17
- **Decision owners:** Product Owner / Principal Security Architect
- **Related documents:** [ADR-001](ADR-001-stack.md), [ADR-002](ADR-002-database-and-migrations.md), [PRD](PRD.md), [Threat Model](THREAT-MODEL.md), [Engineering Ledger](ENGINEERING-LEDGER.md)
- **Resolves:** R-007 (auth/session and RBAC design) and R-011 (audit storage design) at design level; implementation remains gated on approval and M001.4b

## 1. Context

M001.3/M002.1 deliberately validate only Origin and bind a temporary first-joiner host to an in-memory WebSocket connection. There is no login, no server-verified identity, no durable ownership, and no admin surface. [ADR-002](ADR-002-database-and-migrations.md) defines the PostgreSQL schema for profiles, rooms, DJ grants, queues, bans, and an append-only audit log.

This ADR defines how a request or WebSocket connection becomes an authenticated MAROVE actor, how room-scoped and platform authority are checked at execution time, how RLS limits direct Supabase access, and how admin actions are audited immutably. It enforces the [Threat Model](THREAT-MODEL.md) requirements:

- Default-deny authorization on every HTTP and WebSocket surface.
- Platform Admin strictly from trusted server-side data (`profiles.platform_role`), never from client payloads, `user_metadata`, or unverified JWT claims.
- No long-lived bearer token in a WebSocket URL/query string, `localStorage`, or logs.
- RLS defense-in-depth on exposed tables; server secrets never use `NEXT_PUBLIC_*`.
- Append-only `admin_audit_logs` with fail-closed writes.

This milestone is **documentation only**; no auth code, packages, routes, or migrations are added here.

## 2. Decision Summary

| Area | Decision |
|---|---|
| Identity provider | Supabase Auth (GoTrue) for authentication and session issuance; MAROVE profiles keyed by `auth.users.id` (`sub`) |
| Browser session | Next.js BFF holds Supabase session in `HttpOnly`, `Secure` (prod), `SameSite=Lax` cookies; tokens never readable by browser JS or stored in `localStorage` |
| API authentication | Browser calls same-origin Next.js BFF routes; BFF attaches the Supabase access token in an `Authorization: Bearer` header over TLS to Go; Go verifies independently |
| JWT verification in Go | Asymmetric JWT signing keys via Supabase JWKS; verify signature, `iss`, `aud`, `exp`, `nbf`, `sub`, and `role = authenticated`; reject `anon`/`service_role`/`alg:none`; 60s max skew; cached keys, fail closed |
| WebSocket authentication | Short-lived (30s) single-use opaque ticket issued by Go to the authenticated BFF, delivered in the **first WebSocket frame** (`auth:exchange`), never in URLs/query strings/subprotocols |
| Authorization | Server-side RBAC resolved from PostgreSQL at command execution time; connection-bound identity; default deny; future/unlisted commands denied |
| Platform Admin | `profiles.platform_role = 'platform_admin'` + `status = 'active'`; no implicit room powers; all `/v1/admin/*` actions audited |
| RLS | Enabled on every `public` table; `anon` default deny; narrow `authenticated` read/self-update policies only; no direct client writes to operational/audit tables |
| Audit immutability | Revoke `UPDATE`/`DELETE`/`TRUNCATE` from application roles; runtime gets `INSERT`/`SELECT` only; RLS deny for browser roles; trigger rejects UPDATE/DELETE/TRUNCATE; privileged DB change + audit insert in one transaction; fail closed |
| Secret placement | DB DSNs, migration credentials, hash peppers, and any service-role key stay in server/CI secret stores; only Supabase URL + publishable/anon key and public sync URL may be client-visible |

## 3. Browser Authentication and Session Model

### 3.1 Provider and identity

- **Supabase Auth** is the approved identity provider (₹0 Free tier). Supported sign-in methods (email magic link, email/password, OAuth) are a product/UX decision; all methods converge on a verified Supabase access JWT with a stable `sub` UUID.
- A `profiles` row is created for each `auth.users` row by a trusted trigger (ADR-002 §5.1). New profiles always start with `platform_role = 'user'`, `status = 'active'`. Signup metadata can influence only a sanitized display name fallback, never role or status.
- Platform Admin is never self-assigned. The first Platform Admin is bootstrapped by an authorized operator via a documented, out-of-band SQL step recorded in the Engineering Ledger; subsequent grants/revocations go through the audited admin API with the last-active-admin invariant enforced transactionally.

### 3.2 Next.js BFF session cookies

The web app uses a Next.js App Router **Backend-for-Frontend (BFF)** pattern (route handlers/server helpers) with Supabase SSR cookie handling:

- Cookies carrying Supabase session tokens are `HttpOnly`, `Secure` in production, `SameSite=Lax`, `Path=/`, host-only, and scoped to the web origin. They are never readable by browser JavaScript, never written to `localStorage`/`sessionStorage`, and never placed in URLs.
- Server-side session refresh uses Supabase Auth refresh-token rotation with reuse detection. OAuth flows use PKCE server-side. Logout clears cookies and revokes the Supabase session.
- All cookie-authenticated state-changing BFF routes (`POST`/`PATCH`/`DELETE`) require CSRF defenses: `SameSite=Lax` plus strict `Origin`/`Host` same-origin validation, and JSON content type; mutations are never performed via `GET`. Login/logout endpoints apply rate limiting (Supabase provider limits plus app-level limits).
- The BFF is an authentication/session boundary, **not** the authorization authority. For Go API calls it reads the access token server-side and calls the Go sync server over HTTPS with `Authorization: Bearer <access_token>`. Browser CORS to Go is not enabled, so no cross-origin credential exposure is needed.
- If a future non-browser client calls Go directly, it must send the Supabase access token in an `Authorization` header over TLS (never in a query string). The Go server remains the sole policy enforcement point for MAROVE roles and room authority.

### 3.3 BFF proxy routes (target surface)

- `POST /api/sync-ticket` (web): cookie-authenticated, CSRF-protected; obtains the access token server-side and calls Go `POST /v1/auth/ws-ticket`, returning only `{ticket, expiresAt}` with `Cache-Control: no-store`.
- `/api/admin/*` (web): cookie-authenticated, CSRF-protected proxy to Go `/v1/admin/*` with `Authorization` header. The BFF only checks that a session exists and forwards; Go independently verifies the JWT and Platform Admin role, writes the audit record, and returns the result. Hidden admin UI is never a security control.
- Supabase Auth login/callback/logout endpoints are provider flows; they are public by necessity, rate-limited, and must never read or write MAROVE business tables directly.

## 4. Server-Side Supabase JWT Verification (Go)

The Go sync server must verify access tokens itself; it never trusts BFF headers such as `X-User-Id`, `X-Role`, or decoded-but-unverified claims.

Configuration is server-only (proposed names, added to `.env.example` in M001.4b): `SUPABASE_URL` (derives issuer and JWKS URL), optional `SUPABASE_JWKS_URL` override, `SUPABASE_JWT_AUDIENCE` default `authenticated`. Production startup **fails closed** if auth configuration is missing or invalid.

Verification requirements for `POST /v1/auth/ws-ticket` (and any direct Bearer-authenticated Go endpoint):

1. Extract a single `Authorization: Bearer <token>` header over TLS. Reject tokens in query strings, cookies, or request bodies. Never log the raw token or full header.
2. Parse the compact JWS and select the key by `kid` from the cached JWKS fetched from `https://<project-ref>.supabase.co/auth/v1/.well-known/jwks.json` (or the configured Supabase URL equivalent). On unknown `kid`, refresh JWKS at most once with a timeout and rate limit; fail closed if still unknown. Honor cache lifetimes; do not accept an unbounded stale key set during a JWKS outage (configurable max stale window, default fail closed after cache expiry).
3. Accept only asymmetric algorithms matching the JWK (`ES256`/`RS256` as Supabase signing keys advertise). Reject `alg: none`, symmetric `HS256` with a shared secret, algorithm/key-type mismatch, or embedded `jwk`/`jku` headers. Supabase projects must use asymmetric JWT signing keys before M001.4b production enablement.
4. Verify signature, `iss` = `https://<project-ref>.supabase.co/auth/v1`, `aud` includes `authenticated`, `exp` > now, `nbf` <= now (if present), and clock skew ≤ 60 seconds. Require a non-empty UUID `sub`.
5. Require the JWT `role` claim to be `authenticated`. Explicitly reject `anon` and `service_role` tokens as end-user identities.
6. Load the profile from PostgreSQL by `sub`: row must exist, `status = 'active'`, and no active unexpired row in `moderation_bans` for `user_id` (or matching keyed `session_hash` if applicable). If suspended/banned, return `403` (generic) and audit/log the denial where appropriate.
7. Authorization roles are read from `profiles.platform_role` and room tables. JWT `user_metadata`, `raw_user_meta_data`, `app_metadata`, and custom claims are **never** used to grant Platform Admin or Host/DJ. The optional `sid` (session ID) claim is used only for session correlation/revocation mapping, not for authorization.
8. On database unavailability during identity/ban lookup, return `503` and do not issue a ticket or accept privileged commands (fail closed).

JWKS is public key material, not a secret. Supabase's legacy JWT secret and `service_role` key are never exposed to the web client and are not required for JWT verification when asymmetric keys are used.

## 5. WebSocket Authentication Without Tokens in URLs

### 5.1 Threat and rejection criteria

Long-lived JWTs in WebSocket query strings leak into proxy/CDN/access logs, browser history/network tooling, error reports, and monitoring. `localStorage` tokens are exposed to XSS. Sending a long-lived JWT directly on every reconnect also widens replay and revocation exposure. Origin validation remains mandatory but is **not authentication**.

### 5.2 Flow: BFF-minted session → short-lived ticket → first-frame exchange

1. The browser has a valid Supabase session held only in `HttpOnly` cookies at the Next.js BFF.
2. The browser calls same-origin `POST /api/sync-ticket` (CSRF-protected, credentials included).
3. The Next.js BFF reads the session access token server-side and calls Go `POST /v1/auth/ws-ticket` over TLS with `Authorization: Bearer <access_token>`.
4. Go verifies the JWT (§4), loads `profiles` from PostgreSQL, checks active status/active bans, applies per-user/IP rate limits, and mints a **ticket**:
   - 32 random bytes from a CSPRNG, base64url-encoded (256 bits of entropy), opaque and unrelated to JWT content;
   - TTL **30 seconds**, **single-use**, bound to `user_id`, optional `session_id` (`sid`), and the browser `Origin` that will connect;
   - stored in memory only as `SHA-256(ticket)` plus metadata (never the plaintext ticket, never logged), with periodic/opportunistic expiry cleanup.
5. Go returns `{ticket, expiresAt}` with `Cache-Control: no-store`; the BFF relays only the ticket and expiry. The browser keeps it in memory and never puts it in a URL.
6. The browser opens `wss://<sync-host>/ws` (production must be `wss://`). The existing pre-upgrade exact `Origin` allowlist middleware and exact `OriginPatterns` defense-in-depth still run first; `InsecureSkipVerify` stays `false`. No credentials appear in the URL, query string, fragment, path, or `Sec-WebSocket-Protocol`.
7. Within **5 seconds** of upgrade, the client must send its first frame:
   ```json
   {"type":"auth:exchange","ticket":"<opaque-ticket>"}
   ```
   The server atomically looks up and deletes the ticket hash (single-use), verifies expiry, binds the connection to the stored `user_id`/`session_id` and the handshake `Origin`, re-checks the profile/ban state, and only then sends `session:ready` containing the server-assigned `clientId`, `userId`, sanitized `displayName`, and `serverTs`.
8. Before a successful `auth:exchange`, **every** other message type returns `error:unauthenticated` and closes with policy violation (1008). Missing auth within 5 seconds closes the socket. Unauthenticated pre-auth connections are capped and rate-limited per IP. After auth, existing NTP/room behavior proceeds (`time:ping`, `room:join`, etc.).

### 5.3 Ticket and reconnect rules

- Tickets are consumed server-side; replay fails. A new WebSocket connection always requires a fresh ticket (one connection per ticket).
- Tickets live in Go memory. A Render Free restart/spin-down invalidates outstanding tickets; clients request a new ticket through the BFF if the Supabase session is still valid, otherwise re-authenticate. This matches existing bounded reconnect backoff.
- If `/v1/auth/ws-ticket` fails (expired session, banned, rate-limited, DB down, server restart), the client backs off rather than looping. Ticket issuance and failed exchanges are rate-limited per user/IP.
- Logout, ban, suspension, or session revocation: the admin/auth path invalidates the Supabase session and calls the hub's in-memory user/session index to close matching WebSocket connections (close code 1008/4001 with generic reason). Even if an in-flight socket is not closed immediately, every privileged command re-checks DB status/roles and denies. Active connections never hold long-lived bearer tokens that could survive revocation.
- Protocol additions for M001.4b: `auth:exchange` (client→server), `error:unauthenticated` (or `error` code `unauthenticated`), and `session:ready` fields for authenticated identity. A local no-auth mode may exist only behind an explicit `APP_ENV=development` toggle; production must fail startup if auth is not configured. The legacy connection-bound first-joiner host from M001.3 is not used when auth/persistence is enabled.

### 5.4 Rejected WebSocket authentication alternatives

| Alternative | Why rejected |
|---|---|
| Long-lived JWT in `ws://.../ws?token=...` | Leaks into proxy/access logs, monitoring, error tooling, and referrers; replayable for the JWT lifetime. Explicitly prohibited. |
| Supabase access token in `Sec-WebSocket-Protocol` | Still placed in handshake headers that some proxies/logs capture; harder to treat as single-use; browser JS must hold the long-lived token. |
| Direct JWT in first WS frame without ticket | Better than URL, but exposes the long-lived access token to the Go WS layer and logs/memory; revocation/rotation is weaker than a 30s single-use ticket. The BFF keeps the JWT out of browser JS entirely. |
| Auth token in `localStorage` | XSS-readable; violates threat model session guidance. |
| Cross-site Supabase session cookie sent directly to Go | Vercel and Render are different sites; third-party cookies and CSRF/CORS complexity; keeps a long-lived credential on the WS handshake. |
| Guest anonymous WebSocket access | PRD leaves guest public-room access unratified; default deny until explicit product approval and separate abuse controls. |

## 6. RBAC Model and Command Matrix

### 6.1 Roles and authority sources

| Role | Derived from (trusted server-side) | Scope |
|---|---|---|
| **Guest** | No valid authenticated session / no valid ticket | No mutations; only explicitly public non-sensitive surfaces (`GET /healthz`) |
| **Listener** | Valid Supabase JWT + active `profiles` row + no active ban | Accessible rooms only; listener interactions permitted by room policy |
| **Host/DJ** | `rooms.host_id = actor.id` (owner) or active `room_dj_grants` row for the target room (grantee) | That one room only; never from client flags, URL params, or another room's role |
| **Platform Admin** | `profiles.platform_role = 'platform_admin'` AND `status = 'active'` AND no active ban | Platform-wide moderation/admin endpoints only; **no implicit room-scoped Host/DJ rights** |

Notes:

- A Platform Admin who owns a room or holds a DJ grant gets room authority from that separate record, not from being an admin. Platform Admin alone cannot call `playback:control`, `queue:*`, or `room:kick`.
- `dj_mode = 'host_only'` means only `rooms.host_id` is Host; `delegated` additionally recognizes active `room_dj_grants` rows as DJ delegates with the subset in the matrix below.
- A user may be Host of one room and Listener in another; every command resolves authority against the **target room** in that request.

### 6.2 Enforcement pipeline (every HTTP request / WebSocket command)

1. **Authenticate transport:** verify BFF-issued ticket at `auth:exchange` for WS, or verified Bearer JWT for Go HTTP. No connection or request is authenticated by Origin, cookies sent to Go, or payload fields.
2. **Load actor fresh from PostgreSQL:** profile exists, `status = 'active'`, no active ban, current `platform_role`. Do not trust JWT `user_metadata`/`app_metadata` or client-supplied `role`, `hostId`, `senderId`, `isHost`.
3. **Resolve target:** validate identifiers (`roomId`/`code`, `videoId`, target user/ban/room IDs) before expensive work. Room must exist and be active; queue item must belong to that room.
4. **Resolve room authority from DB for the target room:** owner (`rooms.host_id`) or active grant (`room_dj_grants`) and `dj_mode`; for admin routes, `platform_role = 'platform_admin'`.
5. **Check against the matrix:** default deny. Unknown commands/methods, missing scope, cross-room targets, or stale roles return `error:forbidden` / `403` with generic messages (no resource existence leaks beyond authenticated room lookup rules).
6. **Execute atomically where state changes:** DB transaction with row locking/revision checks; write audit record in the same transaction for privileged actions; apply in-memory hub/broadcast effects only after commit.
7. **Propagate revocations:** ban/suspension, Platform Admin role changes, room ownership transfer/takedown, and DJ grant revocation commit to DB first, then call the hub to disconnect/downgrade affected sockets; subsequent commands re-check DB regardless.

Performance note: v1 resolves authorization from PostgreSQL per privileged command (`playback:control`, `queue:add`, `queue:vote`, `room:kick`, admin, ticket issuance) and per room join using indexed lookups. A short-TTL cache (≤2 seconds) with explicit invalidation may be introduced only if measurements justify it; it must never delay ban/role revocation past that bound.

### 6.3 HTTP Command Matrix

Legend: ✅ allowed; ❌ denied (default deny); descriptions in cells add constraints. Unless stated, every allowed request still requires a non-banned active profile.

| Surface | HTTP endpoint | Guest | Listener | Host/DJ | Platform Admin |
|---|---|---|---|---|---|
| Sync server | `GET /healthz` | ✅ public liveness `{"status":"ok"}`; CORS only exact allowlisted Origin | ✅ | ✅ | ✅ |
| Sync server | `GET /ws` (upgrade) | ❌ for authenticated session: upgrade passes Origin allowlist, but no ticket → cannot authenticate; closed on auth timeout | ✅ only with valid single-use ticket `auth:exchange` | ✅ same | ✅ same |
| Sync server | `POST /v1/auth/ws-ticket` | ❌ `401` (no valid Bearer JWT/ticket) | ✅ active, non-banned; rate-limited; returns 30s ticket | ✅ same | ✅ same |
| Sync server | `GET /v1/admin/users` | ❌ | ❌ | ❌ (even for own room) | ✅ `platform_admin`; query audited |
| Sync server | `PATCH /v1/admin/users/{id}/platform-role` | ❌ | ❌ | ❌ | ✅ reason required + audit; cannot remove last active admin or self-demote as last admin |
| Sync server | `POST /v1/admin/users/{id}/ban` | ❌ | ❌ | ❌ | ✅ reason required + audit; cannot ban self/last admin; closes target sockets |
| Sync server | `POST /v1/admin/bans/{id}/revoke` | ❌ | ❌ | ❌ | ✅ reason required + audit |
| Sync server | `POST /v1/admin/rooms/{id}/takedown` | ❌ | ❌ | ❌ (use room close path, not admin API; admin takedown is moderation) | ✅ reason required + audit; sets inactive/closed and closes room sockets |
| Sync server | `GET /v1/admin/audit-logs` | ❌ | ❌ | ❌ | ✅ `platform_admin`; read-only via Go; view action recorded in audit |
| Go server | Any unlisted `/v1/*` or `/admin/*` path | ❌ | ❌ | ❌ | ❌ default deny (`404`/`403`) unless explicitly routed and in matrix |
| Web BFF | `POST /api/sync-ticket` | ❌ `401` | ✅ cookie session + CSRF/origin check; proxies only; Go issues ticket after verification | ✅ same | ✅ same |
| Web BFF | `/api/admin/*` (proxy) | ❌ `401` | ❌ forwarded only if logged in; Go returns `403` | ❌ forwarded only if logged in; Go returns `403` | ✅ forwarded; Go independently authorizes and audits |
| Web BFF | Supabase Auth login/callback/logout routes | Public provider flow; rate-limited; no business-table access | Same | Same | Same |

### 6.4 WebSocket Command Matrix

All rows require a successfully authenticated WS session (`auth:exchange`). Pre-auth messages are denied except `auth:exchange`. `Platform Admin` cells mean "admin role alone"; room authority requires a separate room ownership/grant record.

| WebSocket command | Guest | Listener | Host/DJ (target room) | Platform Admin |
|---|---|---|---|---|
| `auth:exchange` | ❌ no valid ticket | ✅ valid unused/unexpired ticket bound to origin | ✅ same | ✅ same |
| `time:ping` | ❌ unauthenticated | ✅ post-auth, rate-limited | ✅ | ✅ |
| `room:join` | ❌ | ✅ join active accessible room (`public`, or `unlisted` by exact code); if code unused, create room as owner/Host; `private` denied until membership model approved; banned/suspended ❌ | ✅ as member; host/owner reconnects regain ownership from `rooms.host_id` | ❌ no admin bypass; only normal room membership or separate room role |
| `room:leave` | ❌ | ✅ leave own membership | ✅ leave; owner leave requires ownership transfer/close policy (TBD by product) | ❌ no admin bypass |
| `playback:control` (play/pause/seek/load video) | ❌ | ❌ | ✅ owner always; active DJ grantee only when `dj_mode = 'delegated'` and only for that room; validate `action`, finite `position ≥ 0`, exact 11-char `videoId` | ❌ no implicit; break-glass only if separately approved as audited admin endpoint, never this command |
| `queue:add` | ❌ | ✅ active accessible room where room policy allows; rate-limited; validated 11-char `videoId`; queue cap enforced | ✅ own/granted room per policy | ❌ no implicit |
| `queue:vote` | ❌ | ✅ active accessible room, one vote per user/item (PK enforced), server updates `vote_count` transactionally; rate-limited; self-vote rule TBD by product | ✅ own/granted room per policy | ❌ no implicit |
| `room:kick` | ❌ | ❌ | ✅ **room owner only** (granted DJ delegate not permitted); target must be a listener in that room; cannot kick owner; removes room presence, not a platform ban | ❌ no implicit; use `POST /v1/admin/users/{id}/ban` or room takedown via audited admin path |
| `dj:grant` / `dj:revoke` (planned) | ❌ | ❌ | ✅ room owner only; target active profile; room `dj_mode = 'delegated'`; creates/revokes `room_dj_grants`; cannot target owner | ❌ no implicit |
| `room:settings:update` (planned: visibility, dj_mode, owner transfer) | ❌ | ❌ | ✅ room owner only; validated fields; transfer target active profile | ❌ no implicit (moderation takedown handled via admin endpoint) |
| Any unknown/unlisted command | ❌ | ❌ | ❌ | ❌ default deny (`error:forbidden` / `unknown_type`) |

### 6.5 Legacy M001.3/M002.1 behavior transition

While the server runs without the auth/persistence feature enabled (current `main`, local demo only), M001.3 first-joiner host authority remains in-memory. M001.4b must make authenticated mode the production default and fail startup in production if auth/persistence is not configured. The legacy take-over/first-joiner host rule is not an acceptable production authorization model and must not be reachable in production once auth lands. Local development may retain a clearly labeled no-auth mode behind an explicit `APP_ENV=development` flag.

## 7. RLS Defense-in-Depth Policies and Secret Placement

### 7.1 Database roles and Supabase default grants

- **Browser clients never receive database credentials.** All browser data access goes through the Next.js BFF and Go sync server.
- **Runtime role (`marove_runtime`, proposed):** non-owner login role used by Go via server-only `DATABASE_URL`. It has only the table/function privileges needed for server operations; RLS policies grant it explicit access where it is not table owner. It has no `BYPASSRLS`, no DDL rights, and cannot change ownership or RLS. If Supabase Free pooler constraints prevent a custom login role in M001.4b, fallback is the server-side `postgres` connection with server-side RBAC as primary, but revokes/triggers/RLS for browser roles still apply; the fallback must be documented in the ledger.
- **Migration owner (`marove_migrator` / project `postgres`):** owns schema and runs DDL via `MIGRATION_DATABASE_URL`; never exposed to browser or runtime path.
- **Supabase API roles (`anon`, `authenticated`):** browser-facing PostgREST roles. Supabase commonly grants broad default privileges on `public` tables; every migration must `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` and alter default privileges so new objects start locked down.
- **`service_role`:** bypasses RLS in Supabase and is a high-value server-only credential. It is never used in browser code, never prefixed `NEXT_PUBLIC_`, and not required by the Go Postgres path. If any server-side Supabase admin call ever needs it (avoid unless justified), it lives only in server secret stores (Vercel server env / Render secret env / GitHub Actions secrets). Public Supabase URL and publishable/anon key may appear in `NEXT_PUBLIC_*`; none of `DATABASE_URL`, `MIGRATION_DATABASE_URL`, `SUPABASE_DB_PASSWORD`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, `BAN_HASH_PEPPER`, or `AUDIT_IP_HASH_PEPPER` may.

### 7.2 Per-table RLS policies

Every `public` table has `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`. Policies are default deny: no policy means no access. `anon` has no policies on any business table (only `GET /healthz` is public, served by Go, not PostgREST). `authenticated` policies below assume Supabase PostgREST JWT context (`auth.uid()` / `request.jwt.claims`); Go uses the runtime role and enforces RBAC in code.

| Table | `anon` | `authenticated` (direct PostgREST defense-in-depth) | `marove_runtime` (Go server) |
|---|---|---|---|
| `profiles` | Deny all | `SELECT` own row only (`id = auth.uid()`); `UPDATE` own row limited by column grant to `display_name` only, with trigger/check blocking changes to `platform_role`, `status`, `is_banned`, timestamps; no `INSERT`/`DELETE` | `SELECT`, `INSERT` (provisioning), `UPDATE` display/status fields as server logic requires; never used to self-grant via client input |
| `rooms` | Deny all | `SELECT` only active rooms with `visibility = 'public'` (no unlisted/private rows; withheld entirely if public discovery is not approved); no `INSERT`/`UPDATE`/`DELETE` | Full DML as required by server operations, constrained by app RBAC and DB checks |
| `room_dj_grants` | Deny all | Optional `SELECT` own active grants (`user_id = auth.uid() AND revoked_at IS NULL`); no writes | `SELECT`/`INSERT`/`UPDATE` (soft revoke) |
| `room_queue_items` | Deny all | `SELECT` items whose parent room is active and `visibility = 'public'` via `EXISTS` on `rooms`; no writes | `SELECT`/`INSERT`/`UPDATE` (position, status, vote_count) |
| `room_queue_votes` | Deny all | `SELECT` own votes only (`user_id = auth.uid()`); no writes | `SELECT`/`INSERT`/`DELETE` (vote add/remove in transaction with count update) |
| `moderation_bans` | Deny all | Deny all (even a banned user reads via Go error, not table) | `SELECT` active/lookup, `INSERT`, `UPDATE` revoked fields; no `DELETE` |
| `admin_audit_logs` | Deny all | Deny all direct reads/writes (admins read via Go `/v1/admin/audit-logs`) | `SELECT`, `INSERT` only; `UPDATE`/`DELETE`/`TRUNCATE` revoked |
| `private.schema_migrations` | Not exposed / no grants | Not exposed / no grants | No access; migration owner only |

Additional requirements:

- RLS is not a substitute for server RBAC: Go still enforces every matrix decision. RLS contains mistakes in browser-direct Supabase access and accidentally broad grants.
- `SECURITY DEFINER` functions (profile provisioning, audit immutability trigger, any helper) live in `private`, set `search_path = ''` with fully qualified names, validate inputs, and revoke `EXECUTE` from `PUBLIC`, `anon`, `authenticated`.
- Policies must avoid recursive RLS (use `SECURITY DEFINER` helper or direct `EXISTS` with `rooms` policy consistent). M001.4b verifies policies with pgx integration tests that set transaction-local `role authenticated` and simulated JWT claims; tests cover own-row reads, cross-room/public-only reads, denied profile privilege-column updates, denied client writes, denied ban/audit reads, and denied `UPDATE`/`DELETE`/`TRUNCATE` on audit logs.

## 8. Immutable Admin Audit Logging

### 8.1 When records are written

Every `/v1/admin/*` handler and every privilege/role change writes to `admin_audit_logs`:

- **Success path (high-impact):** in a single PostgreSQL transaction, lock/validate target, verify actor is active `platform_admin`, validate required reason, apply the domain change (role/ban/takedown), and `INSERT` the audit row with `outcome = 'success'`. If the audit insert fails, the transaction rolls back and the action fails closed with `500`/`503`; no privilege change commits without its audit row.
- **Denied attempts:** malformed/unauthorized admin calls (`403`/`401`) and validation denials write an audit row with `outcome = 'denied'` (best effort in a separate transaction; if audit write fails, still deny and emit alert/metric). Repeated denied attempts trigger rate limiting and alerting.
- **Errors:** an unexpected execution failure after authentication writes `outcome = 'error'` where feasible; the original error is returned generically without secrets.
- **Reads:** `GET /v1/admin/audit-logs` and `GET /v1/admin/users` write `audit_logs.read` / `users.list` audit entries (or are recorded as read actions) so admin access itself is accountable.
- **Post-commit effects:** closing sockets / removing rooms from the live hub happens after the DB transaction commits. On failure, log and retry/sweep; next command/reconnect re-checks DB, so stale in-memory state cannot retain authority.

### 8.2 Record content and redaction

- Required fields: `admin_id`, `admin_role` (`platform_admin` snapshot), `action`, `target_type`, `target_id`, `outcome`, `reason` (required for high-impact success actions), `request_id` (correlation ID propagated from BFF/Go), `ip_hash` (keyed HMAC-SHA-256 with server-only pepper; never raw IP), `metadata_json` (bounded ≤4 KiB object with minimal before/after fields such as old/new role or status), `created_at` (DB `clock_timestamp()`).
- **Never stored:** passwords, access/refresh tokens, tickets, cookies, JWTs, DB DSNs, Supabase keys, raw request bodies, full IP addresses, or unredacted user metadata. Repository code has one append function that builds metadata from an explicit allowlist of fields, not arbitrary request JSON.

### 8.3 Immutability controls (layered)

1. **Privileges:** `REVOKE UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs FROM PUBLIC, anon, authenticated, service_role, marove_runtime;` then `GRANT INSERT, SELECT ON public.admin_audit_logs TO marove_runtime;` (and equivalent policy grants if runtime is non-owner). Runtime cannot update or delete even if application code is compromised or buggy.
2. **RLS:** enabled; `anon`/`authenticated` have no SELECT/INSERT/UPDATE/DELETE policy; runtime role gets only `SELECT` and `INSERT` policies. No admin/browser role can read or write the table directly.
3. **Database trigger:** `BEFORE UPDATE OR DELETE` row trigger and `BEFORE TRUNCATE` statement trigger call `private.reject_audit_mutation()`, raising `insufficient_privilege` (`admin_audit_logs is append-only`). This blocks mutation even if a grant is accidentally restored or an owner-level statement is attempted. Triggers are created in the same migration as the table.
4. **Application surface:** Go exposes no update/delete audit endpoints or repository methods. Admin UI is read-only for logs. There is no service endpoint that mutates or prunes audit rows.
5. **Schema:** no `updated_at`, no soft-delete column, no cascade delete from `profiles` (`admin_id ON DELETE RESTRICT`), so deleting a user/admin cannot erase audit history.

### 8.4 Residual risk, retention, and alerting

- Supabase Free has no WORM/immutable-storage guarantee. A table owner/superuser can disable triggers or drop the table; the design raises cost and prevents application-level tampering, not a hostile database owner. For stronger tamper-evidence, periodically export signed digests/archives to a separate approved sink (scope/retention to be approved; no paid tier assumed).
- Audit retention and export frequency require Product Owner sign-off (open question). Until approved, do not add automatic deletion/purge jobs.
- Audit write failures in the success path fail closed and emit structured error logs/metrics; repeated `outcome = 'denied'` sequences and role changes should alert.
- Backup/restore: audit rows restored from a backup remain append-only; restoration procedure follows ADR-002 §4.4.

## 9. Consequences

### Positive

- Browsers never handle long-lived JWTs or DB credentials; `HttpOnly` BFF cookies plus 30s single-use first-frame tickets keep tokens out of URLs, logs, and `localStorage`.
- Go independently verifies every JWT and every room/admin permission from trusted PostgreSQL data; forged claims, payload roles, and URL flags have no effect.
- Complete default-deny matrix covers current and planned HTTP/WS surfaces and explicitly prevents Platform Admin from inheriting room powers.
- RLS limits direct Supabase exposure even if the browser or PostgREST path is misconfigured, while Postgres grants + triggers enforce append-only audit logs at the database layer.
- Privilege changes and audit inserts are atomic and fail closed; revocation closes live sockets and is re-checked on every privileged command.

### Negative and trade-offs

- Adds a Next.js BFF layer and a ticket-issuance round trip before each WebSocket connect/reconnect; acceptable for ₹0 single-instance baseline and improves token hygiene.
- Asymmetric Supabase JWT signing keys/JWKS rotation and a JWKS cache are required; legacy symmetric JWT secrets are intentionally unsupported for end-user token verification.
- In-memory ticket store and revocation index assume a single Render Free instance; scaling horizontally would require a shared one-time ticket store and pub/sub revocation (future ADR, not assumed now).
- Per-command DB reads add latency; measured optimization with bounded cache/invalidation may be needed later.
- Audit immutability cannot prevent a hostile database owner/superuser from disabling triggers; external digest/export is a residual-risk follow-up.
- The target architecture requires M001.4b+ implementation across web BFF, Go auth/ticket handling, DB migrations, RLS, and admin endpoints; M002.1 remains an unauthenticated local demo baseline until then.

## 10. Required Test Coverage in M001.4b (Before Production Enablement)

- **JWT verification:** valid token accepted; wrong signature/key/alg, `alg:none`, `HS256`, expired/not-yet-valid, wrong `iss`/`aud`, `role = anon`/`service_role`, unknown `kid` refresh failure, missing `sub`, and DB-unavailable cases all rejected/fail closed. Forged `user_metadata`/`app_metadata` admin claims ignored.
- **Tickets:** single-use replay rejected; expiry (30s) rejected; origin mismatch rejected; auth-frame timeout before 5s closes; commands before `auth:exchange` denied; ticket never logged in test log capture.
- **RBAC matrix:** cross-room playback control denied (including for a host of another room); non-host `playback:control` denied with `error:forbidden`; active DJ grant allowed only when `dj_mode = 'delegated'`; revoked grant denied immediately; listener queue/vote allowed per policy and duplicate vote blocked; listener `room:kick` denied; owner kick allowed, DJ delegate kick denied; Platform Admin alone denied room commands; banned/suspended user denied ticket issuance and existing socket closed; non-admin `/v1/admin/*` denied.
- **Last-admin/self-protection:** cannot remove last active `platform_admin`, cannot ban/demote self as last admin.
- **RLS integration (pgx, simulated JWT roles):** own profile select allowed, other profile denied, `platform_role`/`status` update denied, public room/queue select scoped, unlisted/private denied, `anon` denied everywhere, bans/audit denied direct, runtime role cannot UPDATE/DELETE/TRUNCATE audit logs.
- **Audit atomicity/immutability:** failed audit insert rolls back privileged change; denied attempts recorded; high-impact action without reason rejected; audit metadata rejects/redacts secrets; UPDATE/DELETE/TRUNCATE on `admin_audit_logs` raise DB error; socket revocation after admin ban/takedown.
- **No-secret checks:** build/bundle scan confirms no server-only env key appears in `NEXT_PUBLIC_*` or browser output; logs redact Authorization headers, cookies, tickets, and DSNs.

## 11. Open Questions for Product Owner (Sign-Off Before M001.4b)

1. **Sign-in methods and onboarding:** which Supabase Auth methods (magic link, email/password, OAuth providers) ship first, and how is `display_name` collected/edited? Architecture supports any; UX scope needs approval.
2. **BFF session pattern:** confirm the Next.js same-origin BFF cookie session + Go Bearer/ticket flows (recommended) versus exposing short-lived Supabase access tokens to browser JS for direct API calls (not recommended).
3. **Guest access / public rooms:** confirm Guest WS/room read stays denied initially; if public room read is desired, define which metadata is public and what abuse/rate limits apply.
4. **Room visibility / membership:** approve `public`/`unlisted`/`private` semantics and whether `private` rooms need an invites/membership model now or remain default-deny future scope.
5. **DJ delegate and kick scope:** confirm proposed split — DJ delegates may control playback and queue per `dj_mode = 'delegated'`, while `room:kick`, `dj:grant`/`dj:revoke`, and room settings are owner-only; define ownership transfer when owner leaves/deletes account.
6. **Admin capabilities and break-glass:** confirm initial admin endpoints (list users, grant/revoke Platform Admin, ban/revoke ban, room takedown, read audit logs), whether any audited playback break-glass is required, and whether sensitive changes need four-eyes/approval.
7. **Audit/ban retention and privacy:** audit retention/export duration, periodic external digest/export (and destination) for tamper-evidence, expired-ban purge window, and approval of keyed-hash-only IP/session handling.
8. **Supabase Auth plan prerequisites:** confirm asymmetric JWT signing keys/JWKS are enabled on the project and acceptable sign-in email/OAuth provider free-tier limits; verify quotas at implementation time.

## 12. Implementation Gate (M001.4b)

After approval of this ADR and [ADR-002](ADR-002-database-and-migrations.md), M001.4b is authorized to implement, behind tests and without paid services: database auth config/JWKS verifier, BFF session/ticket routes as scoped, Go `/v1/auth/ws-ticket` + `auth:exchange`, DB-backed RBAC resolution aligned to §6, `/v1/admin/*` endpoints with audit writes, RLS/role/trigger migrations from ADR-002 §5 and §7–8 here, and the required test coverage. Until then no auth, RBAC, RLS, or audit code/migrations are added (M001.4a is docs-only).?
