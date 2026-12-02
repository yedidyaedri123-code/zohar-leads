-- Availability is whole days, and only an admin may change them.
-- Weekly hours are retired. A row in rabbanit_date_availability means
-- that rabbanit is free for the entire date.

drop table if exists public.rabbanit_availability;

delete from public.rabbanit_date_availability where enabled = false;

alter table public.rabbanit_date_availability
  drop constraint if exists rabbanit_date_availability_range;

alter table public.rabbanit_date_availability
  drop column if exists start_time,
  drop column if exists end_time,
  drop column if exists enabled;

drop policy if exists rabbanit_date_availability_write on public.rabbanit_date_availability;

create policy rabbanit_date_availability_write
  on public.rabbanit_date_availability
  for all to authenticated
  using ((select private.app_role()) = 'admin')
  with check ((select private.app_role()) = 'admin');
