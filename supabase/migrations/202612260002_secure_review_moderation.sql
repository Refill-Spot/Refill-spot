begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- The function used to trust the administrator id sent by the caller, so
-- anyone could delete a review by passing a public administrator id. The
-- session itself must now belong to that administrator.
create or replace function public.delete_review_as_admin(review_id integer, admin_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() or admin_user_id is distinct from (select auth.uid()) then
    raise exception 'administrator only' using errcode = '42501';
  end if;
  delete from public.reviews r where r.id = delete_review_as_admin.review_id;
  if not found then
    raise exception 'Review not found';
  end if;
end;
$$;
revoke execute on function public.delete_review_as_admin(integer, uuid) from public, anon, service_role;
grant execute on function public.delete_review_as_admin(integer, uuid) to authenticated;

-- Reports had no administrator policy, so moderation saw and updated no rows.
create policy "Admins can view all reports" on public.review_reports
  for select to authenticated
  using ((select public.is_admin()));
create policy "Admins can process reports" on public.review_reports
  for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()) and reviewed_by = (select auth.uid()));

commit;
