/* Talli Parking — the sign's page on the night (December release, Task 8)

   /go/<slug> is what the QR code on a site's sign opens. On a live night
   at that site, functions/_lib/site.js draws "I've parked" with a plate
   box, and this file does the rest:

   1. Check in. The plate goes to the self-check-in edge function with the
      sign's site, and the answer is drawn in place, in Andrew's words:
        checked_in   "Thanks, you're checked in ✓" and what happens next
        pick_site    "Have you parked in the right spot? Where have you
                     parked?" and every site tonight; a tap on one asks
                     again with that pick
        gave_up      "Check your booking email." and Get help
        no_booking   "No booking under that plate. Book this space now →"
      What a plate may learn is the database's decision, never this
      file's: it only shows what came back.

   2. Get help is a text to Andrew (TalliContact.smsHref, from
      assets/contact-us.js) naming the site and the plate typed, or "no
      plate". It follows the box as it is typed in.

   3. The right mode. The page is held in caches for a minute on a live
      night and five minutes otherwise, so a copy can be from before the
      night went live, or after it ended. On load this asks the database
      (with the anon key, as the server does) which night is live at this
      site; if that is not the night the copy was drawn for, it fetches
      the page again and swaps it in. It asks again when a tab left open
      comes back into view, which on a phone is hours later.
 */
(function () {
  'use strict';

  var CFG = window.TALLI;
  if (!CFG) return;

  var FN = CFG.supabaseUrl + '/functions/v1/self-check-in';
  var ANON = { apikey: CFG.anonKey, Authorization: 'Bearer ' + CFG.anonKey };

  // Andrew's wording, used as written (constraints, December release).
  var COPY = {
    checkedIn: 'Thanks, you\'re checked in ✓',
    wrongSite: 'Have you parked in the right spot? Where have you parked?',
    gaveUp: 'Check your booking email.',
    noBooking: 'No booking under that plate. ',
    book: 'Book this space now →',
    differentCar: ['Booked in a different car? ', 'Get help', ', and have your booking reference ready.'],
    courtesy: 'You may be blocking someone in. Please be courteous, come back promptly, ' +
      'and answer your phone if we call.',
  };

  function el(id) { return document.getElementById(id); }
  function attr(node, name) { return (node && node.getAttribute(name)) || ''; }
  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function report(err, extra) {
    if (window.TalliErrors) window.TalliErrors.report(err, extra);
  }

  /* --------------------------------------------------- the right mode */

  function read(path) {
    return fetch(CFG.supabaseUrl + '/rest/v1' + path, { headers: ANON }).then(function (res) {
      if (!res.ok) throw new Error('database answered ' + res.status);
      return res.json();
    });
  }

  // 04:00 in Auckland on the day after `iso`, as milliseconds: when a night
  // left live overnight stops being the night. The same cut as loadPlace
  // (functions/_lib/site.js) and self_check_in.
  function offsetAt(ms) {
    var p = {};
    new Intl.DateTimeFormat('en-NZ', {
      timeZone: 'Pacific/Auckland', hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = Number(x.value); });
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  }
  function nightOver(iso) {
    var p = {};
    new Intl.DateTimeFormat('en-NZ', {
      timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(iso)).forEach(function (x) { p[x.type] = Number(x.value); });
    var wall = Date.UTC(p.year, p.month - 1, p.day + 1, 4);
    return wall - offsetAt(wall - offsetAt(wall));
  }

  // The live night's id if the sign's site sells on it, else ''. The same
  // question loadPlace asks on the server.
  function liveHere(site) {
    return read('/event?is_live=is.true&status=in.(announced,on_sale,closed)&select=id,starts_at&limit=1')
      .then(function (rows) {
        var ev = rows && rows[0];
        if (!ev || !site || Date.now() >= nightOver(ev.starts_at)) return '';
        return read('/event_offer?event_id=eq.' + encodeURIComponent(ev.id) +
                    '&property_id=eq.' + encodeURIComponent(site) +
                    '&status=in.(confirmed,pending)&select=event_id&limit=1')
          .then(function (offers) { return offers && offers.length ? ev.id : ''; });
      });
  }

  // One fetch at a time, and never twice for the same answer: if the page
  // the server draws still disagrees with what the database said, the
  // server's copy stands rather than the page fetching itself forever.
  var refreshing = false;
  var refreshedFor = null;
  function refresh(want) {
    if (refreshing || refreshedFor === want) return;
    refreshing = true;
    refreshedFor = want;
    fetch(window.location.pathname, { cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('the page answered ' + res.status);
        return res.text();
      })
      .then(function (html) {
        var fresh = new DOMParser().parseFromString(html, 'text/html').getElementById('go-page');
        var old = el('go-page');
        if (!fresh || !old) return;
        old.parentNode.replaceChild(document.importNode(fresh, true), old);
        bind(el('go-page'));
      })
      .catch(function (err) { report(err, { context: 'go-refresh' }); })
      .finally(function () { refreshing = false; });
  }

  function checkMode() {
    var root = el('go-page');
    if (!root) return;
    liveHere(attr(root, 'data-go-site'))
      .then(function (id) { if (id !== attr(root, 'data-go-live')) refresh(id); })
      // The page as drawn stands; the server decided it a minute ago.
      .catch(function (err) { report(err, { context: 'go-mode' }); });
  }

  /* ------------------------------------------------------- check in */

  function bind(root) {
    var form = el('go-checkin');
    if (!root || !form) return;

    var slug = attr(root, 'data-go-slug');
    var helpSite = attr(root, 'data-go-street');
    var box = el('go-plate');
    var answer = el('go-answer');
    var button = el('go-checkin-submit');
    var busy = false;

    function typed() { return box.value.trim().toUpperCase(); }

    function smsHref() {
      var plate = typed();
      var body = 'Talli help at ' + helpSite + ', ' + (plate ? 'plate ' + plate : 'no plate') + ': ';
      if (window.TalliContact) return window.TalliContact.smsHref(body);
      return 'sms:' + ((CFG.contact && CFG.contact.phoneIntl) || '') + '?&body=' + encodeURIComponent(body);
    }
    function relinkHelp() {
      Array.prototype.forEach.call(document.querySelectorAll('#go-page .go-help'), function (a) {
        a.href = smsHref();
      });
    }

    function helpLink(cls, text) {
      var a = make('a', cls ? 'go-help ' + cls : 'go-help', text || 'Get help');
      a.href = smsHref();
      return a;
    }

    function fail(message) {
      var box2 = el('go-checkin-error');
      box2.textContent = message;
      box2.hidden = false;
    }

    function setBusy(on) {
      busy = on;
      button.disabled = on;
      Array.prototype.forEach.call(answer.querySelectorAll('button.go-pick'), function (b) { b.disabled = on; });
    }

    function draw(nodes) {
      answer.innerHTML = '';
      nodes.forEach(function (n) { answer.appendChild(n); });
      answer.hidden = false;
    }

    function checkedIn(site) {
      if (site) helpSite = site;
      form.hidden = true;
      var actions = el('go-actions');
      if (actions) actions.hidden = true;

      var next = make('div', 'go-next');
      next.appendChild(make('h3', 'go-next-title', 'What happens next'));
      var where = make('p', 'go-where', 'You’re parked at ');
      where.appendChild(make('strong', null, helpSite));
      where.appendChild(document.createTextNode('.'));
      next.appendChild(where);
      next.appendChild(make('p', 'go-courtesy', COPY.courtesy));
      var row = make('div', 'btn-row');
      row.appendChild(helpLink('btn btn-outline'));
      var contact = make('a', 'btn btn-outline', 'Contact us');
      contact.href = '/#contact';
      row.appendChild(contact);
      next.appendChild(row);
      draw([make('p', 'go-done', COPY.checkedIn), next]);
    }

    function pickSite(sites) {
      var picks = make('div', 'go-picks');
      (sites || []).forEach(function (s) {
        var b = make('button', 'btn btn-outline go-pick', s.label);
        b.type = 'button';
        b.setAttribute('data-slug', s.slug);
        b.addEventListener('click', function () { send(s.slug); });
        picks.appendChild(b);
      });
      draw([make('p', 'go-question', COPY.wrongSite), picks]);
    }

    function gaveUp() {
      form.hidden = true;
      var row = make('div', 'btn-row');
      row.appendChild(helpLink('btn btn-primary'));
      draw([make('p', 'go-gave-up', COPY.gaveUp), row]);
    }

    function noBooking(book) {
      var line = make('p', 'go-none', COPY.noBooking);
      if (book && book.event_id) {
        var series = attr(root, 'data-go-series');
        var a = make('a', null, COPY.book);
        a.id = 'go-book';
        a.href = series
          ? '/events/' + encodeURIComponent(series) + '?night=' + encodeURIComponent(book.event_id) +
            (book.block_id ? '&block=' + encodeURIComponent(book.block_id) : '')
          : '/book?event=' + encodeURIComponent(book.event_id);
        line.appendChild(a);
      } else {
        // Nothing to book online: sales have closed, or every space is taken.
        var close = Date.parse(attr(root, 'data-go-close'));
        line.appendChild(document.createTextNode(close && close <= Date.now()
          ? 'Online booking has closed for tonight.'
          : 'Every space is taken online tonight.'));
      }
      var small = make('p', 'go-small', COPY.differentCar[0]);
      small.appendChild(helpLink());
      small.appendChild(document.createTextNode(COPY.differentCar[2]));
      draw([line, small]);
    }

    function show(data) {
      switch (data && data.result) {
        case 'checked_in': checkedIn(data.site); break;
        case 'pick_site': pickSite(data.sites); break;
        case 'gave_up': gaveUp(); break;
        case 'no_booking': noBooking(data.book); break;
        case 'not_live':
          // The night is over (or not begun) here: the page catches up.
          draw([make('p', 'go-none', 'Check-in is not open here just now.')]);
          checkMode();
          break;
        default:
          throw new Error('self-check-in gave an answer this page does not know');
      }
    }

    function send(picked) {
      if (busy) return;
      el('go-checkin-error').hidden = true;
      var plate = box.value.trim();
      if (!plate) { fail('Type your number plate.'); box.focus(); return; }
      setBusy(true);
      var body = { slug: slug, plate: plate };
      if (picked) body.picked_slug = picked;

      fetch(FN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: CFG.anonKey, Authorization: 'Bearer ' + CFG.anonKey },
        body: JSON.stringify(body),
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; })
            .then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
        })
        .then(function (r) {
          if (!r.ok) {
            var err = new Error(r.data.error || 'Could not check you in just then. Try again?');
            if (r.status >= 500) report(err, { context: 'self-check-in', status: r.status, ref: r.data.ref });
            err.told = true;
            throw err;
          }
          show(r.data);
        })
        .catch(function (err) {
          if (!err.told) report(err, { context: 'self-check-in' });
          fail((err.told ? err.message : 'Could not check you in just then. Try again?') +
            ' If it keeps happening, use Get help.');
        })
        .finally(function () { setBusy(false); });
    }

    box.addEventListener('input', relinkHelp);
    form.addEventListener('submit', function (e) { e.preventDefault(); send(null); });
    relinkHelp();
  }

  function start() {
    var root = el('go-page');
    if (!root) return;
    bind(root);
    checkMode();
    // A phone keeps the tab: the page comes back into view hours later, or
    // from the back-forward cache, and may be on the wrong side of the night.
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkMode();
    });
    window.addEventListener('pageshow', function (e) { if (e.persisted) checkMode(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
