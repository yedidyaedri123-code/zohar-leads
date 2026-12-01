-- A specific date can override the weekly hours.
-- Admin may write any rabbanit. A rabbanit may write only her own row.
-- Call center can read, so the calendar and the booking check stay accurate.

create table public.rabbanit_date_availability (
  rabbanit_id uuid not null references public.rabbaniyot(id) on delete cascade,
  on_date date not null,
  enabled boolean not null default true,
  start_time time not null default '09:00',
  end_time time not null default '22:00',
  primary key (rabbanit_id, on_date),
  constraint rabbanit_date_availability_range check (end_time > start_time)
);

create index rabbanit_date_availability_date_idx
  on public.rabbanit_date_availability (on_date);

alter table public.rabbanit_date_availability enable row level security;

revoke all on public.rabbanit_date_availability from anon, authenticated;
grant select, insert, update, delete on public.rabbanit_date_availability to authenticated;
grant all on public.rabbanit_date_availability to service_role;

create policy rabbanit_date_availability_select
  on public.rabbanit_date_availability
  for select to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (select private.app_role()) = 'call_center'
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_id = (select private.my_rabbaniya_id())
    )
  );

create policy rabbanit_date_availability_write
  on public.rabbanit_date_availability
  for all to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_id = (select private.my_rabbaniya_id())
    )
  )
  with check (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_id = (select private.my_rabbaniya_id())
    )
  );
