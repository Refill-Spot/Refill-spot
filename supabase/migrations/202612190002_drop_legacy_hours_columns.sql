begin;

-- Drop legacy free-text open_hours/break_time columns after production rollout
-- of structured business_hours. Recreate both radius RPCs first so their
-- signatures and queries no longer reference stores.open_hours, while keeping
-- search_path pinned to public.
drop function public.get_default_recommended_stores(double precision, double precision, double precision);
drop function public.get_stores_within_radius(double precision, double precision, double precision);

create function public.get_stores_within_radius(
  user_lat double precision,
  user_lng double precision,
  radius_km double precision default 5
)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json
)
language plpgsql
stable
set search_path = public
as $$
begin
  return query
  select
    s.id, s.name, s.address, s.position_lat, s.position_lng, s.position_x, s.position_y,
    s.naver_rating, s.kakao_rating, s.business_hours, s.refill_items,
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

create function public.get_default_recommended_stores(
  default_lat double precision default 37.5006249,
  default_lng double precision default 127.0277083,
  radius_km double precision default 15
)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json
)
language plpgsql
stable
set search_path = public
as $$
begin
  return query select * from public.get_stores_within_radius(default_lat, default_lng, radius_km);
end;
$$;

alter table public.stores
  drop column if exists open_hours,
  drop column if exists break_time;

commit;
