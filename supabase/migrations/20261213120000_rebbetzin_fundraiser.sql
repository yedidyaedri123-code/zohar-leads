-- Rebbetzin as fundraiser.
-- Apply on the live project before merging the app change.
-- Builds on 20261213100000_event_custom_standing_orders.sql.
-- Safe to re-run: new columns use IF NOT EXISTS, and the backfill only fills empty links.
-- The app keeps saving events.fundraiser (display name) so CSV export and older
-- rows keep working even if this migration has not been applied yet.
--
-- events and rabbaniyot privileges are granted per column, so the new columns
-- need their own grants or PostgREST will reject reads and writes.

alter table public.rabbaniyot
  add column if not exists can_fundraise boolean not null default false;

comment on column public.rabbaniyot.can_fundraise is
  'When true, this rabbanit is offered in «מתרים אחר» for evenings she does not host.';

alter table public.events
  add column if not exists fundraiser_rabbanit_ref uuid references public.rabbaniyot(id) on delete set null;

comment on column public.events.fundraiser_rabbanit_ref is
  'Set when the fundraiser is a rabbanit (the host, or another rabbanit marked can_fundraise). Null for a free-text fundraiser.';

comment on column public.events.fundraiser is
  'מתרים display name. Still filled when fundraiser_rabbanit_ref is set, for CSV export and older queries.';

create index if not exists events_fundraiser_rabbanit_ref_idx
  on public.events (fundraiser_rabbanit_ref)
  where fundraiser_rabbanit_ref is not null;

grant select (fundraiser_rabbanit_ref), insert (fundraiser_rabbanit_ref), update (fundraiser_rabbanit_ref)
  on public.events to authenticated;

grant select (fundraiser_rabbanit_ref), insert (fundraiser_rabbanit_ref), update (fundraiser_rabbanit_ref), references (fundraiser_rabbanit_ref)
  on public.events to service_role;

grant select (can_fundraise), insert (can_fundraise), update (can_fundraise)
  on public.rabbaniyot to authenticated;

grant select (can_fundraise), insert (can_fundraise), update (can_fundraise), references (can_fundraise)
  on public.rabbaniyot to service_role;

-- Activists and rabbaniyot may update a report. The allow-list already includes
-- custom_standing_orders. fundraiser_rabbanit_ref joins it; dropping
-- custom_standing_orders would block free-amount standing orders.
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
      if (to_jsonb(new) - array['fundraiser','fundraiser_rabbanit_ref','standing_orders','custom_standing_orders','cash','status','rabbanit_ref','rabbanit_ref_manual','updated_at'])
         is distinct from
         (to_jsonb(old) - array['fundraiser','fundraiser_rabbanit_ref','standing_orders','custom_standing_orders','cash','status','rabbanit_ref','rabbanit_ref_manual','updated_at']) then
        raise exception 'may only update fundraiser, fundraiser_rabbanit_ref, standing_orders, custom_standing_orders, cash, status and rabbanit_ref' using errcode = '42501';
      end if;
      if new.rabbanit_ref_manual is distinct from old.rabbanit_ref_manual
         and new.rabbanit_ref is not distinct from old.rabbanit_ref then
        raise exception 'may only update fundraiser, fundraiser_rabbanit_ref, standing_orders, custom_standing_orders, cash, status and rabbanit_ref' using errcode = '42501';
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

  if new.fundraiser_rabbanit_ref is not null
     and (tg_op = 'INSERT' or new.fundraiser_rabbanit_ref is distinct from old.fundraiser_rabbanit_ref)
     and not private.rabbaniya_ok(new.fundraiser_rabbanit_ref, false) then
    raise exception 'fundraiser_rabbanit_ref must reference a rabbaniyot entry' using errcode = '23514';
  end if;

  return new;
end;
$events_guard$;

-- Link an existing plain-text fundraiser when the name is exactly one rabbanit,
-- preferring the hosting rabbanit when several names normalize the same way.
-- Free-text names that are not a rabbanit stay as text (fundraiser_rabbanit_ref null).
alter table public.events disable trigger events_guard_biu;
alter table public.events disable trigger events_audit_aiud;

with candidates as (
  select e.id as event_id,
         r.id as rabbanit_id,
         (r.id = e.rabbanit_ref) as is_host
    from public.events e
    join public.rabbaniyot r
      on btrim(coalesce(e.fundraiser, '')) <> ''
     and regexp_replace(btrim(e.fundraiser), '^הרבנית\s+', '')
       = regexp_replace(btrim(r.name), '^הרבנית\s+', '')
   where e.fundraiser_rabbanit_ref is null
),
picked as (
  select event_id,
         coalesce(
           (array_agg(rabbanit_id) filter (where is_host))[1],
           case when count(*) = 1 then (array_agg(rabbanit_id))[1] end
         ) as rabbanit_id
    from candidates
   group by event_id
)
update public.events e
   set fundraiser_rabbanit_ref = picked.rabbanit_id
  from picked
 where e.id = picked.event_id
   and picked.rabbanit_id is not null
   and e.fundraiser_rabbanit_ref is null;

alter table public.events enable trigger events_guard_biu;
alter table public.events enable trigger events_audit_aiud;

notify pgrst, 'reload schema';
