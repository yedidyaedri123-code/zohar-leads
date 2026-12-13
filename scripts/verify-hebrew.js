#!/usr/bin/env node
/**
 * Offline checks for Hebrew dates and the Israel holiday calendar.
 * Run: node scripts/verify-hebrew.js
 */
'use strict';

var H = require('../hebrew.js');
var failed = 0;

function assert(cond, message) {
  if (cond) {
    console.log('  ok  ' + message);
    return;
  }
  failed += 1;
  console.error('  FAIL  ' + message);
}

function ids(h) {
  return H.observances(h).map(function (item) { return item.id; });
}

function details(h) {
  return H.observances(h).map(function (item) { return item.detail; });
}

function has(h, id) {
  return ids(h).indexOf(id) !== -1;
}

function on(year, month, day) {
  return H.fromGregorian(year, month, day);
}

function keyOf(g) {
  return g.year + '-' + String(g.month).padStart(2, '0') + '-' + String(g.day).padStart(2, '0');
}

console.log('Gematria');
assert(H.gematria(1) === 'א׳', '1 = א׳');
assert(H.gematria(10) === 'י׳', '10 = י׳');
assert(H.gematria(15) === 'ט״ו', '15 = ט״ו');
assert(H.gematria(16) === 'ט״ז', '16 = ט״ז');
assert(H.gematria(21) === 'כ״א', '21 = כ״א');
assert(H.gematria(25) === 'כ״ה', '25 = כ״ה');
assert(H.gematria(30) === 'ל׳', '30 = ל׳');
assert(H.yearGematria(5786) === 'תשפ״ו', '5786 = תשפ״ו');
assert(H.yearGematria(5787) === 'תשפ״ז', '5787 = תשפ״ז');
assert(H.yearGematria(5788) === 'תשפ״ח', '5788 = תשפ״ח');

console.log('Round-trip every civil day 2020–2040');
var cursor = Date.UTC(2020, 0, 1);
var end = Date.UTC(2040, 11, 31);
var trips = 0;
while (cursor <= end) {
  var g = new Date(cursor);
  var y = g.getUTCFullYear();
  var m = g.getUTCMonth() + 1;
  var d = g.getUTCDate();
  var heb = H.fromGregorian(y, m, d);
  var back = H.toGregorian(heb.year, heb.month, heb.day);
  if (back.year !== y || back.month !== m || back.day !== d) {
    failed += 1;
    console.error('  FAIL  round-trip ' + y + '-' + m + '-' + d + ' → ' + heb.year + '/' + heb.month + '/' + heb.day);
    break;
  }
  trips += 1;
  cursor += 86400000;
}
assert(trips > 7000, 'round-tripped ' + trips + ' days');

console.log('Anchors');
function expectHebrew(gy, gm, gd, hy, hm, hd, label) {
  var h = on(gy, gm, gd);
  assert(h.year === hy && h.month === hm && h.day === hd, label + ' → ' + h.day + ' ' + h.monthName + ' ' + h.year);
}
expectHebrew(2023, 9, 16, 5784, 7, 1, 'RH 5784');
expectHebrew(2023, 10, 7, 5784, 7, 22, 'Simchat Torah 2023');
expectHebrew(2024, 10, 3, 5785, 7, 1, 'RH 5785');
expectHebrew(2024, 10, 12, 5785, 7, 10, 'YK 2024');
expectHebrew(2025, 9, 23, 5786, 7, 1, 'RH 5786');
expectHebrew(2025, 10, 2, 5786, 7, 10, 'YK 2025');
expectHebrew(2025, 4, 13, 5785, 1, 15, 'Pesach 2025');
expectHebrew(2024, 4, 23, 5784, 1, 15, 'Pesach 2024');
expectHebrew(2024, 3, 24, 5784, 13, 14, 'Purim 2024 is Adar II');

console.log('December 2026 (mockup)');
assert(H.monthSpan(2026, 12) === 'כסלו–טבת תשפ״ז', 'month span ' + H.monthSpan(2026, 12));
var dec1 = on(2026, 12, 1);
assert(H.fullLine(dec1) === 'כ״א בכסלו תשפ״ז', 'Dec 1 full ' + H.fullLine(dec1));
assert(H.dayCell(dec1, 1) === 'כ״א כסלו', 'Dec 1 cell shows the month');
assert(ids(dec1).length === 0, 'Dec 1 has no observance');

var dec4 = on(2026, 12, 4);
assert(dec4.day === 24 && dec4.monthName === 'כסלו', 'Dec 4 is 24 Kislev');
assert(has(dec4, 'erev-chanukah') && !has(dec4, 'chanukah'), 'Dec 4 is ערב חנוכה only');

var dec5 = on(2026, 12, 5);
assert(H.dayCell(dec5, 5) === 'כ״ה', 'Dec 5 cell is כ״ה');
assert(has(dec5, 'chanukah') && H.chanukahIndex(dec5) === 1, 'Dec 5 Chanukah candle 1');
assert(details(dec5).indexOf('חנוכה · נר א׳') !== -1, 'Dec 5 detail נר א׳');

var dec10 = on(2026, 12, 10);
assert(H.fullLine(dec10) === 'ל׳ בכסלו תשפ״ז · א׳ דראש חודש טבת', 'Dec 10 line ' + H.fullLine(dec10));
assert(H.dayCell(dec10, 10) === 'ל׳', 'Dec 10 cell is ל׳');
assert(has(dec10, 'rosh-chodesh') && has(dec10, 'chanukah'), 'Dec 10 is RH Tevet and Chanukah');
assert(ids(dec10)[0] === 'rosh-chodesh' && ids(dec10)[1] === 'chanukah', 'Dec 10 lists Rosh Chodesh before Chanukah');
// 25 Kislev is candle 1, so 30 Kislev is the 6th day. The 7th candle is 1 Tevet (Dec 11).
assert(H.chanukahIndex(dec10) === 6, 'Dec 10 is Chanukah day 6 (נר ו׳)');
assert(details(dec10).indexOf('ראש חודש טבת') !== -1, 'Dec 10 pill ראש חודש טבת');
assert(details(dec10).indexOf('חנוכה · נר ו׳') !== -1, 'Dec 10 pill חנוכה · נר ו׳');

var dec11 = on(2026, 12, 11);
assert(H.fullLine(dec11) === 'א׳ בטבת תשפ״ז · ב׳ דראש חודש טבת', 'Dec 11 line ' + H.fullLine(dec11));
assert(H.dayCell(dec11, 11) === 'א׳ טבת', 'Dec 11 cell includes the month');
assert(has(dec11, 'rosh-chodesh') && H.chanukahIndex(dec11) === 7, 'Dec 11 RH + candle 7');
assert(details(dec11).indexOf('חנוכה · נר ז׳') !== -1, 'Dec 11 is נר ז׳');

var dec12 = on(2026, 12, 12);
assert(dec12.day === 2 && dec12.monthName === 'טבת', 'Dec 12 is 2 Tevet');
assert(H.chanukahIndex(dec12) === 8 && !has(dec12, 'rosh-chodesh'), 'Dec 12 Chanukah candle 8, not RH');
assert(H.dayCell(dec12, 12) === 'ב׳', 'Dec 12 cell is ב׳');

var dec13 = on(2026, 12, 13);
assert(dec13.day === 3 && !has(dec13, 'chanukah'), 'Dec 13 Chanukah is over');

var dec20 = on(2026, 12, 20);
assert(dec20.day === 10 && dec20.monthName === 'טבת', 'Dec 20 is 10 Tevet');
assert(has(dec20, 'asara-betevet'), 'Dec 20 עשרה בטבת');
assert(details(dec20).indexOf('צום עשרה בטבת') !== -1, 'Dec 20 detail names the fast');

var dec31 = on(2026, 12, 31);
assert(H.dayCell(dec31, 31) === 'כ״א', 'Dec 31 cell has no month name');

console.log('Nissan 5787 / Pesach 2027 (Israel, no eighth day)');
var pesach = H.toGregorian(5787, 1, 15);
assert(keyOf(pesach) === '2027-04-22', '15 Nisan 5787 is 22 Apr 2027 (' + keyOf(pesach) + ')');
assert(has(on(2027, 4, 21), 'erev-pesach'), '21 Apr ערב פסח');
assert(has(on(2027, 4, 22), 'pesach') && !has(on(2027, 4, 22), 'chol-pesach'), '22 Apr פסח');
assert(has(on(2027, 4, 23), 'chol-pesach'), '23 Apr חול המועד');
assert(has(on(2027, 4, 27), 'chol-pesach'), '27 Apr still chol hamoed (20 Nisan)');
assert(has(on(2027, 4, 28), 'pesach-7'), '28 Apr שביעי של פסח');
assert(!has(on(2027, 4, 29), 'pesach-7') && !has(on(2027, 4, 29), 'pesach'), '29 Apr is not an eighth day');
assert(H.monthSpan(2027, 4).indexOf('ניסן') !== -1, 'April 2027 span mentions Nisan (' + H.monthSpan(2027, 4) + ')');

console.log('Tishrei 5787 (fall 2026) and 5788 (fall 2027)');
assert(has(on(2026, 9, 11), 'erev-rh') && !has(on(2026, 9, 11), 'rosh-chodesh'), '11 Sep 2026 ערב ר״ה, not RH');
assert(has(on(2026, 9, 12), 'rosh-hashanah') && !has(on(2026, 9, 12), 'rosh-chodesh'), '12 Sep RH, not ראש חודש');
assert(has(on(2026, 9, 13), 'rosh-hashanah'), '13 Sep second day RH');
assert(has(on(2026, 9, 14), 'tzom-gedaliah'), '14 Sep צום גדליה (not Shabbat, so not deferred)');
assert(has(on(2026, 9, 20), 'erev-yk'), '20 Sep ערב כיפור');
assert(has(on(2026, 9, 21), 'yom-kippur'), '21 Sep יום כיפור');
assert(has(on(2026, 9, 25), 'erev-sukkot'), '25 Sep ערב סוכות');
assert(has(on(2026, 9, 26), 'sukkot'), '26 Sep סוכות');
assert(has(on(2026, 9, 27), 'chol-sukkot') && !has(on(2026, 9, 27), 'sukkot'), '27 Sep חול המועד, not a second Yom Tov');
assert(has(on(2026, 10, 2), 'hoshana-rabbah'), '2 Oct הושענא רבה');
assert(has(on(2026, 10, 3), 'simchat-torah'), '3 Oct שמחת תורה / שמיני עצרת');
assert(!has(on(2026, 10, 4), 'simchat-torah'), '4 Oct is not a second Simchat Torah');
assert(H.monthSpan(2026, 9) === 'אלול תשפ״ו–תשרי תשפ״ז', 'Sep 2026 span ' + H.monthSpan(2026, 9));

var rh5788 = H.toGregorian(5788, 7, 1);
assert(keyOf(rh5788) === '2027-10-02', 'RH 5788 is 2 Oct 2027 (' + keyOf(rh5788) + ')');
var yk5788 = H.toGregorian(5788, 7, 10);
var suk5788 = H.toGregorian(5788, 7, 15);
var st5788 = H.toGregorian(5788, 7, 22);
assert(has(H.fromKey(keyOf(yk5788)), 'yom-kippur'), 'YK 5788 ' + keyOf(yk5788));
assert(has(H.fromKey(keyOf(suk5788)), 'sukkot'), 'Sukkot 5788 ' + keyOf(suk5788));
assert(has(H.fromKey(keyOf(st5788)), 'simchat-torah'), 'Simchat Torah 5788 ' + keyOf(st5788));
assert(!has(H.fromGregorian(st5788.year, st5788.month, st5788.day + 1), 'simchat-torah'), 'no diaspora day after Simchat Torah 5788');

console.log('Leap year 5787 — Adar I / Adar II');
assert(H.isLeapYear(5787) === true, '5787 is a leap year');
assert(H.isLeapYear(5786) === false, '5786 is not a leap year');
var adar1 = H.toGregorian(5787, 12, 1);
var adar2 = H.toGregorian(5787, 13, 1);
var purim = H.toGregorian(5787, 13, 14);
var shushan = H.toGregorian(5787, 13, 15);
var purimKatan = H.toGregorian(5787, 12, 14);
assert(H.monthName(5787, 12) === 'אדר א׳' && H.monthName(5787, 13) === 'אדר ב׳', 'month names');
assert(has(H.fromKey(keyOf(adar1)), 'rosh-chodesh'), '1 Adar I is Rosh Chodesh (' + keyOf(adar1) + ')');
assert(has(H.fromKey(keyOf(adar2)), 'rosh-chodesh'), '1 Adar II is Rosh Chodesh (' + keyOf(adar2) + ')');
var rcAdar2 = H.fromGregorian(adar2.year, adar2.month, adar2.day - 1);
assert(rcAdar2.month === 12 && rcAdar2.day === 30 && has(rcAdar2, 'rosh-chodesh'), '30 Adar I is the first day of RH Adar II');
assert(has(H.fromKey(keyOf(purimKatan)), 'purim-katan') && !has(H.fromKey(keyOf(purimKatan)), 'purim'), '14 Adar I is Purim Katan, not Purim');
assert(has(H.fromKey(keyOf(purim)), 'purim'), 'Purim is 14 Adar II (' + keyOf(purim) + ')');
assert(has(H.fromKey(keyOf(shushan)), 'shushan-purim'), 'Shushan Purim is 15 Adar II (' + keyOf(shushan) + ')');
var esther = H.toGregorian(5787, 13, 13);
assert(has(H.fromKey(keyOf(esther)), 'taanit-esther'), 'Taanit Esther 5787 on 13 Adar II (' + keyOf(esther) + ')');

console.log('Short Kislev — Chanukah ends 3 Tevet');
assert(H.shortKislev(5784) === true, '5784 has a short Kislev');
assert(H.daysInMonth(9, 5784) === 29, 'Kislev 5784 has 29 days');
var lastCandle = H.toGregorian(5784, 10, 3);
var hebLast = H.fromKey(keyOf(lastCandle));
assert(H.chanukahIndex(hebLast) === 8, '3 Tevet 5784 is candle 8 (' + keyOf(lastCandle) + ')');
assert(H.chanukahIndex(H.fromGregorian(lastCandle.year, lastCandle.month, lastCandle.day - 1)) === 7, '2 Tevet 5784 is candle 7');
assert(!H.toGregorian(5784, 9, 30).key || H.daysInMonth(9, 5784) === 29, 'no 30 Kislev in 5784');
assert(H.shortKislev(5787) === false && H.daysInMonth(9, 5787) === 30, 'Kislev 5787 has 30 days, Chanukah ends 2 Tevet');

console.log('Fast days deferred off Shabbat');
var gedaliahShift = H.toGregorian(5785, 7, 3);
assert(gedaliahShift.weekday === 6, '3 Tishrei 5785 is Shabbat');
assert(!has(H.fromKey(keyOf(gedaliahShift)), 'tzom-gedaliah'), 'no fast on that Shabbat');
var gedaliahSun = H.toGregorian(5785, 7, 4);
assert(gedaliahSun.weekday === 0 && has(H.fromKey(keyOf(gedaliahSun)), 'tzom-gedaliah'), 'Tzom Gedaliah 5785 moves to Sunday ' + keyOf(gedaliahSun));

var foundEsther = false;
var foundTammuz = false;
var foundAv = false;
for (var year = 5780; year <= 5820; year++) {
  var purimMonth = H.isLeapYear(year) ? 13 : 12;
  var es = H.toGregorian(year, purimMonth, 13);
  if (es.weekday === 6) {
    foundEsther = true;
    assert(!has(H.fromKey(keyOf(es)), 'taanit-esther'), 'Taanit Esther ' + year + ' not on Shabbat');
    var early = H.toGregorian(year, purimMonth, 11);
    assert(early.weekday === 4 && has(H.fromKey(keyOf(early)), 'taanit-esther'), 'Taanit Esther ' + year + ' on Thursday ' + keyOf(early));
  }
  var tam = H.toGregorian(year, 4, 17);
  if (tam.weekday === 6) {
    foundTammuz = true;
    assert(!has(H.fromKey(keyOf(tam)), 'shiva-asar'), '17 Tammuz ' + year + ' not on Shabbat');
    var tamSun = H.toGregorian(year, 4, 18);
    assert(tamSun.weekday === 0 && has(H.fromKey(keyOf(tamSun)), 'shiva-asar'), '17 Tammuz ' + year + ' moves to Sunday');
  }
  var av = H.toGregorian(year, 5, 9);
  if (av.weekday === 6) {
    foundAv = true;
    assert(!has(H.fromKey(keyOf(av)), 'tisha-bav'), '9 Av ' + year + ' not on Shabbat');
    var avSun = H.toGregorian(year, 5, 10);
    assert(avSun.weekday === 0 && has(H.fromKey(keyOf(avSun)), 'tisha-bav'), '9 Av ' + year + ' moves to Sunday 10 Av');
  }
  var tevet = H.toGregorian(year, 10, 10);
  assert(tevet.weekday !== 6, '10 Tevet ' + year + ' is not Shabbat');
}
assert(foundEsther && foundTammuz && foundAv, 'found a Shabbat case for each deferred fast');

console.log('Lag BaOmer and Israeli memorial days');
var lag = H.toGregorian(5787, 2, 18);
assert(has(H.fromKey(keyOf(lag)), 'lag-baomer'), 'Lag BaOmer 5787 ' + keyOf(lag));
var atz2024 = H.toGregorian(5784, 2, 5);
assert(atz2024.weekday === 1, '5 Iyar 5784 falls on Monday');
var atzObserved = null;
for (var day = 1; day <= 29; day++) {
  var probe = H.fromGregorian(2024, 5, day);
  if (probe.year === 5784 && has(probe, 'yom-haatzmaut')) atzObserved = '2024-05-' + String(day).padStart(2, '0');
}
assert(atzObserved === '2024-05-14', 'Yom HaAtzmaut 2024 observed ' + atzObserved);
var zik2024 = null;
for (var zday = 1; zday <= 29; zday++) {
  var zprobe = H.fromGregorian(2024, 5, zday);
  if (zprobe.year === 5784 && has(zprobe, 'yom-hazikaron')) zik2024 = '2024-05-' + String(zday).padStart(2, '0');
}
assert(zik2024 === '2024-05-13', 'Yom HaZikaron 2024 observed ' + zik2024);

console.log('Shavuot is one day');
var shavuot = H.toGregorian(5787, 3, 6);
assert(has(H.fromKey(keyOf(shavuot)), 'shavuot'), 'Shavuot 5787 ' + keyOf(shavuot));
var dayAfter = H.fromKey(keyOf(H.toGregorian(5787, 3, 7)));
assert(!has(dayAfter, 'shavuot'), '7 Sivan is not a second Shavuot');
assert(has(H.fromKey(keyOf(H.toGregorian(5787, 3, 5))), 'erev-shavuot'), '5 Sivan is erev Shavuot');

console.log('Tu BiShvat and Tu B\'Av 5787');
assert(has(H.fromKey(keyOf(H.toGregorian(5787, 11, 15))), 'tu-bishvat'), 'Tu BiShvat');
assert(has(H.fromKey(keyOf(H.toGregorian(5787, 5, 15))), 'tu-bav'), 'Tu B\'Av');

if (failed) {
  console.error('\n' + failed + ' check(s) failed');
  process.exit(1);
}
console.log('\nAll Hebrew calendar checks passed');
