-- Campaign advertising costs, stored per campaign + ad + day.
-- There is no Meta API connection: admins type spend / impressions / clicks.
-- Lead counts prefer live CRM leads for the campaign, and fall back to the
-- stored daily number when no matching leads exist.
-- Apply on the live project before relying on the עלויות קמפיינים screen.
-- Safe to re-run: tables, policies, and seed rows use IF NOT EXISTS / ON CONFLICT.

create table if not exists public.ad_campaigns (
  id uuid primary key default gen_random_uuid(),
  meta_campaign_id text not null,
  name text not null,
  rabbanit_name text not null default '',
  rabbanit_ref uuid references public.rabbaniyot(id) on delete set null,
  status text not null default 'active',
  daily_budget numeric not null default 0,
  launched_on date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ad_campaigns_meta_campaign_id_key unique (meta_campaign_id),
  constraint ad_campaigns_name_check check (length(btrim(name)) > 0),
  constraint ad_campaigns_status_check check (status in ('active', 'paused', 'ended')),
  constraint ad_campaigns_daily_budget_check check (daily_budget >= 0)
);

comment on table public.ad_campaigns is
  'Paid Meta campaigns whose daily cost is entered by an admin. meta_campaign_id is the Meta campaign id.';
comment on column public.ad_campaigns.meta_campaign_id is
  'Meta campaign id, used to match CRM leads when a lead stores that id.';
comment on column public.ad_campaigns.rabbanit_name is
  'Display name shown on the campaign card, e.g. הרבנית איילה אור.';

create table if not exists public.ad_campaign_ads (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  meta_ad_id text not null,
  name text not null,
  kind text not null default 'image',
  created_at timestamptz not null default now(),
  constraint ad_campaign_ads_campaign_meta_key unique (campaign_id, meta_ad_id),
  constraint ad_campaign_ads_name_check check (length(btrim(name)) > 0),
  constraint ad_campaign_ads_kind_check check (kind in ('image', 'video', 'other'))
);

comment on table public.ad_campaign_ads is
  'Ads that belong to a stored campaign. kind is image | video | other.';

create table if not exists public.ad_campaign_daily (
  campaign_id uuid not null references public.ad_campaigns(id) on delete cascade,
  ad_id uuid not null references public.ad_campaign_ads(id) on delete cascade,
  on_date date not null,
  spend numeric not null default 0,
  impressions integer not null default 0,
  reach integer not null default 0,
  link_clicks integer not null default 0,
  leads integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (ad_id, on_date),
  constraint ad_campaign_daily_spend_check check (spend >= 0),
  constraint ad_campaign_daily_impressions_check check (impressions >= 0),
  constraint ad_campaign_daily_reach_check check (reach >= 0),
  constraint ad_campaign_daily_link_clicks_check check (link_clicks >= 0),
  constraint ad_campaign_daily_leads_check check (leads >= 0)
);

comment on table public.ad_campaign_daily is
  'One row per ad per calendar day: spend in ILS, impressions, reach, link clicks, and a fallback lead count.';
comment on column public.ad_campaign_daily.leads is
  'Fallback lead count for this ad and day. The app prefers live CRM leads when they match the campaign.';
comment on column public.ad_campaign_daily.link_clicks is
  'Link clicks. CTR on the costs screen is link clicks divided by impressions.';

create index if not exists ad_campaign_ads_campaign_id_idx
  on public.ad_campaign_ads (campaign_id);
create index if not exists ad_campaign_daily_campaign_date_idx
  on public.ad_campaign_daily (campaign_id, on_date);
create index if not exists ad_campaigns_rabbanit_ref_idx
  on public.ad_campaigns (rabbanit_ref)
  where rabbanit_ref is not null;

alter table public.ad_campaigns enable row level security;
alter table public.ad_campaign_ads enable row level security;
alter table public.ad_campaign_daily enable row level security;

revoke all on table public.ad_campaigns from public, anon, authenticated;
revoke all on table public.ad_campaign_ads from public, anon, authenticated;
revoke all on table public.ad_campaign_daily from public, anon, authenticated;

grant select, insert, update, delete on table public.ad_campaigns to authenticated;
grant select, insert, update, delete on table public.ad_campaign_ads to authenticated;
grant select, insert, update, delete on table public.ad_campaign_daily to authenticated;

grant all on table public.ad_campaigns to service_role;
grant all on table public.ad_campaign_ads to service_role;
grant all on table public.ad_campaign_daily to service_role;

drop policy if exists ad_campaigns_select_admin on public.ad_campaigns;
drop policy if exists ad_campaigns_write_admin on public.ad_campaigns;
drop policy if exists ad_campaign_ads_select_admin on public.ad_campaign_ads;
drop policy if exists ad_campaign_ads_write_admin on public.ad_campaign_ads;
drop policy if exists ad_campaign_daily_select_admin on public.ad_campaign_daily;
drop policy if exists ad_campaign_daily_write_admin on public.ad_campaign_daily;

create policy ad_campaigns_select_admin
  on public.ad_campaigns
  for select to authenticated
  using ((select private.app_role()) = 'admin');

create policy ad_campaigns_write_admin
  on public.ad_campaigns
  for all to authenticated
  using ((select private.app_role()) = 'admin')
  with check ((select private.app_role()) = 'admin');

create policy ad_campaign_ads_select_admin
  on public.ad_campaign_ads
  for select to authenticated
  using ((select private.app_role()) = 'admin');

create policy ad_campaign_ads_write_admin
  on public.ad_campaign_ads
  for all to authenticated
  using ((select private.app_role()) = 'admin')
  with check ((select private.app_role()) = 'admin');

create policy ad_campaign_daily_select_admin
  on public.ad_campaign_daily
  for select to authenticated
  using ((select private.app_role()) = 'admin');

create policy ad_campaign_daily_write_admin
  on public.ad_campaign_daily
  for all to authenticated
  using ((select private.app_role()) = 'admin')
  with check ((select private.app_role()) = 'admin');

-- Seed the approved campaign. Existing rows keep later admin edits.
insert into public.ad_campaigns (
  meta_campaign_id, name, rabbanit_name, rabbanit_ref, status, daily_budget, launched_on
)
select
  '52548970036306',
  'הפרשת חלה - המפתח לישועה - כל הארץ',
  'הרבנית איילה אור',
  r.id,
  'active',
  75,
  date '2026-12-27'
from (select 1) as dummy
left join public.rabbaniyot r on r.name = 'הרבנית איילה'
on conflict (meta_campaign_id) do nothing;

insert into public.ad_campaign_ads (campaign_id, meta_ad_id, name, kind)
select c.id, v.meta_ad_id, v.name, v.kind
from public.ad_campaigns c
cross join (
  values
    ('52548970036706', 'מודעת תמונה', 'image'),
    ('video-rabbanit', 'סרטון הרבנית', 'video')
) as v(meta_ad_id, name, kind)
where c.meta_campaign_id = '52548970036306'
on conflict (campaign_id, meta_ad_id) do nothing;

insert into public.ad_campaign_daily (
  campaign_id, ad_id, on_date, spend, impressions, reach, link_clicks, leads
)
select c.id, a.id, v.on_date, v.spend, v.impressions, v.reach, v.link_clicks, v.leads
from public.ad_campaigns c
join public.ad_campaign_ads a on a.campaign_id = c.id
join (
  values
    ('52548970036706', date '2026-12-27', 21.67, 274, 228, 2, 0),
    ('52548970036706', date '2026-12-28', 29.59, 396, 310, 4, 0),
    ('52548970036706', date '2026-12-29', 41.65, 752, 616, 7, 1),
    ('52548970036706', date '2026-12-30', 67.50, 1126, 928, 9, 0),
    ('52548970036706', date '2026-12-31', 80.95, 928, 756, 23, 1),
    ('52548970036706', date '2027-01-01', 18.03, 237, 219, 4, 0),
    ('video-rabbanit', date '2026-12-27', 0, 0, 0, 0, 0),
    ('video-rabbanit', date '2026-12-28', 10.91, 96, 68, 0, 0),
    ('video-rabbanit', date '2026-12-29', 5.46, 40, 31, 0, 0),
    ('video-rabbanit', date '2026-12-30', 8.42, 40, 39, 0, 0),
    ('video-rabbanit', date '2026-12-31', 4.02, 26, 21, 0, 0),
    ('video-rabbanit', date '2027-01-01', 0.03, 2, 2, 0, 0)
) as v(meta_ad_id, on_date, spend, impressions, reach, link_clicks, leads)
  on a.meta_ad_id = v.meta_ad_id
where c.meta_campaign_id = '52548970036306'
on conflict (ad_id, on_date) do nothing;
