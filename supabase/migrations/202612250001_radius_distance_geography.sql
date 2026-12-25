begin;

-- The radius RPC measured distance in EPSG:3857, which stretches lengths by
-- 1/cos(latitude): about 1.26x in Seoul, so a "5 km" search covered only about
-- 4 km. Measure in metres on the WGS84 spheroid (geography) instead.
create index idx_stores_geom_geography on public.stores using gist ((geom::geography));

-- Clients read stores through row-level security. st_dwithin() is not leakproof,
-- so under RLS it can only filter rows and never drives an index scan. An
-- ORDER BY ... <-> ... LIMIT does use the index for every role, so take the
-- nearest visible stores first and apply the radius to those.
--
-- create or replace keeps the signature, owner and grants, and
-- get_default_recommended_stores() keeps calling this function.
create or replace function public.get_stores_within_radius(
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
declare
  origin constant geography := st_setsrid(st_makepoint(user_lng, user_lat), 4326)::geography;
begin
  return query
  select
    s.id, s.name, s.address, s.position_lat, s.position_lng, s.position_x, s.position_y,
    s.naver_rating, s.kakao_rating, s.business_hours, s.refill_items,
    s.created_at, s.updated_at, s.geom, s.image_urls, s.naver_place_id, s.kakao_place_id,
    round((s.meters / 1000.0)::numeric, 2)::double precision as distance_km,
    coalesce((
      select json_agg(c.name)
      from store_categories sc join categories c on sc.category_id = c.id
      where sc.store_id = s.id
    ), '[]'::json) as categories
  from (
    select nearest.*, st_distance(nearest.geom::geography, origin) as meters
    from (
      select st.*
      from stores st
      where st.position_lat is not null
        and st.position_lng is not null
        and st.geom is not null
      order by st.geom::geography <-> origin
      -- <-> ranks on a sphere, a fraction of a percent off the spheroid. The ten
      -- spare rows keep near ties around the 50th store from being cut early.
      limit 60
    ) nearest
  ) s
  where s.meters <= radius_km * 1000
  order by s.meters
  limit 50;
end;
$$;

commit;
