/**
 * Signed-in Hebrew CRM assistant. Talks only to the ai-assistant Edge Function
 * with the caller's access token. Conversation stays in memory.
 */
(function (global) {
  'use strict';

  var ENDPOINT_PATH = '/functions/v1/ai-assistant';
  var history = [];
  var pending = null;
  var busy = false;
  var open = false;

  function $(id) { return document.getElementById(id); }

  var visibleUser = null;

  function sessionUser() {
    return visibleUser;
  }

  function chipsFor(role) {
    if (role === 'activist') {
      return ['מה האירועים הקרובים?', 'אילו רבניות פעילות?'];
    }
    if (role === 'rabbanit') {
      return ['כמה לידים פתוחים יש לי?', 'חפש ליד לפי שם או טלפון', 'הוסף ליד חדש', 'מה האירועים הקרובים?'];
    }
    if (role === 'call_center') {
      return ['כמה לידים פתוחים יש היום?', 'חפש ליד לפי שם או טלפון', 'הוסף ליד חדש', 'אילו רבניות פנויות השבוע?'];
    }
    return ['כמה לידים פתוחים יש היום?', 'חפש ליד לפי שם או טלפון', 'הוסף ליד חדש', 'מה האירועים הקרובים?'];
  }

  function setHidden(el, hide) {
    if (!el) return;
    el.classList.toggle('hidden', !!hide);
  }

  function scrollLog() {
    var log = $('aiLog');
    if (log) log.scrollTop = log.scrollHeight;
  }

  function addBubble(kind, text) {
    var log = $('aiLog');
    if (!log) return null;
    var bubble = document.createElement('div');
    bubble.className = 'ai-bubble ' + kind;
    bubble.textContent = text;
    log.appendChild(bubble);
    scrollLog();
    return bubble;
  }

  function addBadges(actions) {
    if (!actions || !actions.length) return;
    var log = $('aiLog');
    if (!log) return;
    var row = document.createElement('div');
    row.className = 'ai-badges';
    actions.forEach(function (action) {
      var badge = document.createElement('span');
      var status = action.status || 'ok';
      badge.className = 'badge ' + (status === 'ok' ? 'ok' : status === 'pending' ? 'warn' : 'no');
      var prefix = status === 'ok' ? 'בוצע: ' : status === 'pending' ? 'ממתין לאישור: ' : status === 'forbidden' ? 'אין הרשאה: ' : 'נכשל: ';
      badge.textContent = prefix + (action.label || action.tool || 'פעולה');
      row.appendChild(badge);
    });
    log.appendChild(row);
    scrollLog();
  }

  function renderPending() {
    var box = $('aiConfirm');
    if (!box) return;
    if (!pending) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    box.classList.remove('hidden');
    box.innerHTML = '';
    var title = document.createElement('p');
    title.className = 'ai-confirm-title';
    title.textContent = pending.title || 'לאשר ביצוע?';
    var detail = document.createElement('p');
    detail.textContent = pending.detail || '';
    var actions = document.createElement('div');
    actions.className = 'actions';
    var ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'btn';
    ok.id = 'aiConfirmYes';
    ok.textContent = 'אשר ביצוע';
    var cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-outline';
    cancel.id = 'aiConfirmNo';
    cancel.textContent = 'ביטול';
    actions.appendChild(ok);
    actions.appendChild(cancel);
    box.appendChild(title);
    box.appendChild(detail);
    box.appendChild(actions);
  }

  function renderChips() {
    var wrap = $('aiChips');
    var user = sessionUser();
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!user) return;
    chipsFor(user.role).forEach(function (label) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.textContent = label;
      btn.addEventListener('click', function () { sendText(label); });
      wrap.appendChild(btn);
    });
  }

  function setBusy(next) {
    busy = !!next;
    var send = $('aiSend');
    var input = $('aiInput');
    if (send) send.disabled = busy;
    if (input) input.disabled = busy;
    setHidden($('aiStatus'), !busy);
  }

  function showSetup(message) {
    var note = $('aiSetup');
    if (!note) return;
    note.textContent = message;
    note.classList.remove('hidden');
  }

  function hideSetup() {
    var note = $('aiSetup');
    if (!note) return;
    note.textContent = '';
    note.classList.add('hidden');
  }

  async function refreshApp() {
    if (typeof global.zoharReloadAfterAssistant === 'function') {
      try { await global.zoharReloadAfterAssistant(); } catch (err) {}
    }
  }

  async function callAssistant(payload) {
    var token = await ZoharData.accessToken();
    var response = await fetch(ZoharData.functionsUrl() + ENDPOINT_PATH, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: ZoharData.publishableKey(),
        Authorization: 'Bearer ' + token
      },
      body: JSON.stringify(payload)
    });
    var data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    return { response: response, data: data || {} };
  }

  async function sendText(text) {
    var value = String(text || '').trim();
    if (!value || busy || !sessionUser()) return;
    hideSetup();
    pending = null;
    renderPending();
    history.push({ role: 'user', content: value });
    addBubble('user', value);
    var input = $('aiInput');
    if (input) input.value = '';
    setBusy(true);
    try {
      var result = await callAssistant({ messages: history });
      if (result.data.code === 'AI_NOT_CONFIGURED') {
        showSetup(result.data.hint_he || result.data.error || 'חסר מפתח בינה מלאכותית. יש להגדיר GEMINI_API_KEY ב-Supabase.');
        history.pop();
        return;
      }
      if (result.response.status === 401) {
        addBubble('bot', 'פג תוקף ההתחברות. היכנסו שוב.');
        return;
      }
      if (!result.response.ok || result.data.ok === false) {
        addBubble('bot', result.data.error || 'העוזרת לא הצליחה לענות כרגע.');
        return;
      }
      addBadges(result.data.actions);
      var reply = result.data.reply || 'אין תשובה.';
      history.push({ role: 'assistant', content: reply });
      addBubble('bot', reply);
      if (result.data.pending && result.data.pending.token) {
        pending = result.data.pending;
        renderPending();
      }
      if (result.data.refresh) await refreshApp();
    } catch (err) {
      addBubble('bot', (err && err.message) || 'אין חיבור לשרת');
    } finally {
      setBusy(false);
    }
  }

  async function confirmPending(yes) {
    if (!pending || busy) return;
    var token = pending.token;
    pending = null;
    renderPending();
    if (!yes) {
      addBubble('bot', 'הפעולה בוטלה.');
      history.push({ role: 'assistant', content: 'הפעולה בוטלה.' });
      return;
    }
    setBusy(true);
    try {
      var result = await callAssistant({ confirm: { token: token } });
      addBadges(result.data.actions);
      var reply = result.data.reply || result.data.error || 'הפעולה הסתיימה.';
      history.push({ role: 'assistant', content: reply });
      addBubble('bot', reply);
      if (result.data.refresh) await refreshApp();
    } catch (err) {
      addBubble('bot', (err && err.message) || 'אין חיבור לשרת');
    } finally {
      setBusy(false);
    }
  }

  function clearChat() {
    history = [];
    pending = null;
    renderPending();
    hideSetup();
    var log = $('aiLog');
    if (log) log.innerHTML = '';
    addBubble('bot', 'שלום, אני העוזרת של זוהר. אפשר לשאול על לידים, אירועים ונתונים, או לבקש פעולה לפי ההרשאות שלכם.');
    renderChips();
  }

  function setOpen(next) {
    open = !!next;
    var panel = $('aiPanel');
    var fab = $('aiFab');
    setHidden(panel, !open);
    if (fab) fab.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      renderChips();
      var input = $('aiInput');
      if (input) input.focus();
      if (!$('aiLog') || !$('aiLog').children.length) clearChat();
    }
  }

  function syncVisibility(user) {
    visibleUser = user || null;
    var root = $('aiAssistant');
    setHidden(root, !visibleUser);
    if (!visibleUser) {
      setOpen(false);
      history = [];
      pending = null;
    } else {
      renderChips();
    }
  }

  function bind() {
    var fab = $('aiFab');
    var close = $('aiClose');
    var clear = $('aiClear');
    var form = $('aiForm');
    var confirmBox = $('aiConfirm');
    if (fab) fab.addEventListener('click', function () { setOpen(!open); });
    if (close) close.addEventListener('click', function () { setOpen(false); });
    if (clear) clear.addEventListener('click', clearChat);
    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        sendText($('aiInput') && $('aiInput').value);
      });
    }
    if (confirmBox) {
      confirmBox.addEventListener('click', function (e) {
        if (e.target && e.target.id === 'aiConfirmYes') confirmPending(true);
        if (e.target && e.target.id === 'aiConfirmNo') confirmPending(false);
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) setOpen(false);
    });
  }

  global.ZoharAssistant = {
    sync: syncVisibility,
    open: function () { setOpen(true); },
    close: function () { setOpen(false); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})(typeof window !== 'undefined' ? window : global);
