'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');

var root = path.join(__dirname, '..');
var context = {
  console: console,
  Intl: Intl,
  Date: Date,
  URL: URL,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout
};
context.window = context;
context.global = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'data.js'), 'utf8'), context);
var Z = context.ZoharData;

var anat = '11111111-1111-1111-1111-111111111111';
var ayla = '22222222-2222-2222-2222-222222222222';
var at = function (iso) { return iso; };
var dates = [
  { rabbanitId: anat, onDate: '2026-12-13' },
  { rabbanitId: anat, onDate: '2026-12-14' },
  { rabbanitId: anat, onDate: '2026-12-21' },
  { rabbanitId: anat, onDate: '2026-12-28' },
  { rabbanitId: ayla, onDate: '2026-12-17' },
  { rabbanitId: ayla, onDate: '2026-12-21' }
];
var classes = [
  {
    id: 'class-17', rabbanit: anat, cancelledAt: '',
    eventAt: '2026-12-17T18:00:00.000Z',
    street: 'הנשיא', houseNumber: '4', city: 'חדרה'
  },
  {
    id: 'class-old', rabbanit: anat, cancelledAt: '2026-12-01T00:00:00.000Z',
    eventAt: '2026-12-13T18:00:00.000Z', city: 'חדרה'
  }
];
var events = [
  {
    id: 'event-linked', homeClassId: 'class-17', rabbanit: anat,
    status: 'pending', eventAt: '2026-12-17T18:00:00.000Z',
    street: 'הנשיא', houseNumber: '4', city: 'חדרה'
  },
  {
    id: 'event-solo', homeClassId: '', rabbanit: ayla,
    status: 'pending', eventAt: '2026-12-21T16:00:00.000Z', city: 'נתניה'
  },
  {
    id: 'event-cancel', homeClassId: '', rabbanit: anat,
    status: 'cancelled', eventAt: '2026-12-14T18:00:00.000Z', city: 'חדרה'
  },
  {
    id: 'event-missed', homeClassId: '', rabbanit: anat,
    status: 'did_not_happen', eventAt: '2026-12-28T18:00:00.000Z', city: 'חדרה'
  }
];

var failed = 0;
function check(name, cond) {
  if (cond) console.log('ok  ' + name);
  else { failed += 1; console.error('FAIL ' + name); }
}

var parts = Z.jerusalemParts('2026-12-17T18:00:00.000Z');
check('jerusalem date of 18:00Z is 17.12', parts && parts.key === '2026-12-17' && parts.time === '20:00');

var both = Z.bookingConflicts(classes, events, anat, '2026-12-17', {});
check('class and its synced event count once', both.length === 1 && both[0].kind === 'class' && both[0].place === 'הנשיא 4, חדרה' && both[0].time === '20:00');

check('cancelled class does not occupy the day', Z.bookingConflicts(classes, events, anat, '2026-12-13', {}).length === 0);
check('cancelled event does not occupy the day', Z.bookingConflicts(classes, events, anat, '2026-12-14', {}).length === 0);
check('did_not_happen does not occupy the day', Z.bookingConflicts(classes, events, anat, '2026-12-28', {}).length === 0);
check('other rabbanit is not a conflict', Z.bookingConflicts(classes, events, ayla, '2026-12-17', {}).length === 0);
check('standalone event occupies her day', Z.bookingConflicts(classes, events, ayla, '2026-12-21', {}).length === 1);

var editing = Z.bookingConflicts(classes, events, anat, '2026-12-17', { classId: 'class-17', eventId: 'event-linked' });
check('editing the current closing ignores it and its event', editing.length === 0);

var movingEvent = Z.bookingConflicts(classes, events, ayla, '2026-12-21', { eventId: 'event-solo' });
check('editing the current event ignores it', movingEvent.length === 0);

var openDay = Z.availabilityDecision(dates, classes, events, anat, '2026-12-13T18:00:00.000Z', {});
check('marked and clear is available', openDay && openDay.ok && openDay.marked && openDay.conflicts.length === 0);

var unmarked = Z.availabilityDecision(dates, classes, events, anat, '2026-12-17T18:00:00.000Z', {});
check('unmarked day with a class is blocked for both reasons', unmarked && !unmarked.ok && !unmarked.marked && unmarked.conflicts.length === 1);

var markedBusy = Z.availabilityDecision(dates, classes, events, ayla, '2026-12-21T16:00:00.000Z', {});
check('marked day with another event is not available', markedBusy && !markedBusy.ok && markedBusy.marked && markedBusy.conflicts.length === 1);

var noPerson = Z.availabilityDecision(dates, classes, events, '', '2026-12-13T18:00:00.000Z', {});
check('missing rabbanit skips the check', noPerson === null);

var nearest = Z.nearestOpenDates(dates, classes, events, anat, {
  from: '2026-12-13', skip: '2026-12-17', limit: 4, exclude: { classId: 'class-17' }
});
check('nearest chips are the next open dates', nearest.join(',') === '2026-12-13,2026-12-14,2026-12-21,2026-12-28');

var skippedBusy = Z.nearestOpenDates(dates, classes, events, ayla, { from: '2026-12-13', skip: '', limit: 4 });
check('a booked marked day is not offered', skippedBusy.join(',') === '2026-12-17');

var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
['היום', 'data-cal-month', 'closingSlotStatus', 'postponeSlotStatus', 'eventSlotStatus', 'guardSlot', 'שמירה חסומה', 'כל הרבניות', 'סגירת חוג בתאריך זה', 'id="bootScreen"', 'images/meron-courtyard.jpg', 'id="loginScreen" class="login-screen hidden"'].forEach(function (needle) {
  check('page contains ' + needle, html.indexOf(needle) >= 0);
});

['index.html', 'data.js', 'sw.js'].forEach(function (file) {
  var text = fs.readFileSync(path.join(root, file), 'utf8');
  if (file === 'index.html') {
    var blocks = text.match(/<script>([\s\S]*?)<\/script>/g) || [];
    blocks.forEach(function (block, index) {
      var code = block.replace(/^<script>/, '').replace(/<\/script>$/, '');
      try { new vm.Script(code); check('syntax ' + file + ' script ' + index, true); }
      catch (err) { check('syntax ' + file + ' script ' + index + ' ' + err.message, false); }
    });
    return;
  }
  try { new vm.Script(text); check('syntax ' + file, true); }
  catch (err) { check('syntax ' + file + ' ' + err.message, false); }
});

if (failed) {
  console.error(failed + ' failed');
  process.exit(1);
}
console.log('all checks passed');
