'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var root = path.join(__dirname, '..');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
var sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

assert(html.indexOf('id="headerShareApp"') !== -1, 'mobile header has a share action');
assert(html.indexOf('id="desktopShareApp"') !== -1, 'desktop bar has a share action');
assert(html.indexOf('id="drawerShareApp"') !== -1, 'drawer and sidebar have a share action');
assert(html.indexOf('id="settingsShareBtn"') !== -1, 'settings has a share action');
assert((html.match(/שתף אפליקציה/g) || []).length >= 4, 'share label is visible in the UI');
assert(html.indexOf("title: SHARE_TITLE") !== -1 || html.indexOf("title: 'זוהר הרשב״י — ניהול לידים'") !== -1, 'native share uses the app title');
assert(html.indexOf("SHARE_TITLE = 'זוהר הרשב״י — ניהול לידים'") !== -1, 'share title matches the requested copy');
assert(html.indexOf("SHARE_TEXT = 'קישור למערכת ניהול הלידים של זוהר הרשב״י'") !== -1, 'share text matches the requested copy');
assert(html.indexOf("window.location.origin + '/'") !== -1, 'share URL is the app origin');
assert(html.indexOf('navigator.share') !== -1, 'native share sheet is attempted first');
assert(html.indexOf("err.name === 'AbortError'") !== -1, 'cancelled native share is ignored');
assert(html.indexOf('הקישור לאפליקציה הועתק!') !== -1, 'clipboard fallback shows the Hebrew toast');
assert(html.indexOf('https://wa.me/?text=') !== -1, 'desktop fallback includes a WhatsApp share link');
assert(html.indexOf('id="shareModal"') !== -1, 'unsupported share opens a fallback modal');
assert(sw.indexOf("zohar-shell-v28") !== -1, 'service worker cache is bumped to v28');

var scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
scripts.forEach(function (block, index) {
  var source = block.replace(/^<script>/, '').replace(/<\/script>$/, '');
  try { new vm.Script(source); } catch (err) { throw new Error('inline script ' + index + ' syntax: ' + err.message); }
});
try { new vm.Script(sw); } catch (err) { throw new Error('sw.js syntax: ' + err.message); }

console.log('share app source checks passed');
