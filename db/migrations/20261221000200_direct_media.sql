-- Direct media (.mp3, .m4a, .mp4) support for playlists and Supabase Storage.
-- Forward-only migration; safe to run once in Supabase SQL Editor.

alter table public.playlist_items
  add column if not exists source_type text not null default 'youtube',
  add column if not exists media_url text;

alter table public.playlist_items
  alter column video_id drop not null;

alter table public.playlist_items
  drop constraint if exists playlist_items_video_id_check;

alter table public.playlist_items
  drop constraint if exists playlist_items_source_check;

alter table public.playlist_items
  add constraint playlist_items_source_check check (
    (source_type = 'youtube' and video_id is not null and video_id ~ '^[A-Za-z0-9_-]{11}$')
    or (source_type = 'direct' and media_url is not null and media_url ~ '^https?://')
  );

-- Public bucket for user-uploaded listening-room media (.mp3, .m4a, .mp4).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'marove-media',
  'marove-media',
  true,
  52428800,
  array['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'video/mp4']
)
on conflict (id) do nothing;

drop policy if exists marove_media_public_read on storage.objects;
create policy marove_media_public_read
  on storage.objects
  for select
  using (bucket_id = 'marove-media');

drop policy if exists marove_media_auth_insert on storage.objects;
create policy marove_media_auth_insert
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'marove-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists marove_media_auth_delete on storage.objects;
create policy marove_media_auth_delete
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'marove-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
