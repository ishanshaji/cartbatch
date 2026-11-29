-- CartBatch data in Supabase, used by the Netlify deployment (store-supabase.mjs).
-- Only the server, holding the project's secret key, can read or write these tables: RLS is on with no policies
-- and the browser-facing roles have no grants. Safe to run more than once.
begin;

create table if not exists public.cartbatch_users (
  id uuid primary key,
  email text not null unique,
  name text not null,
  domain text not null,
  supabase_id uuid unique,
  created_at timestamptz not null default now()
);

create table if not exists public.cartbatch_sessions (
  id text primary key,
  user_id uuid not null references public.cartbatch_users (id) on delete cascade,
  until bigint not null
);
create index if not exists cartbatch_sessions_until on public.cartbatch_sessions (until);
create index if not exists cartbatch_sessions_user on public.cartbatch_sessions (user_id);

create table if not exists public.cartbatch_batches (
  id uuid primary key,
  domain text not null,
  status text not null,
  expires_at bigint not null,
  updated_at bigint not null,
  member_ids uuid[] not null,
  rev integer not null default 1,
  data jsonb not null
);
create index if not exists cartbatch_batches_feed on public.cartbatch_batches (domain, status, expires_at);
create index if not exists cartbatch_batches_members on public.cartbatch_batches using gin (member_ids);
create index if not exists cartbatch_batches_activity on public.cartbatch_batches (updated_at);

create table if not exists public.cartbatch_rate_limits (
  key text primary key,
  count integer not null,
  until bigint not null
);

create table if not exists public.cartbatch_meta (key text primary key, value text not null);

-- "Request your university" submissions. Read them in the Supabase Table Editor.
create table if not exists public.cartbatch_university_requests (
  id uuid primary key,
  university text not null,
  email text,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['cartbatch_users', 'cartbatch_sessions', 'cartbatch_batches', 'cartbatch_rate_limits', 'cartbatch_meta', 'cartbatch_university_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

-- Atomic fixed-window counter. Returns true while the caller is within the limit.
create or replace function public.cartbatch_hit(p_key text, p_limit integer, p_window_ms bigint)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  hits integer;
begin
  insert into public.cartbatch_rate_limits as r (key, count, until)
  values (p_key, 1, now_ms + p_window_ms)
  on conflict (key) do update set
    count = case when r.until <= now_ms then 1 else r.count + 1 end,
    until = case when r.until <= now_ms then now_ms + p_window_ms else r.until end
  returning count into hits;
  return hits <= p_limit;
end;
$$;

-- Deletes expired sessions and counters, and batches idle since p_before_ms (0 keeps batches).
-- Returns the deleted batch ids so the caller can remove their receipt files from Storage.
create or replace function public.cartbatch_purge(p_now_ms bigint, p_before_ms bigint)
returns table (batch_id uuid, sessions bigint)
language plpgsql
security invoker
set search_path = ''
as $$
declare removed bigint;
begin
  delete from public.cartbatch_sessions where until <= p_now_ms;
  get diagnostics removed = row_count;
  delete from public.cartbatch_rate_limits where until <= p_now_ms;
  return query
    with gone as (
      delete from public.cartbatch_batches where p_before_ms > 0 and updated_at < p_before_ms returning id
    )
    select gone.id, removed from gone
    union all
    select null::uuid, removed;
end;
$$;

revoke execute on function public.cartbatch_hit(text, integer, bigint) from public, anon, authenticated;
revoke execute on function public.cartbatch_purge(bigint, bigint) from public, anon, authenticated;
grant execute on function public.cartbatch_hit(text, integer, bigint) to service_role;
grant execute on function public.cartbatch_purge(bigint, bigint) to service_role;

-- Private bucket for checkout screenshots. Only the server reads it; students fetch receipts through the API.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cartbatch-receipts', 'cartbatch-receipts', false, 3145728, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
