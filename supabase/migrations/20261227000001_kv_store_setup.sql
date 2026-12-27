create table if not exists public.kv_store_c6ddaedf (
  key text primary key,
  value jsonb not null
);

alter table public.kv_store_c6ddaedf enable row level security;
