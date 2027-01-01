'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

var root = path.join(__dirname, '..');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
var bio = fs.readFileSync(path.join(root, 'biometric.js'), 'utf8');

assert(html.indexOf('id="lockBioPanel"') !== -1, 'lock screen has a dedicated fingerprint panel');
assert(html.indexOf('id="lockBiometric"') !== -1, 'fingerprint unlock button is present');
assert(html.indexOf('id="lockBioIcon"') !== -1, 'fingerprint icon is the lock-screen control');
assert(html.indexOf('lock-bio-only') !== -1, 'registered devices get a fingerprint-only lock screen');
assert(html.indexOf('images/meron-courtyard.jpg') !== -1, 'lock screen uses the existing Rashbi courtyard image');
assert(html.indexOf('images/zohar-logo.png') !== -1 && html.indexOf('id="lockLogo"') !== -1, 'lock screen shows the gold Zohar logo above the fingerprint');
assert(html.indexOf('#lockScreen.lock-bio-only .login-box') !== -1 && html.indexOf('background: transparent; border: 0; padding: 0;') !== -1, 'fingerprint lock has no card or dialog');
assert(html.indexOf('lock-bio-busy') !== -1, 'successful fingerprint keeps a loading animation');
assert(html.indexOf('#bootScreen { display: none !important; }') !== -1, 'lock screen does not show a separate boot spinner');
assert(html.indexOf('כניסה עם סיסמה') !== -1, 'password fallback stays on the lock screen');
assert(html.indexOf('lock-password-link') !== -1, 'fingerprint-only lock uses a subtle password text link');
assert(html.indexOf('lock-bio-busy .lock-bio-icon svg') !== -1, 'after recognition the fingerprint icon itself becomes the loader');
assert(html.indexOf('הגדרת טביעת אצבע') !== -1, 'registration prompt title is present');
assert(html.indexOf('רישום טביעת אצבע לכניסה מהירה') !== -1, 'registration prompt body is present');
assert(html.indexOf('id="bioLater"') !== -1 && html.indexOf('לא עכשיו') !== -1, 'registration can be skipped');
assert(html.indexOf('unlockWithBiometric(false)') !== -1, 'lock screen auto-starts fingerprint verification');
assert(html.indexOf('ZoharBiometric.isCancelled') !== -1, 'cancelled fingerprint prompts are handled quietly');
assert(html.indexOf('maybeOfferBiometric(user)') !== -1, 'registration is offered after entering the app');
assert(html.indexOf('bioSupported || ZoharBiometric.enabled') !== -1 || html.indexOf('!bioSupported || ZoharBiometric.enabled') !== -1, 'unsupported devices skip the fingerprint offer');
assert(html.indexOf('zohar_unlock_v1') !== -1 && html.indexOf('zohar_hidden_v1') !== -1, 'unlock and hide times persist across PWA restarts');
assert(html.indexOf('awayTooLong') !== -1, 'returning within five minutes skips the fingerprint prompt');
assert(html.indexOf('pagehide') !== -1, 'leaving the app records the hidden time');
assert(bio.indexOf('isUserVerifyingPlatformAuthenticatorAvailable') !== -1, 'platform authenticator support is checked');
assert(bio.indexOf('cancelled = true') !== -1, 'biometric cancel is marked for the UI');
assert(bio.indexOf('request.signal') !== -1, 'fingerprint prompt can be aborted for password fallback');

try { new vm.Script(bio); } catch (err) { throw new Error('biometric.js syntax: ' + err.message); }

console.log('biometric UX source checks passed');
