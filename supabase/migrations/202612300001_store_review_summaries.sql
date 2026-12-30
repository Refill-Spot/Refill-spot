begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

-- One row per requested, published store visible to the caller. Aggregate
-- before PostgREST applies its row limit. A profile is not required to rate.
create function public.get_store_review_summaries(p_store_ids integer[])
returns table (store_id integer, review_count bigint, avg_rating numeric)
language plpgsql
stable
security invoker
set search_path = ''
as $$
begin
  -- Bound the input (including duplicates) to one store page.
  if p_store_ids is null or cardinality(p_store_ids) > 100
     or array_ndims(p_store_ids) > 1
     or exists (select from unnest(p_store_ids) as ids(id) where id is null or id <= 0)
  then
    raise exception 'Expected at most 100 positive store IDs' using errcode = '22023';
  end if;

  return query
  select s.id,
    -- Match summarizeReviews: no rows means zero, only invalid rows means
    -- unavailable. Permission and query errors must propagate to the caller.
    case when count(r.store_id) = 0 then 0::bigint
         else nullif(count(*) filter (where r.rating between 1 and 5), 0)
    end,
    round(avg(r.rating::numeric) filter (where r.rating between 1 and 5), 1)
  from public.stores as s
  left join public.reviews as r on r.store_id = s.id
  where s.id = any(p_store_ids) and s.publication_status = 'published'
  group by s.id
  order by s.id;
end;
$$;

revoke all on function public.get_store_review_summaries(integer[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_store_review_summaries(integer[])
  to anon, authenticated;

commit;
