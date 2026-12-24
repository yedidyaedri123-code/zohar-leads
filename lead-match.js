/**
 * Phone normalization and Rebbetzin matching for Meta / Sheets lead ingest.
 * Keep in sync with supabase/functions/ingest-lead/match.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZoharLeadMatch = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function collapse(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function stripPrefix(value) {
    var text = collapse(value);
    text = text.replace(/^(?:הרבנית|רבנית|הרב)\s+/u, '');
    return collapse(text);
  }

  function tokens(value) {
    return stripPrefix(value).split(' ').filter(Boolean);
  }

  function digitsPhone(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.indexOf('972') === 0) digits = '0' + digits.slice(3);
    if (digits.length === 9 && digits.charAt(0) === '5') digits = '0' + digits;
    return digits;
  }

  function normalizePhone(value) {
    var digits = digitsPhone(value);
    if (/^0\d{8,9}$/.test(digits)) {
      if (digits.length === 10) return digits.slice(0, 3) + '-' + digits.slice(3);
      return digits.slice(0, 2) + '-' + digits.slice(2);
    }
    return collapse(value);
  }

  function scoreMatch(rowName, hay) {
    var full = collapse(rowName);
    var stripped = stripPrefix(full);
    var hayFull = collapse(hay);
    var hayStrip = stripPrefix(hayFull);
    if (!hayStrip || !stripped) return 0;
    if (hayStrip === stripped || hayFull === full) return 1000 + stripped.length;
    if (hayFull.indexOf(full) >= 0 || hayStrip.indexOf(stripped) >= 0) return 800 + stripped.length;
    if (stripped.indexOf(hayStrip) >= 0 && hayStrip.length >= 2) return 600 + hayStrip.length;
    var rowTokens = tokens(full);
    var hayTokens = tokens(hayFull);
    var hit = rowTokens.some(function (tok) {
      return tok.length >= 2 && hayTokens.indexOf(tok) >= 0;
    });
    if (hit) return 400 + stripped.length;
    return 0;
  }

  function matchRabbanit(rows, fields) {
    fields = fields || {};
    var active = (rows || []).filter(function (row) {
      return row && row.active !== false && collapse(row.name);
    });
    var haystacks = [fields.rabbanit_name, fields.ad_name, fields.campaign_name, fields.source]
      .map(collapse)
      .filter(Boolean);

    for (var h = 0; h < haystacks.length; h++) {
      var hay = haystacks[h];
      var scored = active.map(function (row) {
        return { row: row, score: scoreMatch(row.name, hay) };
      }).filter(function (item) {
        return item.score > 0;
      }).sort(function (a, b) {
        return b.score - a.score;
      });
      if (!scored.length) continue;
      if (scored.length > 1 && scored[0].score === scored[1].score) continue;
      return scored[0].row;
    }
    return null;
  }

  function attributionLabel(fields) {
    fields = fields || {};
    return collapse(fields.ad_name) || collapse(fields.campaign_name) || collapse(fields.source);
  }

  return {
    collapse: collapse,
    stripPrefix: stripPrefix,
    digitsPhone: digitsPhone,
    normalizePhone: normalizePhone,
    matchRabbanit: matchRabbanit,
    attributionLabel: attributionLabel
  };
});
