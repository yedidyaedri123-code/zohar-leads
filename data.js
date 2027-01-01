/**
 * ZoharData — Supabase only. Leads, home-class closings, events,
 * rabbaniyot and users. No local CRM cache except the auth session
 * supabase-js keeps itself, plus the theme preference in the page.
 */
(function (global) {
  'use strict';

  var URL = 'https://ofxlvnjflcuyqvnlxted.supabase.co';
  var KEY = 'sb_publishable_86lf34rTzykeHtfd-LQCQw_HnlyTwoq';
  var ADMIN_USERS = URL + '/functions/v1/admin-users';
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ASCII_USERNAME = /^[a-z0-9._-]{3,32}$/;
  var USERNAME = /^[\p{L}\p{N}._-](?:[\p{L}\p{N}._ -]{0,30}[\p{L}\p{N}._-])?$/u;
  var USERNAME_HINT = 'שם המשתמש יכול להיות בעברית או באנגלית, כולל רווח. באנגלית בלי רווח: 3–32 תווים (אותיות, מספרים, נקודה, מקף או קו תחתון).';
  var PHONE_HINT = 'מספר הטלפון אינו תקין. יש להזין מספר ישראלי, למשל 052-1234567';
  var SCHEMA_HINT = 'חסר עדכון במסד הנתונים. יש להחיל את המיגרציה.';

  var LEAD_SYNC = 'id,name,city,phone,rabbanit_ref,closer_id,status,notes,created_at,treatment_status,reminder_at,agent_id,source,cost,arrived_at,ad_name,campaign_name,rabbaniyot(name)';
  var LEAD_EXTENDED = 'id,name,city,phone,rabbanit_ref,closer_id,status,notes,created_at,treatment_status,reminder_at,agent_id,source,cost,arrived_at,rabbaniyot(name)';
  var LEAD_BASE = 'id,name,city,phone,rabbanit_ref,closer_id,status,notes,created_at,rabbaniyot(name)';
  // Public VAPID key for Web Push. The matching private key lives only in
  // Supabase Edge Function secrets (VAPID_PRIVATE_KEY).
  var VAPID_PUBLIC_KEY = 'BCr3byu88RNjtUYZ29GE7IzUKb14vci4c-evhTw9hvTPiFL6qAUviZlXPpYZtbm8F6ooyDj7oS8XrD5zWBkrttw';
  var CLASS_EXTENDED = 'id,lead_id,city,street,house_number,phone,rabbanit_ref,closer_id,closed_on,event_at,cancelled_at,cancel_reason,schedule_history,rabbaniyot(name)';
  var CLASS_BASE = 'id,lead_id,city,street,house_number,phone,rabbanit_ref,closer_id,closed_on,event_at,rabbaniyot(name)';
  // events.rabbanit_ref and events.fundraiser_rabbanit_ref both reference rabbaniyot.
  // The alias keeps the host embed on row.rabbaniyot for joinedName().
  var EVENT_HOST = 'rabbaniyot:rabbaniyot!rabbanit_ref(name)';

  var client = null;
  var profile = null;
  var ready = null;
  var chain = Promise.resolve();
  var listeners = [];
  var refreshTimer = null;
  var schemaReady = true;
  var fundraiserCols = { events: true, rabbaniyot: true };
  var customOrdersReady = true;

  function enqueue(task) {
    var run = chain.then(function () { return task(); });
    chain = run.then(function () {}, function () {});
    return run;
  }

  function notify() {
    listeners.forEach(function (fn) { try { fn(); } catch (err) {} });
  }

  function scheduleNotify() {
    if (!profile) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(notify, 400);
  }

  function missingColumn(error) {
    var message = String(error && (error.message || error.details || '') || '');
    return /does not exist|schema cache|could not find the/i.test(message);
  }

  function translate(error) {
    var message = String(error && (error.message || error.details || '') || '');
    var status = error && (error.status || error.code);
    if (missingColumn(error)) return new Error(SCHEMA_HINT);
    if (/events_custom_standing_orders/i.test(message)) return new Error('הוראת הקבע בסכום חופשי אינה תקינה');
    if (status === 401 || status === 403 || status === '42501' || /row-level security|permission denied/i.test(message)) {
      return new Error('אין הרשאה לבצע את הפעולה');
    }
    if (/jwt expired|invalid jwt/i.test(message)) return new Error('פג תוקף ההתחברות. היכנסו שוב.');
    if (/failed to fetch|network|offline/i.test(message)) return new Error('אין חיבור לשרת');
    if (message) return new Error(message);
    return new Error('הפעולה נכשלה');
  }

  function requireUser() {
    if (!profile) throw new Error('אין הרשאה לבצע את הפעולה');
  }

  async function requireAdmin() {
    var session = await refreshIdentity();
    if (!session || !session.access_token) throw new Error('פג תוקף ההתחברות. היכנסו שוב.');
    if (profile && profile.role && profile.role !== 'admin') throw new Error('אין הרשאה לבצע את הפעולה');
  }

  function normalizeUsername(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // Same rule as supabase/functions/admin-users/index.ts.
  // An existing ASCII username stays "<name>@zohar.local".
  // Spaces or any non-ASCII name become "u" + lowercase hex of the UTF-8 bytes,
  // because those characters are not a valid email local-part.
  function emailLocal(username) {
    if (ASCII_USERNAME.test(username)) return username;
    if (!USERNAME.test(username)) return '';
    var bytes = new TextEncoder().encode(username);
    if (bytes.length > 31) return '';
    var hex = '';
    for (var i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return 'u' + hex;
  }

  function usernameError(value) {
    var name = normalizeUsername(value);
    if (!name) return 'הזינו שם משתמש';
    if (emailLocal(name)) return '';
    if (USERNAME.test(name) && new TextEncoder().encode(name).length > 31) return 'שם המשתמש ארוך מדי';
    return USERNAME_HINT;
  }

  function loginEmail(value) {
    var local = emailLocal(normalizeUsername(value));
    return local ? local + '@zohar.local' : '';
  }

  function digitsPhone(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.indexOf('972') === 0) digits = '0' + digits.slice(3);
    return digits;
  }

  function validIsraeliPhone(value) {
    var digits = digitsPhone(value);
    if (/^05\d{8}$/.test(digits)) return true;
    if (/^07\d{8}$/.test(digits)) return true;
    if (/^0[23489]\d{7}$/.test(digits)) return true;
    return false;
  }

  function phoneError(value, required) {
    var text = String(value || '').trim();
    if (!text) return required ? PHONE_HINT : '';
    return validIsraeliPhone(text) ? '' : PHONE_HINT;
  }

  function whatsappUrl(value) {
    if (!validIsraeliPhone(value)) return '';
    var digits = digitsPhone(value).replace(/^0/, '');
    return 'https://wa.me/972' + digits;
  }

  function jerusalemParts(value) {
    var date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return null;
    var fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    });
    var map = {};
    fmt.formatToParts(date).forEach(function (part) {
      if (part.type !== 'literal') map[part.type] = part.value;
    });
    var days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    var hour = map.hour === '24' ? '00' : map.hour;
    return {
      weekday: days[map.weekday],
      year: map.year,
      month: map.month,
      day: map.day,
      hour: hour,
      minute: map.minute,
      key: map.year + '-' + map.month + '-' + map.day,
      time: hour + ':' + map.minute
    };
  }

  function prevKey(key) {
    var parts = key.split('-').map(Number);
    var d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]) - 86400000);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  }

  function formatArrival(value, now) {
    var parts = jerusalemParts(value);
    if (!parts) return '';
    var today = jerusalemParts(now || new Date());
    if (!today) return parts.day + '.' + parts.month + '.' + parts.year + ' ' + parts.time;
    if (parts.key === today.key) return 'היום ' + parts.time;
    if (parts.key === prevKey(today.key)) return 'אתמול ' + parts.time;
    return parts.day + '.' + parts.month + '.' + parts.year + ' ' + parts.time;
  }

  function timeToMinutes(value) {
    var match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function slotOutside(rows, iso) {
    var parts = jerusalemParts(iso);
    if (!parts) return false;
    var minutes = Number(parts.hour) * 60 + Number(parts.minute);
    var list = rows || [];
    if (!list.length) return minutes < 9 * 60 || minutes >= 22 * 60;
    var row = null;
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].weekday) === parts.weekday) row = list[i];
    }
    if (!row || row.enabled === false) return true;
    var start = timeToMinutes(row.start || row.start_time);
    var end = timeToMinutes(row.end || row.end_time);
    if (start == null || end == null) return false;
    return minutes < start || minutes >= end;
  }

  function validPassword(value) {
    var text = String(value || '');
    return text.length >= 8 && text.length <= 72;
  }

  function num(value, fallback) {
    if (value === undefined || value === null || value === '') {
      var n = Number(fallback);
      return Number.isFinite(n) ? n : 0;
    }
    var parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function parseCustomOrders(value) {
    var list = value;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch (err) { return []; }
    }
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (item) {
      if (!item || typeof item !== 'object') return;
      var monthly = num(item.monthly, 0);
      var months = Math.round(num(item.months, 0));
      if (monthly <= 0 || months < 1) return;
      out.push({ monthly: monthly, months: months });
    });
    return out;
  }

  function standingOrderCount(item) {
    item = item || {};
    return Math.max(0, Math.round(num(item.standingOrders, 0))) + parseCustomOrders(item.customStandingOrders).length;
  }

  function standingOrderCommitment(item) {
    return parseCustomOrders(item && item.customStandingOrders).reduce(function (total, row) {
      return total + row.monthly * row.months;
    }, 0);
  }

  function customColumnProblem(error) {
    var message = String(error && (error.message || error.details || error.hint || '') || '');
    if (!/custom_standing_orders/i.test(message)) return false;
    return /does not exist|schema cache|could not find|permission denied/i.test(message);
  }

  function dateOrNull(value) {
    var text = String(value || '').trim();
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
  }

  function isoOrNull(value) {
    if (!value) return null;
    var date = new Date(value);
    return isNaN(date.getTime()) ? null : date.toISOString();
  }

  function edgeError(response, payload) {
    var code = String(payload && (payload.error || payload.code || payload.message) || '');
    var messages = {
      username_taken: 'שם המשתמש כבר תפוס',
      invalid_username: USERNAME_HINT,
      rabbaniya_id_required: 'לא ניתן ליצור את הרבנית. נסו שוב.',
      rabbaniya_name_taken: 'כבר קיימת רבנית בשם הזה',
      rabbaniya_already_linked: 'הרבנית הזו כבר משויכת למשתמש אחר',
      rabbaniya_not_found: 'הרבנית לא נמצאה',
      cannot_change_own_role: 'אי אפשר לשנות את התפקיד של עצמך',
      cannot_disable_self: 'אי אפשר להשבית את החשבון של עצמך',
      cannot_delete_self: 'אי אפשר למחוק את המשתמש המחובר',
      user_banned: 'החשבון הזה מושבת. פנו למנהל.'
    };
    if (messages[code]) return new Error(messages[code]);
    if (response.status === 401 || response.status === 403) return new Error('אין הרשאה לבצע את הפעולה');
    var detail = payload && (payload.message || payload.msg || payload.details || payload.error);
    if (detail && String(detail) !== code) return new Error(String(detail));
    if (detail && String(detail) === code) return new Error(String(detail));
    return new Error('הפעולה נכשלה');
  }

  function publicUser(row) {
    return {
      id: row.id || row.user_id,
      username: row.username || '',
      name: row.display_name || row.name || row.username || '',
      role: row.role || '',
      rabbaniyaId: row.rabbaniya_id || '',
      active: row.active !== false,
      createdAt: row.created_at || '',
      storedPassword: typeof row.stored_password === 'string' && row.stored_password ? row.stored_password : null
    };
  }

  function currentSession() {
    if (!profile) return null;
    return {
      id: profile.id,
      username: profile.username,
      name: profile.name,
      role: profile.role,
      rabbaniyaId: profile.rabbaniyaId || ''
    };
  }

  function joinedName(row) {
    var rel = row.rabbaniyot;
    if (Array.isArray(rel)) rel = rel[0];
    return rel && rel.name || '';
  }

  function projectLead(row) {
    var status = row.status === 'closed' ? 'closed' : 'not_closed';
    var treatment = row.treatment_status || (status === 'closed' ? 'class_scheduled' : 'new');
    return {
      id: row.id,
      name: row.name || '',
      city: row.city || '',
      phone: row.phone || '',
      rabbanit: row.rabbanit_ref || '',
      rabbanitName: joinedName(row),
      closerId: row.closer_id || '',
      status: status,
      notes: row.notes || '',
      createdAt: row.created_at || '',
      treatment: treatment,
      reminderAt: row.reminder_at || '',
      agentId: row.agent_id || '',
      source: row.source || '',
      cost: num(row.cost, 0),
      arrivedAt: row.arrived_at || row.created_at || '',
      adName: row.ad_name || '',
      campaignName: row.campaign_name || ''
    };
  }

  function projectClass(row) {
    var history = row.schedule_history;
    return {
      id: row.id,
      leadId: row.lead_id || '',
      city: row.city || '',
      street: row.street || '',
      houseNumber: row.house_number || '',
      phone: row.phone || '',
      rabbanit: row.rabbanit_ref || '',
      rabbanitName: joinedName(row),
      closerId: row.closer_id || '',
      closedOn: row.closed_on || '',
      eventAt: row.event_at || '',
      cancelledAt: row.cancelled_at || '',
      cancelReason: row.cancel_reason || '',
      history: Array.isArray(history) ? history : []
    };
  }

  function projectEvent(row, finance) {
    var known = { pending: 1, held: 1, did_not_happen: 1, cancelled: 1 };
    return {
      id: row.id,
      homeClassId: row.home_class_id || '',
      phone: row.phone || '',
      city: row.city || '',
      street: row.street || '',
      houseNumber: row.house_number || '',
      eventAt: row.event_at || '',
      rabbanit: row.rabbanit_ref || '',
      rabbanitName: joinedName(row),
      fundraiser: row.fundraiser || '',
      fundraiserRabbanitRef: row.fundraiser_rabbanit_ref || '',
      standingOrders: num(row.standing_orders, 0),
      customStandingOrders: parseCustomOrders(row.custom_standing_orders),
      cash: num(row.cash, 0),
      status: known[row.status] ? row.status : 'held',
      activistId: row.activist_id || '',
      cost: num(finance && finance.cost, 0),
      eventCost: num(finance && finance.event_cost, 0),
      oneTime: num(finance && finance.one_time, 0),
      monthlyAmount: num(finance && finance.monthly_amount, 0),
      orderStart: finance && finance.order_start || ''
    };
  }

  async function loadProfile(userId) {
    var res = await client.from('profiles').select('id, username, display_name, role').eq('id', userId).single();
    if (res.error || !res.data) {
      profile = null;
      throw new Error('הפרופיל לא נמצא');
    }
    profile = publicUser(res.data);
  }

  function sessionFresh(session) {
    if (!session || !session.access_token) return false;
    if (!session.expires_at) return true;
    return session.expires_at * 1000 > Date.now() + 60000;
  }

  async function currentAuthSession() {
    var session = null;
    try {
      var res = await client.auth.getSession();
      session = res.data && res.data.session;
    } catch (err) {}
    if (sessionFresh(session)) return session;
    try {
      var refreshed = await client.auth.refreshSession();
      var next = refreshed.data && refreshed.data.session;
      if (next && next.access_token) return next;
    } catch (err) {}
    if (session && session.access_token) return session;
    return null;
  }

  async function refreshIdentity() {
    await init();
    var session = await currentAuthSession();
    if (session && session.user && (!profile || profile.id !== session.user.id)) {
      try { await loadProfile(session.user.id); } catch (err) {}
    }
    return session;
  }

  async function accessToken() {
    var session = await currentAuthSession();
    if (!session || !session.access_token) throw new Error('פג תוקף ההתחברות. היכנסו שוב.');
    return session.access_token;
  }

  async function adminUsers(body) {
    var token = await accessToken();
    var response;
    try {
      response = await fetch(ADMIN_USERS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + token },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw new Error('אין חיבור לשרת');
    }
    var payload = null;
    try { payload = await response.json(); } catch (err) { payload = null; }
    if (!response.ok) throw edgeError(response, payload);
    return payload || {};
  }

  function userRows(payload) {
    if (Array.isArray(payload)) return payload;
    if (payload && Array.isArray(payload.users)) return payload.users;
    if (payload && Array.isArray(payload.data)) return payload.data;
    return [];
  }

  function listenForChanges() {
    window.addEventListener('focus', scheduleNotify);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') scheduleNotify();
    });
    client.channel('zohar-crm')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'leads' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'home_classes' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'event_finance' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rabbaniyot' }, scheduleNotify)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, scheduleNotify)
      .subscribe();
  }

  async function init() {
    if (ready) return ready;
    ready = (async function () {
      if (!global.supabase || typeof global.supabase.createClient !== 'function') {
        throw new Error('לא ניתן לטעון את החיבור לשרת');
      }
      client = global.supabase.createClient(URL, KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
      });
      var sessionRes = await client.auth.getSession();
      var session = sessionRes.data && sessionRes.data.session;
      if (session) {
        try { await loadProfile(session.user.id); }
        catch (err) {
          profile = null;
          await client.auth.signOut();
        }
      }
      // Do not call Supabase again inside this callback. A nested request can
      // hold the auth lock and leave sign-in unresolved while the form is tapped again.
      client.auth.onAuthStateChange(function (event, nextSession) {
        if (event === 'SIGNED_OUT') profile = null;
        if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'INITIAL_SESSION') && nextSession && nextSession.user) {
          var userId = nextSession.user.id;
          setTimeout(function () {
            if (!profile || profile.id !== userId) loadProfile(userId).catch(function () {});
          }, 0);
        }
      });
      listenForChanges();
    })();
    return ready;
  }

  async function login(username, password) {
    await init();
    var name = normalizeUsername(username);
    var email = loginEmail(name);
    var nameError = usernameError(name);
    if (nameError) throw new Error(nameError);
    if (!password) throw new Error('הזינו סיסמה');
    var res = await client.auth.signInWithPassword({ email: email, password: String(password) });
    if (res.error || !res.data || !res.data.user) {
      var code = res.error && (res.error.code || res.error.message || '');
      if (code === 'user_banned' || /user_banned/i.test(String(code))) throw new Error('החשבון הזה מושבת. פנו למנהל.');
      throw new Error('שם משתמש או סיסמה שגויים');
    }
    try {
      await loadProfile(res.data.user.id);
    } catch (err) {
      await client.auth.signOut();
      profile = null;
      throw err;
    }
    return currentSession();
  }

  async function logout() {
    await init();
    profile = null;
    await client.auth.signOut();
  }

  async function listRabbaniyot() {
    await init();
    requireUser();
    var res = await client.from('rabbaniyot').select('id,name,active,profile_id,created_at,can_fundraise').order('name');
    if (res.error && missingColumn(res.error) && /can_fundraise/.test(res.error.message || '')) {
      fundraiserCols.rabbaniyot = false;
      res = await client.from('rabbaniyot').select('id,name,active,profile_id,created_at').order('name');
    } else if (!res.error) {
      fundraiserCols.rabbaniyot = true;
    }
    if (res.error) throw translate(res.error);
    return (res.data || []).map(function (row) {
      return {
        id: row.id,
        name: row.name || '',
        active: row.active !== false,
        profileId: row.profile_id || '',
        createdAt: row.created_at || '',
        canFundraise: row.can_fundraise === true
      };
    });
  }

  function rabbaniyaWriteBody(name, active, canFundraise) {
    var body = { name: name, active: active };
    if (fundraiserCols.rabbaniyot) body.can_fundraise = !!canFundraise;
    return body;
  }

  function dropCanFundraise(error, body) {
    if (!body || body.can_fundraise === undefined || !error) return false;
    if (!missingColumn(error) || !/can_fundraise/.test(String(error.message || ''))) return false;
    fundraiserCols.rabbaniyot = false;
    delete body.can_fundraise;
    return true;
  }

  function saveRabbaniya(input) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var name = String(input && input.name || '').trim();
      if (!name) throw new Error('מלאו את שם הרבנית');
      var active = !(input && input.active === false);
      var wantFund = !!(input && input.canFundraise);
      if (wantFund && !fundraiserCols.rabbaniyot) throw new Error(SCHEMA_HINT);
      var body = rabbaniyaWriteBody(name, active, wantFund);
      if (input && input.create) {
        var inserted = await client.from('rabbaniyot').insert(body).select('id').single();
        if (dropCanFundraise(inserted.error, body)) {
          inserted = await client.from('rabbaniyot').insert(body).select('id').single();
          if (!inserted.error && wantFund) throw new Error(SCHEMA_HINT);
        }
        if (inserted.error) {
          if (inserted.error.code === '23505' || /duplicate|unique/i.test(inserted.error.message || '')) throw new Error('שם הרבנית כבר קיים');
          throw translate(inserted.error);
        }
        return;
      }
      var updated = await client.from('rabbaniyot').update(body).eq('id', input.id).select('id');
      if (dropCanFundraise(updated.error, body)) {
        updated = await client.from('rabbaniyot').update(body).eq('id', input.id).select('id');
        if (!updated.error && wantFund) throw new Error(SCHEMA_HINT);
      }
      if (updated.error) {
        if (updated.error.code === '23505' || /duplicate|unique/i.test(updated.error.message || '')) throw new Error('שם הרבנית כבר קיים');
        throw translate(updated.error);
      }
      if (!updated.data || !updated.data.length) throw new Error('הרבנית לא נמצאה');
    });
  }

  function setRabbanitFundraiser(id, canFundraise) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      if (!UUID.test(String(id || ''))) throw new Error('הרבנית לא נמצאה');
      if (!fundraiserCols.rabbaniyot) throw new Error(SCHEMA_HINT);
      var updated = await client.from('rabbaniyot').update({ can_fundraise: !!canFundraise }).eq('id', id).select('id');
      if (updated.error && missingColumn(updated.error) && /can_fundraise/.test(updated.error.message || '')) {
        fundraiserCols.rabbaniyot = false;
        throw new Error(SCHEMA_HINT);
      }
      if (updated.error) throw translate(updated.error);
      if (!updated.data || !updated.data.length) throw new Error('הרבנית לא נמצאה');
    });
  }

  function deleteRabbaniya(id) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var res = await client.from('rabbaniyot').delete().eq('id', id).select('id');
      if (res.error) throw translate(res.error);
      if (!res.data || !res.data.length) throw new Error('הרבנית לא נמצאה');
    });
  }

  async function listUsers() {
    await init();
    requireUser();
    if (profile.role === 'admin') {
      var listed = await adminUsers({ action: 'list' });
      return userRows(listed).map(publicUser).sort(function (a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'he');
      });
    }
    var res = await client.from('profiles').select('id,display_name,role');
    if (res.error) return [];
    return (res.data || []).map(function (row) {
      return { id: row.id, name: row.display_name || '', role: row.role || '', username: '', rabbaniyaId: '', active: true, createdAt: '' };
    });
  }

  function saveUser(input) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var username = normalizeUsername(input && input.username);
      var name = String(input && input.name || '').trim();
      var allowed = { admin: true, activist: true, rabbanit: true, call_center: true };
      var role = input && allowed[input.role] ? input.role : '';
      var password = input && input.password ? String(input.password) : '';
      var active = !(input && input.active === false);
      var nameError = usernameError(username);
      if (nameError) throw new Error(nameError);
      if (!name || !role) throw new Error('מלאו את השדות החובה');
      if (input && input.create) {
        if (!validPassword(password)) throw new Error('הסיסמה חייבת להיות באורך 8 עד 72 תווים');
        await adminUsers({
          action: 'create',
          username: username,
          password: password,
          display_name: name,
          role: role,
          active: active
        });
        return;
      }
      if (!input || !input.id) throw new Error('המשתמש לא נמצא');
      var body = {
        action: 'update',
        user_id: input.id,
        username: username,
        display_name: name,
        role: role,
        active: active
      };
      if (role !== 'rabbanit') body.rabbaniya_id = null;
      if (password) {
        if (!validPassword(password)) throw new Error('הסיסמה חייבת להיות באורך 8 עד 72 תווים');
        body.password = password;
      }
      await adminUsers(body);
    });
  }

  function deleteUser(userId) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      await adminUsers({ action: 'delete', user_id: userId });
    });
  }

  async function changeOwnPassword(password) {
    await init();
    requireUser();
    if (!validPassword(password)) throw new Error('הסיסמה חייבת להיות באורך 8 עד 72 תווים');
    var res = await client.auth.updateUser({ password: String(password) });
    if (res.error) throw translate(res.error);
  }

  async function listLeads() {
    await init();
    requireUser();
    if (profile.role === 'activist') return [];
    var res = await client.from('leads').select(LEAD_SYNC).order('created_at', { ascending: false });
    if (res.error && missingColumn(res.error)) {
      res = await client.from('leads').select(LEAD_EXTENDED).order('created_at', { ascending: false });
    }
    if (res.error && missingColumn(res.error)) {
      schemaReady = false;
      res = await client.from('leads').select(LEAD_BASE).order('created_at', { ascending: false });
    }
    if (res.error) throw translate(res.error);
    return (res.data || []).map(projectLead).filter(function (lead) {
      if (profile.role === 'call_center' && lead.agentId && lead.agentId !== profile.id) return false;
      return true;
    });
  }

  function leadPayload(input) {
    var status = input.status === 'closed' ? 'closed' : 'not_closed';
    var treatments = { new: 1, no_answer: 1, call_back: 1, not_interested: 1, class_scheduled: 1 };
    var treatment = treatments[input.treatment] ? input.treatment : 'new';
    if (treatment === 'class_scheduled') status = 'closed';
    var body = {
      name: String(input.name || '').trim(),
      city: String(input.city || '').trim(),
      phone: String(input.phone || '').trim(),
      status: status,
      notes: String(input.notes || '')
    };
    if (!body.name) throw new Error('מלאו את השם');
    var badPhone = phoneError(body.phone, false);
    if (badPhone) throw new Error(badPhone);
    if (profile.role === 'admin' || profile.role === 'call_center') {
      var ref = String(input.rabbanit || '').trim();
      body.rabbanit_ref = UUID.test(ref) ? ref : null;
      if (schemaReady) {
        body.treatment_status = treatment;
        body.reminder_at = isoOrNull(input.reminderAt);
      }
    }
    if (profile.role === 'admin') {
      var closer = String(input.closerId || '').trim();
      if (UUID.test(closer)) body.closer_id = closer;
      if (schemaReady) {
        body.source = String(input.source || '').trim();
        var arrived = isoOrNull(input.arrivedAt);
        if (arrived) body.arrived_at = arrived;
        if (input.agentId !== undefined) {
          var agent = String(input.agentId || '').trim();
          body.agent_id = UUID.test(agent) ? agent : null;
        }
      }
    }
    if (profile.role === 'rabbanit') delete body.rabbanit_ref;
    return body;
  }

  function saveLead(input) {
    return enqueue(async function () {
      await init();
      requireUser();
      if (profile.role === 'activist') throw new Error('אין הרשאה לבצע את הפעולה');
      input = input || {};
      if (input.id) {
        var body = leadPayload(input);
        if (profile.role !== 'admin') delete body.closer_id;
        if (profile.role === 'rabbanit') delete body.rabbanit_ref;
        var updated = await client.from('leads').update(body).eq('id', input.id).select('id');
        if (updated.error) throw translate(updated.error);
        if (!updated.data || !updated.data.length) throw new Error('הליד לא נמצא');
        return;
      }
      var created = leadPayload(input);
      if (profile.role !== 'admin') delete created.closer_id;
      if (profile.role === 'rabbanit') delete created.rabbanit_ref;
      var inserted = await client.from('leads').insert(created).select('id').single();
      if (inserted.error) throw translate(inserted.error);
    });
  }

  function claimLead(id) {
    return enqueue(async function () {
      await init();
      requireUser();
      if (profile.role !== 'call_center') throw new Error('אין הרשאה לבצע את הפעולה');
      var updated = await client.from('leads').update({ agent_id: profile.id }).eq('id', id).is('agent_id', null).select('id');
      if (updated.error) throw translate(updated.error);
      if (!updated.data || !updated.data.length) throw new Error('הליד כבר נתפס');
    });
  }

  function assignLeadAgents(plan) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var items = plan || [];
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (!item || !UUID.test(String(item.id || '')) || !UUID.test(String(item.agentId || ''))) continue;
        var updated = await client.from('leads').update({ agent_id: item.agentId }).eq('id', item.id).is('agent_id', null).select('id');
        if (updated.error) throw translate(updated.error);
      }
    });
  }

  function deleteLead(id) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var res = await client.from('leads').delete().eq('id', id).select('id');
      if (res.error) throw translate(res.error);
      if (!res.data || !res.data.length) throw new Error('הליד לא נמצא');
    });
  }

  async function listHomeClasses() {
    await init();
    requireUser();
    if (profile.role === 'activist') return [];
    var res = await client.from('home_classes').select(CLASS_EXTENDED).order('event_at', { ascending: false });
    if (res.error && missingColumn(res.error)) {
      schemaReady = false;
      res = await client.from('home_classes').select(CLASS_BASE).order('event_at', { ascending: false });
    }
    if (res.error) throw translate(res.error);
    return (res.data || []).map(projectClass);
  }

  function classPayload(input) {
    var ref = String(input.rabbanit || '').trim();
    var body = {
      lead_id: UUID.test(String(input.leadId || '')) ? input.leadId : null,
      city: String(input.city || '').trim(),
      street: String(input.street || '').trim(),
      house_number: String(input.houseNumber || '').trim(),
      phone: String(input.phone || '').trim(),
      closed_on: dateOrNull(input.closedOn) || new Date().toISOString().slice(0, 10),
      event_at: isoOrNull(input.eventAt)
    };
    if (!body.city || !body.phone) throw new Error('מלאו עיר וטלפון');
    var badPhone = phoneError(body.phone, true);
    if (badPhone) throw new Error(badPhone);
    if (!body.event_at) throw new Error('מלאו תאריך ושעת האירוע');
    if (profile.role === 'admin' || profile.role === 'call_center') {
      body.rabbanit_ref = UUID.test(ref) ? ref : null;
      if (schemaReady && input.scheduleHistory) body.schedule_history = input.scheduleHistory;
      if (schemaReady && input.cancelledAt !== undefined) body.cancelled_at = input.cancelledAt || null;
      if (schemaReady && input.cancelReason !== undefined) body.cancel_reason = input.cancelReason || null;
    }
    if (profile.role === 'admin') {
      var closer = String(input.closerId || '').trim();
      if (UUID.test(closer)) body.closer_id = closer;
    }
    return body;
  }

  function saveHomeClass(input) {
    return enqueue(async function () {
      await init();
      requireUser();
      if (profile.role === 'activist') throw new Error('אין הרשאה לבצע את הפעולה');
      input = input || {};
      var body = classPayload(input);
      if (profile.role === 'rabbanit') delete body.rabbanit_ref;
      if (profile.role !== 'admin') delete body.closer_id;
      if (input.id) {
        var updated = await client.from('home_classes').update(body).eq('id', input.id).select('id');
        if (updated.error) throw translate(updated.error);
        if (!updated.data || !updated.data.length) throw new Error('הסגירה לא נמצאה');
        return;
      }
      var inserted = await client.from('home_classes').insert(body).select('id').single();
      if (inserted.error) throw translate(inserted.error);
      return inserted.data && inserted.data.id;
    });
  }

  function deleteHomeClass(id) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var res = await client.from('home_classes').delete().eq('id', id).select('id');
      if (res.error) throw translate(res.error);
      if (!res.data || !res.data.length) throw new Error('הסגירה לא נמצאה');
    });
  }

  function columnBlocked(error, name) {
    var message = String(error && (error.message || error.details || error.hint || '') || '');
    if (message.indexOf(name) < 0) return false;
    return /does not exist|schema cache|could not find|permission denied/i.test(message);
  }

  function eventColumns(opts) {
    var cols = ['id', 'home_class_id', 'phone', 'city', 'street', 'house_number', 'event_at', 'rabbanit_ref'];
    if (opts.manual) cols.push('rabbanit_ref_manual');
    cols.push('fundraiser');
    if (opts.fundRef) cols.push('fundraiser_rabbanit_ref');
    cols.push('standing_orders');
    if (opts.custom) cols.push('custom_standing_orders');
    cols.push('cash', 'status', 'activist_id', EVENT_HOST);
    return cols.join(',');
  }

  async function listEvents() {
    await init();
    requireUser();
    if (profile.role === 'call_center') {
      try {
        var peek = await client.from('events').select('id,home_class_id,phone,city,street,house_number,event_at,rabbanit_ref,status,' + EVENT_HOST).order('event_at', { ascending: false });
        if (peek.error) return [];
        return (peek.data || []).map(function (row) { return projectEvent(row); });
      } catch (err) {
        return [];
      }
    }
    var opts = { manual: true, fundRef: true, custom: true };
    var res = null;
    var guard = 0;
    while (guard < 6) {
      guard += 1;
      res = await client.from('events').select(eventColumns(opts)).order('event_at', { ascending: false });
      if (!res.error) break;
      if (!missingColumn(res.error) && !customColumnProblem(res.error) && !columnBlocked(res.error, 'fundraiser_rabbanit_ref')) break;
      var dropped = false;
      if (opts.fundRef && columnBlocked(res.error, 'fundraiser_rabbanit_ref')) { opts.fundRef = false; dropped = true; }
      if (opts.custom && (customColumnProblem(res.error) || columnBlocked(res.error, 'custom_standing_orders'))) { opts.custom = false; dropped = true; }
      if (opts.manual && columnBlocked(res.error, 'rabbanit_ref_manual')) { opts.manual = false; dropped = true; }
      if (!dropped) break;
    }
    if (res.error) throw translate(res.error);
    fundraiserCols.events = !!opts.fundRef;
    customOrdersReady = !!opts.custom;
    var rows = res.data || [];
    if (profile.role === 'activist') {
      rows = rows.filter(function (row) { return row.activist_id === profile.id; });
    }
    var finance = {};
    if (profile.role === 'admin' && rows.length) {
      var fin = await client.from('event_finance').select('event_id,cost,event_cost,one_time,monthly_amount,order_start').in('event_id', rows.map(function (row) { return row.id; }));
      if (!fin.error) (fin.data || []).forEach(function (row) { finance[row.event_id] = row; });
    }
    return rows.map(function (row) { return projectEvent(row, finance[row.id]); });
  }

  function eventStatusOf(input) {
    if (input.didNotHappen) return 'did_not_happen';
    var status = input.status || 'pending';
    if (status === 'pending' || status === 'held' || status === 'did_not_happen' || status === 'cancelled') return status;
    return 'pending';
  }

  function eventEntry(input) {
    var ref = String(input.rabbanit || '').trim();
    var status = eventStatusOf(input);
    var orders = Math.max(0, Math.round(num(input.standingOrders, 0)));
    var cash = Math.max(0, num(input.cash, 0));
    if (status === 'did_not_happen' && input.report) {
      orders = 0;
      cash = 0;
    }
    var body = {
      fundraiser: String(input.fundraiser || '').trim(),
      standing_orders: orders,
      cash: cash,
      status: status
    };
    if (fundraiserCols.events) {
      var fundRef = String(input.fundraiserRabbanitRef || '').trim();
      body.fundraiser_rabbanit_ref = UUID.test(fundRef) ? fundRef : null;
    }
    if (!input.report) {
      body.rabbanit_ref = UUID.test(ref) ? ref : null;
      body.custom_standing_orders = parseCustomOrders(input.customStandingOrders);
    } else if (status === 'did_not_happen') {
      body.custom_standing_orders = [];
    }
    return body;
  }

  async function writeEvents(body, id) {
    var sentCustom = Object.prototype.hasOwnProperty.call(body, 'custom_standing_orders');
    var hasRows = sentCustom && body.custom_standing_orders.length > 0;
    var sentFund = Object.prototype.hasOwnProperty.call(body, 'fundraiser_rabbanit_ref');
    var includeCustom = true;
    var includeFund = true;
    function exec() {
      var next = {};
      Object.keys(body).forEach(function (key) {
        if (!includeCustom && key === 'custom_standing_orders') return;
        if (!includeFund && key === 'fundraiser_rabbanit_ref') return;
        next[key] = body[key];
      });
      if (id) return client.from('events').update(next).eq('id', id).select('id');
      return client.from('events').insert(next).select('id').single();
    }
    var res = await exec();
    var guard = 0;
    while (res.error && guard < 3) {
      guard += 1;
      var dropped = false;
      if (includeCustom && customColumnProblem(res.error)) {
        customOrdersReady = false;
        if (hasRows) throw new Error(SCHEMA_HINT);
        includeCustom = false;
        dropped = true;
      }
      if (includeFund && columnBlocked(res.error, 'fundraiser_rabbanit_ref')) {
        fundraiserCols.events = false;
        includeFund = false;
        dropped = true;
      }
      if (!dropped) break;
      res = await exec();
    }
    if (!res.error && sentCustom && includeCustom) customOrdersReady = true;
    if (!res.error && sentFund && includeFund) fundraiserCols.events = true;
    return res;
  }

  function saveEvent(input) {
    return enqueue(async function () {
      await init();
      requireUser();
      if (profile.role === 'call_center' || profile.role === 'rabbanit') throw new Error('אין הרשאה לבצע את הפעולה');
      input = input || {};
      if (input.phone) {
        var badPhone = phoneError(input.phone, false);
        if (badPhone) throw new Error(badPhone);
      }
      var body = eventEntry(input);
      if (profile.role === 'admin') {
        var activist = String(input.activistId || '').trim();
        body.activist_id = UUID.test(activist) ? activist : null;
        if (!input.report && !input.homeClassId) {
          body.phone = String(input.phone || '').trim();
          body.city = String(input.city || '').trim();
          body.street = String(input.street || '').trim();
          body.house_number = String(input.houseNumber || '').trim();
          body.event_at = isoOrNull(input.eventAt);
        }
      }
      if (input.id) {
        var updated = await writeEvents(body, input.id);
        if (updated.error) throw translate(updated.error);
        if (!updated.data || !updated.data.length) throw new Error('האירוע לא נמצא');
        if (profile.role === 'admin' && !input.report) await syncEventFinance(input.id, input);
        return;
      }
      if (profile.role !== 'admin') throw new Error('אין הרשאה לבצע את הפעולה');
      var inserted = await writeEvents(body);
      if (inserted.error) throw translate(inserted.error);
      await syncEventFinance(inserted.data.id, input);
    });
  }

  async function syncEventFinance(eventId, input) {
    // order_start is left untouched so an existing start date is not wiped
    // after the field was removed from the event form.
    var finance = {
      cost: num(input.cost, 0),
      event_cost: num(input.eventCost, 0),
      one_time: num(input.oneTime, 0),
      monthly_amount: num(input.monthlyAmount, 0)
    };
    var updated = await client.from('event_finance').update(finance).eq('event_id', eventId).select('event_id');
    if (updated.error) throw translate(updated.error);
    if (updated.data && updated.data.length) return;
    var inserted = await client.from('event_finance').upsert(Object.assign({ event_id: eventId }, finance), { onConflict: 'event_id' });
    if (inserted.error) throw translate(inserted.error);
  }

  function deleteEvent(id) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var res = await client.from('events').delete().eq('id', id).select('id');
      if (res.error) throw translate(res.error);
      if (!res.data || !res.data.length) throw new Error('האירוע לא נמצא');
    });
  }

  function projectAvailability(row) {
    return {
      rabbanitId: row.rabbanit_id,
      weekday: Number(row.weekday),
      enabled: row.enabled !== false,
      start: String(row.start_time || '09:00').slice(0, 5),
      end: String(row.end_time || '22:00').slice(0, 5)
    };
  }

  async function listAvailability() {
    return [];
  }

  function saveAvailability() {
    return Promise.reject(new Error('הזמינות היא לפי ימים, ורק המנהל מסמן אותה ביומן'));
  }

  function projectDateAvailability(row) {
    if (row.enabled === false) return null;
    return {
      rabbanitId: row.rabbanit_id,
      onDate: String(row.on_date || '').slice(0, 10)
    };
  }

  function bookingPlace(item) {
    var street = [item.street, item.houseNumber].filter(Boolean).join(' ');
    if (street && item.city) return street + ', ' + item.city;
    return street || item.city || '';
  }

  function sameDay(value, key) {
    var parts = jerusalemParts(value);
    return !!(parts && parts.key === key);
  }

  // A booking occupies the day unless the class was cancelled or the event
  // was cancelled / did not take place. A home class and the event synced
  // from it count once. exclude drops the record currently being edited.
  function bookingConflicts(classRows, eventRows, rabbanitId, key, exclude) {
    exclude = exclude || {};
    if (!rabbanitId || !key) return [];
    var hits = [];
    (classRows || []).forEach(function (item) {
      if (!item || item.cancelledAt || item.rabbanit !== rabbanitId) return;
      if (exclude.classId && item.id === exclude.classId) return;
      if (!sameDay(item.eventAt, key)) return;
      var parts = jerusalemParts(item.eventAt);
      hits.push({
        kind: 'class',
        id: item.id,
        time: parts ? parts.time : '',
        place: bookingPlace(item),
        homeClassId: item.id
      });
    });
    var seenClass = {};
    hits.forEach(function (hit) { if (hit.homeClassId) seenClass[hit.homeClassId] = true; });
    (eventRows || []).forEach(function (item) {
      if (!item || item.rabbanit !== rabbanitId) return;
      if (item.status === 'cancelled' || item.status === 'did_not_happen') return;
      if (exclude.eventId && item.id === exclude.eventId) return;
      if (item.homeClassId && (seenClass[item.homeClassId] || item.homeClassId === exclude.classId)) return;
      if (!sameDay(item.eventAt, key)) return;
      var parts = jerusalemParts(item.eventAt);
      hits.push({
        kind: 'event',
        id: item.id,
        time: parts ? parts.time : '',
        place: bookingPlace(item),
        homeClassId: item.homeClassId || ''
      });
    });
    return hits;
  }

  function availabilityDecision(dateRows, classRows, eventRows, rabbanitId, eventAt, exclude) {
    if (!rabbanitId || !eventAt) return null;
    var parts = jerusalemParts(eventAt);
    if (!parts) return null;
    var marked = (dateRows || []).some(function (row) {
      return row && row.rabbanitId === rabbanitId && String(row.onDate || '').slice(0, 10) === parts.key;
    });
    var conflicts = bookingConflicts(classRows, eventRows, rabbanitId, parts.key, exclude || {});
    return {
      rabbanitId: rabbanitId,
      key: parts.key,
      time: parts.time,
      marked: marked,
      conflicts: conflicts,
      ok: !!(marked && !conflicts.length)
    };
  }

  function nearestOpenDates(dateRows, classRows, eventRows, rabbanitId, options) {
    options = options || {};
    var fromKey = options.from || '';
    var skip = options.skip || '';
    var limit = options.limit || 4;
    var exclude = options.exclude || {};
    var dates = [];
    (dateRows || []).forEach(function (row) {
      if (!row || row.rabbanitId !== rabbanitId) return;
      var onDate = String(row.onDate || '').slice(0, 10);
      if (!onDate || onDate < fromKey || onDate === skip) return;
      if (dates.indexOf(onDate) < 0) dates.push(onDate);
    });
    dates.sort();
    var open = [];
    for (var i = 0; i < dates.length && open.length < limit; i++) {
      if (!bookingConflicts(classRows, eventRows, rabbanitId, dates[i], exclude).length) open.push(dates[i]);
    }
    return open;
  }

  async function listDateAvailability() {
    await init();
    requireUser();
    if (profile.role === 'activist') return [];
    var res = await client.from('rabbanit_date_availability').select('rabbanit_id,on_date,enabled');
    if (res.error && missingColumn(res.error)) {
      res = await client.from('rabbanit_date_availability').select('rabbanit_id,on_date');
    }
    if (res.error && missingColumn(res.error)) return [];
    if (res.error) throw translate(res.error);
    return (res.data || []).map(projectDateAvailability).filter(Boolean);
  }

  function saveDateAvailability(rabbanitId, onDate) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      if (!UUID.test(String(rabbanitId || '')) || !dateOrNull(onDate)) throw new Error('מלאו את התאריך');
      var res = await client.from('rabbanit_date_availability').upsert({
        rabbanit_id: rabbanitId,
        on_date: dateOrNull(onDate)
      }, { onConflict: 'rabbanit_id,on_date' });
      if (res.error) throw translate(res.error);
    });
  }

  function clearDateAvailability(rabbanitId, onDate) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var res = await client.from('rabbanit_date_availability').delete().eq('rabbanit_id', rabbanitId).eq('on_date', dateOrNull(onDate));
      if (res.error) throw translate(res.error);
    });
  }

  async function listGoals() {
    await init();
    requireUser();
    if (profile.role !== 'admin' && profile.role !== 'rabbanit') return [];
    var res = await client.from('rabbanit_goals').select('rabbanit_id,month,classes_target,orders_target');
    if (res.error && missingColumn(res.error)) {
      schemaReady = false;
      return [];
    }
    if (res.error) throw translate(res.error);
    return (res.data || []).map(function (row) {
      return {
        rabbanitId: row.rabbanit_id,
        month: String(row.month || '').slice(0, 10),
        classesTarget: num(row.classes_target, 10),
        ordersTarget: num(row.orders_target, 40)
      };
    });
  }

  function saveGoal(input) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      var month = dateOrNull(input && input.month);
      if (!UUID.test(String(input && input.rabbanitId || '')) || !month) throw new Error('מלאו את היעד');
      var res = await client.from('rabbanit_goals').upsert({
        rabbanit_id: input.rabbanitId,
        month: month,
        classes_target: Math.max(0, Math.round(num(input.classesTarget, 10))),
        orders_target: Math.max(0, Math.round(num(input.ordersTarget, 40)))
      }, { onConflict: 'rabbanit_id,month' });
      if (res.error) throw translate(res.error);
    });
  }

  function vapidPublicKey() {
    return VAPID_PUBLIC_KEY;
  }

  function savePushSubscription(input) {
    return enqueue(async function () {
      await init();
      requireUser();
      input = input || {};
      var endpoint = String(input.endpoint || '').trim();
      var p256dh = String(input.p256dh || '').trim();
      var auth = String(input.auth || '').trim();
      if (!endpoint || !p256dh || !auth) throw new Error('חסרים פרטי ההתראות');
      var res = await client.rpc('save_push_subscription', {
        p_endpoint: endpoint,
        p_p256dh: p256dh,
        p_auth: auth,
        p_user_agent: String(input.userAgent || '').slice(0, 300)
      });
      if (res.error && /could not find the function|does not exist|schema cache/i.test(res.error.message || '')) {
        throw new Error(SCHEMA_HINT);
      }
      if (res.error) throw translate(res.error);
    });
  }

  function deletePushSubscription(endpoint) {
    return enqueue(async function () {
      await init();
      requireUser();
      var value = String(endpoint || '').trim();
      if (!value) return;
      var res = await client.rpc('delete_push_subscription', { p_endpoint: value });
      if (res.error && /could not find the function|does not exist|schema cache/i.test(res.error.message || '')) return;
      if (res.error) throw translate(res.error);
    });
  }

  function pushNotify(body) {
    return enqueue(async function () {
      await init();
      requireUser();
      var token = await accessToken();
      var response = await fetch(URL + '/functions/v1/push-notify', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          apikey: KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body || {})
      });
      var payload = {};
      try { payload = await response.json(); } catch (err) { payload = {}; }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error('אין הרשאה לבצע את הפעולה');
        throw new Error((payload && (payload.error || payload.message)) || 'שליחת ההתראה נכשלה');
      }
      return payload;
    });
  }

  async function listDuplicates() {
    await init();
    requireUser();
    var res = await client.rpc('lead_duplicate_names');
    if (res.error && /could not find the function|does not exist|schema cache/i.test(res.error.message || '')) return null;
    if (res.error) throw translate(res.error);
    return (res.data || []).map(function (row) {
      return { leadId: row.lead_id, otherName: row.other_name || '' };
    });
  }

  function missingRelation(error) {
    var message = String(error && (error.message || error.details || '') || '');
    return /does not exist|schema cache|could not find the/i.test(message);
  }

  function projectCampaign(row) {
    return {
      id: row.id,
      metaCampaignId: row.meta_campaign_id || '',
      name: row.name || '',
      rabbanitName: row.rabbanit_name || '',
      rabbanitRef: row.rabbanit_ref || '',
      status: row.status || 'active',
      dailyBudget: num(row.daily_budget, 0),
      launchedOn: String(row.launched_on || '').slice(0, 10)
    };
  }

  function projectCampaignAd(row) {
    return {
      id: row.id,
      campaignId: row.campaign_id,
      metaAdId: row.meta_ad_id || '',
      name: row.name || '',
      kind: row.kind || 'other'
    };
  }

  function projectCampaignDaily(row) {
    return {
      campaignId: row.campaign_id,
      adId: row.ad_id,
      onDate: String(row.on_date || '').slice(0, 10),
      spend: num(row.spend, 0),
      impressions: Math.max(0, Math.round(num(row.impressions, 0))),
      reach: Math.max(0, Math.round(num(row.reach, 0))),
      linkClicks: Math.max(0, Math.round(num(row.link_clicks, 0))),
      leads: Math.max(0, Math.round(num(row.leads, 0)))
    };
  }

  async function updateLeadCosts(rows) {
    await init();
    await requireAdmin();
    var items = rows || [];
    for (var i = 0; i < items.length; i++) {
      var id = String(items[i] && items[i].id || '');
      if (!UUID.test(id)) continue;
      var cost = Math.max(0, Math.round(num(items[i].cost, 0) * 100) / 100);
      var updated = await client.from('leads').update({ cost: cost }).eq('id', id).select('id');
      if (updated.error) throw translate(updated.error);
    }
  }

  async function listCampaignCosts() {
    await init();
    await requireAdmin();
    var campaigns = await client.from('ad_campaigns')
      .select('id,meta_campaign_id,name,rabbanit_name,rabbanit_ref,status,daily_budget,launched_on')
      .order('launched_on', { ascending: true });
    if (campaigns.error && missingRelation(campaigns.error)) {
      return { ready: false, campaigns: [], ads: [], daily: [] };
    }
    if (campaigns.error) throw translate(campaigns.error);
    var ads = await client.from('ad_campaign_ads')
      .select('id,campaign_id,meta_ad_id,name,kind')
      .order('name', { ascending: true });
    if (ads.error) throw translate(ads.error);
    var daily = await client.from('ad_campaign_daily')
      .select('campaign_id,ad_id,on_date,spend,impressions,reach,link_clicks,leads')
      .order('on_date', { ascending: true });
    if (daily.error) throw translate(daily.error);
    return {
      ready: true,
      campaigns: (campaigns.data || []).map(projectCampaign),
      ads: (ads.data || []).map(projectCampaignAd),
      daily: (daily.data || []).map(projectCampaignDaily)
    };
  }

  function saveCampaignDaily(input) {
    return enqueue(async function () {
      await init();
      await requireAdmin();
      input = input || {};
      var campaignId = String(input.campaignId || '');
      var adId = String(input.adId || '');
      var onDate = String(input.onDate || '').slice(0, 10);
      if (!UUID.test(campaignId) || !UUID.test(adId) || !/^\d{4}-\d{2}-\d{2}$/.test(onDate)) {
        throw new Error('מלאו תאריך ומודעה');
      }
      var body = {
        campaign_id: campaignId,
        ad_id: adId,
        on_date: onDate,
        spend: Math.max(0, num(input.spend, 0)),
        impressions: Math.max(0, Math.round(num(input.impressions, 0))),
        reach: Math.max(0, Math.round(num(input.reach, 0))),
        link_clicks: Math.max(0, Math.round(num(input.linkClicks, 0))),
        leads: Math.max(0, Math.round(num(input.leads, 0))),
        updated_at: new Date().toISOString()
      };
      var res = await client.from('ad_campaign_daily').upsert(body, { onConflict: 'ad_id,on_date' });
      if (res.error && missingRelation(res.error)) throw new Error(SCHEMA_HINT);
      if (res.error) throw translate(res.error);
    });
  }

  async function listAudit() {
    await init();
    await requireAdmin();
    var res = await client.from('audit_log').select('id,at,action,entity,entity_id,details,user_id,profiles(display_name,role)').order('at', { ascending: false }).limit(200);
    if (res.error && missingColumn(res.error)) {
      schemaReady = false;
      return [];
    }
    if (res.error) throw translate(res.error);
    return (res.data || []).map(function (row) {
      var who = row.profiles || {};
      if (Array.isArray(who)) who = who[0] || {};
      return {
        id: row.id,
        at: row.at,
        action: row.action || '',
        entity: row.entity || '',
        entityId: row.entity_id || '',
        userName: who.display_name || '',
        role: who.role || ''
      };
    });
  }

  global.ZoharData = {
    init: init,
    login: login,
    logout: logout,
    session: currentSession,
    schemaReady: function () { return schemaReady; },
    fundraiserReady: function () { return { events: fundraiserCols.events, rabbaniyot: fundraiserCols.rabbaniyot }; },
    customOrdersReady: function () { return customOrdersReady; },
    parseCustomOrders: parseCustomOrders,
    standingOrderCount: standingOrderCount,
    standingOrderCommitment: standingOrderCommitment,
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    listRabbaniyot: listRabbaniyot,
    saveRabbaniya: saveRabbaniya,
    setRabbanitFundraiser: setRabbanitFundraiser,
    deleteRabbaniya: deleteRabbaniya,
    listUsers: listUsers,
    saveUser: saveUser,
    deleteUser: deleteUser,
    changeOwnPassword: changeOwnPassword,
    listLeads: listLeads,
    saveLead: saveLead,
    claimLead: claimLead,
    assignLeadAgents: assignLeadAgents,
    deleteLead: deleteLead,
    listHomeClasses: listHomeClasses,
    saveHomeClass: saveHomeClass,
    deleteHomeClass: deleteHomeClass,
    listEvents: listEvents,
    saveEvent: saveEvent,
    deleteEvent: deleteEvent,
    listAvailability: listAvailability,
    saveAvailability: saveAvailability,
    listDateAvailability: listDateAvailability,
    saveDateAvailability: saveDateAvailability,
    clearDateAvailability: clearDateAvailability,
    listGoals: listGoals,
    saveGoal: saveGoal,
    listAudit: listAudit,
    listCampaignCosts: listCampaignCosts,
    updateLeadCosts: updateLeadCosts,
    saveCampaignDaily: saveCampaignDaily,
    listDuplicates: listDuplicates,
    vapidPublicKey: vapidPublicKey,
    savePushSubscription: savePushSubscription,
    deletePushSubscription: deletePushSubscription,
    pushNotify: pushNotify,
    usernameError: usernameError,
    phoneError: phoneError,
    digitsPhone: digitsPhone,
    whatsappUrl: whatsappUrl,
    formatArrival: formatArrival,
    jerusalemParts: jerusalemParts,
    slotOutside: slotOutside,
    normalizeUsername: normalizeUsername,
    bookingConflicts: bookingConflicts,
    availabilityDecision: availabilityDecision,
    nearestOpenDates: nearestOpenDates,
    accessToken: accessToken,
    functionsUrl: function () { return URL; },
    publishableKey: function () { return KEY; }
  };
})(typeof window !== 'undefined' ? window : global);
