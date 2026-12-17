# ADR-002: Database Driver, Canonical Migrations, and Persistence Schema

- **Status:** Proposed — M001.4a architecture gate; awaiting Product Owner approval before M001.4b implementation
- **Date:** 2026-12-17
- **Decision owners:** Product Owner / Principal Database & Security Architect
- **Related documents:** [ADR-001](ADR-001-stack.md), [ADR-003](ADR-003-auth-rbac-and-admin-audit.md), [PRD](PRD.md), [Threat Model](THREAT-MODEL.md), [Engineering Ledger](ENGINEERING-LEDGER.md)
- **Resolves:** R-006 (database driver and migration workflow) at design level; implementation remains gated on approval and M001.4b

## 1. Context

MAROVE's approved stack uses **Supabase Free PostgreSQL (₹0)** with forward-only SQL migrations under `db/migrations` ([ADR-001](ADR-001-stack.md)). The current sync server (`apps/server`, M001.3/M002.1) is deliberately stateless and in-memory: rooms, playback state, and first-joiner host authority disappear on restart (R-015). Authentication, durable rooms, queues, moderation, and immutable admin audit logs all require a reviewed database architecture.

Open constraints and facts:

- Supabase Free has finite connection, compute, and storage limits that can change; this ADR selects conservative defaults and does not assume paid-tier capacity or paid backup features (R-005).
- The bootstrap host has **no `psql` and no Supabase CLI** installed. The workflow must not make either tool a hard requirement for developers or deployment.
- Supabase CLI conventionally uses `supabase/migrations`, which conflicts with the repository's approved canonical `db/migrations`. This conflict is R-006.
- Every exposed table needs RLS defense-in-depth, privileged actions need an append-only audit trail, and server/database secrets must remain server-side (never `NEXT_PUBLIC_*`).
- This milestone (M001.4a) is **documentation only**. No driver is installed, no Go module or package files change, and no SQL migration is created here. Schema and policies below are normative for M001.4b.

## 2. Decision Summary

| Area | Decision |
|---|---|
| Database | Supabase Free PostgreSQL; one primary database for development and production as separate Supabase projects |
| Go driver | `github.com/jackc/pgx/v5` with `pgxpool`; raw parameterized SQL, no ORM or PostgREST for server operations |
| Runtime connection | Server-only `DATABASE_URL`; Supavisor transaction pooler by default; explicit small pool (`MaxConns = 6` default, hard cap 8) |
| Migration connection | Server/CI-only `MIGRATION_DATABASE_URL` using a direct or session connection, never the transaction pooler |
| Canonical migrations | `db/migrations` remains canonical; forward-only timestamped SQL applied by a repo-owned Go migrator (`apps/server/cmd/migrate`, built in M001.4b) |
| Supabase CLI | Optional local/dev helper only; never the migration source of truth and never applies out-of-band to production |
| Schema | `profiles`, `rooms`, `room_dj_grants`, `room_queue_items`, `room_queue_votes`, `moderation_bans`, `admin_audit_logs` in `public`; migrator ledger in non-exposed `private.schema_migrations` |
| Persistence boundary | Identity, ownership, saved room state, queue/votes, bans, and audit logs persist; sockets, presence, NTP probes, live timers/ticks, broadcast buffers, and rate-limit counters stay in Go memory |
| Security baseline | RLS enabled on every `public` table, default deny for Supabase `anon`/`authenticated` roles, append-only `admin_audit_logs`, no raw IP addresses, tokens, or secrets in database metadata |

## 3. Go PostgreSQL Driver and Connection Pool

### 3.1 Driver selection: `pgx/v5` + `pgxpool`

Adopt **`github.com/jackc/pgx/v5`** and its built-in **`pgxpool`** for all Go database access. Pin an exact reviewed version in `apps/server/go.mod`/`go.sum` during M001.4b (`go get github.com/jackc/pgx/v5@<reviewed-version>`); this ADR does not modify Go module files.

Why `pgx/v5`:

- Native PostgreSQL wire protocol with first-class context cancellation/deadlines, `numeric`/`jsonb`/`uuid` handling, transactions, `LISTEN`/`NOTIFY`, and `COPY` if needed later.
- `pgxpool` provides bounded concurrency, health checks, idle/lifetime recycling, and acquire timeouts without a `database/sql` abstraction layer.
- It is actively maintained, works with Supabase direct and Supavisor connections, and supports transaction-pooler-safe query modes.
- It adds one reviewed database dependency family to the server instead of bringing in an ORM, query-builder runtime, or HTTP data layer.

| Rejected alternative | Reason |
|---|---|
| `github.com/lib/pq` | Maintenance-mode driver without a native pool; `pgx/v5` is the modern PostgreSQL-native choice. |
| `database/sql` + `pgx/v5/stdlib` | Adds an abstraction MAROVE does not need and weakens access to pgx-specific batch/COPY/type features. |
| GORM or another ORM | Hides SQL, makes RLS/privilege/transaction review harder, and adds a large dependency surface for a small schema. |
| Supabase PostgREST / JS/Go REST client as server data path | Adds a network hop, hides transaction boundaries needed for atomic audit writes, and obscures least-privilege DB roles. Direct SQL over TLS with server-side RBAC is simpler and auditable. |
| Separate query codegen tool (e.g., sqlc) in the baseline | Not required for the initial schema; can be proposed later if query volume justifies a new tooling dependency. |
| Another managed database (Neon, Railway, etc.) | Reopens ADR-001; Supabase Free remains the approved ₹0 provider. |

### 3.2 Runtime connection and Supavisor compatibility

- `DATABASE_URL` is a **server-only secret** loaded by the Go sync server. Use TLS in production (`sslmode=require` minimum; `verify-full` with the Supabase CA when provisioned). Startup fails closed if the URL is missing/malformed in database-enabled mode, and DSNs are never logged.
- Prefer the **Supavisor transaction pooler** endpoint for the Render Free runtime. It avoids direct-connection IPv6/connection-limit issues and lets idle clients be multiplexed. Verify the exact pooler hostname/port from the project dashboard in M001.4b.
- With transaction pooling, each transaction may land on a different backend connection. Therefore the runtime pool:
  - uses `DefaultQueryExecMode = pgx.QueryExecModeExec` (unnamed statements; no cross-transaction prepared-statement cache) or an equivalent reviewed mode;
  - never uses session state: no `SET` outside a transaction, no `LISTEN/NOTIFY`, no session-level advisory locks, no temporary tables, and no `SET ROLE` persistence between queries;
  - uses explicit transactions for multi-statement invariants (for example, privileged change plus audit insert).
- Migrations and administrative maintenance use a **direct or session-mode connection** (`MIGRATION_DATABASE_URL`) because they need transactions with DDL and a session-level advisory lock. Never point the migration runner at the transaction pooler.

### 3.3 Pool sizing for Render Free (512 MB) and Supabase Free

`pgxpool` defaults are not acceptable on free tiers; every setting is explicit. Proposed defaults (overridable only within safe bounds by environment; names to be added to `.env.example` in M001.4b):

| Setting | Default | Bounds / rationale |
|---|---|---|
| `DB_POOL_MAX` (`MaxConns`) | `6` | Hard cap `8` per server instance. Render Free runs at most one instance in this baseline. |
| `DB_POOL_MIN` (`MinConns`) | `0` | Avoid holding idle connections while the Render Free service is spun down; connections warm on demand. |
| Connect timeout | `5s` | Bound startup/acquire failures; do not hang background workers. |
| Acquire timeout (per request/command context) | `3s` | Fail fast and return `503`/retryable error rather than exhausting queue slots. |
| `MaxConnLifetime` / jitter | `30m` / `5m` | Recycle connections and avoid synchronized reconnects after pooler restarts. |
| `MaxConnIdleTime` | `5m` | Release idle connections back to Supabase. |
| `HealthCheckPeriod` | `30s` | Drop dead connections before use. |

Sizing rule: keep `MaxConns + 2` (reserved for the migration runner and operator tooling) below the project's effective connection limit, re-verified from the Supabase dashboard at deployment time (R-005). With one Render Free instance, `6` leaves headroom while keeping memory and pooler pressure low. If more server instances are added, divide the safe budget across instances rather than multiplying `MaxConns`.

If the database is unavailable, auth/ticket/admin/persistence operations **fail closed** (generic `503`), never accepting unverified identity or bypassing authorization. `GET /healthz` stays a cheap liveness endpoint and does not expose database errors or credentials.

## 4. Canonical Migration Workflow (Resolves R-006)

### 4.1 Canonical path and file contract

- **`db/migrations` is the single canonical migration directory**, as already approved in ADR-001. There is no duplicate `supabase/migrations` copy and no symlink/junction dependency.
- Files are plain PostgreSQL SQL named `YYYYMMDDHHMMSS_snake_case_description.sql` using UTC timestamps (for example `20261217120000_initial_schema.sql`). Lexicographic filename order is apply order.
- Migrations are **forward-only**: no `down` files. Applied migration files are immutable; edits after application are detected by checksum and must instead be corrected with a new migration.
- Each file is one logical change. Schema, indexes, constraints, RLS policies, role grants, and triggers for a feature belong in the same migration so a partial security state is never committed. Seed data for local/dev fixtures does not belong in production schema migrations.
- Migrations must be safe on an empty database and must explicitly revoke Supabase's default `public` grants from `anon`/`authenticated` for every new table before granting only reviewed capabilities.

### 4.2 Repo-owned Go migrator (no `psql` dependency)

In M001.4b, add a small `apps/server/cmd/migrate` command inside the existing Go module using `pgx/v5` (no additional dependency beyond the approved driver):

- Connects with `MIGRATION_DATABASE_URL` (direct/session connection, server/CI-only secret).
- Acquires a session-level PostgreSQL advisory lock with a fixed, documented key so two runners cannot apply concurrently.
- Ensures `private.schema` and `private.schema_migrations` exist, then compares applied versions/checksums with `db/migrations`:
  - `private.schema_migrations(version text primary key, name text not null, checksum text not null check (checksum ~ '^[a-f0-9]{64}$'), applied_at timestamptz not null default now(), applied_by text not null, execution_ms integer not null check (execution_ms >= 0))`
  - `version` is the filename without `.sql`; `checksum` is SHA-256 of the file bytes.
- Subcommands: `up` (apply all pending migrations in order), `status` (print applied/pending; no secrets), and optional `verify` (checksum check only).
- Applies **each migration in its own transaction**, inserts its `private.schema_migrations` row in that same transaction, and stops immediately on the first error. PostgreSQL DDL is transactional, so a failed migration leaves no partial schema. `CREATE INDEX CONCURRENTLY` and other non-transactional statements are not allowed in v1 migrations; tables are small on Free tier.
- Refuses to run if an applied migration's file is missing or its checksum differs. Never edits `private.schema_migrations` automatically to "repair" drift.
- **Never runs automatically on server boot.** Migration is an explicit operator or trusted CI step so restarts/spin-downs cannot race or apply unreviewed schema changes.

### 4.3 Relationship to Supabase CLI defaults

Supabase CLI expects `supabase/migrations` and records history in its own migration schema. MAROVE does **not** adopt that path as canonical:

- Supabase CLI is optional for local Postgres (`supabase start`), local linting, or exploration. If used locally, it does not own MAROVE schema history and must not push migrations to the hosted project.
- Hosted and shared development databases are migrated only with the repo-owned runner against `db/migrations`, so the applied schema and checksum ledger have one source of truth.
- Do not copy or mirror files into `supabase/migrations`, and do not rely on directory junctions. If the team later wants Supabase CLI migration ownership, that requires a new ADR and an explicit one-time reconciliation plan.

### 4.4 Rollback and recovery policy

- **Application rollback is not schema rollback.** There are no down migrations. If a deployed migration is defective, fix forward with a new, reviewed migration.
- **Expand → migrate → contract** for destructive changes: add new nullable columns/tables and dual-write/backfill, switch reads in a later release, verify, and only then drop old structures in a final migration. Avoid destructive DDL in the same release as application cutover.
- **Before destructive or data-moving migrations**, take an export/logical backup of affected tables. Supabase Free backups/PITR availability is not assumed and must be verified at implementation time; if PITR is unavailable, the documented recovery path is restore from the latest verified logical export into a clean project/database, then re-run `migrate up` and confirm checksums.
- Local disposable databases may be recreated freely; **production is never reset**. If a migration fails mid-run, its transaction rolls back, the runner exits non-zero, and the operator fixes forward before retrying. If manual repair was ever required, record it in the Engineering Ledger.
- Emergency procedure: stop writes/deployments, preserve logs, snapshot/export if possible, restore to a clean instance, validate `migrate status` and checksums, then repoint server secrets and record an incident note.

### 4.5 Local verification without `psql`

No step requires `psql` or the Supabase CLI:

1. Provide a local PostgreSQL (for example a disposable `postgres:17` container or `supabase start` if Docker is available), or use a dedicated development Supabase project. Never point local tests at production.
2. Put `MIGRATION_DATABASE_URL` and `DATABASE_URL` only in ignored environment files or shell env (`.env*` is git-ignored).
3. From `apps/server`: `go run ./cmd/migrate up` then `go run ./cmd/migrate status`; run `up` a second time to prove idempotent no-op behavior.
4. Integration tests (build-tagged, using `TEST_DATABASE_URL`, skipped when unset) apply migrations from zero with the runner and exercise schema constraints, RLS with simulated JWT claims, and audit immutability. Tests use pgx directly, so no `psql` binary is needed.
5. If neither Docker nor the CLI is available on the host, M001.4b may verify against a dedicated Supabase development project using server-side env secrets; document which path was used. CI for pull requests runs unit tests without secrets; only trusted/manual workflows may apply migrations with `MIGRATION_DATABASE_URL`.

## 5. Proposed PostgreSQL Schema

Conventions: UUID primary keys use `gen_random_uuid()`; timestamps are `timestamptz` in UTC; controlled vocabularies use `text` + `CHECK` constraints (easier to extend in forward migrations than PostgreSQL enums); `updated_at` is maintained by a shared `private.set_updated_at()` trigger; every table in `public` has RLS enabled in the same migration that creates it. All identifiers and literals in application code use parameterized SQL. No raw IP addresses, access/refresh tokens, ticket values, passwords, or secrets are stored in any column or JSON metadata.

### 5.1 `public.profiles`

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK | `REFERENCES auth.users(id) ON DELETE CASCADE`; matches Supabase Auth `sub` |
| `display_name` | `text` | NOT NULL | `CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 50)` |
| `platform_role` | `text` | NOT NULL, `'user'` | `CHECK (platform_role IN ('user','platform_admin'))`; server-owned, never user-editable |
| `status` | `text` | NOT NULL, `'active'` | `CHECK (status IN ('active','suspended','banned'))`; server-owned |
| `is_banned` | `boolean` | GENERATED STORED | `GENERATED ALWAYS AS (status = 'banned') STORED`; avoids drift from `status` |
| `created_at` | `timestamptz` | NOT NULL, `now()` | |
| `updated_at` | `timestamptz` | NOT NULL, `now()` | Updated by trigger |

- Profile rows are provisioned by an `AFTER INSERT ON auth.users` trigger (or trusted server call) with `display_name` derived safely (fallback such as `"Listener"`); `platform_role` always starts as `'user'` and `status` as `'active'`. User metadata can never set `platform_role` or `status`.
- Indexes: `profiles_platform_admins_idx ON profiles(id) WHERE platform_role = 'platform_admin'`; `profiles_non_active_idx ON profiles(id) WHERE status <> 'active'`.

### 5.2 `public.rooms`

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` | Internal stable identifier |
| `code` | `text` | NOT NULL, UNIQUE | `CHECK (code = upper(code) AND code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$')`; canonical uppercase form aligned with the M002.1 room-code contract (1–64 chars, starts alphanumeric) |
| `host_id` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE RESTRICT`; durable room owner (Host) |
| `visibility` | `text` | NOT NULL, `'unlisted'` | `CHECK (visibility IN ('public','unlisted','private'))`; semantics pending PRD sign-off |
| `dj_mode` | `text` | NOT NULL, `'host_only'` | `CHECK (dj_mode IN ('host_only','delegated'))`; `delegated` enables active `room_dj_grants` |
| `current_video_id` | `text` | NULL | `CHECK (current_video_id IS NULL OR current_video_id ~ '^[A-Za-z0-9_-]{11}$')`; validated YouTube ID, never a URL |
| `playback_status` | `text` | NOT NULL, `'paused'` | `CHECK (playback_status IN ('playing','paused'))`; last committed playback snapshot |
| `playback_position_seconds` | `double precision` | NOT NULL, `0` | `CHECK (playback_position_seconds >= 0 AND playback_position_seconds <> 'NaN'::double precision)` |
| `playback_started_at` | `timestamptz` | NULL | Server-referenced anchor for the last play snapshot; NULL when paused/never played |
| `playback_revision` | `bigint` | NOT NULL, `0` | `CHECK (playback_revision >= 0)`; monotonic playback revision persisted across restarts |
| `is_active` | `boolean` | NOT NULL, `true` | Soft lifecycle flag; inactive rooms are closed/taken down and reject joins |
| `created_at` | `timestamptz` | NOT NULL, `now()` | |
| `updated_at` | `timestamptz` | NOT NULL, `now()` | Updated by trigger |
| `closed_at` | `timestamptz` | NULL | |

- Table constraint `rooms_closed_consistency CHECK ((is_active AND closed_at IS NULL) OR (NOT is_active AND closed_at IS NOT NULL))`.
- Indexes: `rooms_host_active_idx ON rooms(host_id, updated_at DESC) WHERE is_active`; `rooms_public_active_idx ON rooms(updated_at DESC) WHERE is_active AND visibility = 'public'`; the `UNIQUE(code)` constraint supplies the code lookup index.
- Live playback countdown/timers are not stored here as ticking state: the row stores only the last committed snapshot (`playback_status`, `playback_position_seconds`, `playback_started_at`, `playback_revision`), which lets the hub restore or re-broadcast a paused/anchored room after a restart. Elapsed position is computed from `playback_started_at` + calibrated server time.

### 5.3 `public.room_dj_grants`

Room-scoped Host/DJ delegation (does not include platform administration).

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` | |
| `room_id` | `uuid` | NOT NULL | `REFERENCES rooms(id) ON DELETE CASCADE` |
| `user_id` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE CASCADE`; grantee |
| `granted_by` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE RESTRICT`; must be room owner at grant time (server-checked) |
| `granted_at` | `timestamptz` | NOT NULL, `now()` | |
| `revoked_at` | `timestamptz` | NULL | Soft revoke preserves history |
| `revoked_by` | `uuid` | NULL | `REFERENCES profiles(id) ON DELETE RESTRICT` |

- Checks: `user_id <> granted_by`; `(revoked_at IS NULL) = (revoked_by IS NULL)`.
- Indexes: partial unique `room_dj_grants_active_uniq ON room_dj_grants(room_id, user_id) WHERE revoked_at IS NULL`; `room_dj_grants_user_active_idx ON room_dj_grants(user_id, room_id) WHERE revoked_at IS NULL`; `room_dj_grants_room_idx ON room_dj_grants(room_id)`.

### 5.4 `public.room_queue_items`

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` | |
| `room_id` | `uuid` | NOT NULL | `REFERENCES rooms(id) ON DELETE CASCADE` |
| `added_by` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE RESTRICT`; preserves queue history while profile exists |
| `video_id` | `text` | NOT NULL | `CHECK (video_id ~ '^[A-Za-z0-9_-]{11}$')`; validated YouTube ID only |
| `position` | `integer` | NOT NULL | `CHECK (position >= 0)`; queue ordering |
| `vote_count` | `integer` | NOT NULL, `0` | `CHECK (vote_count >= 0)`; denormalized cache of `room_queue_votes` maintained transactionally |
| `status` | `text` | NOT NULL, `'queued'` | `CHECK (status IN ('queued','playing','played','removed'))` |
| `created_at` | `timestamptz` | NOT NULL, `now()` | |
| `updated_at` | `timestamptz` | NOT NULL, `now()` | Updated by trigger |
| `played_at` | `timestamptz` | NULL | `CHECK (status <> 'played' OR played_at IS NOT NULL)` |

- Constraint `room_queue_items_room_position_key UNIQUE (room_id, position) DEFERRABLE INITIALLY DEFERRED` allows transactional reordering without transient uniqueness failures.
- Indexes: `room_queue_items_active_idx ON room_queue_items(room_id, position, created_at) WHERE status IN ('queued','playing')`; `room_queue_items_room_history_idx ON room_queue_items(room_id, created_at DESC)`; `room_queue_items_added_by_idx ON room_queue_items(added_by, created_at DESC)`.
- Queue size caps, duplicate-video policy, and voting eligibility are product rules enforced server-side, not assumed by this schema.

### 5.5 `public.room_queue_votes`

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `queue_item_id` | `uuid` | NOT NULL | `REFERENCES room_queue_items(id) ON DELETE CASCADE`; part of PK |
| `user_id` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE CASCADE`; part of PK |
| `created_at` | `timestamptz` | NOT NULL, `now()` | |

- `PRIMARY KEY (queue_item_id, user_id)` enforces one vote per user per queue item.
- Index: `room_queue_votes_user_idx ON room_queue_votes(user_id, created_at DESC)`.
- Go runtime inserts/deletes a vote and updates `room_queue_items.vote_count` in one transaction; direct client writes are denied by RLS/grants. No trigger dependency is required for the invariant, though M001.4b may add a trigger if simpler; tests must assert `vote_count = COUNT(room_queue_votes)`.

### 5.6 `public.moderation_bans`

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` | |
| `user_id` | `uuid` | NULL | `REFERENCES profiles(id) ON DELETE CASCADE`; account ban target |
| `session_hash` | `text` | NULL | `CHECK (session_hash IS NULL OR session_hash ~ '^[a-f0-9]{64}$')`; keyed HMAC-SHA-256 of an opaque session/guest identifier, never raw IP/token/session ID |
| `banned_by` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE RESTRICT`; Platform Admin actor |
| `reason` | `text` | NOT NULL | `CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000)` |
| `expires_at` | `timestamptz` | NULL | NULL = indefinite; `CHECK (expires_at IS NULL OR expires_at > created_at)` |
| `created_at` | `timestamptz` | NOT NULL, `now()` | |
| `revoked_at` | `timestamptz` | NULL | Soft revocation preserves moderation history |
| `revoked_by` | `uuid` | NULL | `REFERENCES profiles(id) ON DELETE RESTRICT` |

- Checks: `(user_id IS NOT NULL OR session_hash IS NOT NULL)`; `(revoked_at IS NULL) = (revoked_by IS NULL)`.
- `session_hash` uses a server-only HMAC pepper (`BAN_HASH_PEPPER`, never `NEXT_PUBLIC_*`); raw IP addresses are never stored. IP bans, if later approved, must use a separately keyed hash and product sign-off.
- Active-ban lookup predicates: `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`.
- Indexes: `moderation_bans_user_active_idx ON moderation_bans(user_id, expires_at) WHERE revoked_at IS NULL AND user_id IS NOT NULL`; `moderation_bans_session_active_idx ON moderation_bans(session_hash, expires_at) WHERE revoked_at IS NULL AND session_hash IS NOT NULL`; `moderation_bans_banned_by_idx ON moderation_bans(banned_by, created_at DESC)`; `moderation_bans_expiry_idx ON moderation_bans(expires_at) WHERE revoked_at IS NULL AND expires_at IS NOT NULL`.

### 5.7 `public.admin_audit_logs` (append-only)

| Column | Type | Null / default | Constraints / notes |
|---|---|---|---|
| `id` | `uuid` | PK, `gen_random_uuid()` | |
| `admin_id` | `uuid` | NOT NULL | `REFERENCES profiles(id) ON DELETE RESTRICT`; authenticated Platform Admin actor |
| `admin_role` | `text` | NOT NULL | `CHECK (admin_role = 'platform_admin')`; authority basis snapshot at action time |
| `action` | `text` | NOT NULL | `CHECK (char_length(action) BETWEEN 1 AND 100)`; e.g. `platform_role.grant`, `user.ban`, `ban.revoke`, `room.takedown`, `audit_logs.read` |
| `target_type` | `text` | NOT NULL | `CHECK (char_length(target_type) BETWEEN 1 AND 50)`; e.g. `user`, `room`, `ban`, `audit_log` |
| `target_id` | `text` | NULL | `CHECK (target_id IS NULL OR char_length(target_id) <= 128)`; UUID/string target identifier, no secrets |
| `outcome` | `text` | NOT NULL | `CHECK (outcome IN ('success','denied','error'))` |
| `reason` | `text` | NULL | `CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 1 AND 1000)`; required non-empty for high-impact success actions (enforced by app + DB trigger/check) |
| `request_id` | `text` | NOT NULL | `CHECK (char_length(request_id) BETWEEN 8 AND 128)`; correlation ID propagated from BFF/Go request context |
| `ip_hash` | `text` | NULL | `CHECK (ip_hash IS NULL OR ip_hash ~ '^[a-f0-9]{64}$')`; keyed HMAC-SHA-256 with server-only pepper (`AUDIT_IP_HASH_PEPPER`), never raw IP |
| `metadata_json` | `jsonb` | NOT NULL, `'{}'::jsonb` | `CHECK (jsonb_typeof(metadata_json) = 'object' AND pg_column_size(metadata_json) <= 4096)`; minimal redacted before/after fields, no tokens/secrets/raw request bodies |
| `created_at` | `timestamptz` | NOT NULL, `clock_timestamp()` | Server DB time; append-only table |

- Indexes: `admin_audit_logs_created_at_idx ON admin_audit_logs(created_at DESC)`; `admin_audit_logs_admin_created_idx ON admin_audit_logs(admin_id, created_at DESC)`; `admin_audit_logs_target_idx ON admin_audit_logs(target_type, target_id, created_at DESC)`; `admin_audit_logs_action_created_idx ON admin_audit_logs(action, created_at DESC)`.
- No `updated_at`, no update/delete columns, no soft delete. Immutability enforcement (privileges, RLS, triggers, fail-closed write path) is specified in [ADR-003](ADR-003-auth-rbac-and-admin-audit.md).
- High-impact actions requiring a non-empty `reason` on success: `platform_role.grant`, `platform_role.revoke`, `user.ban`, `ban.revoke`, `room.takedown` (and any future break-glass action). Actual action names and trigger list are frozen in the M001.4b migration; the database rejects violating rows even if application code regresses.

### 5.8 `private.schema_migrations` (runner-owned, non-exposed)

Defined in §4.2. Lives in schema `private`, which is not listed in Supabase's exposed PostgREST schemas; `USAGE`/table privileges are revoked from `PUBLIC`, `anon`, and `authenticated`. Only the migration runner/owner accesses it.

### 5.9 Foreign-key deletion summary

- Deleting an `auth.users` row cascades to `profiles`, `room_queue_votes`, active/inactive DJ grants where the user is grantee, and `moderation_bans.user_id` records (if account deletion is approved later).
- `rooms.host_id`, `room_queue_items.added_by`, `moderation_bans.banned_by/revoked_by`, `room_dj_grants.granted_by/revoked_by`, and `admin_audit_logs.admin_id` use `ON DELETE RESTRICT`: an account with owned rooms, moderation history, or audit entries cannot be hard-deleted until a product-approved transfer/anonymization workflow runs. This preserves ownership and audit integrity.

## 6. Persistence Boundary: PostgreSQL vs. Go Memory

| State | Lives in | Details / restart behavior |
|---|---|---|
| Identity and profile | **PostgreSQL** | `profiles` keyed by Supabase Auth `sub`; display name, trusted `platform_role`, status/ban flags |
| Durable room ownership and settings | **PostgreSQL** | `rooms.host_id`, `code`, `visibility`, `dj_mode`, `is_active`, lifecycle timestamps |
| Room-scoped DJ delegations | **PostgreSQL** | `room_dj_grants`; active grant = non-revoked row; revoked promptly |
| Saved queue and voting history | **PostgreSQL** | `room_queue_items` (validated video ID, position, status, `vote_count`, timestamps), `room_queue_votes` unique per user/item |
| Last committed playback snapshot | **PostgreSQL** | `rooms.current_video_id`, `playback_status`, `playback_position_seconds`, `playback_started_at`, `playback_revision`; used to rebuild state after restart/reconnect |
| Moderation bans | **PostgreSQL** | `moderation_bans` by user ID and/or keyed `session_hash`, with expiry/revocation; checked on ticket issuance and privileged commands |
| Admin audit trail | **PostgreSQL** | Append-only `admin_audit_logs`; written atomically with privileged changes |
| Connected WebSocket handles and per-connection send queues | **Go memory (ephemeral)** | Lost on disconnect/restart; clients reconnect and resync from DB + fresh snapshot |
| Connection-bound session identity / auth state | **Go memory (ephemeral)** | User ID, session ID, and permissions are bound server-side to the connection; never trusted from client payloads |
| WebSocket tickets | **Go memory (ephemeral)** | Short-lived single-use opaque tickets (hash + metadata); lost on restart, client requests a new ticket |
| Live playback tick / scheduled start timers / broadcast fan-out | **Go memory (ephemeral)** | Scheduled `startAtServerTs` countdown, drift-check timing, pending `playback:sync` dispatch; rebuilt from persisted snapshot after restart |
| Presence / participant list | **Go memory (ephemeral)** | Live connected members per room; not a durable membership roster in this baseline |
| NTP probes (`time:ping`/`time:pong`) and clock samples | **Go memory (ephemeral)** | Per-connection calibration only; never persisted |
| Live rate-limit counters and connection caps | **Go memory (ephemeral)** | Single Render Free instance baseline; reset on restart, acceptable for ₹0 baseline (see R-016) |

Restart/recovery expectation: on Render Free restart, active sockets drop, tickets become invalid, and in-memory timers are lost. Durable rooms, ownership, queues, bans, and audit history survive in PostgreSQL. The hub must never assume a timer, socket, or participant list survived; after reconnect it loads authoritative state from PostgreSQL and emits a fresh snapshot, with active playback position derived from the persisted anchor and server clock. Until M001.4b configures persistent mode, the deployed M002.1 hub remains explicitly ephemeral (R-015).

## 7. Security Interface and Relationship to ADR-003

- RLS is enabled on every `public` table; default deny applies to Supabase `anon`/`authenticated` roles. Detailed per-table policies, grants, runtime role separation, and tests are specified in [ADR-003](ADR-003-auth-rbac-and-admin-audit.md).
- Migrations must `REVOKE ALL` on new tables/sequences/functions from `PUBLIC`, `anon`, and `authenticated` (Supabase default privileges may otherwise grant access on `public` objects) before granting reviewed capabilities. Default privileges are adjusted so future tables start locked down.
- Runtime DB credentials (`DATABASE_URL`) and migration credentials (`MIGRATION_DATABASE_URL`) are server/CI secrets only. They must never appear in `NEXT_PUBLIC_*`, browser bundles, logs, error responses, or documentation. JWT verification uses public JWKS, not a database secret.
- Hashing secrets (`BAN_HASH_PEPPER`, `AUDIT_IP_HASH_PEPPER`) are server-only environment secrets. Raw IPs and bearer tokens never enter the database.
- `SECURITY DEFINER` functions (profile provisioning trigger, audit immutability trigger) live in `private`, set an explicit empty/fixed `search_path`, use fully qualified object names, and revoke `EXECUTE` from `PUBLIC`/`anon`/`authenticated`.

## 8. Consequences

### Positive

- Resolves R-006 with one canonical migration path, a repeatable runner that needs no `psql`, and checksum-verified history.
- Small, explicit connection pool fits Render Free memory and Supabase Free connection limits; transaction-pooler constraints are designed in rather than discovered at deploy time.
- Schema covers every required persistence area plus room-scoped DJ grants and queue votes needed for real RBAC and duplicate-vote prevention.
- Clear boundary between durable state and realtime in-memory tick/presence/timers makes restart behavior honest on free tiers.
- Audit schema carries actor authority snapshot, outcome, correlation ID, redacted metadata, and bounded fields from day one.

### Negative and trade-offs

- Adds `pgx/v5` as a reviewed Go dependency and a small custom migrator to maintain; not using Supabase CLI's built-in migration history means operators must use the repo runner.
- Direct/session migration credential is separate from the runtime credential and must be managed in CI/operator secret stores.
- `ON DELETE RESTRICT` requires an explicit future account-deletion/transfer workflow for hosts/admins with history.
- Persisted playback snapshot columns are only useful once the hub integration reads/writes them in a later milestone; until then M002.1 rooms remain ephemeral.
- Free-tier backups/PITR are not assumed; recovery relies on exports the operator must verify.

## 9. Open Questions for Product Owner (Sign-Off Before M001.4b)

1. **Migration runner approach:** Approve the repo-owned Go migrator against `db/migrations` (with Supabase CLI optional/not canonical), or direct a different workflow via a new ADR.
2. **Room visibility semantics:** Approve `public` / `unlisted` / `private` meanings and defaults (`unlisted` proposed). Private-room membership/invites are not modeled yet and default-deny.
3. **DJ mode / delegation:** Confirm `dj_mode` values (`host_only`, `delegated`) and that active DJ grants cover playback and queue actions but not owner-only actions (kick/settings/grant changes).
4. **Queue rules:** Vote eligibility, self-vote policy, vote weight, duplicate-video policy, queue size limits, and whether `vote_count` is a simple count.
5. **Restart playback behavior:** On server restart/spin-down, should saved active rooms resume paused at the last committed position, resume playing from the time-derived position, or close automatically?
6. **Data retention and privacy:** Audit log retention/export duration, expired-ban purge window, and whether raw IPs are ever needed (proposed: never; keyed hashes only).
7. **Free-tier quota confirmation:** Re-verify Supabase Free connection/backup capabilities at implementation/deploy time; accept that no paid PITR/WORM storage is assumed.

## 10. Implementation Gate (M001.4b)

After approval, M001.4b is authorized to: add pinned `pgx/v5`, database config/pool with server-only env, `cmd/migrate`, initial forward-only migrations implementing §5, RLS/grants/triggers from ADR-003, and integration tests verified without `psql`. Until then, no database driver, migration, or runtime persistence code is added.?
