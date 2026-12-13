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
  clearTimeout: clearTimeout,
  TextEncoder: TextEncoder
};
context.window = context;
context.global = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'data.js'), 'utf8'), context);
var Z = context.ZoharData;

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var parsed = Z.parseCustomOrders([
  { monthly: 120, months: 15 },
  { monthly: '52', months: '36' },
  { monthly: 0, months: 4 },
  { monthly: 10, months: 0 },
  null,
  'nope'
]);
assert(parsed.length === 2, 'drops empty and invalid rows');
assert(parsed[0].monthly === 120 && parsed[0].months === 15, 'keeps the first free-amount order');
assert(parsed[1].monthly === 52 && parsed[1].months === 36, 'coerces numeric strings');

var fromJson = Z.parseCustomOrders('[{"monthly":80,"months":12}]');
assert(fromJson.length === 1 && fromJson[0].monthly === 80 && fromJson[0].months === 12, 'parses a JSON string');
assert(Z.parseCustomOrders('not-json').length === 0, 'bad JSON becomes an empty list');
assert(Z.parseCustomOrders(undefined).length === 0, 'missing value becomes an empty list');

var countOnly = { standingOrders: 4, customStandingOrders: [] };
var freeOnly = { standingOrders: 0, customStandingOrders: [{ monthly: 120, months: 15 }, { monthly: 52, months: 36 }] };
var mixed = { standingOrders: 2, customStandingOrders: [{ monthly: 120, months: 15 }] };
assert(Z.standingOrderCount(countOnly) === 4, 'count-only events stay a plain count');
assert(Z.standingOrderCount(freeOnly) === 2, 'each free-amount order counts as one');
assert(Z.standingOrderCount(mixed) === 3, 'count plus free-amount orders');
assert(Z.standingOrderCommitment(countOnly) === 0, 'count-only events have no shekel commitment');
assert(Z.standingOrderCommitment(freeOnly) === 120 * 15 + 52 * 36, 'commitment is monthly times months');
assert(Z.standingOrderCommitment(mixed) === 1800, 'mixed commitment ignores the plain count');
assert(Z.customOrdersReady(), 'custom orders are attempted until the column is missing');

var page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert(page.indexOf('id="eventOrderStart"') === -1, 'start date field is gone from the form');
assert(page.indexOf('תאריך התחלת הוראת קבע') === -1, 'start date label is not shown');
assert(page.indexOf('orderStart') === -1, 'the form does not send a start date');
assert(page.indexOf('סכום חופשי') !== -1, 'free-amount mode is in the form');
assert(page.indexOf('לפי מספר') !== -1, 'count mode stays available');

var data = fs.readFileSync(path.join(root, 'data.js'), 'utf8');
assert(data.indexOf('order_start:') === -1, 'saves do not write order_start');
assert(data.indexOf('order_start') !== -1, 'existing order_start values are still read');
assert(data.indexOf('custom_standing_orders') !== -1, 'custom orders are stored on the event');

console.log('standing-orders: ok');
