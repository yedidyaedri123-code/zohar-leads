-- Free-amount standing orders on events.
-- Does not touch event_finance.order_start. Existing start dates stay stored.
--
-- events privileges are granted per column, so the new column needs its own
-- grant or PostgREST will reject reads and writes.
-- Run this on the live project before relying on "סכום חופשי" saves.
-- The app still loads and saves count-only events if this has not been applied.

alter table public.events
  add column if not exists custom_standing_orders jsonb not null default '[]'::jsonb;

comment on column public.events.custom_standing_orders is
  'Free-amount standing orders: [{monthly, months}]. Each row counts as one standing order. Count-based orders stay in standing_orders.';

create or replace function public.custom_standing_orders_ok(p_orders jsonb)
returns boolean
language sql
immutable
as $$
  select jsonb_typeof(p_orders) = 'array'
     and not exists (
       select 1
       from jsonb_array_elements(p_orders) as elem
       where jsonb_typeof(elem) is distinct from 'object'
          or jsonb_typeof(elem -> 'monthly') is distinct from 'number'
          or jsonb_typeof(elem -> 'months') is distinct from 'number'
          or (elem ->> 'monthly')::numeric <= 0
          or (elem ->> 'months')::numeric < 1
          or (elem ->> 'months')::numeric <> trunc((elem ->> 'months')::numeric)
     );
$$;

comment on function public.custom_standing_orders_ok(jsonb) is
  'True when custom_standing_orders is an array of {monthly, months} objects.';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_custom_standing_orders_ok'
      and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_custom_standing_orders_ok
      check (public.custom_standing_orders_ok(custom_standing_orders));
  end if;
end $$;

grant select (custom_standing_orders), insert (custom_standing_orders), update (custom_standing_orders)
  on public.events to authenticated;

grant select (custom_standing_orders), insert (custom_standing_orders), update (custom_standing_orders), references (custom_standing_orders)
  on public.events to service_role;

-- Activists and rabbaniyot may change standing-order fields only.
-- custom_standing_orders joins that allow-list. Admins are unchanged.
create or replace function private.events_guard()
returns trigger
language plpgsql
set search_path = ''
as $events_guard$
declare
  v_uid uuid := (select auth.uid());
  v_role text;
begin
  if current_setting('private.syncing_event', true) = 'on' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return new;
  end if;

  if v_uid is null then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return new;
  end if;

  v_role := private.app_role();
  if v_role is null then
    raise exception 'no profile for user' using errcode = '42501';
  end if;
  if v_role = 'call_center' then
    raise exception 'call center has no access to events' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if v_role <> 'admin' then
      raise exception 'only admin can create events manually' using errcode = '42501';
    end if;
    if new.created_by is null then new.created_by := v_uid; end if;
  else
    if v_role in ('rabbanit','activist') then
      if new.rabbanit_ref is distinct from old.rabbanit_ref then
        new.rabbanit_ref_manual := true;
      end if;
      if (to_jsonb(new) - array['fundraiser','standing_orders','custom_standing_orders','cash','status','rabbanit_ref','rabbanit_ref_manual','updated_at'])
         is distinct from
         (to_jsonb(old) - array['fundraiser','standing_orders','custom_standing_orders','cash','status','rabbanit_ref','rabbanit_ref_manual','updated_at']) then
        raise exception 'may only update fundraiser, standing_orders, custom_standing_orders, cash, status and rabbanit_ref' using errcode = '42501';
      end if;
      if new.rabbanit_ref_manual is distinct from old.rabbanit_ref_manual
         and new.rabbanit_ref is not distinct from old.rabbanit_ref then
        raise exception 'may only update fundraiser, standing_orders, custom_standing_orders, cash, status and rabbanit_ref' using errcode = '42501';
      end if;
    elsif v_role = 'admin' then
      if new.rabbanit_ref is distinct from old.rabbanit_ref then
        new.rabbanit_ref_manual := true;
      end if;
    else
      raise exception 'not allowed' using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;

  if new.activist_id is not null
     and (tg_op = 'INSERT' or new.activist_id is distinct from old.activist_id)
     and not private.is_activist(new.activist_id) then
    raise exception 'activist_id must reference a user with role activist' using errcode = '23514';
  end if;

  if new.rabbanit_ref is not null
     and (tg_op = 'INSERT' or new.rabbanit_ref is distinct from old.rabbanit_ref)
     and not private.rabbaniya_ok(new.rabbanit_ref, v_role is distinct from 'admin') then
    raise exception 'rabbanit_ref must reference an active rabbaniyot entry' using errcode = '23514';
  end if;

  return new;
end;
$events_guard$;

notify pgrst, 'reload schema';
