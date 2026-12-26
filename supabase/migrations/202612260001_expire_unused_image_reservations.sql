begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- Failed uploads used to occupy one of the owner's 20 slots forever. A
-- reservation now accepts an upload for 24 hours only. Afterwards it stops
-- counting when nothing was stored, and a completed upload whose finalization
-- was lost is finalized so the ordinary cleanup can collect it. No reservation
-- row or Storage object is deleted here.
create or replace function public.managed_image_storage_insert_allowed(
  p_bucket_id text, p_name text, p_owner_id text, p_owner uuid
)
returns boolean
language plpgsql security definer
set search_path = ''
as $function$
declare
  asset public.managed_image_assets%rowtype;
  caller_id uuid := auth.uid();
begin
  if not public.managed_image_is_storage_path(p_bucket_id, p_name) then return true; end if;
  select a.* into asset from public.managed_image_assets as a
    where a.bucket_id = p_bucket_id and a.object_path = p_name for update;
  if not found then return false; end if;
  -- Signing a URL performs an INSERT permission check without completing an
  -- upload. A minted capability can later bypass these RLS mutation fences.
  -- Accept only the normalized standard upload API operation, never signing,
  -- signed-token upload, an absent operation, or an auth.role() bypass.
  if storage.allow_only_operation('object.upload') is distinct from true then return false; end if;
  -- An expired reservation no longer counts, so it must never receive a file.
  if asset.created_at <= pg_catalog.clock_timestamp() - interval '24 hours' then return false; end if;
  return auth.role() = 'authenticated' and caller_id is not null
    and asset.state = 'uploading' and asset.owner_id = caller_id
    and p_owner_id = caller_id::text and (p_owner is null or p_owner = caller_id);
end;
$function$;

create or replace function public.reserve_managed_image(p_bucket_id text, p_extension text)
returns table (asset_id uuid, bucket_id text, object_path text, canonical_url text, state text)
language plpgsql security definer
set search_path = ''
as $function$
declare
  caller_id uuid := auth.uid();
  candidate_id uuid;
  candidate_path text;
  attempt integer;
  expired_before timestamptz := pg_catalog.clock_timestamp() - interval '24 hours';
begin
  if auth.role() is distinct from 'authenticated' or caller_id is null then
    raise exception 'Authenticated image owner required' using errcode = '42501';
  end if;
  perform public.managed_image_require_active();
  if p_bucket_id is null or p_bucket_id not in ('review-images', 'profile-images')
    or p_extension is null or p_extension not in ('jpg', 'png', 'webp') then
    raise exception 'Unsupported managed image bucket or extension' using errcode = '22023';
  end if;

  insert into public.managed_image_reservation_owners as o (owner_id)
    values (caller_id)
    on conflict (owner_id) do update set owner_id = excluded.owner_id;
  if (select count(*) from public.managed_image_assets as a
      where a.owner_id = caller_id and a.state = 'uploading') >= 20 then
    for candidate_id in
      select a.asset_id from public.managed_image_assets as a
      join storage.objects as o on o.bucket_id = a.bucket_id and o.name = a.object_path
      where a.owner_id = caller_id and a.state = 'uploading' and a.created_at <= expired_before
      order by a.asset_id
    loop
      begin
        perform public.finalize_managed_image(candidate_id);
      exception when raise_exception then
        null; -- An unverifiable object keeps its slot.
      end;
    end loop;
    if (select count(*) from public.managed_image_assets as a
        where a.owner_id = caller_id and a.state = 'uploading'
          and (a.created_at > expired_before or exists (
            select 1 from storage.objects as o
            where o.bucket_id = a.bucket_id and o.name = a.object_path))) >= 20 then
      raise exception 'Outstanding managed image reservation limit reached (20)' using errcode = '54000';
    end if;
  end if;

  for attempt in 1..10 loop
    candidate_id := pg_catalog.gen_random_uuid();
    candidate_path := caller_id::text || '/managed-' || candidate_id::text || '.' || p_extension;
    if exists (select 1 from public.managed_image_legacy_ids as l where l.asset_id = candidate_id)
      or exists (select 1 from public.managed_image_assets as a where a.asset_id = candidate_id)
      or exists (select 1 from storage.objects as o where o.bucket_id = p_bucket_id and o.name = candidate_path) then
      continue;
    end if;
    return query
      insert into public.managed_image_assets as a (asset_id, owner_id, bucket_id, extension, object_path)
      values (candidate_id, caller_id, p_bucket_id, p_extension, candidate_path)
      returning a.asset_id, a.bucket_id, a.object_path, a.canonical_url, a.state;
    return;
  end loop;
  raise exception 'Could not reserve an unused managed image key';
end;
$function$;

-- CREATE OR REPLACE preserves both function identities, owners and grants.
commit;
