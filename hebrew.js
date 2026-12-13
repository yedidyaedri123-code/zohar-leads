/**
 * Offline Hebrew calendar for the Israel (ארץ ישראל) rite.
 * No network calls. Dates are the civil day that contains the Hebrew day's daylight
 * (the Hebrew date in force from sunset the previous evening until sunset).
 *
 * Conversion follows the fixed arithmetic calendar (molad + dehiyyot) as given in
 * Dershowitz & Reingold, Calendrical Calculations. Holidays are the Israeli set:
 * one day of Yom Tov except Rosh Hashanah (two days); Shemini Atzeret and
 * Simchat Torah together on 22 Tishrei; Purim on 14 Adar, or 14 Adar II in a leap year.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ZoharHebrew = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GERESH = '\u05F3';
  var GERSHAYIM = '\u05F4';
  var ENDASH = '\u2013';
  // abs = elapsedDays(year) + dayOfYear + EPOCH, with dayOfYear of 1 Tishrei = 1.
  // Equivalently, the absolute day of Rosh Hashanah is elapsedDays(year) - 1373427.
  var EPOCH = -1373428;

  var ONES = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
  var TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
  var HUNDREDS = {
    0: '', 100: 'ק', 200: 'ר', 300: 'ש', 400: 'ת',
    500: 'תק', 600: 'תר', 700: 'תש', 800: 'תת', 900: 'תתק'
  };

  function isGregorianLeap(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }

  function gregorianToAbs(year, month, day) {
    var y = year - 1;
    var days = 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
    var md = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    days += md[month - 1] + day;
    if (month > 2 && isGregorianLeap(year)) days += 1;
    return days;
  }

  function absToGregorian(abs) {
    var year = Math.floor((abs - 1) / 365.2425) + 1;
    while (gregorianToAbs(year + 1, 1, 1) <= abs) year += 1;
    while (gregorianToAbs(year, 1, 1) > abs) year -= 1;
    var leap = isGregorianLeap(year);
    var mdays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    var day = abs - gregorianToAbs(year, 1, 1) + 1;
    var month = 1;
    for (var i = 0; i < 12; i++) {
      if (day <= mdays[i]) { month = i + 1; break; }
      day -= mdays[i];
    }
    return { year: year, month: month, day: day };
  }

  function weekdayOfAbs(abs) {
    var g = absToGregorian(abs);
    return new Date(Date.UTC(g.year, g.month - 1, g.day)).getUTCDay();
  }

  function isLeapYear(year) {
    return ((7 * year + 1) % 19) < 7;
  }

  function elapsedDays(year) {
    var monthsElapsed = Math.floor((235 * year - 234) / 19);
    var partsElapsed = 12084 + 13753 * monthsElapsed;
    var days = 29 * monthsElapsed + Math.floor(partsElapsed / 25920);
    if ((3 * (days + 1)) % 7 < 3) days += 1;
    return days;
  }

  function yearDays(year) {
    return elapsedDays(year + 1) - elapsedDays(year);
  }

  function longCheshvan(year) { return yearDays(year) % 10 === 5; }
  function shortKislev(year) { return yearDays(year) % 10 === 3; }

  // Month numbers follow the Nisan-based count used by the arithmetic calendar:
  // 1 Nisan … 6 Elul, 7 Tishrei … 12 Adar (Adar I in a leap year), 13 Adar II.
  function daysInMonth(month, year) {
    if (month === 8) return longCheshvan(year) ? 30 : 29;
    if (month === 9) return shortKislev(year) ? 29 : 30;
    if (month === 12) return isLeapYear(year) ? 30 : 29;
    if (month === 13) return 29;
    if (month === 2 || month === 4 || month === 6 || month === 10) return 29;
    return 30;
  }

  function monthOrder(year) {
    var order = [7, 8, 9, 10, 11, 12];
    if (isLeapYear(year)) order.push(13);
    order.push(1, 2, 3, 4, 5, 6);
    return order;
  }

  function hebrewToAbs(year, month, day) {
    var order = monthOrder(year);
    var before = 0;
    for (var i = 0; i < order.length; i++) {
      if (order[i] === month) break;
      before += daysInMonth(order[i], year);
    }
    return elapsedDays(year) + before + day + EPOCH;
  }

  function absToHebrew(abs) {
    var year = Math.floor((abs - (EPOCH + 1)) / 365.24682220597794) + 1;
    while (hebrewToAbs(year + 1, 7, 1) <= abs) year += 1;
    while (hebrewToAbs(year, 7, 1) > abs) year -= 1;
    var order = monthOrder(year);
    var month = order[0];
    for (var i = 0; i < order.length; i++) {
      var start = hebrewToAbs(year, order[i], 1);
      if (abs < start + daysInMonth(order[i], year)) { month = order[i]; break; }
    }
    return { year: year, month: month, day: abs - hebrewToAbs(year, month, 1) + 1 };
  }

  function monthName(year, month) {
    var leap = isLeapYear(year);
    var names = {
      1: 'ניסן', 2: 'אייר', 3: 'סיוון', 4: 'תמוז', 5: 'אב', 6: 'אלול',
      7: 'תשרי', 8: 'חשוון', 9: 'כסלו', 10: 'טבת', 11: 'שבט',
      12: leap ? 'אדר א׳' : 'אדר',
      13: 'אדר ב׳'
    };
    return names[month] || '';
  }

  function inMonth(name) {
    var prefixed = {
      'תשרי': 'בתשרי',
      'חשוון': 'בחשוון',
      'כסלו': 'בכסלו',
      'טבת': 'בטבת',
      'שבט': 'בשבט',
      'אדר': 'באדר',
      'אדר א׳': 'באדר א׳',
      'אדר ב׳': 'באדר ב׳',
      'ניסן': 'בניסן',
      'אייר': 'באייר',
      'סיוון': 'בסיוון',
      'תמוז': 'בתמוז',
      'אב': 'באב',
      'אלול': 'באלול'
    };
    return prefixed[name] || ('ב' + name);
  }

  function punctuate(letters) {
    if (!letters) return '';
    if (letters.length === 1) return letters + GERESH;
    return letters.slice(0, -1) + GERSHAYIM + letters.slice(-1);
  }

  function gematria(n) {
    var value = Math.floor(Number(n));
    if (!value || value < 0) return '';
    var hundreds = Math.floor(value / 100) * 100;
    var rest = value % 100;
    var letters = HUNDREDS[hundreds] || '';
    if (rest === 15) letters += 'טו';
    else if (rest === 16) letters += 'טז';
    else letters += (TENS[Math.floor(rest / 10)] || '') + (ONES[rest % 10] || '');
    return punctuate(letters);
  }

  function yearGematria(year) {
    return gematria(year % 1000);
  }

  function stamp(h) {
    h.monthName = monthName(h.year, h.month);
    h.leap = isLeapYear(h.year);
    return h;
  }

  function fromGregorian(year, month, day) {
    return stamp(absToHebrew(gregorianToAbs(year, month, day)));
  }

  function fromKey(key) {
    var parts = String(key || '').split('-');
    if (parts.length < 3) return null;
    var year = Number(parts[0]);
    var month = Number(parts[1]);
    var day = Number(parts[2]);
    if (!year || !month || !day) return null;
    return fromGregorian(year, month, day);
  }

  function toGregorian(year, month, day) {
    var g = absToGregorian(hebrewToAbs(year, month, day));
    var p = function (n) { return String(n).padStart(2, '0'); };
    g.key = g.year + '-' + p(g.month) + '-' + p(g.day);
    g.weekday = weekdayOfAbs(hebrewToAbs(year, month, day));
    return g;
  }

  function addDays(year, month, day, delta) {
    return stamp(absToHebrew(hebrewToAbs(year, month, day) + delta));
  }

  function dayCell(h, gregorianDay) {
    var text = gematria(h.day);
    if (Number(gregorianDay) === 1 || h.day === 1) text += ' ' + h.monthName;
    return text;
  }

  function roshChodesh(h) {
    if (h.day === 30) {
      var order = monthOrder(h.year);
      var idx = order.indexOf(h.month);
      var nextMonth = order[idx + 1];
      var nextYear = h.year;
      if (!nextMonth) {
        nextYear += 1;
        nextMonth = 7;
      }
      if (nextMonth === 7) return null;
      return { year: nextYear, month: nextMonth, name: monthName(nextYear, nextMonth), ordinal: 1, twoDay: true };
    }
    if (h.day === 1 && h.month !== 7) {
      var prev = addDays(h.year, h.month, 1, -1);
      var twoDay = prev.day === 30;
      return { year: h.year, month: h.month, name: h.monthName, ordinal: twoDay ? 2 : 0, twoDay: twoDay };
    }
    return null;
  }

  function fullLine(h) {
    var line = gematria(h.day) + ' ' + inMonth(h.monthName) + ' ' + yearGematria(h.year);
    var rc = roshChodesh(h);
    if (!rc) return line;
    if (rc.twoDay && rc.ordinal === 1) return line + ' · א׳ דראש חודש ' + rc.name;
    if (rc.twoDay && rc.ordinal === 2) return line + ' · ב׳ דראש חודש ' + rc.name;
    return line + ' · ראש חודש ' + rc.name;
  }

  function monthSpan(year, month) {
    var last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    var seen = [];
    for (var day = 1; day <= last; day++) {
      var h = fromGregorian(year, month, day);
      var key = h.year + '-' + h.month;
      if (!seen.length || seen[seen.length - 1].key !== key) {
        seen.push({ key: key, year: h.year, name: h.monthName });
      }
    }
    if (seen.length === 1) return seen[0].name + ' ' + yearGematria(seen[0].year);
    var sameYear = seen.every(function (item) { return item.year === seen[0].year; });
    if (sameYear) return seen.map(function (item) { return item.name; }).join(ENDASH) + ' ' + yearGematria(seen[0].year);
    return seen.map(function (item) { return item.name + ' ' + yearGematria(item.year); }).join(ENDASH);
  }

  function onDate(list, year, month, day) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].year === year && list[i].month === month && list[i].day === day) return list[i];
    }
    return null;
  }

  function push(list, id, label, detail, kind) {
    list.push({ id: id, label: label, detail: detail || label, kind: kind });
  }

  var CANDLE = ['', 'א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ז׳', 'ח׳'];

  function chanukahIndex(h) {
    if (h.month !== 9 && h.month !== 10) return 0;
    var start = hebrewToAbs(h.year, 9, 25);
    var idx = hebrewToAbs(h.year, h.month, h.day) - start + 1;
    return idx >= 1 && idx <= 8 ? idx : 0;
  }

  function adarOfPurim(year) {
    return isLeapYear(year) ? 13 : 12;
  }

  function observedFast(year, month, day, whenShabbat) {
    var abs = hebrewToAbs(year, month, day);
    if (weekdayOfAbs(abs) !== 6) return stamp({ year: year, month: month, day: day });
    return addDays(year, month, day, whenShabbat === 'thursday' ? -2 : 1);
  }

  function yomHaShoah(year) {
    var wd = weekdayOfAbs(hebrewToAbs(year, 1, 27));
    if (wd === 5) return { year: year, month: 1, day: 26 };
    if (wd === 0) return { year: year, month: 1, day: 28 };
    return { year: year, month: 1, day: 27 };
  }

  function yomHaAtzmaut(year) {
    var wd = weekdayOfAbs(hebrewToAbs(year, 2, 5));
    if (wd === 5) return { year: year, month: 2, day: 4 };
    if (wd === 6) return { year: year, month: 2, day: 3 };
    if (wd === 1) return { year: year, month: 2, day: 6 };
    return { year: year, month: 2, day: 5 };
  }

  function yomHaZikaron(year) {
    var atz = yomHaAtzmaut(year);
    return addDays(atz.year, atz.month, atz.day, -1);
  }

  function observances(h) {
    var list = [];
    var y = h.year;
    var m = h.month;
    var d = h.day;
    var leap = isLeapYear(y);
    var purimMonth = adarOfPurim(y);

    var rc = roshChodesh(h);
    if (rc) push(list, 'rosh-chodesh', 'ר״ח ' + rc.name, 'ראש חודש ' + rc.name, 'rosh');

    if (m === 6 && d === 29) push(list, 'erev-rh', 'ערב ר״ה', 'ערב ראש השנה', 'erev');
    if (m === 7 && d === 1) push(list, 'rosh-hashanah', 'ראש השנה', 'ראש השנה', 'yomtov');
    if (m === 7 && d === 2) push(list, 'rosh-hashanah', 'ראש השנה', 'ראש השנה', 'yomtov');

    var gedaliah = observedFast(y, 7, 3, 'sunday');
    if (m === gedaliah.month && d === gedaliah.day) push(list, 'tzom-gedaliah', 'צום גדליה', 'צום גדליה', 'fast');

    if (m === 7 && d === 9) push(list, 'erev-yk', 'ערב כיפור', 'ערב יום כיפור', 'erev');
    if (m === 7 && d === 10) push(list, 'yom-kippur', 'יום כיפור', 'יום כיפור', 'yomtov');
    if (m === 7 && d === 14) push(list, 'erev-sukkot', 'ערב סוכות', 'ערב סוכות', 'erev');
    if (m === 7 && d === 15) push(list, 'sukkot', 'סוכות', 'סוכות', 'yomtov');
    if (m === 7 && d >= 16 && d <= 20) push(list, 'chol-sukkot', 'חול המועד', 'חול המועד סוכות', 'chol');
    if (m === 7 && d === 21) push(list, 'hoshana-rabbah', 'הושענא רבה', 'הושענא רבה', 'chol');
    if (m === 7 && d === 22) push(list, 'simchat-torah', 'שמחת תורה', 'שמיני עצרת / שמחת תורה', 'yomtov');

    if (m === 9 && d === 24) push(list, 'erev-chanukah', 'ערב חנוכה', 'ערב חנוכה', 'erev');
    var candle = chanukahIndex(h);
    if (candle) push(list, 'chanukah', 'חנוכה', 'חנוכה · נר ' + CANDLE[candle], 'chanukah');

    if (m === 10 && d === 10) push(list, 'asara-betevet', 'עשרה בטבת', 'צום עשרה בטבת', 'fast');
    if (m === 11 && d === 15) push(list, 'tu-bishvat', 'ט״ו בשבט', 'ט״ו בשבט', 'minor');

    if (leap && m === 12 && d === 14) push(list, 'purim-katan', 'פורים קטן', 'פורים קטן', 'minor');
    if (leap && m === 12 && d === 15) push(list, 'shushan-purim-katan', 'שושן פורים קטן', 'שושן פורים קטן', 'minor');

    var esther = observedFast(y, purimMonth, 13, 'thursday');
    if (m === esther.month && d === esther.day) push(list, 'taanit-esther', 'תענית אסתר', 'תענית אסתר', 'fast');
    if (m === purimMonth && d === 14) push(list, 'purim', 'פורים', 'פורים', 'minor');
    if (m === purimMonth && d === 15) push(list, 'shushan-purim', 'שושן פורים', 'שושן פורים', 'minor');

    if (m === 1 && d === 14) push(list, 'erev-pesach', 'ערב פסח', 'ערב פסח', 'erev');
    if (m === 1 && d === 15) push(list, 'pesach', 'פסח', 'פסח', 'yomtov');
    if (m === 1 && d >= 16 && d <= 20) push(list, 'chol-pesach', 'חול המועד', 'חול המועד פסח', 'chol');
    if (m === 1 && d === 21) push(list, 'pesach-7', 'שביעי של פסח', 'שביעי של פסח', 'yomtov');

    var shoah = yomHaShoah(y);
    if (m === shoah.month && d === shoah.day) push(list, 'yom-hashoah', 'יום השואה', 'יום השואה', 'modern');
    var zikaron = yomHaZikaron(y);
    if (m === zikaron.month && d === zikaron.day) push(list, 'yom-hazikaron', 'יום הזיכרון', 'יום הזיכרון', 'modern');
    var atzmaut = yomHaAtzmaut(y);
    if (m === atzmaut.month && d === atzmaut.day) push(list, 'yom-haatzmaut', 'יום העצמאות', 'יום העצמאות', 'modern');
    if (m === 2 && d === 18) push(list, 'lag-baomer', 'ל״ג בעומר', 'ל״ג בעומר', 'minor');
    if (m === 2 && d === 28) push(list, 'yom-yerushalayim', 'יום ירושלים', 'יום ירושלים', 'modern');

    if (m === 3 && d === 5) push(list, 'erev-shavuot', 'ערב שבועות', 'ערב שבועות', 'erev');
    if (m === 3 && d === 6) push(list, 'shavuot', 'שבועות', 'שבועות', 'yomtov');

    var tammuz = observedFast(y, 4, 17, 'sunday');
    if (m === tammuz.month && d === tammuz.day) push(list, 'shiva-asar', 'י״ז בתמוז', 'שבעה עשר בתמוז', 'fast');
    var av = observedFast(y, 5, 9, 'sunday');
    if (m === av.month && d === av.day) push(list, 'tisha-bav', 'תשעה באב', 'תשעה באב', 'fast');
    if (m === 5 && d === 15) push(list, 'tu-bav', 'ט״ו באב', 'ט״ו באב', 'minor');

    var rank = { rosh: 1, yomtov: 2, fast: 3, erev: 4, chol: 5, chanukah: 6, minor: 7, modern: 8 };
    list.sort(function (a, b) {
      var left = Object.prototype.hasOwnProperty.call(rank, a.kind) ? rank[a.kind] : 9;
      var right = Object.prototype.hasOwnProperty.call(rank, b.kind) ? rank[b.kind] : 9;
      return left - right;
    });
    return list;
  }

  function hasId(h, id) {
    return observances(h).some(function (item) { return item.id === id; });
  }

  return {
    fromGregorian: fromGregorian,
    fromKey: fromKey,
    toGregorian: toGregorian,
    gematria: gematria,
    yearGematria: yearGematria,
    dayCell: dayCell,
    fullLine: fullLine,
    monthSpan: monthSpan,
    observances: observances,
    hasId: hasId,
    isLeapYear: isLeapYear,
    yearDays: yearDays,
    shortKislev: shortKislev,
    longCheshvan: longCheshvan,
    daysInMonth: daysInMonth,
    monthName: monthName,
    chanukahIndex: function (h) { return chanukahIndex(h); }
  };
});
