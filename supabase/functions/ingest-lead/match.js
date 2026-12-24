/**
 * Phone normalization and Rebbetzin matching for Meta / Sheets lead ingest.
 * Keep in sync with /lead-match.js.
 */
export function collapse(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

export function stripPrefix(value) {
  let text = collapse(value);
  text = text.replace(/^(?:הרבנית|רבנית|הרב)\s+/u, "");
  return collapse(text);
}

function tokens(value) {
  return stripPrefix(value).split(" ").filter(Boolean);
}

export function digitsPhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.indexOf("972") === 0) digits = "0" + digits.slice(3);
  if (digits.length === 9 && digits.charAt(0) === "5") digits = "0" + digits;
  return digits;
}

export function normalizePhone(value) {
  const digits = digitsPhone(value);
  if (/^0\d{8,9}$/.test(digits)) {
    if (digits.length === 10) return digits.slice(0, 3) + "-" + digits.slice(3);
    return digits.slice(0, 2) + "-" + digits.slice(2);
  }
  return collapse(value);
}

function scoreMatch(rowName, hay) {
  const full = collapse(rowName);
  const stripped = stripPrefix(full);
  const hayFull = collapse(hay);
  const hayStrip = stripPrefix(hayFull);
  if (!hayStrip || !stripped) return 0;
  if (hayStrip === stripped || hayFull === full) return 1000 + stripped.length;
  if (hayFull.indexOf(full) >= 0 || hayStrip.indexOf(stripped) >= 0) return 800 + stripped.length;
  if (stripped.indexOf(hayStrip) >= 0 && hayStrip.length >= 2) return 600 + hayStrip.length;
  const rowTokens = tokens(full);
  const hayTokens = tokens(hayFull);
  const hit = rowTokens.some((tok) => tok.length >= 2 && hayTokens.indexOf(tok) >= 0);
  if (hit) return 400 + stripped.length;
  return 0;
}

export function matchRabbanit(rows, fields) {
  fields = fields || {};
  const active = (rows || []).filter((row) => row && row.active !== false && collapse(row.name));
  const haystacks = [fields.rabbanit_name, fields.ad_name, fields.campaign_name, fields.source]
    .map(collapse)
    .filter(Boolean);

  for (const hay of haystacks) {
    const scored = active
      .map((row) => ({ row, score: scoreMatch(row.name, hay) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) continue;
    if (scored.length > 1 && scored[0].score === scored[1].score) continue;
    return scored[0].row;
  }
  return null;
}

export function attributionLabel(fields) {
  fields = fields || {};
  return collapse(fields.ad_name) || collapse(fields.campaign_name) || collapse(fields.source);
}
