/* Talli Parking — gate screen: alerts.js

   What the signs tell the gate (Task 9). Wardens are paid to keep this
   screen open, so a driver checking in at a sign shows up here without
   anyone asking. `list` carries the unseen alerts and the ordinary
   refresh brings them; nothing here polls.

   Two kinds. A check-in is news, not a job: a quiet toast that fades by
   itself, "go and say hello". A give-up is a driver who guessed the wrong
   house twice and is standing in the street: it stays, red, until someone
   taps it, and buzzes and beeps once where the phone lets it.

   The site an alert names is the one the driver scanned or chose, so the
   plate is the part to trust and the part drawn large. Tapping an urgent
   alert opens that plate's booking when this warden has one, and
   otherwise puts the plate in the search box so it can be looked for.
 */

import { call, el, make, state, toast } from './core.js';
import { renderList } from './arrivals.js';
import { openEdit } from './booking-edit.js';
import { showTab } from './tabs.js';

// A check-in older than this is not a toast any more: a screen opened
// ten minutes later should not greet a driver who has long since parked.
var STALE_MS = 10 * 60 * 1000;
var FADE_MS = 12000;

// Alerts this page has already announced (buzzed, beeped, or toasted), and
// the quiet ones it has already let fade, so a refresh redraws without
// repeating itself.
var announced = {};
var faded = {};
// Put away on this page. A refresh already on its way when the tap landed
// still carries the alert; it must not bring the banner back.
var tappedIds = {};

function plateKey(p) { return String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

/* ------------------------------------------------------------ sound */

// Browsers keep audio shut until the person has touched the page, so the
// context is made on the first tap, key press or touch, and not before.
// An alert that arrives before that is silent but still buzzes and shows.
var audio = null;

function unlockAudio() {
  if (audio) return;
  var Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  try {
    audio = new Ctx();
    if (audio.state === 'suspended') audio.resume();
  } catch (e) { audio = null; }
}

// Armed by the first alert drawn, not at import: the module has to load
// without touching the page.
var armed = false;
function armAudio() {
  if (armed) return;
  armed = true;
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (type) {
    document.addEventListener(type, unlockAudio, { once: true, passive: true });
  });
}

function beep() {
  if (!audio) return;
  try {
    var osc = audio.createOscillator();
    var gain = audio.createGain();
    osc.type = 'square';
    osc.frequency.value = 880;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.35);
  } catch (e) { /* a screen that cannot beep still shows the alert */ }
}

function announceUrgent() {
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  beep();
}

/* ------------------------------------------------------------- draw */

export function renderAlerts() {
  var box = el('ad-alerts');
  if (!box) return;
  armAudio();
  var live = (state.alerts || []).filter(function (a) { return !tappedIds[a.id]; });
  var buzz = false;

  box.innerHTML = '';
  live.forEach(function (a) {
    if (a.urgent) {
      if (!announced[a.id]) { announced[a.id] = true; buzz = true; }
    } else {
      if (faded[a.id]) return;
      if (Date.now() - Date.parse(a.created_at) > STALE_MS) return;
      if (!announced[a.id]) {
        announced[a.id] = true;
        setTimeout(function () { faded[a.id] = true; renderAlerts(); }, FADE_MS);
      }
    }
    box.appendChild(card(a));
  });
  box.hidden = !box.childNodes.length;
  if (buzz) announceUrgent();
}

function card(a) {
  var b = make('button', 'ad-alert' + (a.urgent ? ' urgent' : ''));
  b.type = 'button';
  b.setAttribute('data-alert', a.id);
  if (a.urgent) {
    b.setAttribute('role', 'alert');
    b.appendChild(make('span', 'ad-alert-plate', a.plate));
    b.appendChild(make('span', 'ad-alert-text',
      'gave up' + (a.site ? ' at ' + a.site : '') + ' — tap to find the car'));
  } else {
    b.appendChild(make('span', 'ad-alert-text',
      a.plate + ' checked in at ' + (a.site || 'the sign') + ' — go and say hello.'));
  }
  b.addEventListener('click', function () { tapped(a); });
  return b;
}

// Put away for everyone covering the site, then act on it. The card goes
// at once: waiting on the network with a red banner still showing is how
// a second warden gets sent to the same car.
function tapped(a) {
  tappedIds[a.id] = true;
  state.alerts = (state.alerts || []).filter(function (x) { return x.id !== a.id; });
  renderAlerts();
  call('ack_alert', { alert_id: a.id }).catch(function (err) {
    // Not put away after all: the server still has it unacknowledged, so
    // the next refresh brings it back, and it must be allowed to show.
    delete tappedIds[a.id];
    if (!(state.alerts || []).some(function (x) { return x.id === a.id; })) {
      state.alerts = (state.alerts || []).concat([a]);
    }
    renderAlerts();
    toast(err.message, 'bad');
  });
  if (a.urgent) findCar(a.plate);
}

function findCar(plate) {
  var key = plateKey(plate);
  var row = (state.rows || []).filter(function (r) { return plateKey(r.vehicle_rego) === key; })[0];
  if (row) { openEdit(row); return; }
  showTab('gate');
  el('ad-search').value = plate;
  state.filter = plate;
  renderList();
}
