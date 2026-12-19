begin;

-- Publication is store data, not application code. Hidden rows keep their
-- favorites and reviews; anonymous and signed-in clients simply cannot read them.
alter table public.stores
  add column publication_status text not null default 'published'
    constraint stores_publication_status check (publication_status in ('published', 'hidden')),
  add column publication_reason text,
  add constraint stores_publication_reason check (
    (publication_status = 'published' and publication_reason is null)
    or (publication_status = 'hidden' and btrim(coalesce(publication_reason, '')) <> '')
  );

comment on column public.stores.publication_status is
  'published rows are readable by clients; hidden rows stay in the database for review and favorites.';
comment on column public.stores.publication_reason is
  'Evidence summary for a hidden row; required while hidden and cleared when republished.';

-- Structured weekly hours replace free-text open_hours/break_time.
-- days[0..6] = Monday..Sunday. Semantic rules (last order inside an opening,
-- breaks inside an opening) are enforced by lib/business-hours.ts on write.
create function public.valid_business_hours(value jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select value is null or (
    jsonb_typeof(value) = 'object'
    and jsonb_typeof(value -> 'days') = 'array'
    and jsonb_array_length(value -> 'days') = 7
    and (value -> 'note' is null or jsonb_typeof(value -> 'note') in ('string', 'null'))
    and not (value @? '$.days[*] ? (!(@.status == "open" || @.status == "closed" || @.status == "unknown"))')
    and not (value @? '$.days[*] ? (@.status == "open" && !(exists(@.periods[0])))')
    and not (value @? '$.days[*].periods[*] ? (!(@.start like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || !(@.end like_regex "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$"))')
    and not (value @? '$.days[*].breaks[*] ? (!(@.start like_regex "^([01][0-9]|2[0-3]):[0-5][0-9]$") || !(@.end like_regex "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$"))')
    and not (value @? '$.days[*] ? (@.lastOrder != null && !(@.lastOrder like_regex "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$"))')
  )
$$;

alter table public.stores
  add column business_hours jsonb
    constraint stores_business_hours_shape check (public.valid_business_hours(business_hours)),
  add column hours_verified_at timestamptz,
  add column menu_verified_at timestamptz;

comment on column public.stores.business_hours is
  '{"days":[7 x {"status":"open","periods":[{"start","end","label"?}],"breaks":[{"start","end"}],"lastOrder"} | {"status":"closed"} | {"status":"unknown"}], "note"}; Monday first.';
comment on column public.stores.hours_verified_at is 'When business_hours last matched a cited source.';
comment on column public.stores.menu_verified_at is 'When refill_items last matched a cited source.';

-- Every update to a store row is recorded field by field. Writers attribute a
-- change with the x-refill-batch / x-refill-sources (space separated) /
-- x-refill-note (base64 UTF-8) request headers, or the refill.change_* settings.
create table public.store_changes (
  id bigint generated always as identity primary key,
  store_id integer not null references public.stores (id) on delete cascade,
  field text not null,
  old_value jsonb,
  new_value jsonb,
  batch text,
  sources text[] not null default '{}',
  note text,
  changed_at timestamptz not null default now()
);
create index store_changes_store_idx on public.store_changes (store_id, changed_at desc);
create index store_changes_batch_idx on public.store_changes (batch);
alter table public.store_changes enable row level security;
revoke all privileges on table public.store_changes from anon, authenticated;

create function public.log_store_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  headers jsonb := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  change_batch text := coalesce(nullif(current_setting('refill.change_batch', true), ''), headers ->> 'x-refill-batch');
  change_sources text := coalesce(nullif(current_setting('refill.change_sources', true), ''), headers ->> 'x-refill-sources');
  change_note text := coalesce(
    nullif(current_setting('refill.change_note', true), ''),
    convert_from(decode(headers ->> 'x-refill-note', 'base64'), 'UTF8')
  );
  before jsonb := to_jsonb(old);
  after jsonb := to_jsonb(new);
  field text;
begin
  for field in select jsonb_object_keys(after) loop
    if field not in ('updated_at', 'geom', 'position_x', 'position_y', 'hours_verified_at', 'menu_verified_at')
      and (before -> field) is distinct from (after -> field) then
      insert into public.store_changes (store_id, field, old_value, new_value, batch, sources, note)
      values (
        new.id, field, before -> field, after -> field, change_batch,
        coalesce(regexp_split_to_array(nullif(btrim(change_sources), ''), '\s+'), '{}'),
        change_note
      );
    end if;
  end loop;
  return new;
end;
$$;

create trigger log_store_changes
after update on public.stores
for each row execute function public.log_store_changes();

-- Open questions that need a phone call or a newer source.
create table public.store_data_issues (
  id bigint generated always as identity primary key,
  store_id integer not null references public.stores (id) on delete cascade,
  field text not null
    constraint store_data_issues_field check (field in ('business_hours', 'refill_items', 'phone_number', 'address', 'publication', 'identity')),
  detail text not null constraint store_data_issues_detail check (btrim(detail) <> ''),
  sources text[] not null default '{}',
  status text not null default 'open'
    constraint store_data_issues_status check (status in ('open', 'resolved', 'dismissed')),
  resolution text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint store_data_issues_resolution check (
    (status = 'open' and resolved_at is null and resolution is null)
    or (status <> 'open' and resolved_at is not null and btrim(coalesce(resolution, '')) <> '')
  )
);
create index store_data_issues_open_idx on public.store_data_issues (store_id) where status = 'open';
alter table public.store_data_issues enable row level security;
revoke all privileges on table public.store_data_issues from anon, authenticated;

-- Row-level publication policy replaces the code-level exclusion list.
drop policy "Enable read access for all users" on public.stores;
create policy stores_published_read on public.stores
  for select to anon, authenticated
  using (publication_status = 'published');

alter policy "Users can insert their own favorites" on public.favorites
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.stores s where s.id = store_id and s.publication_status = 'published')
  );
alter policy "Users can insert their own reviews" on public.reviews
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from public.stores s where s.id = store_id and s.publication_status = 'published')
  );

-- Service-role entry point; the admin wrapper below checks the caller first.
create function public.set_store_publication(
  p_store_id integer,
  p_status text,
  p_reason text,
  p_sources text[] default '{}',
  p_batch text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('published', 'hidden') then
    raise exception 'invalid publication status %', p_status using errcode = '22023';
  end if;
  if btrim(coalesce(p_reason, '')) = '' then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  perform set_config('refill.change_batch', coalesce(p_batch, 'publication'), true);
  perform set_config('refill.change_sources', array_to_string(coalesce(p_sources, '{}'), ' '), true);
  perform set_config('refill.change_note', btrim(p_reason), true);
  update public.stores
  set publication_status = p_status,
      publication_reason = case when p_status = 'hidden' then btrim(p_reason) end,
      updated_at = now()
  where id = p_store_id and publication_status <> p_status;
  if not found then
    raise exception 'store % not found or already %', p_store_id, p_status using errcode = 'P0002';
  end if;
end;
$$;
revoke execute on function public.set_store_publication(integer, text, text, text[], text) from public, anon, authenticated;
grant execute on function public.set_store_publication(integer, text, text, text[], text) to service_role;

create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and (coalesce(p.is_admin, false) or p.role = 'admin')
  )
$$;

create function public.admin_set_store_publication(
  p_store_id integer,
  p_status text,
  p_reason text,
  p_sources text[] default '{}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'administrator only' using errcode = '42501';
  end if;
  perform public.set_store_publication(p_store_id, p_status, p_reason, p_sources, 'admin:' || (select auth.uid())::text);
end;
$$;
revoke execute on function public.admin_set_store_publication(integer, text, text, text[]) from public, anon;
grant execute on function public.admin_set_store_publication(integer, text, text, text[]) to authenticated;

create function public.admin_hidden_stores()
returns table (id integer, name text, address text, publication_reason text, hidden_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'administrator only' using errcode = '42501';
  end if;
  return query
    select s.id, s.name, s.address, s.publication_reason,
      (select max(c.changed_at) from public.store_changes c
        where c.store_id = s.id and c.field = 'publication_status')
    from public.stores s
    where s.publication_status = 'hidden'
    order by s.id;
end;
$$;
revoke execute on function public.admin_hidden_stores() from public, anon;
grant execute on function public.admin_hidden_stores() to authenticated;

-- The radius RPC returns business_hours. open_hours stays until the legacy
-- column is dropped so the previous deployment keeps working during rollout.
drop function public.get_default_recommended_stores(double precision, double precision, double precision);
drop function public.get_stores_within_radius(double precision, double precision, double precision);

create function public.get_stores_within_radius(user_lat double precision, user_lng double precision, radius_km double precision default 5)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  open_hours text, business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json
)
language plpgsql
stable
as $$
begin
  return query
  select
    s.id, s.name, s.address, s.position_lat, s.position_lng, s.position_x, s.position_y,
    s.naver_rating, s.kakao_rating, s.open_hours, s.business_hours, s.refill_items,
    s.created_at, s.updated_at, s.geom, s.image_urls, s.naver_place_id, s.kakao_place_id,
    round((st_distance(
      st_transform(st_setsrid(st_makepoint(user_lng, user_lat), 4326), 3857),
      st_transform(s.geom, 3857)
    ) / 1000.0)::numeric, 2)::double precision as distance_km,
    coalesce((
      select json_agg(c.name)
      from store_categories sc join categories c on sc.category_id = c.id
      where sc.store_id = s.id
    ), '[]'::json) as categories
  from stores s
  where s.position_lat is not null
    and s.position_lng is not null
    and s.geom is not null
    and st_dwithin(
      st_transform(st_setsrid(st_makepoint(user_lng, user_lat), 4326), 3857),
      st_transform(s.geom, 3857),
      radius_km * 1000
    )
  order by st_distance(
    st_transform(st_setsrid(st_makepoint(user_lng, user_lat), 4326), 3857),
    st_transform(s.geom, 3857)
  )
  limit 50;
end;
$$;

create function public.get_default_recommended_stores(default_lat double precision default 37.5006249, default_lng double precision default 127.0277083, radius_km double precision default 15)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  open_hours text, business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json
)
language plpgsql
stable
as $$
begin
  return query select * from public.get_stores_within_radius(default_lat, default_lng, radius_km);
end;
$$;

commit;
