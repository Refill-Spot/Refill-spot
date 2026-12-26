begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- Reporters could insert their own report as already processed, with any
-- administrator as the reviewer. New reports must wait for moderation.
alter policy "Users can create reports" on public.review_reports
  with check (
    (select auth.uid()) = user_id
    and status = 'pending'
    and reviewed_at is null
    and reviewed_by is null
  );

commit;
