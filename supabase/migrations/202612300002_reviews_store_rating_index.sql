begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- The user_id / store_id unique key cannot seek by store alone. Reuse a
-- full B-tree with the same leading key and rating (including INCLUDE).
do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_index i
    join pg_catalog.pg_class idx on idx.oid = i.indexrelid
    join pg_catalog.pg_am am on am.oid = idx.relam
    join pg_catalog.pg_attribute s on s.attrelid = i.indrelid and s.attname = 'store_id'
    join pg_catalog.pg_attribute r on r.attrelid = i.indrelid and r.attname = 'rating'
    where i.indrelid = 'public.reviews'::regclass
      and am.amname = 'btree' and i.indisvalid and i.indisready
      and i.indpred is null and i.indkey[0] = s.attnum
      and r.attnum = any(i.indkey)
  ) then
    create index reviews_store_rating_idx on public.reviews (store_id, rating);
  end if;
end;
$$;

commit;
