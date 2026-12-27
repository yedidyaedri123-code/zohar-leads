'use strict';

var fs = require('fs');
var path = require('path');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var root = path.join(__dirname, '..');
var fn = fs.readFileSync(path.join(root, 'supabase/functions/ai-assistant/index.ts'), 'utf8');
var ui = fs.readFileSync(path.join(root, 'assistant.js'), 'utf8');
var data = fs.readFileSync(path.join(root, 'data.js'), 'utf8');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

assert(fn.indexOf('SUPABASE_SERVICE_ROLE_KEY') === -1, 'assistant must not use the service role key');
assert(fn.indexOf('SUPABASE_ANON_KEY') !== -1, 'assistant creates a client with the anon key');
assert(fn.indexOf('Authorization: authHeader') !== -1 || fn.indexOf('Authorization:') !== -1, 'caller JWT is forwarded');
assert(fn.indexOf('return json({ error: "unauthorized" }, 401)') !== -1, 'unauthenticated requests are rejected');
assert(fn.indexOf('from("profiles")') !== -1, 'role is loaded from profiles');
assert(fn.indexOf('user_metadata') === -1, 'must not trust user_metadata');
assert(fn.indexOf('AI_NOT_CONFIGURED') !== -1, 'missing AI keys return a structured error');
assert(fn.indexOf('GEMINI_API_KEY') !== -1, 'Gemini is the primary provider');
assert(fn.indexOf('Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite"') !== -1, 'default Gemini model is gemini-3.5-flash-lite');
assert(fn.indexOf('signal: AbortSignal.timeout(12000)') !== -1, 'Gemini calls time out after 12 seconds');
assert(fn.indexOf('return { status: 504, error: "timeout" }') !== -1, 'Gemini timeout returns 504');
assert(fn.indexOf('"gemini-3.5-flash-lite"') !== -1 && fn.indexOf('"gemini-2.5-flash-lite"') !== -1 && fn.indexOf('"gemini-3.8-flash"') !== -1, 'Gemini fallback models are set');
assert(fn.indexOf('[404, 429, 500, 502, 503, 504]') !== -1, 'Gemini fallback covers retryable status codes');
assert(fn.indexOf('gemini-2.5-flash"') === -1 && fn.indexOf('gemini-2.0-flash') === -1, 'retired Gemini models are not used');
assert(fn.indexOf('!props || Object.keys(props).length === 0') !== -1, 'empty Gemini tool parameters are omitted');
assert(fn.indexOf('console.error("callGemini failed"') !== -1, 'Gemini failures are logged');
assert(fn.indexOf('GROQ_API_KEY') !== -1 && fn.indexOf('OPENROUTER_API_KEY') !== -1, 'free fallbacks are supported');
assert(fn.indexOf('delete_record') !== -1 && fn.indexOf('opts.confirm') !== -1, 'destructive deletes wait for confirmation');
assert(fn.indexOf('event_finance') !== -1 && fn.indexOf('audit_log') !== -1 && fn.indexOf('rabbanit_goals') !== -1, 'admin reads cover finance, audit, and goals');
assert(fn.indexOf('rabbanit_date_availability') !== -1, 'date availability is queried');
assert(fn.indexOf('Access-Control-Allow-Origin') !== -1, 'CORS headers match the other functions');

assert(ui.indexOf('אשר ביצוע') !== -1 && ui.indexOf('ביטול') !== -1, 'UI asks for Hebrew confirmation');
assert(ui.indexOf('כמה לידים פתוחים יש היום?') !== -1, 'starter chips are in Hebrew');
assert(ui.indexOf('conversationStarted()') !== -1 && ui.indexOf('wrap.classList.add(\'hidden\')') !== -1, 'starter chips hide after the first user message');
assert(ui.indexOf('input.disabled') === -1, 'chat input stays enabled while waiting for a reply');
assert(ui.indexOf('pointerdown') !== -1 && ui.indexOf('mousedown') !== -1 && ui.indexOf('holdSendFocus') !== -1, 'send button does not steal composer focus');
assert(ui.indexOf('visualViewport') !== -1 && ui.indexOf('--ai-vvh') !== -1, 'chat layout follows the mobile visual viewport');
assert(html.indexOf('interactive-widget=resizes-content') !== -1, 'viewport resizes with the mobile keyboard');
assert(html.indexOf('100dvh') !== -1 && html.indexOf('enterkeyhint="send"') !== -1, 'mobile chat uses dynamic viewport height and a send key');
assert(data.indexOf('accessToken: accessToken') !== -1, 'frontend can send the signed-in token');
assert(html.indexOf('id="aiAssistant"') !== -1 && html.indexOf('assistant.js') !== -1, 'chat UI is mounted in the app');
try { new Function(ui); } catch (err) { throw new Error('assistant.js syntax: ' + err.message); }
assert(html.indexOf('ZoharAssistant.sync(user)') !== -1 && html.indexOf('ZoharAssistant.sync(null)') !== -1, 'assistant visibility follows sign-in');
assert(html.indexOf('id="installDismiss"') !== -1, 'install banner can be dismissed');
assert(html.indexOf('id="settingsInstallBtn"') !== -1 && html.indexOf('התקנת האפליקציה') !== -1, 'settings keeps an install action');
assert(html.indexOf('markInstallPromptSeen()') !== -1, 'entering the app hides the install banner');
assert(html.indexOf('function refreshInstallBar()') !== -1, 'install banner visibility is gated');

console.log('ai-assistant source checks passed');
