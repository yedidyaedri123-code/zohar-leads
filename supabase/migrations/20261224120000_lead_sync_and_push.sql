-- Google Sheets / Meta lead ingest, ad attribution, realtime, and Web Push.
-- Apply on the live project before relying on ingest-lead or lead notifications.
-- Builds on 20261213120000_rebbetzin_fundraiser.sql.
-- Safe to re-run: columns, indexes, and policies use IF NOT EXISTS / DROP IF EXISTS.
--
-- leads privileges are granted per column, so the new columns need their own
-- grants or PostgREST will reject reads.

-- ---------------------------------------------------------------------------
-- Lead deduplication and ad attribution
-- ---------------------------------------------------------------------------

alter table public.leads
  add column if not exists external_lead_id text,
  add column if not exists ad_name text not null default '',
  add column if not exists campaign_name text not null default '';

comment on column public.leads.external_lead_id is
  'Stable id from Meta / Google Sheets. Unique when present so retries never insert twice.';
comment on column public.leads.ad_name is
  'Exact Meta ad or form name. Shown to callers next to the matched Rebbetzin.';
comment on column public.leads.campaign_name is
  'Meta campaign name, kept alongside source.';

create unique index if not exists leads_external_lead_id_uidx
  on public.leads (external_lead_id)
  where external_lead_id is not null and external_lead_id <> '';

create index if not exists leads_ad_name_idx
  on public.leads (ad_name)
  where ad_name <> '';

grant select (external_lead_id, ad_name, campaign_name),
      insert (external_lead_id, ad_name, campaign_name),
      update (external_lead_id, ad_name, campaign_name)
  on public.leads to authenticated;

grant select (external_lead_id, ad_name, campaign_name),
      insert (external_lead_id, ad_name, campaign_name),
      update (external_lead_id, ad_name, campaign_name),
      references (external_lead_id, ad_name, campaign_name)
  on public.leads to service_role;

-- Keep imported attribution from being wiped by rabbanit / call-center edits,
-- matching the existing source / cost / arrived_at rules.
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
    if new.ad_name is null then new.ad_name := ''; end if;
    if new.campaign_name is null then new.campaign_name := ''; end if;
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
      new.external_lead_id := null;
      new.ad_name := '';
      new.campaign_name := '';
    elsif v_role = 'call_center' then
      new.source := '';
      new.cost := 0;
      new.arrived_at := now();
      new.external_lead_id := null;
      new.ad_name := '';
      new.campaign_name := '';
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
      new.external_lead_id := old.external_lead_id;
      new.ad_name := old.ad_name;
      new.campaign_name := old.campaign_name;
    elsif v_role = 'call_center' then
      new.source := old.source;
      new.cost := old.cost;
      new.arrived_at := old.arrived_at;
      new.external_lead_id := old.external_lead_id;
      new.ad_name := old.ad_name;
      new.campaign_name := old.campaign_name;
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

-- ---------------------------------------------------------------------------
-- Realtime: the app already listens on these tables, but none were published.
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['leads', 'home_classes', 'events', 'event_finance', 'rabbaniyot', 'profiles']
  loop
    if not exists (
      select 1
        from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Web Push device subscriptions. Each signed-in user manages her own devices.
-- ---------------------------------------------------------------------------

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint push_subscriptions_endpoint_key unique (endpoint)
);

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions (user_id);

comment on table public.push_subscriptions is
  'Browser Web Push endpoints. One row per device. ingest-lead sends new-lead alerts here.';

alter table public.push_subscriptions enable row level security;

revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

drop policy if exists push_subscriptions_select on public.push_subscriptions;
drop policy if exists push_subscriptions_insert on public.push_subscriptions;
drop policy if exists push_subscriptions_update on public.push_subscriptions;
drop policy if exists push_subscriptions_delete on public.push_subscriptions;

create policy push_subscriptions_select on public.push_subscriptions
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy push_subscriptions_insert on public.push_subscriptions
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy push_subscriptions_update on public.push_subscriptions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy push_subscriptions_delete on public.push_subscriptions
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Same phone can sign in as a different user. The endpoint is unique, so the
-- previous owner's row is claimed by the signed-in user.
create or replace function public.save_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid and active) then
    raise exception 'no profile for user' using errcode = '42501';
  end if;
  if p_endpoint is null or btrim(p_endpoint) = '' or p_p256dh is null or p_auth is null then
    raise exception 'subscription is incomplete' using errcode = '23514';
  end if;

  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, updated_at)
  values (v_uid, btrim(p_endpoint), p_p256dh, p_auth, coalesce(p_user_agent, ''), now())
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        updated_at = now()
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  delete from public.push_subscriptions
   where user_id = v_uid
     and endpoint = p_endpoint;
end;
$$;

revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke all on function public.delete_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;
