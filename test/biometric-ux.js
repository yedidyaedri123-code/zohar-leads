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
assert(html.indexOf('id="lockBioIcon"') !== -1, 'fingerprint icon remains for the non-biometric lock card');
assert(html.indexOf('lock-bio-only') !== -1, 'registered devices get a fingerprint-only lock screen');
assert(html.indexOf('images/meron-courtyard.jpg') !== -1, 'lock screen uses the existing Rashbi courtyard image');
assert(html.indexOf('images/zohar-logo.png') !== -1 && html.indexOf('id="lockLogo"') !== -1, 'lock screen shows the gold Zohar logo');
assert(html.indexOf('#lockScreen.lock-bio-only .lock-bio-icon { display: none; }') !== -1, 'biometric lock hides the in-app fingerprint icon');
assert(html.indexOf('id="lockSpinner"') !== -1, 'after recognition a gold spinner is shown');
assert(html.indexOf("lockScreen').addEventListener('click'") !== -1, 'tapping the lock image retries the biometric prompt');
assert(html.indexOf('#lockScreen.lock-bio-only .login-box') !== -1 && html.indexOf('background: transparent; border: 0; padding: 0;') !== -1, 'fingerprint lock has no card or dialog');
assert(html.indexOf('lock-bio-busy') !== -1, 'successful fingerprint keeps a loading animation');
assert(html.indexOf('#bootScreen { display: none !important; }') !== -1, 'lock screen does not show a separate boot spinner');
assert(html.indexOf('boot-card') === -1 && html.indexOf('טוען...') === -1, 'the blue loading card is removed');
assert(html.indexOf('@keyframes lockLogoEmerge') !== -1, 'the gold logo animates out of the arch');
assert(html.indexOf('prefers-reduced-motion: reduce') !== -1, 'logo motion respects reduced motion');
assert(html.indexOf('--arch-x') !== -1 && html.indexOf('722 * scale') !== -1, 'logo start is aligned to the courtyard arch');
assert(html.indexOf('1.8s') !== -1, 'logo motion lasts under two seconds');
assert(html.indexOf('will-change: transform, opacity') !== -1, 'logo motion stays on transform and opacity');
assert(html.indexOf('logo.decode') !== -1, 'logo image is decoded before the motion starts');
assert(html.indexOf('ease-out') !== -1, 'logo motion uses one ease-out run');
assert(html.indexOf('promptBiometricAfterLogo') !== -1, 'the fingerprint prompt waits until the logo motion finishes');
assert(html.indexOf('כניסה עם סיסמה') !== -1, 'password fallback stays on the lock screen');
assert(html.indexOf('lock-password-link') !== -1, 'fingerprint-only lock uses a subtle password text link');
assert(html.indexOf('lock-bio-busy .lock-spinner') !== -1, 'after recognition only the gold spinner is shown');
assert(html.indexOf('הגדרת טביעת אצבע') !== -1, 'registration prompt title is present');
assert(html.indexOf('רישום טביעת אצבע לכניסה מהירה') !== -1, 'registration prompt body is present');
assert(html.indexOf('id="bioLater"') !== -1 && html.indexOf('לא עכשיו') !== -1, 'registration can be skipped');
assert(html.indexOf('unlockWithBiometric(false)') !== -1, 'lock screen auto-starts fingerprint verification');
assert(html.indexOf('ZoharBiometric.isCancelled') !== -1, 'cancelled fingerprint prompts are handled quietly');
assert(html.indexOf('maybeOfferBiometric(user)') !== -1, 'registration is offered after entering the app');
assert(html.indexOf('bioSupported || ZoharBiometric.enabled') !== -1 || html.indexOf('!bioSupported || ZoharBiometric.enabled') !== -1, 'unsupported devices skip the fingerprint offer');
assert(html.indexOf('localStorage.setItem(UNLOCK_KEY') === -1 && html.indexOf("localStorage.setItem('zohar_unlock_v1'") === -1, 'unlock time is not persisted across cold starts');
assert(html.indexOf('var unlockedAt = 0') !== -1, 'unlock time lives only for the current page session');
assert(html.indexOf('awayTooLong') !== -1, 'returning within five minutes skips the fingerprint prompt');
assert(html.indexOf('visibilitychange') !== -1, 'background return uses the in-session grace timer');
assert(html.indexOf('pagehide') !== -1, 'leaving the app records the hidden time');
assert(html.indexOf("localStorage.removeItem('zohar_unlock_v1')") !== -1, 'old persisted unlock stamps are cleared on load');
assert(bio.indexOf('isUserVerifyingPlatformAuthenticatorAvailable') !== -1, 'platform authenticator support is checked');
assert(bio.indexOf('cancelled = true') !== -1, 'biometric cancel is marked for the UI');
assert(bio.indexOf('request.signal') !== -1, 'fingerprint prompt can be aborted for password fallback');

try { new vm.Script(bio); } catch (err) { throw new Error('biometric.js syntax: ' + err.message); }

console.log('biometric UX source checks passed');
