/* =====================================================================
   Talli Parking — booking confirmation

   Stripe redirects here the instant payment succeeds, which is usually
   before the webhook has landed and moved the booking to "paid". So the
   page reads the booking as it stands and, while it is still "held",
   quietly polls until the webhook catches up.
   ===================================================================== */
(function () {
  'use strict';

  var CFG = window.TALLI || {};
  var FN = CFG.supabaseUrl + '/functions/v1';
  var TZ = 'Pacific/Auckland';

  var POLL_EVERY_MS = 2000;
  var POLL_FOR_MS = 40000;

  var startedAt = Date.now();

  function el(id) { return document.getElementById(id); }
  function show(node) { if (node) node.hidden = false; }
  function hide(node) { if (node) node.hidden = true; }

  function money(cents) {
    var dollars = cents / 100;
    return '$' + (cents % 100 === 0 ? dollars.toFixed(0) : dollars.toFixed(2));
  }

  function fmt(iso, opts) {
    if (!iso) return null;
    var d = new Date(iso);
    if (isNaN(d)) return null;
    return d.toLocaleString('en-NZ', Object.assign({ timeZone: TZ }, opts));
  }
  function asDate(iso) {
    return fmt(iso, { weekday: 'long', day: 'numeric', month: 'long' });
  }
  function asTime(iso) {
    var s = fmt(iso, { hour: 'numeric', minute: '2-digit', hour12: true });
    return s ? s.replace(/\s/g, '').toLowerCase() : null;
  }

  function sessionId() {
    return new URLSearchParams(window.location.search).get('session_id') || '';
  }

  function problem(message) {
    hide(el('cf-loading'));
    hide(el('cf-body'));
    el('cf-problem-text').textContent = message;
    show(el('cf-problem'));
  }

  // The exact driveway the booking holds, as get-booking gives it. Nobody
  // stands at a simple site to show anyone in, so there is no "or nearby".
  function whereText(b) {
    var w = b.where;
    var addr = w && w.address ? w.address : (b.property ? b.property.address : null);
    return addr ? String(addr).split(',')[0] : null;
  }

  // Eden Park's own conditions of entry: what can come through the gates,
  // which differs for a concert and for sport. The same two addresses as
  // the series page (functions/_lib/site.js, EDEN_PARK_CONDITIONS); a unit
  // test holds the two to each other.
  var EDEN_PARK_CONDITIONS = {
    concert: 'https://edenpark.co.nz/conditions-of-entry/conditions-of-entry-concerts/',
    any: 'https://edenpark.co.nz/conditions-of-entry/',
  };

  function renderConditions(ev) {
    var li = el('cf-conditions');
    if (!li) return;
    var series = (ev && ev.series) || {};
    var venue = String((ev && ev.venue) || series.venue || 'Eden Park');
    if (!ev || !/eden park/i.test(venue)) { hide(li); return; }
    var concert = series.kind === 'concert';
    li.innerHTML = '';
    li.appendChild(document.createTextNode('Check Eden Park’s '));
    var a = document.createElement('a');
    a.href = concert ? EDEN_PARK_CONDITIONS.concert : EDEN_PARK_CONDITIONS.any;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'conditions of entry' + (concert ? ' for concerts' : '');
    li.appendChild(a);
    li.appendChild(document.createTextNode(' — what you can bring through the gates, and what you can’t.'));
    show(li);
  }

  function row(label, value) {
    if (!value) return null;
    var wrap = document.createElement('div');
    wrap.className = 'cf-row';
    var k = document.createElement('span');
    k.className = 'cf-row-key';
    k.textContent = label;
    var v = document.createElement('span');
    v.className = 'cf-row-val';
    v.textContent = value;
    wrap.appendChild(k);
    wrap.appendChild(v);
    return wrap;
  }

  // Named on the page so they know to ask for them — and know they are not
  // paying twice.
  function renderExtras(lines) {
    var box = el('cf-extras');
    var list = el('cf-extras-list');
    list.innerHTML = '';
    if (!lines.length) {
      hide(box);
      return;
    }
    lines.forEach(function (line) {
      var li = document.createElement('li');
      li.textContent = line.qty > 1 ? line.name + ' \u00d7 ' + line.qty : line.name;
      list.appendChild(li);
    });
    show(box);
  }

  function render(b) {
    var settled = b.status === 'paid' || b.status === 'checked_in';

    el('cf-headline').textContent = settled
      ? 'You’re booked in.'
      : 'Payment received.';
    el('cf-sub').textContent = settled
      ? 'We’ve saved you a spot. Here are the details — screenshot this page.'
      : 'We’re just confirming your spot. This page will update on its own.';

    el('cf-reference').textContent = b.reference;

    // "On the night" names the actual place, not a hardcoded house.
    // Directions to the block they booked: its /go/ page (plan A4), the
    // one its Locate Us card opens. Never the Paice Ave default.
    var go = b.property && ((b.property.block && b.property.block.slug) || b.property.slug);
    var directions = el('cf-directions');
    if (directions && go) {
      directions.href = '/go/' + encodeURIComponent(go);
    }

    // The rating form, tied to this booking: the server takes the site
    // the car was actually at, and the night, from the session.
    var rate = el('cf-rate');
    if (rate && sessionId()) {
      rate.href = 'index.html?s=' + encodeURIComponent(sessionId()) + '#rate';
    }

    // "Text Andrew", with the booking already in the message so nobody
    // has to be asked which car they are. On the day of the event (from
    // six hours before it starts until six after) it is the main button,
    // because that is when it is needed.
    var textLink = el('cf-text');
    if (textLink && window.TalliContact) {
      textLink.href = window.TalliContact.smsHref(
        'Talli booking ' + b.reference + (b.vehicle_rego ? ', plate ' + b.vehicle_rego : '') + ': ');
      var starts = b.event && Date.parse(b.event.starts_at);
      var hours = starts ? (Date.now() - starts) / 3600000 : null;
      var onTheNight = hours !== null && hours > -6 && hours < 6;
      textLink.classList.toggle('btn-primary', onTheNight);
      textLink.classList.toggle('btn-outline', !onTheNight);
    }

    var come = el('cf-come-to');
    if (come && whereText(b)) {
      come.textContent = 'Come to ' + whereText(b) + '.';
    }
    // The arrival and courtesy lines are the server's, the same words as
    // the confirmation email (supabase/functions/_shared/confirmation-copy.ts).
    var arrive = el('cf-arrive');
    if (arrive && b.arrival_line) {
      arrive.textContent = b.arrival_line;
      show(arrive);
    }
    var courtesy = el('cf-courtesy');
    if (courtesy && b.courtesy) {
      courtesy.textContent = b.courtesy;
      show(courtesy);
    }

    // Only where they are true: a marshal in an area with several
    // driveways, extras at a site that sells them (the server says which).
    var marshal = el('cf-marshal');
    if (marshal) { if (b.sites_in_area > 1) show(marshal); else hide(marshal); }
    var extrasLine = el('cf-extras-line');
    if (extrasLine) { if (b.sells_extras === true) show(extrasLine); else hide(extrasLine); }

    renderConditions(b.event);

    var details = el('cf-details');
    details.innerHTML = '';

    var parts = String(b.tier_label || '').split(/\s+—\s+/);

    [
      row('Event', b.event ? b.event.name : null),
      row('Date', b.event ? asDate(b.event.starts_at) + ', ' + asTime(b.event.starts_at) : null),
      row('Spot', parts[0]),
      row('Where', whereText(b)),
      row(
        'Arrive',
        b.arrival_from && b.arrival_until
          ? 'between ' + asTime(b.arrival_from) + ' and ' + asTime(b.arrival_until)
          : null
      ),
      row('Vehicle', b.vehicle_rego),
      // Only appears if they told us. Saying it back is how they know the
      // marshal already has it, without having to raise it on the night.
      row('Low car', b.vehicle_low_clearance ? 'Noted — we’ll keep you off the steep entry' : null),
      // Named separately from the total, because a line the customer can see
      // on their bank statement should be a line they can see here.
      row('Card surcharge', b.surcharge_cents ? money(b.surcharge_cents) : null),
      row('Paid', b.amount_cents != null
        ? money(b.amount_cents + (b.addons_cents || 0) + (b.surcharge_cents || 0))
        : null),
    ].forEach(function (r) { if (r) details.appendChild(r); });

    renderExtras(b.addons || []);

    var pending = el('cf-pending');
    if (settled) hide(pending); else show(pending);

    hide(el('cf-loading'));
    hide(el('cf-problem'));
    show(el('cf-body'));

    return settled;
  }

  function load() {
    var id = sessionId();
    if (!id) {
      problem(
        'We couldn’t tell which booking this is. If you’ve paid, check your ' +
        'email for the Stripe receipt, or get in touch and we’ll find you.'
      );
      return;
    }

    fetch(FN + '/get-booking', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CFG.anonKey,
        Authorization: 'Bearer ' + CFG.anonKey,
      },
      body: JSON.stringify({ session_id: id }),
    })
      .then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, data: data }; });
      })
      .then(function (result) {
        if (!result.ok) throw new Error(result.data.error || 'Could not load that booking.');

        var settled = render(result.data);
        if (!settled && Date.now() - startedAt < POLL_FOR_MS) {
          setTimeout(load, POLL_EVERY_MS);
        }
      })
      .catch(function (err) {
        // A booking that has not been written yet reads as missing. Keep
        // trying for a while before telling the customer anything worrying.
        if (Date.now() - startedAt < POLL_FOR_MS) {
          setTimeout(load, POLL_EVERY_MS);
          return;
        }
        // Someone who has just paid cannot see their booking. Whatever the
        // status, that is worth a line in the log: it is the worst moment
        // in the whole flow to be left wondering.
        if (window.TalliErrors) {
          window.TalliErrors.report(err, { kind: 'handled', context: 'get-booking: gave up waiting' });
        }
        problem(err.message);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
