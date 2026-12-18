-- MAROVE RLS, privileges, audit-log immutability migration
-- Applied by apps/server/cmd/migrate (forward-only, one transaction per file).
-- Builds on 202612170001_initial_schema.sql.

-- 202612170002_rls_and_audit_immutability.sql

-- admin_audit_logs: append-only platform audit trail.
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    admin_role text NOT NULL CHECK (admin_role = 'platform_admin'),
    action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
    target_type text NOT NULL CHECK (char_length(target_type) BETWEEN 1 AND 50),
    target_id text
        CHECK (target_id IS NULL OR char_length(target_id) <= 128),
    outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'error')),
    reason text
        CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 1 AND 1000),
    request_id text NOT NULL
        CHECK (char_length(request_id) BETWEEN 8 AND 128),
    ip_hash text
        CHECK (ip_hash IS NULL OR ip_hash ~ '^[a-f0-9]{64}$'),
    metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(metadata_json) = 'object'
               AND pg_column_size(metadata_json) <= 4096),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX admin_audit_logs_created_at_idx
    ON public.admin_audit_logs (created_at DESC);
CREATE INDEX admin_audit_logs_admin_created_idx
    ON public.admin_audit_logs (admin_id, created_at DESC);
CREATE INDEX admin_audit_logs_target_idx
    ON public.admin_audit_logs (target_type, target_id, created_at DESC);
CREATE INDEX admin_audit_logs_action_created_idx
    ON public.admin_audit_logs (action, created_at DESC);

-- Trigger function that rejects any UPDATE/DELETE/TRUNCATE on audit logs.
CREATE OR REPLACE FUNCTION private.reject_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'admin_audit_logs is append-only: mutation is not permitted'
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Row-level triggers to block UPDATE/DELETE before any row is mutated.
CREATE TRIGGER admin_audit_logs_no_update
    BEFORE UPDATE ON public.admin_audit_logs
    FOR EACH ROW EXECUTE FUNCTION private.reject_audit_mutation();

CREATE TRIGGER admin_audit_logs_no_delete
    BEFORE DELETE ON public.admin_audit_logs
    FOR EACH ROW EXECUTE FUNCTION private.reject_audit_mutation();

-- Statement-level trigger to block TRUNCATE.
CREATE TRIGGER admin_audit_logs_no_truncate
    BEFORE TRUNCATE ON public.admin_audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION private.reject_audit_mutation();

-- Revoke defaults from Supabase-exposed roles on every business table.
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.rooms FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.room_dj_grants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.room_queue_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.room_queue_votes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.moderation_bans FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.admin_audit_logs FROM PUBLIC, anon, authenticated;

-- ADR-003 §7.2 authenticated PostgREST surface: read-only where a policy
-- allows it, plus UPDATE of the owning user's display_name column only.
-- anon keeps no table privileges; moderation_bans and admin_audit_logs keep
-- no authenticated privileges.
GRANT SELECT ON public.profiles, public.rooms, public.room_dj_grants,
    public.room_queue_items, public.room_queue_votes TO authenticated;
GRANT UPDATE (display_name) ON public.profiles TO authenticated;

-- RLS enabled on exposed tables; default deny when no policy applies.
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_dj_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_queue_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_queue_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

-- Profiles: authenticated users read own row; update own display_name only.
CREATE POLICY profiles_select_own ON public.profiles
    FOR SELECT TO authenticated
    USING (id = auth.uid());

CREATE POLICY profiles_update_own_display_name ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = auth.uid())
    WITH CHECK (id = auth.uid());

-- Rooms: active public rooms are readable by authenticated users.
CREATE POLICY rooms_select_public_active ON public.rooms
    FOR SELECT TO authenticated
    USING (is_active AND visibility = 'public');

-- room_dj_grants: authenticated users read own active grants only.
CREATE POLICY room_dj_grants_select_own_active ON public.room_dj_grants
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() AND revoked_at IS NULL);

-- room_queue_items: readable where parent room is active and public.
CREATE POLICY room_queue_items_select_public_active ON public.room_queue_items
    FOR SELECT TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.rooms r
            WHERE r.id = room_id
              AND r.is_active
              AND r.visibility = 'public'
        )
    );

-- room_queue_votes: authenticated users read own votes only.
CREATE POLICY room_queue_votes_select_own ON public.room_queue_votes
    FOR SELECT TO authenticated
    USING (user_id = auth.uid());

-- moderation_bans: no direct browser reads (checked via Go server).
-- admin_audit_logs: no direct browser reads/writes (checked via Go server).
-- anon role: no policies on any business table (default deny).

-- Supabase default privileges: future tables start locked down.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
    REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;

-- Privileged trigger function ownership.
REVOKE ALL ON FUNCTION private.reject_audit_mutation() FROM PUBLIC, anon, authenticated;
