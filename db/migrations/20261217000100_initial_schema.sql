-- MAROVE initial schema migration
-- Applied by apps/server/cmd/migrate (forward-only, one transaction per file).
-- All tables live in `public`; RLS policies are added in the RLS/audit migration.

-- 202612170001_initial_schema.sql
-- Identity/profiles keyed by Supabase Auth `sub` (UUID).
CREATE TABLE IF NOT EXISTS public.profiles (
    id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 50),
    platform_role text NOT NULL DEFAULT 'user'
        CHECK (platform_role IN ('user', 'platform_admin')),
    status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'suspended', 'banned')),
    is_banned boolean GENERATED ALWAYS AS (status = 'banned') STORED,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX profiles_platform_admins_idx ON public.profiles (id)
    WHERE platform_role = 'platform_admin';
CREATE INDEX profiles_non_active_idx ON public.profiles (id) WHERE status <> 'active';

-- Rooms. `code` is canonical uppercase (aligned with client room-code contract).
CREATE TABLE IF NOT EXISTS public.rooms (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE
        CHECK (code = upper(code) AND code ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
    host_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    visibility text NOT NULL DEFAULT 'unlisted'
        CHECK (visibility IN ('public', 'unlisted')),
    dj_mode text NOT NULL DEFAULT 'host_only'
        CHECK (dj_mode IN ('host_only', 'delegated')),
    current_video_id text
        CHECK (current_video_id IS NULL OR current_video_id ~ '^[A-Za-z0-9_-]{11}$'),
    playback_status text NOT NULL DEFAULT 'paused'
        CHECK (playback_status IN ('playing', 'paused')),
    playback_position_seconds double precision NOT NULL DEFAULT 0
        CHECK (playback_position_seconds >= 0
               AND playback_position_seconds <> 'NaN'::double precision),
    playback_started_at timestamptz,
    playback_revision bigint NOT NULL DEFAULT 0 CHECK (playback_revision >= 0),
    is_active boolean NOT NULL DEFAULT true,
    closed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT rooms_closed_consistency CHECK (
        (is_active AND closed_at IS NULL) OR (NOT is_active AND closed_at IS NOT NULL)
    )
);

CREATE INDEX rooms_host_active_idx ON public.rooms (host_id, updated_at DESC) WHERE is_active;
CREATE INDEX rooms_public_active_idx ON public.rooms (updated_at DESC)
    WHERE is_active AND visibility = 'public';

-- Room-scoped DJ delegation (does not confer Platform Admin powers).
CREATE TABLE IF NOT EXISTS public.room_dj_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    granted_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    granted_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoked_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
    CONSTRAINT room_dj_grants_self_check CHECK (user_id <> granted_by),
    CONSTRAINT room_dj_grants_revoked_check CHECK (
        (revoked_at IS NULL) = (revoked_by IS NULL)
    )
);

CREATE UNIQUE INDEX room_dj_grants_active_uniq
    ON public.room_dj_grants (room_id, user_id) WHERE revoked_at IS NULL;
CREATE INDEX room_dj_grants_user_active_idx
    ON public.room_dj_grants (user_id, room_id) WHERE revoked_at IS NULL;
CREATE INDEX room_dj_grants_room_idx ON public.room_dj_grants (room_id);

-- Shared queue items and per-user votes (product rules enforced server-side).
CREATE TABLE IF NOT EXISTS public.room_queue_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
    added_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    video_id text NOT NULL CHECK (video_id ~ '^[A-Za-z0-9_-]{11}$'),
    position integer NOT NULL CHECK (position >= 0),
    vote_count integer NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'playing', 'played', 'removed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    played_at timestamptz,
    CONSTRAINT room_queue_items_played_consistency CHECK (
        status <> 'played' OR played_at IS NOT NULL
    ),
    CONSTRAINT room_queue_items_room_position_key UNIQUE (room_id, position)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX room_queue_items_active_idx
    ON public.room_queue_items (room_id, position, created_at)
    WHERE status IN ('queued', 'playing');
CREATE INDEX room_queue_items_room_history_idx
    ON public.room_queue_items (room_id, created_at DESC);
CREATE INDEX room_queue_items_added_by_idx
    ON public.room_queue_items (added_by, created_at DESC);

CREATE TABLE IF NOT EXISTS public.room_queue_votes (
    queue_item_id uuid NOT NULL REFERENCES public.room_queue_items(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (queue_item_id, user_id)
);

CREATE INDEX room_queue_votes_user_idx ON public.room_queue_votes (user_id, created_at DESC);

-- Moderation bans by user account or keyed session hash (never raw IP).
CREATE TABLE IF NOT EXISTS public.moderation_bans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
    session_hash text
        CHECK (session_hash IS NULL OR session_hash ~ '^[a-f0-9]{64}$'),
    banned_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoked_by uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
    CONSTRAINT moderation_bans_target_check CHECK (
        user_id IS NOT NULL OR session_hash IS NOT NULL
    ),
    CONSTRAINT moderation_bans_revoked_check CHECK (
        (revoked_at IS NULL) = (revoked_by IS NULL)
    ),
    CONSTRAINT moderation_bans_expiry_check CHECK (
        expires_at IS NULL OR expires_at > created_at
    )
);

CREATE INDEX moderation_bans_user_active_idx
    ON public.moderation_bans (user_id, expires_at)
    WHERE revoked_at IS NULL AND user_id IS NOT NULL;
CREATE INDEX moderation_bans_session_active_idx
    ON public.moderation_bans (session_hash, expires_at)
    WHERE revoked_at IS NULL AND session_hash IS NOT NULL;
CREATE INDEX moderation_bans_banned_by_idx
    ON public.moderation_bans (banned_by, created_at DESC);
CREATE INDEX moderation_bans_expiry_idx
    ON public.moderation_bans (expires_at)
    WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

-- Locked-down schema ledger (migrator-owned; not exposed to browser roles).
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.schema_migrations (
    version text PRIMARY KEY CHECK (version ~ '^[0-9]{14}_[a-z0-9_]+$'),
    name text NOT NULL,
    checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
    applied_at timestamptz NOT NULL DEFAULT now(),
    applied_by text NOT NULL,
    execution_ms integer NOT NULL CHECK (execution_ms >= 0)
);

REVOKE ALL ON private.schema_migrations FROM PUBLIC, pg_read_all_data, pg_write_all_data;
