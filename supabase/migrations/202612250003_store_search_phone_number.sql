begin;

-- The map preview shows a call button only when the store has a phone number, but
-- these functions never returned one, so the button never appeared.
--
-- Only the returned columns change, so the deployed API keeps working. Postgres
-- cannot change a function's return type in place, hence drop + create.
drop function public.get_default_recommended_stores(double precision, double precision, double precision, text[], text, integer, integer);
drop function public.get_stores_within_radius(double precision, double precision, double precision, text[], text, integer, integer);

create function public.get_stores_within_radius(
  user_lat double precision,
  user_lng double precision,
  radius_km double precision default 5,
  category_names text[] default null,
  search_query text default null,
  page_limit integer default 50,
  page_offset integer default 0
)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json, phone_number text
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
    ), '[]'::json) as categories,
    s.phone_number::text
  from (
    select nearest.*, st_distance(nearest.geom::geography, origin) as meters
    from (
      select st.*
      from stores st
      where st.position_lat is not null
        and st.position_lng is not null
        and st.geom is not null
        and (category_names is null or exists (
          select 1
          from store_categories sc join categories c on sc.category_id = c.id
          where sc.store_id = st.id and c.name = any(category_names)
        ))
        -- strpos keeps %, _ and other pattern characters in the query literal.
        and (search_query is null
          or strpos(lower(st.name), lower(search_query)) > 0
          or strpos(lower(st.address), lower(search_query)) > 0)
      -- Index-assisted under row-level security; see 202612250001. <-> ranks on
      -- a sphere, so ten spare rows cover near ties around the end of the page.
      order by st.geom::geography <-> origin
      limit page_offset + page_limit + 10
    ) nearest
  ) s
  where s.meters <= radius_km * 1000
  order by s.meters, s.id
  limit page_limit offset page_offset;
end;
$$;

create function public.get_default_recommended_stores(
  default_lat double precision default 37.5006249,
  default_lng double precision default 127.0277083,
  radius_km double precision default 15,
  category_names text[] default null,
  search_query text default null,
  page_limit integer default 50,
  page_offset integer default 0
)
returns table (
  id integer, name text, address text,
  position_lat double precision, position_lng double precision,
  position_x double precision, position_y double precision,
  naver_rating double precision, kakao_rating double precision,
  business_hours jsonb, refill_items jsonb[],
  created_at timestamptz, updated_at timestamptz, geom geometry,
  image_urls text[], naver_place_id text, kakao_place_id text,
  distance_km double precision, categories json, phone_number text
)
language plpgsql
stable
set search_path = public
as $$
begin
  return query select * from public.get_stores_within_radius(
    default_lat, default_lng, radius_km, category_names, search_query, page_limit, page_offset
  );
end;
$$;

commit;
