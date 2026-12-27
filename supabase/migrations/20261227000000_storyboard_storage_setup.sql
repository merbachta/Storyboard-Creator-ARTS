-- Storyboard Storage setup
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'storyboard-images',
  'storyboard-images',
  true,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/svg+xml',
    'image/avif',
    'audio/webm',
    'audio/mp4',
    'application/json'
  ]::text[]
)
on conflict (id) do update
set
  name = excluded.name,
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read storyboard-images"
  on storage.objects;
drop policy if exists "Public upload storyboard-images"
  on storage.objects;
drop policy if exists "Public update storyboard-images"
  on storage.objects;
drop policy if exists "Public delete storyboard-images"
  on storage.objects;

create policy "Public read storyboard-images"
on storage.objects
for select
to public
using (bucket_id = 'storyboard-images');

create policy "Public upload storyboard-images"
on storage.objects
for insert
to anon, authenticated
with check (bucket_id = 'storyboard-images');

create policy "Public update storyboard-images"
on storage.objects
for update
to anon, authenticated
using (bucket_id = 'storyboard-images')
with check (bucket_id = 'storyboard-images');

create policy "Public delete storyboard-images"
on storage.objects
for delete
to anon, authenticated
using (bucket_id = 'storyboard-images');
