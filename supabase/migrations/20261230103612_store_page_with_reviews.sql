-- Enable STORE_PAGE_REVIEWS_RPC=true on the server only after this migration.
-- Unset the flag to revert immediately to the two original search RPCs.
begin;

-- Keep both original RPCs callable by older clients. As in the route, page_limit
-- includes one extra row for hasMore. Never aggregate reviews for that row.
create function public.get_store_page_with_reviews(
  user_lat double precision default null,
  user_lng double precision default null,
  radius_km double precision default 5,
  category_names text[] default null,
  search_query text default null,
  page_limit integer default 21,
  page_offset integer default 0
)
returns table (store json, review_count bigint, rating_sum double precision)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  if (user_lat is null) <> (user_lng is null)
     or page_limit is null or page_limit not between 2 and 101
     or page_offset is null or page_offset not between 0 and 999900 then
    raise exception 'Invalid store page' using errcode = '22023';
  end if;

  return query
  with page as materialized (
    select s.*
    from public.get_stores_within_radius(
      user_lat, user_lng, radius_km, category_names, search_query, page_limit, page_offset
    ) with ordinality as s
    where user_lat is not null
    union all
    select s.*
    from public.get_default_recommended_stores(
      category_names => category_names, search_query => search_query,
      page_limit => page_limit, page_offset => page_offset
    ) with ordinality as s
    where user_lat is null
  ), stats as (
    select r.store_id,
      count(*) filter (where r.rating between 1 and 5) as valid_count,
      sum(r.rating) filter (where r.rating between 1 and 5) as total
    from public.reviews r
    join page p on p.id = r.store_id and p.ordinality < page_limit
    group by r.store_id
  )
  select row_to_json(item),
    case when p.ordinality >= page_limit then null
         when stats.store_id is null then 0
         else nullif(stats.valid_count, 0) end,
    stats.total
  from page p
  -- The list already has numeric coordinates. Do not serialize the PostGIS
  -- geometry, the internal row number or future fields from the source RPCs.
  cross join lateral (
    select p.id, p.name, p.address, p.position_lat, p.position_lng,
      p.position_x, p.position_y, p.naver_rating, p.kakao_rating,
      p.business_hours, p.refill_items, p.created_at, p.updated_at,
      p.image_urls, p.naver_place_id, p.kakao_place_id,
      p.distance_km, p.categories, p.phone_number
  ) as item
  left join stats on stats.store_id = p.id
  order by p.ordinality;
end;
$$;

revoke execute on function public.get_store_page_with_reviews(
  double precision, double precision, double precision, text[], text, integer, integer
) from public;
grant execute on function public.get_store_page_with_reviews(
  double precision, double precision, double precision, text[], text, integer, integer
) to anon, authenticated;

commit;
