/**
 * Campaign cost aggregation for the עלויות קמפיינים screen.
 * Spend, impressions and clicks come from stored daily rows.
 * Lead counts prefer live CRM leads that match the campaign, then fall back
 * to the stored daily number.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZoharCampaignCosts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function collapse(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function num(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : (fallback || 0);
  }

  function dateKey(value) {
    var text = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
  }

  function eachDate(from, to) {
    var start = dateKey(from);
    var end = dateKey(to);
    if (!start || !end) return [];
    if (start > end) {
      var swap = start;
      start = end;
      end = swap;
    }
    var keys = [];
    var parts = start.split('-').map(Number);
    var cursor = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    var lastParts = end.split('-').map(Number);
    var last = Date.UTC(lastParts[0], lastParts[1] - 1, lastParts[2]);
    while (cursor <= last) {
      var d = new Date(cursor);
      var p = function (n) { return String(n).padStart(2, '0'); };
      keys.push(d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()));
      cursor += 86400000;
    }
    return keys;
  }

  function leadDateKey(lead, jerusalemParts) {
    var stamp = lead && (lead.arrivedAt || lead.createdAt);
    if (!stamp) return '';
    if (typeof jerusalemParts === 'function') {
      var parts = jerusalemParts(stamp);
      if (parts && parts.key) return parts.key;
    }
    return dateKey(stamp);
  }

  function leadMatchesCampaign(lead, campaign) {
    if (!lead || !campaign) return false;
    var campaignName = collapse(campaign.name);
    var leadCampaign = collapse(lead.campaignName);
    if (campaignName && leadCampaign && leadCampaign === campaignName) return true;
    var metaId = collapse(campaign.metaCampaignId);
    if (!metaId) return false;
    var hay = [lead.campaignName, lead.adName, lead.source, lead.campaignId, lead.metaCampaignId]
      .map(collapse).join(' ');
    return hay.indexOf(metaId) !== -1;
  }

  function leadMatchesAd(lead, ad) {
    if (!lead || !ad) return false;
    var adName = collapse(ad.name);
    var leadAd = collapse(lead.adName);
    if (adName && leadAd && (leadAd === adName || leadAd.indexOf(adName) !== -1 || adName.indexOf(leadAd) !== -1)) {
      return true;
    }
    var metaId = collapse(ad.metaAdId);
    if (!metaId || metaId.indexOf('video-') === 0) return false;
    var hay = [lead.adName, lead.source, lead.adId, lead.metaAdId].map(collapse).join(' ');
    return hay.indexOf(metaId) !== -1;
  }

  function inRange(key, from, to) {
    if (!key) return false;
    if (from && key < from) return false;
    if (to && key > to) return false;
    return true;
  }

  function formatDay(key, withYear) {
    var parts = String(key || '').split('-');
    if (parts.length !== 3) return '';
    var day = String(Number(parts[2]));
    var month = String(Number(parts[1]));
    return withYear ? day + '.' + month + '.' + parts[0] : day + '.' + month;
  }

  function statusLabel(status) {
    if (status === 'paused') return 'מושהה';
    if (status === 'ended') return 'הסתיים';
    return 'פעיל';
  }

  function ctr(clicks, impressions) {
    if (!impressions) return 0;
    return (num(clicks) / num(impressions)) * 100;
  }

  function costPerLead(spend, leads) {
    if (!leads) return null;
    return num(spend) / num(leads);
  }

  function campaignForLead(lead, campaigns) {
    var list = campaigns || [];
    for (var i = 0; i < list.length; i++) {
      if (leadMatchesCampaign(lead, list[i])) return list[i];
    }
    return null;
  }

  function leadCampaignCost(input) {
    input = input || {};
    var lead = input.lead;
    var campaign = campaignForLead(lead, input.campaigns);
    if (!campaign) return null;
    var daily = (input.daily || []).filter(function (row) {
      return row.campaignId === campaign.id;
    });
    if (!daily.length) return null;
    var from = dateKey(campaign.launchedOn);
    if (!from) {
      daily.forEach(function (row) {
        var key = dateKey(row.onDate);
        if (key && (!from || key < from)) from = key;
      });
    }
    var to = dateKey(input.to) || from;
    if (!from) return null;
    if (to < from) to = from;
    var report = buildReport({
      campaign: campaign,
      ads: input.ads || [],
      daily: input.daily || [],
      leads: input.leads || [],
      from: from,
      to: to,
      jerusalemParts: input.jerusalemParts
    });
    return report.costPerLead;
  }

  function buildReport(input) {
    input = input || {};
    var campaign = input.campaign || null;
    var ads = (input.ads || []).filter(function (ad) {
      return !campaign || ad.campaignId === campaign.id;
    });
    var daily = (input.daily || []).filter(function (row) {
      return !campaign || row.campaignId === campaign.id;
    });
    var from = dateKey(input.from);
    var to = dateKey(input.to);
    var jerusalemParts = input.jerusalemParts;
    var leads = (input.leads || []).filter(function (lead) {
      return leadMatchesCampaign(lead, campaign) && inRange(leadDateKey(lead, jerusalemParts), from, to);
    });
    var useLiveLeads = leads.length > 0;
    var dates = eachDate(from, to);
    var dailyRows = dates.map(function (key) {
      var spend = 0, impressions = 0, clicks = 0, storedLeads = 0;
      daily.forEach(function (row) {
        if (row.onDate !== key) return;
        spend += num(row.spend);
        impressions += num(row.impressions);
        clicks += num(row.linkClicks);
        storedLeads += num(row.leads);
      });
      var liveLeads = leads.filter(function (lead) {
        return leadDateKey(lead, jerusalemParts) === key;
      }).length;
      return {
        date: key,
        spend: spend,
        impressions: impressions,
        linkClicks: clicks,
        leads: useLiveLeads ? liveLeads : storedLeads,
        storedLeads: storedLeads,
        liveLeads: liveLeads
      };
    });
    var adRows = ads.map(function (ad) {
      var spend = 0, impressions = 0, clicks = 0, storedLeads = 0;
      daily.forEach(function (row) {
        if (row.adId !== ad.id || !inRange(row.onDate, from, to)) return;
        spend += num(row.spend);
        impressions += num(row.impressions);
        clicks += num(row.linkClicks);
        storedLeads += num(row.leads);
      });
      var liveLeads = leads.filter(function (lead) { return leadMatchesAd(lead, ad); }).length;
      var matchedAnyAd = leads.some(function (lead) {
        return ads.some(function (item) { return leadMatchesAd(lead, item); });
      });
      return {
        id: ad.id,
        name: ad.name,
        kind: ad.kind || 'other',
        metaAdId: ad.metaAdId || '',
        spend: spend,
        impressions: impressions,
        linkClicks: clicks,
        leads: useLiveLeads && matchedAnyAd ? liveLeads : storedLeads,
        storedLeads: storedLeads,
        liveLeads: liveLeads
      };
    });
    var totals = dailyRows.reduce(function (acc, row) {
      acc.spend += row.spend;
      acc.impressions += row.impressions;
      acc.linkClicks += row.linkClicks;
      acc.leads += row.leads;
      return acc;
    }, { spend: 0, impressions: 0, linkClicks: 0, leads: 0 });
    var maxSpend = dailyRows.reduce(function (max, row) { return Math.max(max, row.spend); }, 0);
    return {
      campaign: campaign,
      from: from,
      to: to,
      useLiveLeads: useLiveLeads,
      daily: dailyRows,
      ads: adRows,
      totals: totals,
      maxSpend: maxSpend,
      ctr: ctr(totals.linkClicks, totals.impressions),
      costPerLead: costPerLead(totals.spend, totals.leads)
    };
  }

  function csvRows(report) {
    report = report || buildReport({});
    var campaign = report.campaign || {};
    var rows = [
      ['קמפיין', campaign.name || ''],
      ['מזהה קמפיין במטא', campaign.metaCampaignId || ''],
      ['רבנית', campaign.rabbanitName || ''],
      ['סטטוס', statusLabel(campaign.status)],
      ['תקציב יומי', campaign.dailyBudget == null ? '' : String(campaign.dailyBudget)],
      ['תאריך עלייה', formatDay(campaign.launchedOn, true)],
      ['טווח', formatDay(report.from, true) + ' – ' + formatDay(report.to, true)],
      ['הוצאה כוללת', report.totals.spend.toFixed(2)],
      ['לידים', String(report.totals.leads)],
      ['עלות לליד', report.costPerLead == null ? '' : report.costPerLead.toFixed(2)],
      ['חשיפות', String(report.totals.impressions)],
      ['קליקים לקישור', String(report.totals.linkClicks)],
      ['אחוז הקלקות לקישור (CTR)', report.ctr.toFixed(2) + '%'],
      ['מקור ספירת לידים', report.useLiveLeads ? 'לידים במערכת' : 'מספר שמור'],
      [],
      ['פירוט יומי'],
      ['תאריך', 'הוצאה', 'לידים', 'חשיפות', 'קליקים לקישור']
    ];
    report.daily.forEach(function (row) {
      rows.push([
        formatDay(row.date, true),
        row.spend.toFixed(2),
        String(row.leads),
        String(row.impressions),
        String(row.linkClicks)
      ]);
    });
    rows.push([]);
    rows.push(['פירוט לפי מודעה']);
    rows.push(['מודעה', 'הוצאה', 'קליקים', 'לידים', 'חשיפות']);
    report.ads.forEach(function (row) {
      rows.push([
        row.name,
        row.spend.toFixed(2),
        String(row.linkClicks),
        String(row.leads),
        String(row.impressions)
      ]);
    });
    return rows;
  }

  return {
    collapse: collapse,
    dateKey: dateKey,
    eachDate: eachDate,
    leadDateKey: leadDateKey,
    leadMatchesCampaign: leadMatchesCampaign,
    leadMatchesAd: leadMatchesAd,
    formatDay: formatDay,
    statusLabel: statusLabel,
    ctr: ctr,
    costPerLead: costPerLead,
    campaignForLead: campaignForLead,
    leadCampaignCost: leadCampaignCost,
    buildReport: buildReport,
    csvRows: csvRows
  };
});
