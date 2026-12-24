'use strict';

var M = require('../lead-match.js');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var rows = [
  { id: 'ayla', name: 'הרבנית איילה', active: true },
  { id: 'anat', name: 'ענת הירש', active: true },
  { id: 'old', name: 'הרבנית רחל', active: false }
];

assert(M.normalizePhone('052-1234567') === '052-1234567', 'keeps dashed Israeli mobile');
assert(M.normalizePhone('+972521234567') === '052-1234567', 'converts +972 to local');
assert(M.normalizePhone('972521234567') === '052-1234567', 'converts 972 prefix');
assert(M.normalizePhone('521234567') === '052-1234567', 'adds leading zero');

assert(M.matchRabbanit(rows, { rabbanit_name: 'איילה' }).id === 'ayla', 'איילה matches הרבנית איילה');
assert(M.matchRabbanit(rows, { rabbanit_name: 'הרבנית איילה' }).id === 'ayla', 'full Ayla name');
assert(M.matchRabbanit(rows, { rabbanit_name: 'ענת' }).id === 'anat', 'ענת matches ענת הירש');
assert(M.matchRabbanit(rows, { rabbanit_name: 'ענת הירש' }).id === 'anat', 'full Anat name');
assert(M.matchRabbanit(rows, { ad_name: 'קמפיין הרבנית איילה — טופס לידים' }).id === 'ayla', 'ad name contains Ayla');
assert(M.matchRabbanit(rows, { campaign_name: 'מודעות ענת הירש חנוכה' }).id === 'anat', 'campaign contains Anat');
assert(M.matchRabbanit(rows, { source: 'רבנית איילה פייסבוק' }).id === 'ayla', 'source contains Ayla');
assert(M.matchRabbanit(rows, { rabbanit_name: 'רחל' }) == null, 'inactive Rebbetzin is ignored');
assert(M.matchRabbanit(rows, { ad_name: 'קמפיין כללי זוהר' }) == null, 'unrelated ad stays unmatched');
assert(M.attributionLabel({ ad_name: 'טופס איילה', campaign_name: 'חנוכה', source: 'meta' }) === 'טופס איילה', 'prefers ad name');

console.log('lead-sync match checks passed');
