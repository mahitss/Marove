-- MAROVE automatic profile provisioning migration
-- Applied by apps/server/cmd/migrate (forward-only, one transaction per file).
-- Ensures every Supabase Auth user receives a default non-admin profile row
-- (`platform_role = 'user'`, `status = 'active'`) so Go JWT verification can
-- resolve their identity while keeping Platform Admin strictly server-assigned.

-- 20261219000100_auto_provision_profiles.sql

CREATE OR REPLACE FUNCTION private.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    derived_name text;
BEGIN
    derived_name := btrim(left(COALESCE(
        NULLIF(btrim(NEW.raw_user_meta_data->>'display_name'), ''),
        NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''),
        NULLIF(btrim(split_part(COALESCE(NEW.email, ''), '@', 1)), ''),
        'Listener'
    ), 50));

    -- Strictly assign platform_role = 'user' and status = 'active'.
    -- User-supplied metadata is never trusted for roles or privileges.
    INSERT INTO public.profiles (id, display_name, platform_role, status)
    VALUES (NEW.id, derived_name, 'user', 'active')
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION private.handle_new_auth_user();

-- Backfill any existing auth.users missing a public.profiles row.
INSERT INTO public.profiles (id, display_name, platform_role, status)
SELECT
    u.id,
    btrim(left(COALESCE(
        NULLIF(btrim(u.raw_user_meta_data->>'display_name'), ''),
        NULLIF(btrim(u.raw_user_meta_data->>'full_name'), ''),
        NULLIF(btrim(split_part(COALESCE(u.email, ''), '@', 1)), ''),
        'Listener'
    ), 50)),
    'user',
    'active'
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;
