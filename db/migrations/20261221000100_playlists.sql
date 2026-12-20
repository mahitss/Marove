-- Personal YouTube playlists owned by authenticated Supabase users.
-- Forward-only migration; safe to run once in Supabase SQL Editor.

create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists playlists_user_id_created_at_idx
  on public.playlists (user_id, created_at desc);

create table if not exists public.playlist_items (
  id uuid primary key default gen_random_uuid(),
  playlist_id uuid not null references public.playlists (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  title text not null default '' check (char_length(title) <= 200),
  position integer not null check (position >= 0),
  created_at timestamptz not null default now()
);

create index if not exists playlist_items_playlist_id_position_idx
  on public.playlist_items (playlist_id, position asc);

create index if not exists playlist_items_user_id_idx
  on public.playlist_items (user_id);

-- Explicit grants for authenticated role (never anon).
grant select, insert, update, delete on table public.playlists to authenticated;
grant select, insert, update, delete on table public.playlist_items to authenticated;

alter table public.playlists enable row level security;
alter table public.playlist_items enable row level security;

-- Playlists RLS: users can only read and manage their own playlists.
drop policy if exists playlists_select_own on public.playlists;
create policy playlists_select_own
  on public.playlists
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists playlists_insert_own on public.playlists;
create policy playlists_insert_own
  on public.playlists
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists playlists_update_own on public.playlists;
create policy playlists_update_own
  on public.playlists
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists playlists_delete_own on public.playlists;
create policy playlists_delete_own
  on public.playlists
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Playlist items RLS: users can only read and manage items in their own playlists.
drop policy if exists playlist_items_select_own on public.playlist_items;
create policy playlist_items_select_own
  on public.playlist_items
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists playlist_items_insert_own on public.playlist_items;
create policy playlist_items_insert_own
  on public.playlist_items
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1
      from public.playlists p
      where p.id = playlist_id
        and p.user_id = (select auth.uid())
    )
  );

drop policy if exists playlist_items_update_own on public.playlist_items;
create policy playlist_items_update_own
  on public.playlist_items
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists playlist_items_delete_own on public.playlist_items;
create policy playlist_items_delete_own
  on public.playlist_items
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);
