'use strict';

var fs = require('fs');
var path = require('path');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var root = path.join(__dirname, '..');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
var data = fs.readFileSync(path.join(root, 'data.js'), 'utf8');
var sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
var notify = fs.readFileSync(path.join(root, 'supabase/functions/push-notify/index.ts'), 'utf8');
var ingest = fs.readFileSync(path.join(root, 'supabase/functions/ingest-lead/index.ts'), 'utf8');
var migration = fs.readFileSync(path.join(root, 'supabase/migrations/20270101120000_push_callbacks.sql'), 'utf8');

assert(html.indexOf("['no_answer', 'לא ענתה']") !== -1, 'לא ענתה stays in the treatment list');
assert(html.indexOf('id="callbackModal"') !== -1, 'choosing לא ענתה asks when to call again');
assert(html.indexOf('בעוד שעה') !== -1 && html.indexOf('בערב') !== -1 && html.indexOf('מחר בבוקר') !== -1, 'quick callback times are present');
assert(html.indexOf('data-chip="callback"') !== -1, 'due callbacks can be filtered');
assert(html.indexOf('הגיע הזמן להתקשר ל') !== -1, 'due callback banner uses the requested Hebrew text');
assert(html.indexOf('id="pushStatus"') !== -1, 'settings show whether notifications are enabled on this device');
assert(html.indexOf('id="pushTestBtn"') !== -1 && html.indexOf('שליחת התראת ניסיון') !== -1, 'settings can send a test notification');
assert(html.indexOf('מסנן התוכן') !== -1, 'a failed phone subscription shows a Hebrew filter error');
assert(notify.indexOf('thisDevice') !== -1, 'notification status checks this device subscription');
assert(notify.indexOf('.in("user_id", ids)') !== -1, 'push is sent to every saved subscription');
assert(html.indexOf('zohar-open-lead') !== -1, 'notification clicks can open the matching lead');
assert(data.indexOf('pushNotify:') !== -1, 'the app can call the push Edge Function');
assert(sw.indexOf("CACHE = 'zohar-shell-v33'") !== -1, 'service worker cache version is bumped');
assert(sw.indexOf("/.well-known/") !== -1, 'service worker does not intercept Digital Asset Links');
assert(sw.indexOf('showNotification') !== -1, 'service worker shows a notification for a push');
assert(sw.indexOf('zohar-open-lead') !== -1, 'service worker opens a specific lead from a notification');
assert(notify.indexOf('due_callbacks') !== -1 && notify.indexOf('הגיע הזמן להתקשר ל') !== -1, 'server sends the callback reminder text');
assert(notify.indexOf('reminder_sent_at') !== -1, 'callback reminders are marked sent');
assert(ingest.indexOf('push-notify') !== -1, 'new imported leads go through the shared push sender');
assert(migration.indexOf('reminder_sent_at') !== -1, 'migration stores reminder delivery');
assert(migration.indexOf('zohar-due-callbacks') !== -1, 'migration schedules the callback job');
assert(migration.indexOf('push_delivery_log') !== -1, 'migration records push delivery');

console.log('push and callback source checks passed');
