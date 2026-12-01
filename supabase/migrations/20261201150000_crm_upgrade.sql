-- Zohar CRM upgrade (F1–F20). Apply on a preview/branch database.
-- Do not rewrite historical events.status = 'held'.
-- Builds on the live schema through migration 20261126141803.

-- ---------------------------------------------------------------------------
-- Leads: treatment, reminder, call-center agent, source, cost, arrival
-- ---------------------------------------------------------------------------

alter table public.leads
  add column treatment_status text not null default 'new',
  add column reminder_at timestamptz,
  add column agent_id uuid references public.profiles(id) on delete set null,
  add column source text not null default '',
  add column cost numeric not null default 0,
  add column arrived_at timestamptz not null default now();

alter table public.leads
  add constraint leads_treatment_status_check
  check (treatment_status in ('new', 'no_answer', 'call_back', 'not_interested', 'class_scheduled'));

alter table public.leads
  add constraint leads_cost_check
  check (cost >= 0);

update public.leads
   set treatment_status = 'class_scheduled'
 where status = 'closed'
   and treatment_status is distinct from 'class_scheduled';

update public.leads
   set arrived_at = created_at
 where arrived_at is distinct from created_at;

create index leads_agent_id_idx on public.leads (agent_id);
create index leads_treatment_status_idx on public.leads (treatment_status);
create index leads_reminder_at_idx on public.leads (reminder_at) where reminder_at is not null;
create index leads_arrived_at_idx on public.leads (arrived_at desc);

comment on column public.leads.treatment_status is 'new | no_answer | call_back | not_interested | class_scheduled';
comment on column public.leads.agent_id is 'Call-center queue owner. Distinct from closer_id.';
comment on column public.leads.cost is 'Advertising cost of this lead, admin only.';
comment on column public.leads.arrived_at is 'When the lead arrived. Defaults to created_at.';

-- ---------------------------------------------------------------------------
-- Events: pending + cancelled. New rows default to pending. Old rows stay.
-- ---------------------------------------------------------------------------

alter table public.events drop constraint events_status_check;
alter table public.events
  add constraint events_status_check
  check (status in ('pending', 'held', 'did_not_happen', 'cancelled'));
alter table public.events alter column status set default 'pending';

comment on column public.events.status is 'pending | held | did_not_happen | cancelled. New rows start pending.';

-- ---------------------------------------------------------------------------
-- Home classes: postpone / cancel history
-- ---------------------------------------------------------------------------

alter table public.home_classes
  add column cancelled_at timestamptz,
  add column cancel_reason text,
  add column schedule_history jsonb not null default '[]'::jsonb;

alter table public.home_classes
  add constraint home_classes_schedule_history_array
  check (jsonb_typeof(schedule_history) = 'array');

-- ---------------------------------------------------------------------------
-- Usernames: Hebrew and internal spaces. Existing ASCII names still match.
-- ---------------------------------------------------------------------------

alter table public.profiles drop constraint profiles_username_check;
alter table public.profiles
  add constraint profiles_username_check
  check (
    char_length(username) between 1 and 32
    and username = btrim(username)
    and username ~ '^[[:alnum:] ._-]+$'
  );

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function private.is_call_center(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
     where id = p_id and role = 'call_center' and active
  );
$$;

create or replace function private.leads_guard()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_role text;
  v_mine uuid;
begin
  -- Set by home_classes_after so closing a class can mark the lead scheduled
  -- even when the editor is a rabbanit, who otherwise cannot change treatment.
  if current_setting('private.syncing_event', true) = 'on' then
    if new.treatment_status = 'class_scheduled' then
      new.status := 'closed';
    end if;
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
  if v_role = 'activist' then
    raise exception 'activist has no access to leads' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if v_role not in ('admin', 'call_center', 'rabbanit') then
      raise exception 'not allowed to create leads' using errcode = '42501';
    end if;
    if new.created_by is null then new.created_by := v_uid; end if;
    if new.closer_id is null then new.closer_id := v_uid; end if;
    if new.arrived_at is null then new.arrived_at := now(); end if;
    if v_role = 'rabbanit' then
      v_mine := private.my_rabbaniya_id();
      if v_mine is null then
        raise exception 'rabbanit is not linked to a list entry' using errcode = '42501';
      end if;
      if new.rabbanit_ref is null then
        new.rabbanit_ref := v_mine;
      elsif new.rabbanit_ref is distinct from v_mine then
        raise exception 'rabbanit can only create leads assigned to herself' using errcode = '42501';
      end if;
      new.treatment_status := 'new';
      new.reminder_at := null;
      new.agent_id := null;
      new.source := '';
      new.cost := 0;
      new.arrived_at := now();
    elsif v_role = 'call_center' then
      new.source := '';
      new.cost := 0;
      new.arrived_at := now();
      if new.agent_id is not null and new.agent_id is distinct from v_uid then
        raise exception 'call center can only claim a lead for herself' using errcode = '42501';
      end if;
    end if;
  else
    if v_role <> 'admin' and new.closer_id is distinct from old.closer_id then
      raise exception 'only admin can change closer_id' using errcode = '42501';
    end if;
    if v_role = 'rabbanit' then
      if new.rabbanit_ref is distinct from old.rabbanit_ref then
        raise exception 'rabbanit cannot change rabbanit_ref' using errcode = '42501';
      end if;
      new.treatment_status := old.treatment_status;
      new.reminder_at := old.reminder_at;
      new.agent_id := old.agent_id;
      new.source := old.source;
      new.cost := old.cost;
      new.arrived_at := old.arrived_at;
    elsif v_role = 'call_center' then
      new.source := old.source;
      new.cost := old.cost;
      new.arrived_at := old.arrived_at;
      if new.agent_id is distinct from old.agent_id then
        if not (old.agent_id is null and new.agent_id = v_uid) then
          raise exception 'call center can only claim an unassigned lead' using errcode = '42501';
        end if;
      end if;
    elsif v_role <> 'admin' then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;

  if new.treatment_status = 'class_scheduled' then
    new.status := 'closed';
  end if;

  if new.rabbanit_ref is not null
     and (tg_op = 'INSERT' or new.rabbanit_ref is distinct from old.rabbanit_ref)
     and not private.rabbaniya_ok(new.rabbanit_ref, v_role <> 'admin') then
    raise exception 'rabbanit_ref must reference an active rabbaniyot entry' using errcode = '23514';
  end if;

  if new.agent_id is not null
     and (tg_op = 'INSERT' or new.agent_id is distinct from old.agent_id)
     and not private.is_call_center(new.agent_id) then
    raise exception 'agent_id must reference an active call center user' using errcode = '23514';
  end if;

  return new;
end;
$function$;

create or replace function private.home_classes_guard()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_role text;
  v_mine uuid;
begin
  if v_uid is null then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return new;
  end if;

  v_role := private.app_role();
  if v_role is null then
    raise exception 'no profile for user' using errcode = '42501';
  end if;
  if v_role = 'activist' then
    raise exception 'activist has no access to home classes' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if v_role not in ('admin', 'call_center', 'rabbanit') then
      raise exception 'not allowed to create home classes' using errcode = '42501';
    end if;
    if new.created_by is null then new.created_by := v_uid; end if;
    if new.closer_id is null then new.closer_id := v_uid; end if;
    if new.closed_on is null then new.closed_on := current_date; end if;
    if v_role = 'rabbanit' then
      v_mine := private.my_rabbaniya_id();
      if v_mine is null then
        raise exception 'rabbanit is not linked to a list entry' using errcode = '42501';
      end if;
      if new.rabbanit_ref is null then
        new.rabbanit_ref := v_mine;
      elsif new.rabbanit_ref is distinct from v_mine then
        raise exception 'rabbanit can only create home classes assigned to herself' using errcode = '42501';
      end if;
      new.cancelled_at := null;
      new.cancel_reason := null;
      new.schedule_history := '[]'::jsonb;
    end if;
  else
    if v_role <> 'admin' and new.closer_id is distinct from old.closer_id then
      raise exception 'only admin can change closer_id' using errcode = '42501';
    end if;
    if v_role = 'rabbanit' then
      if new.rabbanit_ref is distinct from old.rabbanit_ref then
        raise exception 'rabbanit cannot change rabbanit_ref' using errcode = '42501';
      end if;
    elsif v_role not in ('admin', 'call_center') then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    if v_role not in ('admin', 'call_center')
       and (
         new.cancelled_at is distinct from old.cancelled_at
         or new.cancel_reason is distinct from old.cancel_reason
         or new.schedule_history is distinct from old.schedule_history
       ) then
      raise exception 'only admin or call center can postpone or cancel' using errcode = '42501';
    end if;
    new.updated_at := now();
  end if;

  if new.rabbanit_ref is not null
     and (tg_op = 'INSERT' or new.rabbanit_ref is distinct from old.rabbanit_ref)
     and not private.rabbaniya_ok(new.rabbanit_ref, v_role <> 'admin') then
    raise exception 'rabbanit_ref must reference an active rabbaniyot entry' using errcode = '23514';
  end if;

  return new;
end;
$function$;

create or replace function private.home_classes_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_cancelled boolean := new.cancelled_at is not null;
begin
  perform set_config('private.syncing_event', 'on', true);

  if new.lead_id is not null then
    update public.leads
       set status = 'closed',
           treatment_status = 'class_scheduled',
           updated_at = now()
     where id = new.lead_id
       and (
         status is distinct from 'closed'
         or treatment_status is distinct from 'class_scheduled'
       );
  end if;

  insert into public.events (
    home_class_id, phone, city, street, house_number, event_at, rabbanit_ref, created_by, status
  ) values (
    new.id, new.phone, new.city, new.street, new.house_number, new.event_at, new.rabbanit_ref, new.created_by,
    case when v_cancelled then 'cancelled' else 'pending' end
  )
  on conflict (home_class_id) do update set
    phone = excluded.phone,
    city = excluded.city,
    street = excluded.street,
    house_number = excluded.house_number,
    event_at = excluded.event_at,
    rabbanit_ref = case
      when events.rabbanit_ref_manual then events.rabbanit_ref
      else excluded.rabbanit_ref
    end,
    status = case when v_cancelled then 'cancelled' else events.status end,
    updated_at = now();

  perform set_config('private.syncing_event', 'off', true);
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Lead visibility: call center sees only an empty queue or her own agent_id.
-- Unassigned-to-rabbanit rows stay admin + call center. Rabbanit unchanged.
-- ---------------------------------------------------------------------------

drop policy leads_select on public.leads;
drop policy leads_insert on public.leads;
drop policy leads_update on public.leads;

create policy leads_select on public.leads
  for select to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'call_center'
      and (agent_id is null or agent_id = (select auth.uid()))
    )
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_ref = (select private.my_rabbaniya_id())
    )
  );

create policy leads_insert on public.leads
  for insert to authenticated
  with check (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'call_center'
      and (agent_id is null or agent_id = (select auth.uid()))
    )
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_ref = (select private.my_rabbaniya_id())
    )
  );

create policy leads_update on public.leads
  for update to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'call_center'
      and (agent_id is null or agent_id = (select auth.uid()))
    )
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_ref = (select private.my_rabbaniya_id())
    )
  )
  with check (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'call_center'
      and (agent_id is null or agent_id = (select auth.uid()))
    )
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_ref = (select private.my_rabbaniya_id())
    )
  );

-- ---------------------------------------------------------------------------
-- Availability, goals, audit
-- ---------------------------------------------------------------------------

create table public.rabbanit_availability (
  rabbanit_id uuid not null references public.rabbaniyot(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  enabled boolean not null default true,
  start_time time not null default '09:00',
  end_time time not null default '22:00',
  primary key (rabbanit_id, weekday),
  constraint rabbanit_availability_range check (end_time > start_time)
);

create table public.rabbanit_goals (
  rabbanit_id uuid not null references public.rabbaniyot(id) on delete cascade,
  month date not null,
  classes_target integer not null default 10,
  orders_target integer not null default 40,
  primary key (rabbanit_id, month),
  constraint rabbanit_goals_month_start check (month = date_trunc('month', month)::date),
  constraint rabbanit_goals_targets check (classes_target >= 0 and orders_target >= 0)
);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  user_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity text,
  entity_id uuid,
  details jsonb
);

create index audit_log_at_idx on public.audit_log (at desc);
create index rabbanit_goals_month_idx on public.rabbanit_goals (month);

alter table public.rabbanit_availability enable row level security;
alter table public.rabbanit_goals enable row level security;
alter table public.audit_log enable row level security;

revoke all on public.rabbanit_availability from anon, authenticated;
revoke all on public.rabbanit_goals from anon, authenticated;
revoke all on public.audit_log from anon, authenticated;

grant select, insert, update, delete on public.rabbanit_availability to authenticated;
grant select, insert, update, delete on public.rabbanit_goals to authenticated;
grant select on public.audit_log to authenticated;

grant all on public.rabbanit_availability to service_role;
grant all on public.rabbanit_goals to service_role;
grant all on public.audit_log to service_role;

create policy rabbanit_availability_select on public.rabbanit_availability
  for select to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (select private.app_role()) = 'call_center'
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_id = (select private.my_rabbaniya_id())
    )
  );

create policy rabbanit_availability_write on public.rabbanit_availability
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

create policy rabbanit_goals_select on public.rabbanit_goals
  for select to authenticated
  using (
    (select private.app_role()) = 'admin'
    or (
      (select private.app_role()) = 'rabbanit'
      and rabbanit_id = (select private.my_rabbaniya_id())
    )
  );

create policy rabbanit_goals_write on public.rabbanit_goals
  for all to authenticated
  using ((select private.app_role()) = 'admin')
  with check ((select private.app_role()) = 'admin');

create policy audit_log_select_admin on public.audit_log
  for select to authenticated
  using ((select private.app_role()) = 'admin');

create or replace function private.audit_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_old jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  v_new jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  v_changes jsonb := '{}'::jsonb;
  v_key text;
  v_entity text := tg_argv[0];
  v_id uuid;
  v_action text;
begin
  if tg_op = 'DELETE' then
    v_id := old.id;
  else
    v_id := new.id;
  end if;

  for v_key in
    select jsonb_object_keys(v_old || v_new)
  loop
    if v_key in ('updated_at') then
      continue;
    end if;
    if (v_old -> v_key) is distinct from (v_new -> v_key) then
      v_changes := v_changes || jsonb_build_object(
        v_key,
        jsonb_build_object('old', v_old -> v_key, 'new', v_new -> v_key)
      );
    end if;
  end loop;

  if tg_op <> 'DELETE' and v_changes = '{}'::jsonb then
    return null;
  end if;

  v_action := case v_entity
    when 'lead' then 'ליד'
    when 'home_class' then 'חוג בית'
    when 'event' then 'אירוע'
    else 'רשומה'
  end;
  v_action := v_action || case tg_op
    when 'INSERT' then ': יצירה'
    when 'DELETE' then ': מחיקה'
    else ': עדכון'
  end;

  insert into public.audit_log (user_id, action, entity, entity_id, details)
  values (
    (select auth.uid()),
    v_action,
    v_entity,
    v_id,
    jsonb_build_object('op', tg_op, 'changes', v_changes)
  );
  return null;
end;
$function$;

create trigger leads_audit_aiud
  after insert or update or delete on public.leads
  for each row execute function private.audit_change('lead');

create trigger home_classes_audit_aiud
  after insert or update or delete on public.home_classes
  for each row execute function private.audit_change('home_class');

create trigger events_audit_aiud
  after insert or update or delete on public.events
  for each row execute function private.audit_change('event');

-- Duplicate phones across queues, without exposing a hidden lead's name.
create or replace function public.lead_duplicate_names()
returns table(lead_id uuid, other_name text)
language sql
stable
security definer
set search_path = ''
as $$
  with who as (
    select
      private.app_role() as role,
      private.my_rabbaniya_id() as mine,
      (select auth.uid()) as uid
  ),
  norm as (
    select
      l.id,
      l.name,
      case
        when regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') like '972%'
          then '0' || substr(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 4)
        else regexp_replace(coalesce(l.phone, ''), '\D', '', 'g')
      end as phone,
      (
        (select role from who) = 'admin'
        or (
          (select role from who) = 'call_center'
          and (l.agent_id is null or l.agent_id = (select uid from who))
        )
        or (
          (select role from who) = 'rabbanit'
          and l.rabbanit_ref = (select mine from who)
        )
      ) as visible
    from public.leads l
    where (select role from who) is not null
  )
  select a.id, case when b.visible then b.name else '' end
  from norm a
  join norm b
    on a.phone <> ''
   and a.phone = b.phone
   and a.id <> b.id
  where a.visible;
$$;

revoke all on function public.lead_duplicate_names() from public, anon;
grant execute on function public.lead_duplicate_names() to authenticated;
