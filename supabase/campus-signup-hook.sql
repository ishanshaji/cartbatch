begin;

create schema if not exists private;

create table if not exists private.cartbatch_signup_domains (
  domain text primary key check (domain = lower(trim(domain)))
);

alter table private.cartbatch_signup_domains enable row level security;
revoke all on table private.cartbatch_signup_domains from public, anon, authenticated;
grant usage on schema private to supabase_auth_admin;
grant select on table private.cartbatch_signup_domains to supabase_auth_admin;

drop policy if exists cartbatch_auth_reads_domains on private.cartbatch_signup_domains;
create policy cartbatch_auth_reads_domains
  on private.cartbatch_signup_domains
  for select
  to supabase_auth_admin
  using (true);

insert into private.cartbatch_signup_domains (domain)
values ('manit.ac.in'), ('stu.manit.ac.in')
on conflict (domain) do nothing;

create or replace function public.cartbatch_check_signup_domain(event jsonb)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with signup as (select lower(trim(event #>> '{user,email}')) as email)
  select case when exists (
    select 1
    from signup
    join private.cartbatch_signup_domains as allowed
      on allowed.domain = split_part(signup.email, '@', 2)
    where signup.email ~ '^[^@]+@[^@]+$'
  ) then '{}'::jsonb else jsonb_build_object(
    'error', jsonb_build_object(
      'message', 'Sign up with an approved university email.',
      'http_code', 403
    )
  ) end;
$$;

revoke execute on function public.cartbatch_check_signup_domain(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.cartbatch_check_signup_domain(jsonb) to supabase_auth_admin;

commit;
