-- Recompute each lead's stored cost from its campaign:
-- total daily spend divided by the number of CRM leads that match the campaign.
with campaign_spend as (
  select campaign_id, coalesce(sum(spend), 0) as spend
  from public.ad_campaign_daily
  group by campaign_id
),
matched as (
  select l.id as lead_id, c.id as campaign_id
  from public.leads l
  join public.ad_campaigns c
    on lower(trim(both from coalesce(l.campaign_name, ''))) = lower(trim(both from coalesce(c.name, '')))
    or (
      coalesce(c.meta_campaign_id, '') <> ''
      and position(
        lower(c.meta_campaign_id)
        in lower(concat_ws(' ', l.campaign_name, l.ad_name, l.source))
      ) > 0
    )
),
campaign_counts as (
  select campaign_id, count(*)::numeric as lead_count
  from matched
  group by campaign_id
)
update public.leads as lead
set cost = round(campaign_spend.spend / campaign_counts.lead_count, 2)
from matched
join campaign_spend on campaign_spend.campaign_id = matched.campaign_id
join campaign_counts on campaign_counts.campaign_id = matched.campaign_id
where lead.id = matched.lead_id
  and campaign_counts.lead_count > 0;
