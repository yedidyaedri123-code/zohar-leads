-- Callback reminders, push delivery log, and a server-side schedule.
-- Apply on the live project ofxlvnjflcuyqvnlxted.
-- Safe to re-run: columns, indexes, and policies use IF NOT EXISTS / DROP IF EXISTS.

-- ---------------------------------------------------------------------------
-- Lead callback reminder bookkeeping
-- ---------------------------------------------------------------------------

alter table public.leads
  add column if not exists reminder_sent_at timestamptz;

comment on column public.leads.reminder_sent_at is
  'When the due-callback push was sent. Cleared whenever reminder_at changes so a new time can notify again.';

create index if not exists leads_due_callback_idx
  on public.leads (reminder_at)
  where reminder_at is not null
    and reminder_sent_at is null
    and status = 'not_closed';

grant select (reminder_sent_at),
      insert (reminder_sent_at),
      update (reminder_sent_at)
  on public.leads to authenticated;

grant select (reminder_sent_at),
      insert (reminder_sent_at),
      update (reminder_sent_at),
      references (reminder_sent_at)
  on public.leads to service_role;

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
  if current_setting('private.syncing_event', true) = 'on' then
    if new.treatment_status = 'class_scheduled' then
      new.status := 'closed';
    end if;
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return new;
  end if;

  if v_uid is null then
    if tg_op = 'UPDATE' then
      new.updated_at := now();
      if new.reminder_at is distinct from old.reminder_at then
        new.reminder_sent_at := null;
      end if;
    end if;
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
    new.reminder_sent_at := null;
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
      new.reminder_sent_at := old.reminder_sent_at;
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
    if new.reminder_at is distinct from old.reminder_at then
      new.reminder_sent_at := null;
    else
      new.reminder_sent_at := old.reminder_sent_at;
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
-- Push delivery log. Admins can read; only the service role writes.
-- ---------------------------------------------------------------------------

create table if not exists public.push_delivery_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null,
  user_id uuid references public.profiles(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  endpoint_host text not null default '',
  status text not null,
  detail text not null default '',
  constraint push_delivery_log_kind_check
    check (kind in ('new_lead', 'test', 'callback', 'subscribe')),
  constraint push_delivery_log_status_check
    check (status in ('sent', 'failed', 'skipped', 'stale'))
);

create index if not exists push_delivery_log_created_at_idx
  on public.push_delivery_log (created_at desc);

comment on table public.push_delivery_log is
  'Server-side record of Web Push attempts. Used to verify that a notification left the backend.';

alter table public.push_delivery_log enable row level security;

revoke all on public.push_delivery_log from anon, authenticated;
grant select on public.push_delivery_log to authenticated;
grant all on public.push_delivery_log to service_role;

drop policy if exists push_delivery_log_select_admin on public.push_delivery_log;
create policy push_delivery_log_select_admin on public.push_delivery_log
  for select to authenticated
  using (
    exists (
      select 1 from public.profiles
       where id = (select auth.uid())
         and role = 'admin'
         and active
    )
  );

-- ---------------------------------------------------------------------------
-- Secrets for the push Edge Function. Values are inserted after this migration.
-- ---------------------------------------------------------------------------

create or replace function public.read_push_secret(p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text;
begin
  if p_name is null or p_name not in (
    'vapid_public_key', 'vapid_private_key', 'vapid_subject', 'push_cron_secret'
  ) then
    raise exception 'unknown secret' using errcode = '42501';
  end if;
  select decrypted_secret into v_value
    from vault.decrypted_secrets
   where name = p_name
   limit 1;
  return v_value;
end;
$$;

revoke all on function public.read_push_secret(text) from public, anon, authenticated;
grant execute on function public.read_push_secret(text) to service_role;

-- ---------------------------------------------------------------------------
-- Cron: every two minutes, ask the Edge Function to send due callback pushes.
-- ---------------------------------------------------------------------------

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create or replace function private.enqueue_due_callback_pushes()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
  v_request_id bigint;
begin
  select public.read_push_secret('push_cron_secret') into v_secret;
  if v_secret is null or btrim(v_secret) = '' then
    return null;
  end if;
  select net.http_post(
    url := 'https://ofxlvnjflcuyqvnlxted.supabase.co/functions/v1/push-notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', v_secret
    ),
    body := '{"action":"due_callbacks"}'::jsonb,
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id;
end;
$$;

revoke all on function private.enqueue_due_callback_pushes() from public, anon, authenticated;

do $$
declare
  v_jobid bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    select jobid into v_jobid from cron.job where jobname = 'zohar-due-callbacks';
    if v_jobid is not null then
      perform cron.unschedule(v_jobid);
    end if;
    perform cron.schedule(
      'zohar-due-callbacks',
      '*/2 * * * *',
      $cron$select private.enqueue_due_callback_pushes();$cron$
    );
  end if;
end;
$$;
