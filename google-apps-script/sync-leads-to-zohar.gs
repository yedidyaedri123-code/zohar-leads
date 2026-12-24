/**
 * זוהר הרשב״י — סנכרון לידים מגוגל שיטס אל ה-CRM.
 *
 * מה הקובץ עושה
 * -------------
 * כל גיליון שמקבל לידים ממטא / Make / Zapier יכול לשלוח שורות חדשות
 * לפונקציית ingest-lead. שורה שסונכרנה מסומנת «סונכרן» עם חותמת זמן,
 * כך שניסיון חוזר לא יוצר כפילות (השרת גם מדלג לפי external_lead_id).
 *
 * התקנה חד-פעמית
 * --------------
 * 1. פתחו את הגיליון → Extensions → Apps Script.
 * 2. מחקו את הקוד הריק, הדביקו את כל הקובץ הזה, ושמרו.
 * 3. מלאו את CONFIG למטה:
 *      SUPABASE_URL     https://ofxlvnjflcuyqvnlxted.supabase.co
 *      PUBLISHABLE_KEY  המפתח הציבורי של הפרויקט (אותו מפתח כמו באפליקציה)
 *      SYNC_SECRET      אותו ערך כמו הסוד LEADS_SYNC_SECRET ב-Supabase
 *      SHEET_NAME       שם הלשונית, או ריק ללשונית הפעילה
 * 4. בתפריט Apps Script: Services אינם נדרשים.
 * 5. הריצו פעם אחת את setupZoharSync (תתבקשו לאשר הרשאות).
 *    זה יוצר טריגר onChange / onEdit וטריגר כל דקה.
 * 6. ודאו שבשורה הראשונה יש כותרות. הסקריפט מזהה עברית ואנגלית, למשל:
 *      שם / full_name / name
 *      טלפון / phone / phone_number
 *      עיר / city
 *      מזהה ליד / id / lead_id / leadgen_id
 *      שם מודעה / ad_name / ad
 *      שם קמפיין / campaign_name / campaign
 *      רבנית / rabbanit / rabbanit_name
 *      מקור / source
 *      הערות / notes
 *      תאריך / created_time / arrived_at
 *    אם חסרה עמודת סטטוס, הסקריפט מוסיף «סנכרון זוהר» ו«סונכרן ב».
 *
 * בדיקה
 * -----
 * הוסיפו שורת ניסיון והריצו syncNewLeads. ב-CRM אמור להופיע הליד,
 * והשורה בגיליון תסומן «סונכרן».
 *
 * אבטחה
 * ------
 * אל תשתפו את SYNC_SECRET. מי שמחזיק בו יכול להכניס לידים.
 */

var CONFIG = {
  SUPABASE_URL: 'https://ofxlvnjflcuyqvnlxted.supabase.co',
  PUBLISHABLE_KEY: 'sb_publishable_86lf34rTzykeHtfd-LQCQw_HnlyTwoq',
  SYNC_SECRET: 'REPLACE_WITH_LEADS_SYNC_SECRET',
  SHEET_NAME: '',
  STATUS_HEADER: 'סנכרון זוהר',
  STAMP_HEADER: 'סונכרן ב',
  SYNCED_VALUE: 'סונכרן',
  BATCH_SIZE: 40
};

var HEADER_ALIASES = {
  external_lead_id: ['external_lead_id', 'lead_id', 'leadgen_id', 'מזהה ליד', 'lead id'],
  name: ['name', 'full_name', 'full name', 'שם', 'שם מלא'],
  phone: ['phone', 'phone_number', 'phone number', 'mobile', 'טלפון', 'נייד', 'מספר טלפון'],
  city: ['city', 'עיר', 'יישוב', 'ישוב'],
  ad_name: ['ad_name', 'ad name', 'ad', 'form_name', 'form name', 'שם מודעה', 'מודעה', 'טופס'],
  campaign_name: ['campaign_name', 'campaign name', 'campaign', 'שם קמפיין', 'קמפיין'],
  rabbanit_name: ['rabbanit_name', 'rabbanit', 'rebbetzin', 'רבנית', 'שם הרבנית'],
  source: ['source', 'מקור', 'platform'],
  notes: ['notes', 'note', 'הערות', 'הערה'],
  arrived_at: ['arrived_at', 'created_time', 'created_at', 'created', 'תאריך', 'זמן', 'timestamp']
};

function setupZoharSync() {
  assertConfigured_();
  ensureStatusColumns_(sheet_());
  removeZoharTriggers_();
  ScriptApp.newTrigger('syncNewLeads').forSpreadsheet(SpreadsheetApp.getActive()).onChange().create();
  ScriptApp.newTrigger('syncNewLeads').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  ScriptApp.newTrigger('syncNewLeads').timeBased().everyMinutes(1).create();
  SpreadsheetApp.getActive().toast('סנכרון זוהר הוגדר: בשינוי גיליון וכל דקה.', 'זוהר', 8);
}

function syncNewLeads() {
  assertConfigured_();
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) return;
  try {
    var sheet = sheet_();
    ensureStatusColumns_(sheet);
    var values = sheet.getDataRange().getValues();
    if (values.length < 2) return;

    var headers = values[0].map(function (cell) { return String(cell || '').trim(); });
    var map = columnMap_(headers);
    var statusCol = headers.indexOf(CONFIG.STATUS_HEADER);
    var stampCol = headers.indexOf(CONFIG.STAMP_HEADER);
    if (statusCol < 0 || stampCol < 0) return;
    if (map.name < 0 && map.phone < 0) {
      throw new Error('לא נמצאה עמודת שם או טלפון. בדקו את שורת הכותרות.');
    }

    var pending = [];
    for (var r = 1; r < values.length; r++) {
      var row = values[r];
      if (String(row[statusCol] || '').trim() === CONFIG.SYNCED_VALUE) continue;
      var lead = rowToLead_(row, map, r + 1);
      if (!lead.name && !lead.phone) continue;
      pending.push({ rowNumber: r + 1, lead: lead });
    }
    if (!pending.length) return;

    for (var i = 0; i < pending.length; i += CONFIG.BATCH_SIZE) {
      var chunk = pending.slice(i, i + CONFIG.BATCH_SIZE);
      var payload = { leads: chunk.map(function (item) { return item.lead; }) };
      var response = postLeads_(payload);
      var results = response.results || [];
      for (var j = 0; j < chunk.length; j++) {
        var result = results[j] || {};
        if (result.ok) {
          sheet.getRange(chunk[j].rowNumber, statusCol + 1).setValue(CONFIG.SYNCED_VALUE);
          sheet.getRange(chunk[j].rowNumber, stampCol + 1).setValue(new Date());
        } else {
          sheet.getRange(chunk[j].rowNumber, statusCol + 1).setValue('שגיאה: ' + (result.error || response.error || 'נכשל'));
        }
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function sheet_() {
  var ss = SpreadsheetApp.getActive();
  if (CONFIG.SHEET_NAME) {
    var named = ss.getSheetByName(CONFIG.SHEET_NAME);
    if (!named) throw new Error('הלשונית לא נמצאה: ' + CONFIG.SHEET_NAME);
    return named;
  }
  return ss.getSheets()[0];
}

function ensureStatusColumns_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
  if (headers.indexOf(CONFIG.STATUS_HEADER) < 0) {
    lastCol += 1;
    sheet.getRange(1, lastCol).setValue(CONFIG.STATUS_HEADER);
  }
  headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
  if (headers.indexOf(CONFIG.STAMP_HEADER) < 0) {
    sheet.getRange(1, sheet.getLastColumn() + 1).setValue(CONFIG.STAMP_HEADER);
  }
}

function columnMap_(headers) {
  var lowered = headers.map(function (header) { return header.toLowerCase(); });
  var map = {};
  Object.keys(HEADER_ALIASES).forEach(function (field) {
    map[field] = -1;
    var aliases = HEADER_ALIASES[field];
    for (var i = 0; i < aliases.length; i++) {
      var idx = lowered.indexOf(String(aliases[i]).toLowerCase());
      if (idx >= 0) {
        map[field] = idx;
        break;
      }
    }
  });
  return map;
}

function cell_(row, index) {
  if (index < 0) return '';
  var value = row[index];
  if (value instanceof Date) return value.toISOString();
  return String(value == null ? '' : value).trim();
}

function rowToLead_(row, map, rowNumber) {
  var external = cell_(row, map.external_lead_id);
  if (!external) external = 'sheet-row-' + rowNumber + '-' + cell_(row, map.phone) + '-' + cell_(row, map.name);
  return {
    external_lead_id: external,
    name: cell_(row, map.name),
    phone: cell_(row, map.phone),
    city: cell_(row, map.city),
    ad_name: cell_(row, map.ad_name),
    campaign_name: cell_(row, map.campaign_name),
    rabbanit_name: cell_(row, map.rabbanit_name),
    source: cell_(row, map.source),
    notes: cell_(row, map.notes),
    arrived_at: cell_(row, map.arrived_at)
  };
}

function postLeads_(payload) {
  var url = CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/ingest-lead';
  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      apikey: CONFIG.PUBLISHABLE_KEY,
      Authorization: 'Bearer ' + CONFIG.PUBLISHABLE_KEY,
      'x-sync-secret': CONFIG.SYNC_SECRET
    },
    payload: JSON.stringify(payload)
  });
  var text = response.getContentText() || '{}';
  var body;
  try { body = JSON.parse(text); } catch (err) { body = { error: text }; }
  if (response.getResponseCode() >= 400 && !body.results) {
    throw new Error('ingest-lead ' + response.getResponseCode() + ': ' + (body.error || text));
  }
  return body;
}

function assertConfigured_() {
  if (!CONFIG.SYNC_SECRET || CONFIG.SYNC_SECRET === 'REPLACE_WITH_LEADS_SYNC_SECRET') {
    throw new Error('מלאו את CONFIG.SYNC_SECRET באותו ערך כמו LEADS_SYNC_SECRET ב-Supabase.');
  }
}

function removeZoharTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'syncNewLeads') ScriptApp.deleteTrigger(trigger);
  });
}
