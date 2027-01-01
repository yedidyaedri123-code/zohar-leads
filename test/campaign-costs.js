'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var C = require('../campaign-costs.js');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var campaign = {
  id: 'camp-1',
  metaCampaignId: '52548970036306',
  name: 'הפרשת חלה - המפתח לישועה - כל הארץ',
  rabbanitName: 'הרבנית איילה אור',
  status: 'active',
  dailyBudget: 75,
  launchedOn: '2026-12-27'
};
var ads = [
  { id: 'ad-image', campaignId: 'camp-1', metaAdId: '52548970036706', name: 'מודעת תמונה', kind: 'image' },
  { id: 'ad-video', campaignId: 'camp-1', metaAdId: 'video-rabbanit', name: 'סרטון הרבנית', kind: 'video' }
];
var daily = [
  { campaignId: 'camp-1', adId: 'ad-image', onDate: '2026-12-27', spend: 21.67, impressions: 274, linkClicks: 2, leads: 0 },
  { campaignId: 'camp-1', adId: 'ad-video', onDate: '2026-12-27', spend: 0, impressions: 0, linkClicks: 0, leads: 0 },
  { campaignId: 'camp-1', adId: 'ad-image', onDate: '2026-12-29', spend: 41.65, impressions: 752, linkClicks: 7, leads: 1 },
  { campaignId: 'camp-1', adId: 'ad-video', onDate: '2026-12-29', spend: 5.46, impressions: 40, linkClicks: 0, leads: 0 }
];

var stored = C.buildReport({
  campaign: campaign,
  ads: ads,
  daily: daily,
  leads: [],
  from: '2026-12-27',
  to: '2026-12-29'
});
assert(stored.daily.length === 3, 'fills every day in the range');
assert(Math.abs(stored.daily[0].spend - 21.67) < 0.001, '27.12 spend sums both ads');
assert(Math.abs(stored.totals.spend - 68.78) < 0.001, 'range spend uses stored rows');
assert(stored.totals.leads === 1, 'falls back to stored leads when CRM has none');
assert(stored.useLiveLeads === false, 'stored fallback is marked');
assert(stored.ads[0].spend === 63.32, 'image ad spend');
assert(Math.abs(C.ctr(9, 1066) - (9 / 1066 * 100)) < 0.0001, 'CTR uses link clicks over impressions');

var live = C.buildReport({
  campaign: campaign,
  ads: ads,
  daily: daily,
  leads: [
    { campaignName: 'הפרשת חלה - המפתח לישועה - כל הארץ', adName: 'מודעת תמונה', arrivedAt: '2026-12-29T16:25:46Z' },
    { campaignName: 'קמפיין אחר', adName: 'מודעת תמונה', arrivedAt: '2026-12-29T16:25:46Z' }
  ],
  from: '2026-12-27',
  to: '2026-12-29',
  jerusalemParts: function () { return { key: '2026-12-29' }; }
});
assert(live.useLiveLeads === true, 'live CRM leads win over the stored number');
assert(live.totals.leads === 1, 'only matching campaign leads are counted');
assert(live.daily[2].leads === 1, 'daily live leads land on the Jerusalem date');
assert(live.ads[0].leads === 1, 'per-ad live leads match the ad name');

var tamar = { campaignName: 'הפרשת חלה - המפתח לישועה - כל הארץ', adName: 'מודעת לידים חדשה', arrivedAt: '2026-12-29T16:25:46Z' };
var leadCost = C.leadCampaignCost({
  lead: tamar,
  campaigns: [campaign],
  ads: ads,
  daily: daily,
  leads: [tamar, { campaignName: 'הפרשת חלה - המפתח לישועה - כל הארץ', arrivedAt: '2026-12-29T16:25:46Z' }],
  to: '2026-12-29',
  jerusalemParts: function () { return { key: '2026-12-29' }; }
});
assert(Math.abs(leadCost - (68.78 / 2)) < 0.001, 'lead cost is campaign spend divided by matching leads');
assert(C.leadCampaignCost({
  lead: { campaignName: 'קמפיין בלי עלות', arrivedAt: '2026-12-29T16:25:46Z' },
  campaigns: [campaign],
  ads: ads,
  daily: daily,
  leads: [],
  to: '2026-12-29'
}) == null, 'a lead with no campaign cost data has no computed cost');
assert(htmlHasCostDash(), 'lead details show a dash when campaign cost is missing');

function htmlHasCostDash() {
  var page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  return page.indexOf('id="leadCostText"') !== -1 && page.indexOf("return '—'") !== -1 && page.indexOf('leadCampaignCost') !== -1;
}

var csv = C.csvRows(stored);
assert(csv[0][0] === 'קמפיין', 'CSV starts with a Hebrew campaign header');
assert(csv.some(function (row) { return row[0] === 'פירוט יומי'; }), 'CSV includes the daily section');
assert(csv.some(function (row) { return row[0] === 'מודעת תמונה'; }), 'CSV includes Hebrew ad names');

var root = path.join(__dirname, '..');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
var sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
assert(html.indexOf('data-tab="costs"') !== -1, 'side menu has the costs screen');
assert(html.indexOf('עלויות קמפיינים') !== -1, 'screen title is present');
assert(html.indexOf('ייצוא לגוגל שיטס') !== -1, 'export button is present');
assert(html.indexOf('id="panel-costs"') !== -1, 'costs panel exists');
assert(html.indexOf('campaign-costs.js') !== -1, 'aggregation helper is loaded');
assert(html.indexOf("name === 'costs'") !== -1, 'only the costs tab is added to routing');
assert(sw.indexOf('zohar-shell-v31') !== -1, 'service worker cache is bumped');
assert(sw.indexOf('/campaign-costs.js') !== -1, 'service worker caches the helper');

var scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
scripts.forEach(function (block, index) {
  var source = block.replace(/^<script>/, '').replace(/<\/script>$/, '');
  try { new vm.Script(source); } catch (err) { throw new Error('inline script ' + index + ' syntax: ' + err.message); }
});
new vm.Script(fs.readFileSync(path.join(root, 'campaign-costs.js'), 'utf8'));
new vm.Script(fs.readFileSync(path.join(root, 'data.js'), 'utf8'));

console.log('campaign costs checks passed');
