-- Lets exactly one server send a given PKCE authorization code to Auth.
-- Supabase Auth reads the code without a row lock, so two overlapping
-- exchanges can both succeed. Apply before deploying the code that calls this.
begin;

-- Only a SHA-256 fingerprint is stored: no code, verifier, session or user.
create table public.auth_callback_claims (
  fingerprint text primary key check (fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);

alter table public.auth_callback_claims enable row level security;
revoke all on table public.auth_callback_claims
  from public, anon, authenticated, service_role;

create function public.claim_auth_callback(p_fingerprint text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- Each call removes more rows than it adds, so no scheduled job is needed.
  delete from public.auth_callback_claims
  where fingerprint in (
    select c.fingerprint
    from public.auth_callback_claims as c
    where c.expires_at < now()
    limit 100
    for update skip locked
  );

  -- The primary key decides the winner. A concurrent caller waits for this
  -- transaction and then finds the row. Auth codes expire after 5 minutes.
  insert into public.auth_callback_claims (fingerprint, expires_at)
  values (p_fingerprint, now() + interval '10 minutes')
  on conflict do nothing;
  return found;
end;
$$;

revoke all on function public.claim_auth_callback(text)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_auth_callback(text) to service_role;

commit;
