/*
 * sdp-jalali.js - Jalali (Shamsi / Persian) calendar layer for ServiceDesk Plus 15.x
 *
 * Load right after /scripts/sdp_components.js (IncludeSDPScripts.js and IncludeEmber.js do it).
 *
 * What it does:
 *  1. Date pickers: every ZComponents date component (ZDatePicker, ZDateTimePicker, ZDateRangePicker,
 *     ZDateTimeRangePicker, ZDateSelect, ZDateTimeSelect, ZDateField, ZDateTimeField) runs its own code
 *     in "Jalali mode": while one of their methods is on the stack, Date#getFullYear/getMonth/getDate,
 *     the matching setters and new Date(year, month, ...) speak Jalali. The component's own algorithms
 *     (month grid, navigation, drilldown, dropdowns, min/max, ranges) therefore produce a Jalali
 *     calendar. Date objects themselves are untouched: the picked value is the same instant, so the
 *     hidden fields and everything posted to the server keep the same millisecond values as before.
 *     Event callbacks into SDP code run outside Jalali mode (plain Gregorian).
 *  2. Display text: getFormattedDateTime() (the SDP display helper) and the pickers' own value strings
 *     are written as Jalali; parse paths (ZComponents.Date.parseDate, getDateFromString, ZSDPCalendar
 *     data) accept both Jalali and Gregorian text.
 *  3. Read-only dates rendered by the server (list views, details pages, tooltips, readonly date
 *     inputs) are rewritten to Jalali in the page with a MutationObserver.
 *  4. Outgoing guard: any request parameter / form field / JSON string value that is a Jalali date in
 *     one of the known formats is converted back to the Gregorian text the server expects before it
 *     leaves the browser (XMLHttpRequest, fetch, form submit).
 *
 * Configuration (optional, define before this file loads):
 *   window.SDP_JALALI_CONFIG = {
 *     enabled: true,              // master switch
 *     monthNames: 'fa',           // 'fa' = Persian script names ; 'en' = Farvardin, Ordibehesht ...
 *     persianDigits: false,       // Persian digits (U+06F0..U+06F9) instead of 0-9 in pickers and formatted text
 *     weekStartsOnSaturday: true, // force Saturday as the first column of the calendar
 *     convertPageDates: true,     // step 3 (server-rendered dates in the page)
 *     guardOutgoing: true,        // step 4
 *     pageSkipSelector: '',       // extra CSS selector whose content must never be converted
 *     excludeComponents: ['zcustommonthpicker'] // component names left Gregorian
 *   };
 * Per-browser off switch (for troubleshooting): localStorage.setItem('sdp_jalali', 'off') and reload.
 * Per-instance off switch: pass { jalali: false } in a ZComponents date component's options.
 */
(function (window, document) {
  'use strict';

  if (window.SDPJalali && window.SDPJalali.__loaded) {
    return;
  }

  var ND = window.Date; // native Date, captured once; never use the global Date below
  var NP = ND.prototype;
  var native = {
    getFullYear: NP.getFullYear,
    getMonth: NP.getMonth,
    getDate: NP.getDate,
    setFullYear: NP.setFullYear,
    setMonth: NP.setMonth,
    setDate: NP.setDate,
    getTime: NP.getTime
  };

  var userCfg = window.SDP_JALALI_CONFIG || {};
  var cfg = {
    enabled: userCfg.enabled !== false,
    monthNames: userCfg.monthNames === 'en' ? 'en' : 'fa',
    persianDigits: !!userCfg.persianDigits,
    weekStartsOnSaturday: userCfg.weekStartsOnSaturday !== false,
    convertPageDates: userCfg.convertPageDates !== false,
    guardOutgoing: userCfg.guardOutgoing !== false,
    pageSkipSelector: userCfg.pageSkipSelector || '',
    excludeComponents: userCfg.excludeComponents || ['zcustommonthpicker']
  };
  try {
    if (window.localStorage && window.localStorage.getItem('sdp_jalali') === 'off') {
      cfg.enabled = false;
    }
  } catch (e) { /* storage blocked */ }

  /* ------------------------------------------------------------------------------------------
   * 1. Calendar arithmetic (jalaali-js algorithm, Borkowski breaks; valid for Jalali years -61..3177)
   * ---------------------------------------------------------------------------------------- */
  var BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262,
    2324, 2394, 2456, 3178];

  function div(a, b) { return ~~(a / b); }
  function mod(a, b) { return a - ~~(a / b) * b; }

  function jalCal(jy, withoutLeap) {
    var bl = BREAKS.length, gy = jy + 621, leapJ = -14, jp = BREAKS[0], jm, jump, leap, leapG, march, n, i;
    if (jy < jp || jy >= BREAKS[bl - 1]) {
      throw new RangeError('Invalid Jalali year ' + jy);
    }
    for (i = 1; i < bl; i += 1) {
      jm = BREAKS[i];
      jump = jm - jp;
      if (jy < jm) {
        break;
      }
      leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
      jp = jm;
    }
    n = jy - jp;
    leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
    if (mod(jump, 33) === 4 && jump - n === 4) {
      leapJ += 1;
    }
    leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
    march = 20 + leapJ - leapG;
    if (withoutLeap) {
      return { gy: gy, march: march };
    }
    if (jump - n < 6) {
      n = n - jump + div(jump + 4, 33) * 33;
    }
    leap = mod(mod(n + 1, 33) - 1, 4);
    if (leap === -1) {
      leap = 4;
    }
    return { leap: leap, gy: gy, march: march };
  }

  function g2d(gy, gm, gd) {
    var d = div((gy + div(gm - 8, 6) + 100100) * 1461, 4) + div(153 * mod(gm + 9, 12) + 2, 5) + gd - 34840408;
    return d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  }

  function d2g(jdn) {
    var j = 4 * jdn + 139361631, i, gd, gm, gy;
    j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
    i = div(mod(j, 1461), 4) * 5 + 308;
    gd = div(mod(i, 153), 5) + 1;
    gm = mod(div(i, 153), 12) + 1;
    gy = div(j, 1461) - 100100 + div(8 - gm, 6);
    return { gy: gy, gm: gm, gd: gd };
  }

  function j2d(jy, jm, jd) {
    var r = jalCal(jy, true);
    return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
  }

  function d2j(jdn) {
    var gy = d2g(jdn).gy, jy = gy - 621, r = jalCal(jy, false), jdn1f = g2d(gy, 3, r.march), jd, jm, k;
    k = jdn - jdn1f;
    if (k >= 0) {
      if (k <= 185) {
        jm = 1 + div(k, 31);
        jd = mod(k, 31) + 1;
        return { jy: jy, jm: jm, jd: jd };
      }
      k -= 186;
    } else {
      jy -= 1;
      k += 179;
      if (r.leap === 1) {
        k += 1;
      }
    }
    jm = 7 + div(k, 30);
    jd = mod(k, 30) + 1;
    return { jy: jy, jm: jm, jd: jd };
  }

  function isLeapJalaliYear(jy) {
    return jalCal(jy, false).leap === 0;
  }

  function jalaliMonthLength(jy, jm) {
    if (jm <= 6) { return 31; }
    if (jm <= 11) { return 30; }
    return isLeapJalaliYear(jy) ? 30 : 29;
  }

  /* Jalali y / 0-based month (may overflow either way) / day (may overflow) -> day number */
  function jalaliToJdn(jy, jm0, jd) {
    jy += Math.floor(jm0 / 12);
    jm0 = ((jm0 % 12) + 12) % 12;
    return j2d(jy, jm0 + 1, 1) + jd - 1;
  }

  var lastConv = { t: NaN, r: null };
  /* Jalali parts of a native Date (local time). Returns null for invalid / out-of-range dates. */
  function toJalaliParts(date) {
    var t = native.getTime.call(date);
    if (t !== t) { return null; }
    if (t === lastConv.t) { return lastConv.r; }
    var r;
    try {
      r = d2j(g2d(native.getFullYear.call(date), native.getMonth.call(date) + 1, native.getDate.call(date)));
    } catch (e) {
      r = null;
    }
    lastConv.t = t;
    lastConv.r = r;
    return r;
  }

  function jalaliToGregorianParts(jy, jm0, jd) {
    return d2g(jalaliToJdn(jy, jm0, jd));
  }

  /* ------------------------------------------------------------------------------------------
   * 2. Labels and digits
   * ---------------------------------------------------------------------------------------- */
  var FA_MONTHS = ['\u0641\u0631\u0648\u0631\u062F\u06CC\u0646', '\u0627\u0631\u062F\u06CC\u0628\u0647\u0634\u062A', '\u062E\u0631\u062F\u0627\u062F', '\u062A\u06CC\u0631', '\u0645\u0631\u062F\u0627\u062F', '\u0634\u0647\u0631\u06CC\u0648\u0631', '\u0645\u0647\u0631', '\u0622\u0628\u0627\u0646', '\u0622\u0630\u0631', '\u062F\u06CC', '\u0628\u0647\u0645\u0646', '\u0627\u0633\u0641\u0646\u062F'];
  var EN_MONTHS = ['Farvardin', 'Ordibehesht', 'Khordad', 'Tir', 'Mordad', 'Shahrivar', 'Mehr', 'Aban', 'Azar', 'Dey', 'Bahman', 'Esfand'];
  var EN_MONTHS_ABBR = ['Far', 'Ord', 'Kho', 'Tir', 'Mor', 'Sha', 'Meh', 'Aba', 'Aza', 'Dey', 'Bah', 'Esf'];
  /* Sunday-first, as Date#getDay */
  var FA_DAYS = ['\u06CC\u06A9\u0634\u0646\u0628\u0647', '\u062F\u0648\u0634\u0646\u0628\u0647', '\u0633\u0647\u200C\u0634\u0646\u0628\u0647', '\u0686\u0647\u0627\u0631\u0634\u0646\u0628\u0647', '\u067E\u0646\u062C\u200C\u0634\u0646\u0628\u0647', '\u062C\u0645\u0639\u0647', '\u0634\u0646\u0628\u0647'];
  var FA_DAYS_MIN = ['\u06CC', '\u062F', '\u0633', '\u0686', '\u067E', '\u062C', '\u0634'];
  var EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var EN_DAYS_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var GREG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];
  var GREG_MONTHS_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* every spelling accepted when reading a Jalali month name (lower-cased, Arabic letters normalised) */
  var JALALI_MONTH_ALIASES = (function () {
    var list = [FA_MONTHS, EN_MONTHS, EN_MONTHS_ABBR,
      ['', '', '', '', '\u0627\u0645\u0631\u062F\u0627\u062F', '', '', '', '', '', '', ''],
      ['Farwardin', 'Ardibehesht', 'Khordaad', '', 'Amordad', '', '', 'Aabaan', 'Aazar', 'Dei', '', '']];
    var map = {};
    for (var l = 0; l < list.length; l++) {
      for (var m = 0; m < 12; m++) {
        if (list[l][m]) {
          map[normalizeLetters(list[l][m]).toLowerCase()] = m;
        }
      }
    }
    return map;
  })();

  var BIDI_MARKS = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;

  /* Arabic yeh/kaf -> Persian, and drop the invisible direction marks this file adds */
  function normalizeLetters(s) {
    return String(s).replace(BIDI_MARKS, '').replace(/\u064A/g, '\u06CC').replace(/\u0643/g, '\u06A9');
  }

  /* An LRM between a Persian word and the number after it keeps "<month> 15, 1405" in format order
     in left-to-right fields, while the space before the LRM keeps the gap in right-to-left pages. */
  function fixBidi(text) {
    return typeof text === 'string' ?
      text.replace(/([\u0600-\u06FF])(\s+)(?=[0-9\u06F0-\u06F9])/g, '$1$2\u200E') : text;
  }

  function toLatinDigits(s) {
    return String(s).replace(/[\u06F0-\u06F9]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0x06F0 + 48);
    }).replace(/[\u0660-\u0669]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0x0660 + 48);
    });
  }

  function toPersianDigits(s) {
    return String(s).replace(/[0-9]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 48 + 0x06F0);
    });
  }

  function jalaliMonthLabels(abbreviated) {
    if (cfg.monthNames === 'fa') {
      return FA_MONTHS.slice();
    }
    return (abbreviated ? EN_MONTHS_ABBR : EN_MONTHS).slice();
  }

  /* ------------------------------------------------------------------------------------------
   * 3. Jalali mode: Date methods speak Jalali while date-component code is running
   * ---------------------------------------------------------------------------------------- */
  var depth = 0;

  function setFromJalali(date, jy, jm0, jd) {
    var g;
    try {
      g = jalaliToGregorianParts(jy, jm0, jd);
    } catch (e) {
      return native.setFullYear.call(date, NaN);
    }
    return native.setFullYear.call(date, g.gy, g.gm - 1, g.gd);
  }

  var jalaliMethods = {
    getFullYear: function () {
      var p = toJalaliParts(this);
      return p ? p.jy : native.getFullYear.call(this);
    },
    getMonth: function () {
      var p = toJalaliParts(this);
      return p ? p.jm - 1 : native.getMonth.call(this);
    },
    getDate: function () {
      var p = toJalaliParts(this);
      return p ? p.jd : native.getDate.call(this);
    },
    setFullYear: function (y, m, d) {
      var p = toJalaliParts(this);
      if (!p) { return native.setFullYear.apply(this, arguments); }
      return setFromJalali(this, +y, arguments.length > 1 ? +m : p.jm - 1, arguments.length > 2 ? +d : p.jd);
    },
    setMonth: function (m, d) {
      var p = toJalaliParts(this);
      if (!p) { return native.setMonth.apply(this, arguments); }
      return setFromJalali(this, p.jy, +m, arguments.length > 1 ? +d : p.jd);
    },
    setDate: function (d) {
      var p = toJalaliParts(this);
      if (!p) { return native.setDate.apply(this, arguments); }
      return setFromJalali(this, p.jy, p.jm - 1, +d);
    }
  };

  /* Stand-in for the Date constructor in Jalali mode: new Date(y, m, ...) takes Jalali parts.
     Years >= 1700 are taken as Gregorian (values parsed from Gregorian text). */
  function JalaliDate(a, b, c, d, e, f, g) {
    var n = arguments.length;
    if (!(this instanceof JalaliDate)) {
      return ND();
    }
    if (n >= 2) {
      var y = +a, m = +b;
      if (y >= 1700 || y < 100 || y !== y || m !== m) {
        return new ND(a, b, n > 2 ? c : 1, n > 3 ? d : 0, n > 4 ? e : 0, n > 5 ? f : 0, n > 6 ? g : 0);
      }
      var dt = new ND(2000, 0, 1, n > 3 ? +d : 0, n > 4 ? +e : 0, n > 5 ? +f : 0, n > 6 ? +g : 0);
      setFromJalali(dt, y, m, n > 2 ? +c : 1);
      return dt;
    }
    return n === 0 ? new ND() : new ND(a);
  }
  JalaliDate.prototype = NP;
  JalaliDate.now = ND.now;
  JalaliDate.parse = ND.parse;
  JalaliDate.UTC = ND.UTC;

  function install() {
    window.Date = JalaliDate;
    NP.getFullYear = jalaliMethods.getFullYear;
    NP.getMonth = jalaliMethods.getMonth;
    NP.getDate = jalaliMethods.getDate;
    NP.setFullYear = jalaliMethods.setFullYear;
    NP.setMonth = jalaliMethods.setMonth;
    NP.setDate = jalaliMethods.setDate;
  }

  function uninstall() {
    window.Date = ND;
    NP.getFullYear = native.getFullYear;
    NP.getMonth = native.getMonth;
    NP.getDate = native.getDate;
    NP.setFullYear = native.setFullYear;
    NP.setMonth = native.setMonth;
    NP.setDate = native.setDate;
  }

  /* run fn in Jalali mode */
  function runJalali(fn, ctx, args) {
    if (depth++ === 0) { install(); }
    try {
      return fn.apply(ctx, args || []);
    } finally {
      if (--depth === 0) { uninstall(); }
    }
  }

  /* run fn in plain Gregorian, even when called from inside Jalali mode */
  function runGregorian(fn, ctx, args) {
    var saved = depth;
    if (saved) {
      depth = 0;
      uninstall();
    }
    try {
      return fn.apply(ctx, args || []);
    } finally {
      if (saved) {
        depth = saved;
        install();
      }
    }
  }

  function inJalaliMode() {
    return depth > 0;
  }

  /* ------------------------------------------------------------------------------------------
   * 4. Formatting / parsing helpers
   * ---------------------------------------------------------------------------------------- */
  var DATE_TOKEN = /yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d/;

  /* Every Jalali string this file writes is remembered (shared by the frames of one tab), so the
     outgoing guard converts exactly those values and never touches free text a user typed. */
  var produced = (function () {
    var reg = null;
    try {
      if (window.top && window.top.__sdpJalaliProduced) { reg = window.top.__sdpJalaliProduced; }
    } catch (e) { /* cross-origin top */ }
    if (!reg) {
      reg = { map: {}, list: [] };
      try { window.top.__sdpJalaliProduced = reg; } catch (e) { window.__sdpJalaliProduced = reg; }
    }
    return reg;
  })();

  function producedKey(str) {
    return toLatinDigits(normalizeLetters(str)).replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }

  function rememberProduced(str) {
    if (typeof str !== 'string' || !str) { return str; }
    var k = producedKey(str);
    if (!produced.map[k]) {
      produced.map[k] = true;
      produced.list.push(k);
      if (produced.list.length > 5000) { delete produced.map[produced.list.shift()]; }
    }
    return str;
  }

  function wasProduced(str) {
    return !!produced.map[producedKey(str)];
  }

  var knownFormats = {}; // C#-style patterns that have been written as Jalali

  function rememberFormat(fmt) {
    if (typeof fmt === 'string' && fmt.indexOf('yyyy') > -1 && !knownFormats[fmt]) {
      knownFormats[fmt] = true;
      matcherCache = {};
    }
  }

  function jalaliLabels(labels) {
    var out = {};
    var k;
    if (labels) {
      for (k in labels) {
        if (Object.prototype.hasOwnProperty.call(labels, k)) { out[k] = labels[k]; }
      }
    }
    out.months = jalaliMonthLabels(false);
    out.monthsAbbreviated = jalaliMonthLabels(true);
    if (cfg.monthNames === 'fa') {
      out.days = FA_DAYS.slice();
      out.daysAbbreviated = FA_DAYS.slice();
    }
    return out;
  }

  function looksJalali(str) {
    if (typeof str !== 'string' || !str) { return false; }
    var s = normalizeLetters(toLatinDigits(str));
    var years = s.match(/(?:^|[^0-9])([0-9]{4})(?![0-9])/g);
    var hasJ = false, hasG = false;
    if (years) {
      for (var i = 0; i < years.length; i++) {
        var y = parseInt(years[i].replace(/[^0-9]/g, ''), 10);
        if (y >= 1200 && y < 1600) { hasJ = true; }
        if (y >= 1700) { hasG = true; }
      }
    }
    if (hasG) { return false; }
    if (hasJ) { return true; }
    /* no year: only a Persian-script Jalali month name counts (Latin words such as "Today" must not) */
    var words = s.match(WORD_RE) || [];
    for (var w = 0; w < words.length; w++) {
      if (/[\u0600-\u06FF]/.test(words[w]) && JALALI_MONTH_ALIASES[words[w]] !== undefined) { return true; }
    }
    return false;
  }

  var WORD_RE = /[A-Za-z\u0600-\u06FF]+/g;

  /* "15 Azar 1405" -> "15 9 1405": Jalali month names become numbers so a MMM pattern part parses */
  function numericJalaliMonths(s) {
    return normalizeLetters(toLatinDigits(s)).replace(WORD_RE, function (w) {
      var i = JALALI_MONTH_ALIASES[w.toLowerCase()];
      return i === undefined ? w : String(i + 1);
    });
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* ------------------------------------------------------------------------------------------
   * 5. ZComponents patches
   * ---------------------------------------------------------------------------------------- */
  var zcPatched = false;
  var FAMILY = ['ZDatePicker', 'ZDateTimePicker', 'ZDateRangePicker', 'ZDateTimeRangePicker', 'ZDateSelect',
    'ZDateTimeSelect', 'ZDateInput', 'ZDateField', 'ZDateTimeField', 'dateTimePrototype'];
  /* methods that call out to listeners (SDP code): they run in Gregorian */
  var CALLOUT_METHODS = { _dispatchEvent: 1, _triggerEvent: 1, trigger: 1, triggerEvent: 1 };

  function instanceAllowsJalali(inst) {
    if (!cfg.enabled || !inst) { return false; }
    var name;
    try { name = inst.name; } catch (e) { name = ''; }
    if (name && cfg.excludeComponents.indexOf(String(name).toLowerCase()) > -1) { return false; }
    var o = inst._opts || inst._userOptions;
    return !(o && o.jalali === false);
  }

  function wrapMethod(orig, name) {
    if (orig.__sdpJalali) { return orig; }
    var wrapped;
    if (CALLOUT_METHODS[name]) {
      wrapped = function () {
        return depth ? runGregorian(orig, this, arguments) : orig.apply(this, arguments);
      };
    } else if (name === '_getI18NText') {
      wrapped = function (key) {
        var text = orig.apply(this, arguments);
        if (depth && instanceAllowsJalali(this)) {
          if (key === 'months') { return jalaliMonthLabels(false); }
          if (key === 'monthsAbbreviated') { return jalaliMonthLabels(true); }
          if (cfg.monthNames === 'fa' && key === 'days') { return FA_DAYS.slice(); }
          if (cfg.monthNames === 'fa' && key === 'daysAbbreviated') { return FA_DAYS_MIN.slice(); }
        }
        return text;
      };
    } else if (name === '_getWeekStartDay') {
      wrapped = function () {
        if (cfg.weekStartsOnSaturday && instanceAllowsJalali(this)) { return 6; }
        return orig.apply(this, arguments);
      };
    } else if (name === '_translateEToA') {
      wrapped = function () {
        var r = orig.apply(this, arguments);
        return depth && cfg.persianDigits && instanceAllowsJalali(this) ? toPersianDigits(r) : r;
      };
    } else if (name === '_translateAToE') {
      wrapped = function (c) {
        var r = orig.apply(this, arguments);
        return typeof r === 'string' && /[\u06F0-\u06F9\u0660-\u0669]/.test(r) ? toLatinDigits(r) : r;
      };
    } else {
      wrapped = function () {
        if (!instanceAllowsJalali(this)) {
          return depth ? runGregorian(orig, this, arguments) : orig.apply(this, arguments);
        }
        return depth ? orig.apply(this, arguments) : runJalali(orig, this, arguments);
      };
    }
    wrapped.__sdpJalali = true;
    wrapped.__sdpJalaliOrig = orig;
    return wrapped;
  }

  function wrapOwnMethods(proto, shadowInheritedUpTo) {
    var seen = {};
    var p = proto;
    while (p && p !== Object.prototype) {
      if (p !== proto && shadowInheritedUpTo && p === shadowInheritedUpTo) { break; }
      var names = Object.getOwnPropertyNames(p);
      for (var i = 0; i < names.length; i++) {
        var name = names[i];
        if (name === 'constructor' || seen[name]) { continue; }
        seen[name] = true;
        var desc = Object.getOwnPropertyDescriptor(p, name);
        if (!desc || typeof desc.value !== 'function' || desc.get || desc.set) { continue; }
        if (p === proto) {
          if (desc.writable || desc.configurable) {
            Object.defineProperty(proto, name, {
              value: wrapMethod(desc.value, name), writable: true, configurable: true, enumerable: desc.enumerable
            });
          }
        } else if (!Object.prototype.hasOwnProperty.call(proto, name)) {
          /* inherited from outside the date family (CoreComponent, ZInputField ...): shadow it here */
          Object.defineProperty(proto, name, {
            value: wrapMethod(desc.value, name), writable: true, configurable: true, enumerable: false
          });
        }
      }
      if (!shadowInheritedUpTo) { break; }
      p = Object.getPrototypeOf(p);
    }
  }

  function patchZComponents() {
    var ZC = window.ZComponents;
    if (zcPatched || !ZC || !ZC.Date || !ZC.ZDatePicker) { return false; }
    zcPatched = true;

    var familyProtos = [];
    FAMILY.forEach(function (n) {
      if (typeof ZC[n] === 'function' && ZC[n].prototype) { familyProtos.push(ZC[n].prototype); }
    });
    /* any other registered subclass of a family class (e.g. SDP's ZCustomMonthPicker) */
    Object.keys(ZC).forEach(function (k) {
      var C = ZC[k];
      if (/^Z[A-Z]/.test(k) && typeof C === 'function' && C.prototype && familyProtos.indexOf(C.prototype) < 0) {
        for (var i = 0; i < familyProtos.length; i++) {
          if (familyProtos[i].isPrototypeOf(C.prototype)) {
            familyProtos.push(C.prototype);
            break;
          }
        }
      }
    });
    familyProtos.forEach(function (proto) {
      var parent = Object.getPrototypeOf(proto);
      var parentInFamily = familyProtos.some(function (fp) { return fp === parent || fp.isPrototypeOf(parent); });
      if (parentInFamily) {
        wrapOwnMethods(proto, null);
      } else {
        /* family root: also shadow everything it inherits from non-date components */
        wrapOwnMethods(proto, Object.prototype);
      }
    });

    /* --- ZComponents.Date.formatDate: Jalali text in Jalali mode --- */
    var ZD = ZC.Date;
    var origFormat = ZD.formatDate;
    ZD.formatDate = function (date, format, labels) {
      if (depth && date instanceof ND && typeof format === 'string' && DATE_TOKEN.test(format)) {
        rememberFormat(format);
        var out = fixBidi(origFormat.call(this, date, format, jalaliLabels(labels)));
        return rememberProduced(cfg.persianDigits && typeof out === 'string' ? toPersianDigits(out) : out);
      }
      return origFormat.apply(this, arguments);
    };
    ZD.__sdpJalaliOrigFormat = origFormat;

    /* --- parseDate / _parseDateValue: choose the calendar from the text itself --- */
    var origParse = ZD.parseDate;
    ZD.parseDate = function (date, pattern) {
      if (typeof date === 'string' && date) {
        if (looksJalali(date)) {
          return runJalali(origParse, this, [numericJalaliMonths(date), pattern]);
        }
        if (depth) {
          return runGregorian(origParse, this, arguments);
        }
      }
      return origParse.apply(this, arguments);
    };
    if (typeof ZD._parseDateValue === 'function') {
      var origParseValue = ZD._parseDateValue;
      ZD._parseDateValue = function (date) {
        if (typeof date === 'string' && date) {
          if (looksJalali(date)) {
            var args = Array.prototype.slice.call(arguments);
            args[0] = numericJalaliMonths(date);
            return runJalali(origParseValue, this, args);
          }
          if (depth) {
            return runGregorian(origParseValue, this, arguments);
          }
        }
        return origParseValue.apply(this, arguments);
      };
    }
    return true;
  }

  /* ------------------------------------------------------------------------------------------
   * 6. SDP helper patches (sdp_components.js globals)
   * ---------------------------------------------------------------------------------------- */
  var sdpPatched = {};

  function sdpUser() {
    try {
      return window.sdp_user || (window.parent && window.parent.sdp_user) || null;
    } catch (e) {
      return window.sdp_user || null;
    }
  }

  function toZcFormat(javaFormat) {
    if (!javaFormat) { return ''; }
    if (typeof window.getFormattedDateAndTimeFormat === 'function') {
      try { return window.getFormattedDateAndTimeFormat(javaFormat); } catch (e) { /* fall through */ }
    }
    return String(javaFormat).replace('a', 'tt').replace('EEE', 'ddd').replace('MMMMM', 'MMMM')
      .replace('z', '').replace('Z', '').replace('yyyyy', 'yyyy');
  }

  /* Format a native Date as Jalali text with a ZComponents (C#-style) pattern */
  function formatJalali(date, pattern) {
    var ZC = window.ZComponents;
    if (!(date instanceof ND) || isNaN(native.getTime.call(date))) { return ''; }
    if (ZC && ZC.Date && zcPatched) {
      return runJalali(function () { return ZC.Date.formatDate(date, pattern); });
    }
    return simpleFormatJalali(date, pattern);
  }

  /* fallback formatter used when ZComponents is not on the page */
  function simpleFormatJalali(date, pattern) {
    var p = toJalaliParts(date);
    if (!p) { return ''; }
    var L = jalaliLabels(null);
    var out = pattern.replace(/dddd|ddd|dd|d|MMMM|MMM|MM|M|yyyy|yy|HH|H|hh|h|mm|m|ss|s|tt|"[^"]*"|'[^']*'/g, function (t) {
      var h = date.getHours();
      switch (t) {
        case 'd': return String(p.jd);
        case 'dd': return pad(p.jd);
        case 'ddd': return (L.daysAbbreviated || EN_DAYS_ABBR)[date.getDay()];
        case 'dddd': return (L.days || EN_DAYS)[date.getDay()];
        case 'M': return String(p.jm);
        case 'MM': return pad(p.jm);
        case 'MMM': return L.monthsAbbreviated[p.jm - 1];
        case 'MMMM': return L.months[p.jm - 1];
        case 'yyyy': return String(p.jy);
        case 'yy': return pad(p.jy % 100);
        case 'H': return String(h);
        case 'HH': return pad(h);
        case 'h': return String(h % 12 || 12);
        case 'hh': return pad(h % 12 || 12);
        case 'm': return String(date.getMinutes());
        case 'mm': return pad(date.getMinutes());
        case 's': return String(date.getSeconds());
        case 'ss': return pad(date.getSeconds());
        case 'tt': return h < 12 ? 'AM' : 'PM';
        default: return t.slice(1, t.length - 1);
      }
    });
    out = fixBidi(out);
    return rememberProduced(cfg.persianDigits ? toPersianDigits(out) : out);
  }

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function patchSdpHelpers() {
    if (!cfg.enabled) { return; }
    var w = window;

    /* jQuery handlers fired synchronously from inside a date component (focusin/focusout ...) are
       SDP code: run them in plain Gregorian */
    var jq = w.jQuery;
    if (!sdpPatched.jqDispatch && jq && jq.event && typeof jq.event.dispatch === 'function') {
      sdpPatched.jqDispatch = true;
      var origDispatch = jq.event.dispatch;
      jq.event.dispatch = function () {
        return depth ? runGregorian(origDispatch, this, arguments) : origDispatch.apply(this, arguments);
      };
    }

    if (!sdpPatched.getFormattedDateTime && typeof w.getFormattedDateTime === 'function') {
      sdpPatched.getFormattedDateTime = true;
      var origGFDT = w.getFormattedDateTime;
      w.getFormattedDateTime = function () {
        return runJalali(origGFDT, this, arguments);
      };
    }

    if (!sdpPatched.getDateFromString && typeof w.getDateFromString === 'function') {
      sdpPatched.getDateFromString = true;
      var origGDFS = w.getDateFromString;
      w.getDateFromString = function (str, fmt) {
        if (typeof str === 'string' && looksJalali(str)) {
          var d = parseJalaliText(str, fmt);
          if (d) { return d; }
        }
        return origGDFS.apply(this, arguments);
      };
    }

    var $ = w.jQuery;
    if (!sdpPatched.ZSDPCalendar && $ && $.fn && typeof $.fn.ZSDPCalendar === 'function') {
      sdpPatched.ZSDPCalendar = true;
      var origCal = $.fn.ZSDPCalendar;
      $.fn.ZSDPCalendar = function (opts) {
        if (opts && typeof opts === 'object' && opts.data && opts.data.length) {
          for (var i = 0; i < opts.data.length; i++) {
            var item = opts.data[i];
            if (item && typeof item.display_value === 'string' && looksJalali(item.display_value)) {
              var d = parseJalaliText(item.display_value);
              if (d) { item.display_value = d; }
            }
          }
        }
        return origCal.apply(this, arguments);
      };
    }
  }

  /* Jalali text -> native Date. Uses the given Java/ZC pattern, the user's formats, then a loose read. */
  function parseJalaliText(str, fmt) {
    var ZC = window.ZComponents;
    var patterns = [];
    var u = sdpUser();
    if (fmt) { patterns.push(fmt.indexOf('tt') > -1 || fmt.indexOf('ddd') > -1 ? fmt : toZcFormat(fmt)); }
    if (u) {
      patterns.push(toZcFormat(u.time_format), toZcFormat(u.date_format));
    }
    Object.keys(knownFormats).forEach(function (k) { patterns.push(k); });
    var text = numericJalaliMonths(str);
    if (ZC && ZC.Date && ZC.Date.__sdpJalaliOrigFormat) {
      for (var i = 0; i < patterns.length; i++) {
        if (!patterns[i]) { continue; }
        var r = runJalali(ZC.Date.parseDate, ZC.Date, [text, patterns[i]]);
        if (r && r.isValid && r.date && !isNaN(native.getTime.call(r.date))) {
          if (!/[Hh]/.test(patterns[i])) { r.date.setHours(0, 0, 0, 0); }
          return r.date;
        }
      }
    }
    return looseParseJalali(text);
  }

  /* y/m/d or d/m/y with any separators, optional h:mm[:ss] [AM|PM] */
  function looseParseJalali(text) {
    var s = toLatinDigits(text);
    var m = s.match(/([0-9]{1,4})[^0-9]+([0-9]{1,2})[^0-9]+([0-9]{1,4})(?:[^0-9]+([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?\s*(AM|PM|am|pm)?)?/);
    if (!m) { return null; }
    var a = +m[1], b = +m[2], c = +m[3], jy, jm, jd;
    if (a >= 1200) { jy = a; jm = b; jd = c; } else if (c >= 1200) { jy = c; jm = b; jd = a; } else { return null; }
    if (jm < 1 || jm > 12 || jd < 1 || jd > 31) { return null; }
    var h = m[4] ? +m[4] : 0;
    if (m[7]) { h = (h % 12) + (/pm/i.test(m[7]) ? 12 : 0); }
    var g = jalaliToGregorianParts(jy, jm - 1, jd);
    return new ND(g.gy, g.gm - 1, g.gd, h, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0);
  }

  /* ------------------------------------------------------------------------------------------
   * 7. Text matchers built from the user's date formats (used by the page converter and the guard)
   * ---------------------------------------------------------------------------------------- */
  var matcherCache = {};

  function candidateFormats() {
    var list = [];
    var u = sdpUser();
    if (u) {
      list.push(toZcFormat(u.time_format), toZcFormat(u.date_format));
    }
    list.push('dd MMM yyyy, HH:mm:ss');
    Object.keys(knownFormats).forEach(function (k) { list.push(k); });
    var uniq = [];
    list.forEach(function (f) {
      if (f && f.indexOf('yyyy') > -1 && uniq.indexOf(f) < 0) { uniq.push(f); }
    });
    /* longest first: a date-time pattern must win over its date-only prefix */
    return uniq.sort(function (a, b) { return b.length - a.length; });
  }

  function gregorianLabelLists() {
    var ZD = window.ZComponents && window.ZComponents.Date;
    var months = GREG_MONTHS.slice(), abbr = GREG_MONTHS_ABBR.slice(), days = EN_DAYS.concat(EN_DAYS_ABBR);
    if (ZD) {
      if (ZD.months && ZD.months.length === 12) { months = ZD.months.concat(months); }
      if (ZD.monthsAbbreviated && ZD.monthsAbbreviated.length === 12) { abbr = ZD.monthsAbbreviated.concat(abbr); }
      if (ZD.days) { days = ZD.days.concat(days); }
      if (ZD.daysAbbreviated) { days = ZD.daysAbbreviated.concat(days); }
    }
    return { months: months.concat(abbr), days: days };
  }

  function alt(list) {
    var u = [];
    list.forEach(function (x) { if (x && u.indexOf(x) < 0) { u.push(x); } });
    return '(' + u.sort(function (a, b) { return b.length - a.length; }).map(escapeRe).join('|') + ')';
  }

  /* kind: 'g' (Gregorian text from the server) or 'j' (Jalali text written by us) */
  function buildMatcher(pattern, kind) {
    var key = kind + '|' + pattern;
    if (matcherCache[key]) { return matcherCache[key]; }
    var D = kind === 'j' ? '[0-9\\u06F0-\\u06F9]' : '[0-9]';
    var gl = gregorianLabelLists();
    var monthAlt = kind === 'j' ? alt(Object.keys(JALALI_MONTH_ALIASES).map(function (k) {
      return k;
    }).concat(FA_MONTHS, EN_MONTHS, EN_MONTHS_ABBR)) : alt(gl.months);
    var dayAlt = alt(gl.days.concat(FA_DAYS, FA_DAYS_MIN));
    var yearRe = kind === 'j' ? '(1[2-5]' + D + '{2}|[\\u06F1][\\u06F2-\\u06F5]' + D + '{2})' : '((?:19|20|21)[0-9]{2})';
    var parts = [];
    var re = '';
    var tokenRe = /dddd|ddd|dd|d|MMMM|MMM|MM|M|yyyy|yy|HH|H|hh|h|mm|m|ss|s|tt|fff|ff|f|"[^"]*"|'[^']*'|\s+|[^dMyHhmstf"'\s]+|./g;
    var t;
    while ((t = tokenRe.exec(pattern))) {
      var tok = t[0];
      switch (tok) {
        case 'yyyy': re += yearRe; parts.push('y'); break;
        case 'yy': return (matcherCache[key] = null);
        case 'MMMM': case 'MMM': re += monthAlt; parts.push('Mn'); break;
        case 'MM': case 'M': re += '(' + D + '{1,2})'; parts.push('M'); break;
        case 'dddd': case 'ddd': re += dayAlt; parts.push('wd'); break;
        case 'dd': case 'd': re += '(' + D + '{1,2})'; parts.push('d'); break;
        case 'HH': case 'H': case 'hh': case 'h': re += '(' + D + '{1,2})'; parts.push('h'); break;
        case 'mm': case 'm': re += '(' + D + '{1,2})'; parts.push('mi'); break;
        case 'ss': case 's': re += '(' + D + '{1,2})'; parts.push('s'); break;
        case 'fff': case 'ff': case 'f': re += '(' + D + '{1,3})'; parts.push('f'); break;
        case 'tt': re += '(AM|PM|am|pm|\u0642\\.\u0638|\u0628\\.\u0638)'; parts.push('tt'); break;
        default:
          if (/^\s+$/.test(tok)) {
            re += '\\s+';
          } else if (tok[0] === '"' || tok[0] === "'") {
            re += escapeRe(tok.slice(1, tok.length - 1));
          } else {
            re += escapeRe(tok);
          }
      }
    }
    if (parts.indexOf('y') < 0 || (parts.indexOf('M') < 0 && parts.indexOf('Mn') < 0) || parts.indexOf('d') < 0) {
      return (matcherCache[key] = null);
    }
    var m = {
      pattern: pattern,
      parts: parts,
      re: new RegExp('(^|[^0-9A-Za-z\\u06F0-\\u06F9])' + re + '(?![0-9\\u06F0-\\u06F9])', 'g'),
      full: new RegExp('^\\s*' + re + '\\s*$')
    };
    matcherCache[key] = m;
    return m;
  }

  /* values captured by a matcher -> native Date */
  function dateFromMatch(m, groups, kind) {
    var v = { y: NaN, M: NaN, d: NaN, h: 0, mi: 0, s: 0, tt: null };
    for (var i = 0; i < m.parts.length; i++) {
      var p = m.parts[i], g = groups[i];
      if (g === undefined) { continue; }
      if (p === 'Mn') {
        v.M = kind === 'j' ? JALALI_MONTH_ALIASES[normalizeLetters(g).toLowerCase()] : gregMonthIndex(g);
      } else if (p === 'tt') {
        v.tt = g;
      } else if (p !== 'wd' && p !== 'f') {
        v[p] = parseInt(toLatinDigits(g), 10) - (p === 'M' ? 1 : 0);
      }
    }
    if (v.tt) {
      v.h = (v.h % 12) + (/PM|pm|\u0628/.test(v.tt) ? 12 : 0);
    }
    if (!(v.M >= 0 && v.M < 12) || !(v.d >= 1 && v.d <= 31) || v.y !== v.y) { return null; }
    if (kind === 'j') {
      if (v.d > jalaliMonthLength(v.y, v.M + 1)) { return null; }
      var gp = jalaliToGregorianParts(v.y, v.M, v.d);
      return new ND(gp.gy, gp.gm - 1, gp.gd, v.h, v.mi, v.s);
    }
    var dt = new ND(v.y, v.M, v.d, v.h, v.mi, v.s);
    return native.getDate.call(dt) === v.d ? dt : null;
  }

  function gregMonthIndex(name) {
    var lists = gregorianLabelLists().months;
    var lower = name.toLowerCase();
    for (var i = 0; i < lists.length; i++) {
      if (lists[i] && lists[i].toLowerCase() === lower) { return i % 12; }
    }
    return -1;
  }

  /* Gregorian server text -> Jalali text (same pattern) */
  function convertGregorianText(str) {
    if (!str || str.length < 6 || !/(?:19|20|21)[0-9]{2}/.test(str)) { return str; }
    var formats = candidateFormats();
    for (var i = 0; i < formats.length; i++) {
      var m = buildMatcher(formats[i], 'g');
      if (!m) { continue; }
      m.re.lastIndex = 0;
      str = str.replace(m.re, function () {
        var a = arguments;
        var lead = a[1];
        var groups = Array.prototype.slice.call(a, 2, 2 + m.parts.length);
        var d = dateFromMatch(m, groups, 'g');
        return d ? lead + formatJalali(d, m.pattern) : a[0];
      });
    }
    return str;
  }

  /* whole value is a Jalali date written by this file -> the Gregorian text the server expects */
  function jalaliValueToGregorian(str) {
    if (typeof str !== 'string' || str.length < 6 || str.length > 64 || !wasProduced(str)) { return null; }
    var s = normalizeLetters(str);
    if (!/(1[2-5][0-9]{2}|[\u06F1][\u06F2-\u06F5][\u06F0-\u06F9]{2})/.test(s)) { return null; }
    var formats = candidateFormats();
    var ZD = window.ZComponents && window.ZComponents.Date;
    for (var i = 0; i < formats.length; i++) {
      var m = buildMatcher(formats[i], 'j');
      if (!m) { continue; }
      var r = s.match(m.full);
      if (r) {
        var d = dateFromMatch(m, r.slice(1), 'j');
        if (d) {
          var out = ZD && ZD.__sdpJalaliOrigFormat ?
            runGregorian(ZD.__sdpJalaliOrigFormat, ZD, [d, m.pattern]) : null;
          return out || null;
        }
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------------------------------
   * 8. Page converter (server-rendered Gregorian dates -> Jalali)
   * ---------------------------------------------------------------------------------------- */
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, TEMPLATE: 1, IFRAME: 1 };
  var BASE_SKIP = '[contenteditable=""],[contenteditable="true"],.CodeMirror,.zdatetimepicker,[data-jalali-skip],' +
    '.ze_area,.ze_ifr,.cke_editable';
  var pending = [];
  var flushTimer = null;
  var observer = null;

  function skipSelector() {
    return cfg.pageSkipSelector ? BASE_SKIP + ',' + cfg.pageSkipSelector : BASE_SKIP;
  }

  function isSkipped(el) {
    while (el && el.nodeType === 1) {
      if (SKIP_TAGS[el.tagName]) { return true; }
      el = el.parentElement;
    }
    return false;
  }

  function closestSkip(el) {
    try {
      return el.closest ? el.closest(skipSelector()) : null;
    } catch (e) {
      return null;
    }
  }

  function convertTextNode(node) {
    var v = node.nodeValue;
    if (!v || v.length < 6 || !/(?:19|20|21)[0-9]{2}/.test(v)) { return; }
    var parent = node.parentElement;
    if (!parent || isSkipped(parent) || closestSkip(parent)) { return; }
    var nv = convertGregorianText(v);
    if (nv !== v) { node.nodeValue = nv; }
  }

  function convertElementAttrs(el) {
    if (!el.getAttribute || closestSkip(el)) { return; }
    var t = el.getAttribute('title');
    if (t && /(?:19|20|21)[0-9]{2}/.test(t)) {
      var nt = convertGregorianText(t);
      if (nt !== t) { el.setAttribute('title', nt); }
    }
    if (el.tagName === 'INPUT') { convertDisplayInput(el); }
  }

  /* readonly display inputs that sit next to a hidden millisecond field: X_Display / X_display + #X */
  function convertDisplayInput(el) {
    if (el.type === 'hidden' || !el.id || !/_[Dd]isplay$/.test(el.id)) { return; }
    if (!(el.readOnly || el.disabled)) { return; }
    var base = document.getElementById(el.id.replace(/_[Dd]isplay$/, ''));
    if (!base || !/^-?[0-9]*$/.test(String(base.value || ''))) { return; }
    var v = el.value;
    if (v && /(?:19|20|21)[0-9]{2}/.test(v)) {
      var nv = convertGregorianText(v);
      if (nv !== v) { el.value = nv; }
    }
  }

  function scan(root) {
    if (!root) { return; }
    if (root.nodeType === 3) {
      convertTextNode(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) { return; }
    if (root.nodeType === 1) {
      if (isSkipped(root) && root.tagName !== 'INPUT') { return; }
      convertElementAttrs(root);
    }
    var walker = document.createTreeWalker(root, 1 | 4, null, false);
    var n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) {
        convertTextNode(n);
      } else if (n.hasAttribute && (n.hasAttribute('title') || n.tagName === 'INPUT')) {
        convertElementAttrs(n);
      }
    }
  }

  function queue(node) {
    pending.push(node);
    if (!flushTimer) {
      flushTimer = window.setTimeout(flush, 25);
    }
  }

  function flush() {
    flushTimer = null;
    var list = pending;
    pending = [];
    for (var i = 0; i < list.length; i++) {
      try { scan(list[i]); } catch (e) { /* never break the page */ }
    }
  }

  function startPageConverter() {
    if (!cfg.enabled || !cfg.convertPageDates || observer || !window.MutationObserver || !document.body) { return; }
    if (!candidateFormats().length) { return; }
    scan(document.body);
    observer = new window.MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'childList') {
          for (var j = 0; j < r.addedNodes.length; j++) { queue(r.addedNodes[j]); }
        } else if (r.type === 'characterData') {
          queue(r.target);
        } else if (r.type === 'attributes') {
          queue(r.target);
        }
      }
    });
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['title', 'value']
    });
  }

  /* ------------------------------------------------------------------------------------------
   * 9. Outgoing guard (Jalali text never reaches the server)
   * ---------------------------------------------------------------------------------------- */
  var guardInstalled = false;
  var MAYBE_JALALI = /(1[2-5][0-9]{2}|%DB%B1|[\u06F1]|%D9|%DA|%DB|%D8)/;

  function convertValue(v) {
    if (typeof v !== 'string' || !v) { return v; }
    var direct = jalaliValueToGregorian(v);
    if (direct !== null) { return direct; }
    var t = v.replace(/^\s+/, '');
    if ((t[0] === '{' || t[0] === '[') && v.length < 2000000) {
      var obj;
      try { obj = JSON.parse(v); } catch (e) { return v; }
      var changed = { v: false };
      obj = walkJson(obj, changed);
      return changed.v ? JSON.stringify(obj) : v;
    }
    return v;
  }

  function walkJson(o, changed) {
    if (typeof o === 'string') {
      var c = jalaliValueToGregorian(o);
      if (c !== null) { changed.v = true; return c; }
      return o;
    }
    if (o && typeof o === 'object') {
      for (var k in o) {
        if (Object.prototype.hasOwnProperty.call(o, k)) { o[k] = walkJson(o[k], changed); }
      }
    }
    return o;
  }

  function decodeComponent(s) {
    try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return null; }
  }

  function convertUrlEncoded(body) {
    if (!MAYBE_JALALI.test(body)) { return body; }
    return body.split('&').map(function (pair) {
      var i = pair.indexOf('=');
      if (i < 0) { return pair; }
      var raw = pair.slice(i + 1);
      var val = decodeComponent(raw);
      if (val === null) { return pair; }
      var nv = convertValue(val);
      return nv === val ? pair : pair.slice(0, i + 1) + encodeURIComponent(nv);
    }).join('&');
  }

  function convertBody(body) {
    if (typeof body === 'string') {
      var t = body.replace(/^\s+/, '');
      if (t[0] === '{' || t[0] === '[') { return convertValue(body); }
      if (/^[^=&\s]+=/.test(t)) { return convertUrlEncoded(body); }
      return body;
    }
    if (window.FormData && body instanceof window.FormData && body.forEach) {
      var updates = [];
      body.forEach(function (val, key) {
        if (typeof val === 'string') {
          var nv = convertValue(val);
          if (nv !== val) { updates.push(key); }
        }
      });
      updates.forEach(function (key) {
        var vals = body.getAll(key);
        body.delete(key);
        vals.forEach(function (val) { body.append(key, typeof val === 'string' ? convertValue(val) : val); });
      });
    } else if (window.URLSearchParams && body instanceof window.URLSearchParams) {
      var keys = [];
      body.forEach(function (val, key) { if (keys.indexOf(key) < 0) { keys.push(key); } });
      keys.forEach(function (key) {
        var vals = body.getAll(key);
        var conv = vals.map(convertValue);
        if (conv.join('\u0000') !== vals.join('\u0000')) {
          body.delete(key);
          conv.forEach(function (v) { body.append(key, v); });
        }
      });
    }
    return body;
  }

  function convertUrl(url) {
    if (typeof url !== 'string') { return url; }
    var q = url.indexOf('?');
    if (q < 0) { return url; }
    var hash = url.indexOf('#', q);
    var query = hash < 0 ? url.slice(q + 1) : url.slice(q + 1, hash);
    var nq = convertUrlEncoded(query);
    return nq === query ? url : url.slice(0, q + 1) + nq + (hash < 0 ? '' : url.slice(hash));
  }

  /* converts the form's Jalali values in place; returns a function that puts them back */
  function guardForm(form) {
    var changed = [];
    if (form && form.elements) {
      for (var i = 0; i < form.elements.length; i++) {
        var el = form.elements[i];
        if (!el.name || el.type === 'file' || el.type === 'password' || typeof el.value !== 'string') { continue; }
        var old = el.value;
        var nv = convertValue(old);
        if (nv !== old) {
          el.value = nv;
          changed.push([el, old]);
        }
      }
    }
    return function restore() {
      for (var j = 0; j < changed.length; j++) { changed[j][0].value = changed[j][1]; }
    };
  }

  function safe(fn, fallback) {
    return function (x) {
      try { return fn(x); } catch (e) { return fallback === undefined ? x : fallback; }
    };
  }

  function installGuard() {
    if (guardInstalled || !cfg.enabled || !cfg.guardOutgoing) { return; }
    guardInstalled = true;
    var safeUrl = safe(convertUrl), safeBody = safe(convertBody);

    var XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (XHR) {
      var origOpen = XHR.open, origSend = XHR.send;
      XHR.open = function (method, url) {
        var args = Array.prototype.slice.call(arguments);
        args[1] = safeUrl(url);
        return origOpen.apply(this, args);
      };
      XHR.send = function (body) {
        return origSend.call(this, body === undefined || body === null ? body : safeBody(body));
      };
    }

    if (typeof window.fetch === 'function') {
      var origFetch = window.fetch;
      window.fetch = function (input, init) {
        if (typeof input === 'string') { input = safeUrl(input); }
        if (init && init.body !== undefined && init.body !== null) {
          init = Object.assign({}, init, { body: safeBody(init.body) });
        }
        return origFetch.call(this, input, init);
      };
    }

    /* The browser builds the form data synchronously at submit time, so the visible fields can show
       Jalali again right after (this also covers submits cancelled by validation). */
    document.addEventListener('submit', function (ev) {
      var restore = null;
      try { restore = guardForm(ev.target); } catch (e) { /* ignore */ }
      if (restore) { window.setTimeout(restore, 0); }
    }, true);
    var FP = window.HTMLFormElement && window.HTMLFormElement.prototype;
    if (FP && FP.submit) {
      var origSubmit = FP.submit;
      FP.submit = function () {
        var restore = null;
        try { restore = guardForm(this); } catch (e) { /* ignore */ }
        try {
          return origSubmit.apply(this, arguments);
        } finally {
          if (restore) { restore(); }
        }
      };
    }
  }

  /* ------------------------------------------------------------------------------------------
   * 10. Boot
   * ---------------------------------------------------------------------------------------- */
  function boot() {
    if (!cfg.enabled) { return; }
    try { patchZComponents(); } catch (e) { logError(e); }
    try { patchSdpHelpers(); } catch (e) { logError(e); }
  }

  function logError(e) {
    if (window.console && window.console.error) { window.console.error('[sdp-jalali]', e); }
  }

  boot();
  if (cfg.enabled) {
    installGuard();
    var onReady = function () {
      boot();
      try { startPageConverter(); } catch (e) { logError(e); }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onReady);
    } else {
      window.setTimeout(onReady, 0);
    }
    window.addEventListener('load', onReady);
  }

  /* ------------------------------------------------------------------------------------------
   * Public API
   * ---------------------------------------------------------------------------------------- */
  window.SDPJalali = {
    __loaded: true,
    version: '1.0.0',
    config: cfg,
    /* native Date -> {jy, jm (1-12), jd} */
    toJalali: function (date) {
      var p = toJalaliParts(date instanceof ND ? date : new ND(date));
      return p ? { jy: p.jy, jm: p.jm, jd: p.jd } : null;
    },
    /* Jalali (jm 1-12) -> native Date at local midnight */
    toGregorian: function (jy, jm, jd) {
      var g = jalaliToGregorianParts(jy, jm - 1, jd);
      return new ND(g.gy, g.gm - 1, g.gd);
    },
    isLeapYear: isLeapJalaliYear,
    monthLength: jalaliMonthLength,
    format: formatJalali,
    parse: parseJalaliText,
    convertText: convertGregorianText,
    toServerText: jalaliValueToGregorian,
    runJalali: function (fn, ctx, args) { return runJalali(fn, ctx, args); },
    runGregorian: function (fn, ctx, args) { return runGregorian(fn, ctx, args); },
    inJalaliMode: inJalaliMode,
    refresh: function () {
      boot();
      if (document.body) { scan(document.body); }
    },
    disableForThisBrowser: function () {
      try { window.localStorage.setItem('sdp_jalali', 'off'); } catch (e) { /* ignore */ }
    },
    enableForThisBrowser: function () {
      try { window.localStorage.removeItem('sdp_jalali'); } catch (e) { /* ignore */ }
    }
  };
})(window, document);
