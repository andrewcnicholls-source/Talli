/* =====================================================================
   Talli Parking — booking flow (plan A3: a shopping catalogue)

   Night → block → type of space → details → checkout, revealed one step
   at a time. The type is a filter over the blocks (Standard / Priority /
   Valet chips, Standard first), so a block card always shows the price
   and what is left for the type being looked at. The last step posts to
   the create-checkout edge function, which holds a real space before it
   ever talks to Stripe, and hands back a Checkout URL to redirect to.

   Two pages run this file:
     /events/<slug>  a series page. The nights are on the page already
                     (rendered on the server); tapping one opens the flow
                     under them. ?night=<id> chooses one on arrival.
     /book           every night on sale, listed here. An old link,
                     /book?event=<id>, is sent to that night's series page
                     with the night chosen.

   "Sold out online" is not sold out (plan § 3.3): when the website's
   share of a type is gone but the gate still holds some, the card says
   walk-ups are possible on the night, with the block's address. It never
   says how many — the view only carries a yes/no.

   No price is ever sent from here. The browser names a tier and, if they
   want them, a few extras; the database decides what all of that costs.
   The totals shown on this page are a preview, not the invoice.
   ===================================================================== */
(function () {
  'use strict';

  var CFG = window.TALLI || {};
  var REST = CFG.supabaseUrl + '/rest/v1';
  var FN = CFG.supabaseUrl + '/functions/v1';
  var TZ = 'Pacific/Auckland';
  var HEADLINE = CFG.headlineTiers || [];

  var state = {
    event: null,
    rows: [],        // v_site_tier_availability for the chosen night: one per driveway and type
    pins: [],        // v_event_site_map for the chosen night
    type: null,      // the type chip that is on: 'standard', 'priority', …, or 'all'
    open: null,      // under 'all': the driveway (property id) whose card is open at its types
    site: null,      // the driveway row chosen, for the type that is on
    tier: null,      // that same row, once chosen: what is being bought
    extras: [],      // the catalogue, as the database has it
    picked: {},      // code -> quantity
    interestEvent: null,
    submitting: false,
    // Basis points. 400 = 4%. Read from the database, because the number on
    // this page and the number Stripe charges have to be the same number.
    surchargeBps: 0,
  };

  /* ---------------------------------------------------------------- utils */

  function el(id) { return document.getElementById(id); }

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

  var asDate = function (iso) {
    return fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  var asTime = function (iso) {
    return fmt(iso, { hour: 'numeric', minute: '2-digit', hour12: true })
      .replace(/\s/g, '')
      .toLowerCase();
  };

  function text(node, value) { node.textContent = value; return node; }

  // Mirrors addon_price_cents() in the database so the page can show a running
  // total. The database still does the sum that gets charged — this one only
  // has to be right enough to be honest on screen.
  function extraTotal(item, qty) {
    if (qty <= 0) return 0;
    if (!item.bundle_qty || !item.bundle_price_cents) return item.price_cents * qty;
    return Math.min(
      item.price_cents * qty,
      Math.floor(qty / item.bundle_qty) * item.bundle_price_cents +
        (qty % item.bundle_qty) * item.price_cents
    );
  }

  // "$3 each, or 2 for $5" — the same sentence as the sign in the driveway.
  function extraPriceLine(item) {
    var each = money(item.price_cents) + ' each';
    return item.bundle_qty
      ? each + ', or ' + item.bundle_qty + ' for ' + money(item.bundle_price_cents)
      : each;
  }

  // A block that sells no extras has no extras step, and whatever was
  // picked for another block is not part of this order: the database
  // refuses extras at such a site (EXTRAS_NOT_HERE).
  function extrasHere() {
    return !!(state.tier && state.tier.sells_extras);
  }

  function pickedList() {
    if (!extrasHere()) return [];
    return state.extras
      .map(function (item) {
        return { item: item, qty: state.picked[item.code] || 0 };
      })
      .filter(function (line) { return line.qty > 0; });
  }

  function extrasTotal() {
    return pickedList().reduce(function (sum, line) {
      return sum + extraTotal(line.item, line.qty);
    }, 0);
  }

  // Mirrors card_surcharge_cents() in the database. Online is always a card
  // payment, so this applies to every booking made on this page — on the
  // whole order, extras included, because that is what the card costs us.
  function surchargeOn(baseCents) {
    if (!state.surchargeBps) return 0;
    return Math.round(baseCents * state.surchargeBps / 10000);
  }

  function make(tag, className, content) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    if (content != null) n.textContent = content;
    return n;
  }

  function show(node) { node.hidden = false; }

  // Bring a heading to just under the top bar (style.css keeps the bar's
  // height and a little white space clear) — and keep it there while the
  // page fills in underneath: the areas, the map and the pictures arrive
  // after the jump, and until they do the page may be too short to bring
  // the heading up. Stops the moment they scroll themselves, or after a few
  // seconds; a newer jump replaces it.
  var landing = null;

  function land(node) {
    if (landing) landing.stop();
    var done = false;
    var ro = null;
    function stop() {
      done = true;
      if (ro) ro.disconnect();
    }
    function go() { if (!done) node.scrollIntoView({ block: 'start' }); }
    ['wheel', 'touchstart', 'keydown'].forEach(function (type) {
      window.addEventListener(type, stop, { once: true, passive: true });
    });
    go();
    if (window.ResizeObserver) {
      ro = new ResizeObserver(go);
      ro.observe(document.body);
    }
    setTimeout(stop, 3000);
    landing = { stop: stop };
  }

  function reveal(node) {
    show(node);
    // Let the browser paint the newly shown step before scrolling to it.
    requestAnimationFrame(function () { land(node); });
  }

  function fail(message) {
    var box = el('bk-error');
    text(box, message);
    show(box);
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function clearError() { el('bk-error').hidden = true; }

  /* ------------------------------------------------------------ transport */

  // A request that broke (5xx) or never arrived goes to the log as well as
  // to the customer — see assets/talli-errors.js. Guarded, because a page
  // that failed to load that script must still take a booking.
  function failed(context, status, data, err) {
    if (window.TalliErrors) window.TalliErrors.failed(context, status, data, err);
  }

  function read(path) {
    var what = 'read ' + path.split('?')[0];
    return fetch(REST + path, {
      headers: { apikey: CFG.anonKey, Authorization: 'Bearer ' + CFG.anonKey },
    }).then(function (res) {
      if (!res.ok) {
        failed(what, res.status);
        throw new Error('Could not reach the booking system (' + res.status + ')');
      }
      return res.json();
    }, function (err) {
      failed(what, 0, null, err);
      throw err;
    });
  }

  /* ---------------------------------------------------- the card surcharge */

  // One row, world-readable, and deliberately so: the surcharge is itemised
  // before anyone commits to paying it, which means the browser needs it.
  function loadSurcharge() {
    read('/payment_setting?select=card_surcharge_bps&limit=1')
      .then(function (rows) {
        state.surchargeBps = (rows && rows[0] && rows[0].card_surcharge_bps) || 0;
        // Not announced in step 2 (Andrew, 14 Nov): the surcharge is its own
        // line in the summary before payment, which is where it means
        // something, and the sign in the driveway is not to be relied on.
        if (state.tier) paintSummary();
      })
      .catch(function () {
        // Better to show the sign price and let Stripe present the surcharge
        // than to block a booking over a settings row that would not load.
        state.surchargeBps = 0;
      });
  }

  /* --------------------------------------------------------- step 1: event */

  function loadEvents() {
    var list = el('bk-events');
    read(
      '/event?status=in.(on_sale,announced)&order=starts_at.asc' +
      '&select=id,name,venue,starts_at,gates_open_at,online_sales_close_at,status'
    )
      .then(function (events) {
        var now = Date.now();

        var listed = events
          .filter(function (e) { return new Date(e.starts_at) > now; })
          .map(function (e) {
            // Sales close before kick-off. Past that the fixture is still worth
            // showing — people do turn up on the night — but it cannot be booked.
            var closed = !!e.online_sales_close_at &&
                         new Date(e.online_sales_close_at) <= now;
            e.sellable = e.status === 'on_sale' && !closed;
            e.closed = closed;
            return e;
          });

        list.innerHTML = '';

        if (!listed.length) {
          list.appendChild(
            make(
              'p',
              'bk-empty',
              'Nothing on the calendar just now. We take arrivals on the night ' +
              'as well — come to one of our parking addresses and ask the warden.'
            )
          );
          return;
        }

        listed.forEach(function (ev) { list.appendChild(eventCard(ev)); });
        preselect(listed);
      })
      .catch(function (err) {
        list.innerHTML = '';
        list.appendChild(make('p', 'bk-empty', err.message));
      });
  }

  function param(name) {
    try { return new URLSearchParams(window.location.search).get(name); } catch (e) { return null; }
  }

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // /book?event=<id> is the old way in, from emails and links already out
  // there. The flow lives on the series page now, so send them there with
  // the night chosen. Resolves true when the browser is on its way; false
  // (an unknown night, or the series cannot be read) leaves them here,
  // where the same night is chosen from the list as before.
  function sendToSeries(id) {
    if (!id || !UUID.test(id)) return Promise.resolve(false);
    return read('/event?id=eq.' + encodeURIComponent(id) +
                '&status=in.(on_sale,announced)&select=id,event_series(slug)&limit=1')
      .then(function (rows) {
        var slug = rows && rows[0] && rows[0].event_series && rows[0].event_series.slug;
        if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return false;
        window.location.replace('/events/' + slug + '?night=' + encodeURIComponent(id));
        return true;
      })
      .catch(function () { return false; });
  }

  // A night chosen on arrival, exactly as if they had tapped it: a bookable
  // one goes on to the blocks, any other opens "tell me". An id that is not
  // in the list — gone, or never real — changes nothing.
  function preselect(listed) {
    var wanted = param('event');
    if (!wanted) return;
    var ev = listed.filter(function (e) { return e.id === wanted; })[0];
    if (!ev) return;
    if (!ev.sellable) { openInterest(ev); return; }
    var radio = document.querySelector('input[name="bk-event"][value="' + ev.id + '"]');
    if (radio) radio.checked = true;
    chooseEvent(ev);
  }

  /* ------------------------------------------ step 1 on a series page */

  // The nights are already on the page, rendered on the server with what
  // a night is and whether it is on sale. Each carries its id and state in
  // data attributes; "Book parking" opens the flow underneath instead of
  // leaving the page.
  function nightFrom(li) {
    var state = li.getAttribute('data-night-state');
    return {
      id: li.getAttribute('data-night-id'),
      name: li.getAttribute('data-night-name'),
      starts_at: li.getAttribute('data-night-starts'),
      sellable: state === 'on_sale',
      closed: state === 'closed',
    };
  }

  function bindNights(list) {
    var items = Array.prototype.slice.call(list.querySelectorAll('[data-night-id]'));
    items.forEach(function (li) {
      var go = li.querySelector('.ev-night-go');
      if (!go) return;
      go.addEventListener('click', function (e) {
        e.preventDefault();
        pickNight(items, li, true);
      });
    });

    var wanted = param('night');
    var li = wanted && items.filter(function (x) {
      return x.getAttribute('data-night-id') === wanted;
    })[0];
    if (li) { pickNight(items, li, false); return; }

    // One night on sale (Robbie Williams has one): that is the one they
    // want, so the flow opens on it without a tap — quietly. The page stays
    // where the link put it, at 01 Pick your night, and the parking is
    // straight underneath.
    var onSale = items.filter(function (x) { return x.getAttribute('data-night-state') === 'on_sale'; });
    if (!wanted && onSale.length === 1) pickNight(items, onSale[0], false, true);
  }

  function pickNight(items, li, tapped, quiet) {
    var ev = nightFrom(li);
    if (!ev.sellable) { openInterest(ev); return; }
    items.forEach(function (x) { x.classList.toggle('is-chosen', x === li); });
    // The address bar names the night, so a shared link opens it again.
    if (tapped && window.history && history.replaceState) {
      try { history.replaceState(null, '', '?night=' + encodeURIComponent(ev.id)); } catch (e) { /* cosmetic */ }
    }
    chooseEvent(ev, quiet);
  }

  // People pick a night, not an opponent — you go to support your team, and the
  // date is the thing you have to fit around. So the date leads, big enough to
  // read at a glance, and the fixture sits beside it.
  function eventCard(ev) {
    var d = new Date(ev.starts_at);
    var row = make(ev.sellable ? 'label' : 'button',
      'bk-fixture' + (ev.sellable ? '' : ' is-unsellable'));

    if (ev.sellable) {
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'bk-event';
      input.value = ev.id;
      input.className = 'bk-radio bk-radio-fixture';
      input.addEventListener('change', function () { chooseEvent(ev); });
      row.appendChild(input);
    } else {
      row.type = 'button';
      row.addEventListener('click', function () { openInterest(ev); });
    }

    var date = make('span', 'bk-date');
    date.appendChild(make('span', 'bk-date-dow', fmt(ev.starts_at, { weekday: 'short' })));
    date.appendChild(make('span', 'bk-date-day', String(d.getDate())));
    date.appendChild(make('span', 'bk-date-mon', fmt(ev.starts_at, { month: 'short' })));
    row.appendChild(date);

    var body = make('span', 'bk-fixture-body');
    body.appendChild(make('span', 'bk-card-title', ev.name));
    body.appendChild(make('span', 'bk-card-meta',
      asTime(ev.starts_at) + (ev.venue ? ' · ' + ev.venue : '')));

    if (!ev.sellable) {
      body.appendChild(make('span', 'bk-fixture-tag',
        ev.closed ? 'Online booking closed — tap to ask'
                  : 'Not bookable yet — tap to be told first'));
    }
    row.appendChild(body);

    return row;
  }

  /* ------------------------------------------------- interest in a fixture */

  function openInterest(ev) {
    state.interestEvent = ev;
    text(el('bk-interest-name'), ev.name);
    text(el('bk-interest-when'), asDate(ev.starts_at) + ' · ' + asTime(ev.starts_at));
    text(el('bk-interest-lead'), ev.closed
      ? 'Online booking has closed for this one. Leave your email and we\u2019ll let ' +
        'you know if a space frees up — or just come along on the night and ask a Talli warden.'
      : 'We haven\u2019t set prices for this one yet. Leave your email and you\u2019ll be ' +
        'the first to know when it opens.');
    el('bk-interest-error').hidden = true;
    el('bk-interest-done').hidden = true;
    el('bk-interest-form').hidden = false;
    el('bk-interest-form').reset();
    el('bk-interest').hidden = false;
  }

  function submitInterest(e) {
    e.preventDefault();
    var form = el('bk-interest-form');
    var button = el('bk-interest-submit');
    button.disabled = true;
    el('bk-interest-error').hidden = true;

    fetch(FN + '/register-interest', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CFG.anonKey,
        Authorization: 'Bearer ' + CFG.anonKey,
      },
      body: JSON.stringify({
        event_id: state.interestEvent.id,
        email: form.interestemail.value.trim(),
        name: form.interestname.value.trim() || null,
      }),
    })
      .then(function (res) {
        return res.json().then(function (d) { return { ok: res.ok, status: res.status, data: d }; });
      })
      .then(function (result) {
        if (!result.ok) {
          failed('register-interest', result.status, result.data);
          throw new Error(result.data.error || 'That did not work.');
        }
        el('bk-interest-form').hidden = true;
        text(el('bk-interest-done'), result.data.already
          ? 'You\u2019re already on the list for this one — we\u2019ll be in touch.'
          : 'Done. We\u2019ll email you the moment this one opens.');
        el('bk-interest-done').hidden = false;
      })
      .catch(function (err) {
        var box = el('bk-interest-error');
        text(box, err.message);
        box.hidden = false;
      })
      .finally(function () { button.disabled = false; });
  }

  function chooseEvent(ev, quiet) {
    var sameNight = state.event && state.event.id === ev.id;
    state.event = ev;
    state.tier = null;
    state.site = null;
    state.open = null;
    state.shown = null;
    if (!sameNight) state.rows = [];
    el('bk-details').hidden = true;
    el('bk-extras-step').hidden = true;
    clearError();

    text(el('bk-tier-event'), ev.name + ' · ' + asDate(ev.starts_at));
    if (quiet) show(el('bk-tiers-step'));
    else reveal(el('bk-tiers-step'));
    loadNight(ev.id);
  }

  /* ------------------------------------------- step 2: block and type */

  function loadNight(eventId) {
    var cards = el('bk-blocks');
    cards.innerHTML = '';
    el('bk-types').innerHTML = '';
    cards.appendChild(make('p', 'bk-empty', 'Loading options…'));

    loadMap(eventId);

    read(
      // One row per driveway and type: a customer books the driveway
      // (Andrew, 11 Dec), not "this address or within 100m".
      '/v_site_tier_availability?event_id=eq.' + encodeURIComponent(eventId) +
      '&select=*,site_id:property_id' +
      '&order=block_sort.asc,is_anchor.desc,site_name.asc,sort_order.asc'
    )
      .then(function (rows) {
        // A slow answer for a night they have since moved off is dropped.
        if (!state.event || state.event.id !== eventId) return;
        // Nothing on sale online and nothing held for the gate is not shown at
        // all: no card, no map area, no chip. A walk-up space still counts,
        // so its "sold out online, walk-ups" card stays.
        state.rows = (rows || []).filter(function (r) {
          return r.spots_left > 0 || r.walk_ups_on_the_night;
        });
        var types = typesIn(state.rows);
        if (!types.length) {
          cards.innerHTML = '';
          cards.appendChild(make('p', 'bk-empty',
            'Nothing is on sale for this night yet. We take arrivals on the night ' +
            'as well — come to one of our parking addresses and ask the warden.'));
          return;
        }
        // Keep the chip they had on, if this night sells it; else "All"
        // (Andrew, 14 Nov: start from every type), else the only type.
        var codes = types.map(function (t) { return t.code; });
        if (types.length > 1) codes.push(ALL);
        if (codes.indexOf(state.type) === -1) {
          state.type = types.length > 1 ? ALL : codes[0];
        }
        renderTypes(types);
        // 86 Pace is selected to begin with, so the map is never a blank
        // prompt; tapping another area on the map moves the selection.
        if (state.open == null) state.open = wantedSiteId(rowsOfType()) || defaultSiteId(rowsOfType());
        renderBlocks();
      })
      .catch(function (err) {
        cards.innerHTML = '';
        cards.appendChild(make('p', 'bk-empty', err.message));
      });
  }

  // The types this night sells, in the running order of the config's
  // headline list (Standard, Priority, Valet), then any others by the
  // database's sort order. One entry per code, whatever the block.
  function typesIn(rows) {
    var seen = {};
    var out = [];
    rows.forEach(function (r) {
      if (seen[r.code]) return;
      seen[r.code] = true;
      out.push({ code: r.code, label: r.label, sort: r.sort_order });
    });
    var rank = function (t) {
      var i = HEADLINE.indexOf(t.code);
      return i === -1 ? HEADLINE.length + (t.sort || 0) : i;
    };
    return out.sort(function (a, b) { return rank(a) - rank(b); });
  }

  // The "All" chip: every type at once. Each area is shown once, at the
  // cheapest type it still sells online ("from $X"), and opens to show
  // its types. Only offered when the night sells more than one type.
  var ALL = 'all';

  // The rows for the chip that is on. With "All", one row per area: the
  // cheapest type still for sale online there, or — when it has nothing
  // left online — its first type, so the card can say sold out.
  function rowsOfType() {
    if (state.type !== ALL) {
      return state.rows.filter(function (r) { return r.code === state.type; });
    }
    var bySite = {};
    var order = [];
    state.rows.forEach(function (r) {
      var best = bySite[r.site_id];
      if (!best) { bySite[r.site_id] = r; order.push(r.site_id); return; }
      var open = r.spots_left > 0;
      var bestOpen = best.spots_left > 0;
      if ((open && !bestOpen) || (open === bestOpen && r.price_cents < best.price_cents)) {
        bySite[r.site_id] = r;
      }
    });
    return order.map(function (id) { return bySite[id]; });
  }

  function siteRows(siteId) {
    return state.rows.filter(function (r) { return r.site_id === siteId; });
  }

  // The area a visitor starts on: 86 Paice Ave, Talli's own driveway. Matched
  // on the address, so it follows the data. Anywhere else they tap on the
  // map, and that is the one that is open instead.
  function defaultSiteId(rows) {
    var home = rows.filter(function (r) { return /^\s*86\s+pai?ce\b/i.test(r.address || ''); })[0];
    return home ? home.site_id : null;
  }

  // ?night=<id>&site=<id>, or &block=<id> from a sign's "Book this space
  // now" (/go/<slug>): that driveway starts open instead, on that night, if
  // the night sells it. A block names its anchor, or else its first driveway.
  function wantedSiteId(rows) {
    if (!state.event || state.event.id !== param('night')) return null;
    var site = param('site');
    if (site && UUID.test(site) && rows.some(function (r) { return r.site_id === site; })) return site;
    var block = param('block');
    if (!block || !UUID.test(block)) return null;
    var inBlock = rows.filter(function (r) { return r.block_id === block; });
    var pick = inBlock.filter(function (r) { return r.is_anchor; })[0] || inBlock[0];
    return pick ? pick.site_id : null;
  }

  // Every type one area sells tonight, in the chips' order.
  function rowsOfArea(siteId) {
    var rank = {};
    typesIn(state.rows).forEach(function (t, i) { rank[t.code] = i; });
    return state.rows
      .filter(function (r) { return r.site_id === siteId; })
      .sort(function (a, b) { return rank[a.code] - rank[b.code]; });
  }

  // The chips: "All" when there is a choice, then one per type, Standard
  // first. They filter; they do not choose anything. Picking a block (and,
  // under "All", a type within it) is what moves the booking on.
  function renderTypes(types) {
    var box = el('bk-types');
    box.innerHTML = '';
    if (types.length > 1) types = [{ code: ALL, label: 'All' }].concat(types);
    types.forEach(function (t) {
      var chip = make('label', 'bk-chip');
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'bk-type';
      input.value = t.code;
      input.className = 'bk-chip-input';
      input.checked = t.code === state.type;
      input.addEventListener('change', function () { chooseType(t.code); });
      chip.appendChild(input);
      chip.appendChild(make('span', 'bk-chip-name', splitLabel(t.label).name));
      // The cheapest of this type still for sale online, so Standard,
      // Priority and Valet can be compared with the map on one screen
      // before an area is picked.
      var from = t.code === ALL ? null : cheapest(t.code);
      if (from != null) {
        var ofType = state.rows.filter(function (r) { return r.code === t.code; });
        chip.appendChild(make('span', 'bk-chip-price', plus(from, dearerOnSale(ofType, from))));
      }
      box.appendChild(chip);
    });
    paintTypeNote();
  }

  // "$30+" only when something dearer is still for sale online among
  // these rows: the price is the cheapest, and there is more to pay. A
  // type or area with one price to it is just "$40".
  function plus(cents, dearer) { return money(cents) + (dearer ? '+' : ''); }

  function dearerOnSale(rows, cents) {
    return rows.some(function (r) { return r.spots_left > 0 && r.price_cents > cents; });
  }

  function cheapest(code) {
    var best = null;
    state.rows.forEach(function (r) {
      if (r.code !== code || r.spots_left <= 0) return;
      if (best === null || r.price_cents < best) best = r.price_cents;
    });
    return best;
  }

  function chooseType(code) {
    if (code === state.type) return;
    state.type = code;
    state.open = defaultSiteId(rowsOfType());
    state.shown = null;
    // A bubble's zoom was for the last type: back to the whole night.
    fittedPins = null;
    // A block chosen for another type is no longer the thing being bought.
    if (state.tier) {
      state.tier = null;
      state.site = null;
      el('bk-details').hidden = true;
      el('bk-extras-step').hidden = true;
    }
    paintTypeNote();
    renderBlocks();
    if (state.pins.length) drawMap(el('bk-map'), state.pins);
  }

  // What the type on means, and when to arrive: the same for every block,
  // so it is said once above the cards rather than on each of them.
  function paintTypeNote() {
    var note = el('bk-type-note');
    var row = rowsOfType()[0];
    if (!row || state.type === ALL) { note.hidden = true; return; }
    var parts = splitLabel(row.label);
    var bits = [];
    if (parts.detail) bits.push(parts.detail.charAt(0).toUpperCase() + parts.detail.slice(1) + '.');
    if (row.arrival_from && row.arrival_until) {
      bits.push('Arrive ' + asTime(row.arrival_from) + '–' + asTime(row.arrival_until) + '.');
    }
    text(note, bits.join(' '));
    note.hidden = !bits.length;
  }

  /* ------------------------------------------------- the map */

  // Eden Park's main entrance area. Every pin is placed against it.
  var EDEN_PARK = [-36.8749, 174.7448];
  var map = null;
  var mapLayer = null;

  // Every bookable house for this event, plus Eden Park, fitted to the
  // frame. Tapping a house picks its area. A failure here is cosmetic: the
  // cards below still sell everything, so the map just stays hidden.
  function loadMap(eventId) {
    var box = el('bk-map');
    state.pins = [];
    mapShown(false);
    if (!box) return;
    // Read even with no map library to draw them on: without a map every
    // driveway is listed below instead.
    var canDraw = !!(window.L || CFG.googleMapsKey);
    read('/v_event_site_map?event_id=eq.' + encodeURIComponent(eventId) +
         '&select=site_id:property_id,site_name,block_id,lat,lng,is_anchor')
      .then(function (pins) {
        if (!state.event || state.event.id !== eventId) return;
        state.pins = (pins || []).filter(function (p) { return p.lat != null && p.lng != null; });
        if (canDraw) drawMap(box, state.pins);
        else if (state.rows.length) renderBlocks();
      })
      .catch(function () { box.hidden = true; mapShown(false); });
  }

  // Whether the map is on the page. With it, areas are picked on the map
  // and only the one picked is shown below it; without it (no positions,
  // or no map would load) every area is listed, as before. A list of 20
  // or 30 areas is not something to scroll through to get to the next step.
  function mapShown(on) {
    if (!!state.mapReady === on) return;
    state.mapReady = on;
    if (state.rows.length) renderBlocks();
  }

  // Google Maps when there is a key and it loads; otherwise OpenStreetMap.
  // Decided once per page: the two cannot share the same box.
  var mapKind = null;

  function drawMap(box, pins) {
    if (!pins.length) { box.hidden = true; mapShown(false); return; }
    box.hidden = false;
    if (mapKind === null) mapKind = CFG.googleMapsKey ? 'google' : 'osm';
    if (mapKind === 'google') {
      loadGoogleMaps()
        .then(function () { drawGoogleMap(box, pins); mapShown(true); })
        .catch(function () {
          mapKind = 'osm';
          drawOsmMap(box, pins);
          mapShown(!box.hidden);
        });
      return;
    }
    drawOsmMap(box, pins);
    mapShown(!box.hidden);
  }

  /* ---- Google Maps ---- */

  var googleReady = null;

  function loadGoogleMaps() {
    if (googleReady) return googleReady;
    googleReady = new Promise(function (resolve, reject) {
      if (window.google && window.google.maps) { resolve(); return; }
      var cb = '__talliMapsReady';
      window[cb] = function () { resolve(); };
      // A key that is refused (quota spent, wrong referrer) calls this
      // instead of failing the script load.
      window.gm_authFailure = function () { reject(new Error('maps auth')); };
      var s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' +
        encodeURIComponent(CFG.googleMapsKey) + '&callback=' + cb + '&loading=async';
      s.async = true;
      s.onerror = function () { reject(new Error('maps script')); };
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error('maps timeout')); }, 8000);
    });
    return googleReady;
  }

  var gmap = null;
  var gOverlays = [];

  // A piece of HTML pinned to a point: the price pills and the Eden Park
  // badge, styled by the same CSS as the OpenStreetMap version.
  function htmlOverlay(at, className, html, onClick) {
    var g = window.google.maps;
    var ov = new g.OverlayView();
    var div = null;
    ov.onAdd = function () {
      div = document.createElement('div');
      div.className = className;
      div.innerHTML = html;
      div.style.position = 'absolute';
      if (onClick) {
        div.style.cursor = 'pointer';
        div.addEventListener('click', onClick);
        this.getPanes().overlayMouseTarget.appendChild(div);
      } else {
        this.getPanes().overlayLayer.appendChild(div);
      }
    };
    ov.draw = function () {
      var px = this.getProjection().fromLatLngToDivPixel(new g.LatLng(at[0], at[1]));
      if (px && div) { div.style.left = px.x + 'px'; div.style.top = px.y + 'px'; }
    };
    ov.onRemove = function () { if (div && div.parentNode) div.parentNode.removeChild(div); div = null; };
    return ov;
  }

  function drawGoogleMap(box, pins) {
    var g = window.google.maps;
    if (!gmap) {
      gmap = new g.Map(box, {
        center: { lat: EDEN_PARK[0], lng: EDEN_PARK[1] },
        zoom: 15,
        disableDefaultUI: true,
        zoomControl: true,
        clickableIcons: false,
        gestureHandling: 'cooperative',
        // Quiet the map so the price pills are what stands out.
        styles: [
          { featureType: 'poi', stylers: [{ visibility: 'off' }] },
          { featureType: 'poi.park', stylers: [{ visibility: 'on' }] },
          { featureType: 'poi.sports_complex', stylers: [{ visibility: 'on' }] },
          { featureType: 'transit.station', stylers: [{ visibility: 'simplified' }] },
        ],
      });
      // Which pills sit on top of each other depends on the zoom, so the
      // bubbles are worked out again whenever it changes.
      gmap.addListener('zoom_changed', paintGoogleMap);
    }
    paintGoogleMap();
    // Framed once per night. Picking a driveway redraws the pills but
    // leaves the map where the customer zoomed it. A frame worked out while
    // the box had no size (the step not yet shown) does not count.
    if (fittedPins === pins) return;
    if (box.clientWidth > 0) fittedPins = pins;
    var model = mapModel(pins);
    var boundsOf = function (points) {
      var bounds = new g.LatLngBounds();
      points.forEach(function (pt) { bounds.extend({ lat: pt[0], lng: pt[1] }); });
      return bounds;
    };
    var pad = { top: 52, left: 40, right: 40, bottom: 24 };
    gmap.fitBounds(boundsOf(model.framed), pad);
    g.event.addListenerOnce(gmap, 'idle', function () {
      if (gmap.getZoom() < 14) gmap.fitBounds(boundsOf(model.near), pad);
      else if (gmap.getZoom() > 16) gmap.setZoom(16);
    });
  }

  function paintGoogleMap() {
    if (!gmap) return;
    gOverlays.forEach(function (o) { o.setMap(null); });
    gOverlays = [];
    var add = function (o) { o.setMap(gmap); gOverlays.push(o); };

    add(htmlOverlay(EDEN_PARK, 'bk-map-venue bk-map-venue-g',
      '<span class="bk-map-venue-dot" aria-hidden="true"></span>' +
      '<span class="bk-map-venue-name">Eden Park</span>'));
    var zoom = gmap.getZoom();
    bubbles(mapModel(state.pins).areas, zoom == null ? 15 : zoom).forEach(function (b) {
      if (b.areas.length > 1) {
        b.areas.forEach(function (a) {
          add(htmlOverlay(a.at, 'bk-map-dot' + (a.full ? ' is-full' : ''), ''));
        });
      }
      add(htmlOverlay(b.at, pillClass(b),
        '<span class="bk-map-pill" title="' + escapeHtml(b.title) + '"' + sitesAttr(b) + pillStyle(b) + '>' +
          pillHtml(b) + '</span>',
        function () { tapBubble(b); }));
    });
  }

  // The map is framed for a night's pins once, while it has a size; this
  // says which pins.
  var fittedPins = null;

  // What both maps draw: one price pill per driveway on sale for the type
  // chip that is on, at the house itself, and a frame centred on Eden Park
  // (every point mirrored through the stadium, so there is as much ground
  // above it as below). Each pill is that driveway's price, so the map and
  // the cards below it always say the same thing.
  function mapModel(pins) {
    // The frame takes in every driveway on sale tonight, whichever type
    // chip is on, so it never depends on the chip it was worked out under
    // and never leaves a driveway off the edge (Andrew, 12 Dec). If that
    // much ground around Eden Park is too wide to show, `near` frames
    // the driveways and the stadium without centring on it.
    var framed = [EDEN_PARK];
    var near = [EDEN_PARK];
    pins.forEach(function (p) {
      var at = [Number(p.lat), Number(p.lng)];
      if (!isFinite(at[0]) || !isFinite(at[1])) return;
      framed.push(at, [2 * EDEN_PARK[0] - at[0], 2 * EDEN_PARK[1] - at[1]]);
      near.push(at);
    });
    // A driveway with nothing to show for this type is not drawn; one with
    // no map position of its own is drawn where its area's other driveways
    // are, so it shares their bubble and is listed when that is tapped.
    var areas = rowsOfType().map(function (r) {
      var at = placeOf(r, pins);
      if (!at) return null;
      var a = { site_id: r.site_id, site_name: r.site_name, at: at };
      a.full = r.spots_left <= 0;
      // Something to sell: space online, or a walk-up on the night. The
      // same test that decides which rows the page keeps at all.
      a.sellable = r.spots_left > 0 || !!r.walk_ups_on_the_night;
      a.walkUps = !!r.walk_ups_on_the_night;
      a.chosen = !!(state.site && state.site.site_id === a.site_id);
      a.cents = r.price_cents;
      a.dearer = state.type === ALL && dearerOnSale(siteRows(a.site_id), r.price_cents);
      a.label = a.full ? (a.walkUps ? 'Walk-up' : 'Full') : plus(r.price_cents, a.dearer);
      a.title = a.site_name + (a.full
        ? (a.walkUps ? ' — sold out online, walk-up spaces on the night' : ' — sold out online')
        : ' — ' + a.label);
      return a;
    }).filter(Boolean);
    return { areas: areas, framed: framed, near: near };
  }

  // Where a driveway goes on the map: its own position, or else its area's
  // anchor's (or any other driveway's in its area). Null when neither.
  function placeOf(r, pins) {
    var own = pins.filter(function (p) { return p.site_id === r.site_id; })[0];
    var near = own || pins.filter(function (p) { return p.block_id === r.block_id && p.is_anchor; })[0] ||
      pins.filter(function (p) { return p.block_id === r.block_id; })[0];
    return near ? [Number(near.lat), Number(near.lng)] : null;
  }

  // Pills that would overlap at this zoom become one bubble: how many
  // driveways, and the cheapest price among them ("3 · $30+"). Worked out
  // in screen pixels from the zoom alone, so both maps agree. A bubble of
  // one is just that driveway's pill.
  //
  // Zoomed in close (a bubble's tap lands here), a few houses that still
  // overlap are not a bubble any more: their pills are spread side by side
  // over them, left to right as the houses are, each with its own price
  // and its house still marked by a dot. Houses next door to each other
  // never come apart by zooming alone (Andrew, 12 Dec).
  var PILL_W = 60;
  var PILL_H = 30;
  var SPREAD_ZOOM = 17;   // from this zoom in, overlapping pills spread out
  var SPREAD_MAX = 4;     // more than this many stay a bubble even so
  var SPREAD_GAP = 64;    // px between spread pills' centres

  function screenPx(at, zoom) {
    var size = 256 * Math.pow(2, zoom);
    var sin = Math.sin(at[0] * Math.PI / 180);
    return {
      x: (at[1] + 180) / 360 * size,
      y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
    };
  }

  function bubbles(areas, zoom) {
    var out = [];
    areas.forEach(function (a) {
      var px = screenPx(a.at, zoom);
      var b = out.filter(function (o) {
        return Math.abs(o.x - px.x) < PILL_W && Math.abs(o.y - px.y) < PILL_H;
      })[0];
      if (b) { b.areas.push(a); return; }
      out.push({ x: px.x, y: px.y, areas: [a] });
    });
    var single = function (a, at, dx) {
      return { areas: [a], at: at, dx: dx || 0, full: a.full, chosen: a.chosen,
               label: a.label, title: a.title };
    };
    var spread = [];
    out.forEach(function (b) {
      if (b.areas.length === 1) { spread.push(b); return; }
      var lat = 0;
      var lng = 0;
      b.areas.forEach(function (x) { lat += x.at[0]; lng += x.at[1]; });
      b.mid = [lat / b.areas.length, lng / b.areas.length];
      if (zoom < SPREAD_ZOOM || b.areas.length > SPREAD_MAX) { spread.push(b); return; }
      // Left to right as the houses are, then top to bottom.
      b.areas.slice().sort(function (x, y) { return (x.at[1] - y.at[1]) || (y.at[0] - x.at[0]); })
        .forEach(function (a, i, all) {
          spread.push({ areas: [a], at: b.mid, dx: (i - (all.length - 1) / 2) * SPREAD_GAP });
        });
    });
    return spread.map(function (b) {
      if (b.areas.length === 1) return single(b.areas[0], b.at || b.areas[0].at, b.dx);
      var lat = b.mid[0] * b.areas.length;
      var lng = b.mid[1] * b.areas.length;
      var open = b.areas.filter(function (x) { return !x.full; });
      var from = open.length ? Math.min.apply(null, open.map(function (x) { return x.cents; })) : null;
      var dearer = open.some(function (x) { return x.cents > from || x.dearer; });
      var n = b.areas.length;
      return {
        areas: b.areas,
        at: [lat / n, lng / n],
        full: from == null,
        chosen: b.areas.some(function (x) { return x.chosen; }),
        count: n,
        label: from == null ? (b.areas.some(function (x) { return x.walkUps; }) ? 'Walk-up' : 'Full')
                            : plus(from, dearer),
        title: n + ' driveways here' + (from == null ? ', sold out online' : ', from ' + money(from)) +
               ' — tap to see them all',
      };
    });
  }

  function pillClass(b) {
    return 'bk-map-pin' + (b.count ? ' is-bubble' : '') + (b.full ? ' is-full' : '') +
      (b.chosen ? ' is-chosen' : '');
  }

  // Which driveways a pill or bubble stands for, so a test can find it.
  function sitesAttr(b) {
    return ' data-sites="' + escapeHtml(b.areas.map(function (a) { return a.site_id; }).join(',')) + '"';
  }

  // A spread pill sits beside its neighbours, not on its house.
  function pillStyle(b) {
    return b.dx ? ' style="left:' + Math.round(b.dx) + 'px"' : '';
  }

  function pillHtml(b) {
    return (b.count ? '<span class="bk-map-count">' + b.count + '</span>' : '') + escapeHtml(b.label);
  }

  // A pill picks its driveway. A bubble zooms in until its driveways come
  // apart, and lists every one of them below the map to choose from: two
  // driveways at the same address never come apart, however close.
  function tapBubble(b) {
    if (b.areas.length === 1) { pickArea(b.areas[0].site_id); return; }
    var ids = b.areas.slice().sort(function (x, y) {
      if (x.full !== y.full) return x.full ? 1 : -1;
      return x.cents - y.cents;
    }).map(function (a) { return a.site_id; });
    state.shown = ids;
    state.open = null;
    if (state.tier && ids.indexOf(state.tier.site_id) === -1) {
      state.tier = null;
      state.site = null;
      el('bk-details').hidden = true;
      el('bk-extras-step').hidden = true;
    }
    renderBlocks();
    zoomTo(b.areas.map(function (a) { return a.at; }));
    // The map stays in view, brought up under the top bar, with the
    // driveways it just listed showing beneath it: zooming and jumping
    // down to the list at once was jarring (Andrew, 12 Dec).
    var box = el('bk-map');
    if (box && box.scrollIntoView) land(box);
  }

  function zoomTo(points) {
    if (mapKind === 'google' && gmap) {
      var g = window.google.maps;
      var bounds = new g.LatLngBounds();
      points.forEach(function (pt) { bounds.extend({ lat: pt[0], lng: pt[1] }); });
      gmap.fitBounds(bounds, 60);
      g.event.addListenerOnce(gmap, 'idle', function () {
        if (gmap.getZoom() > 18) gmap.setZoom(18);
      });
      return;
    }
    if (map) map.fitBounds(window.L.latLngBounds(points), { padding: [60, 60], maxZoom: 18 });
  }

  // The driveways nearest to one, for a tap that landed beside the house
  // meant. Great-circle distance, nearest first, at most n, and never the
  // driveway itself nor one with nothing to sell (full, no walk-ups).
  function nearestAreas(siteId, areas, n) {
    var from = areas.filter(function (a) { return a.site_id === siteId; })[0];
    if (!from || !from.at) return [];
    return areas
      .filter(function (a) { return a.site_id !== siteId && a.at && a.sellable; })
      .map(function (a) { return { area: a, metres: metresBetween(from.at, a.at) }; })
      .sort(function (x, y) { return x.metres - y.metres; })
      .slice(0, n == null ? 3 : n)
      .map(function (x) { return x.area; });
  }

  function metresBetween(p, q) {
    var rad = Math.PI / 180;
    var dLat = (q[0] - p[0]) * rad;
    var dLng = (q[1] - p[1]) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(p[0] * rad) * Math.cos(q[0] * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // A tap on one driveway's pill. The cards below show that driveway first
  // and then the three nearest others, so a tap on the wrong house still
  // finds the right one. Under "All" it opens that driveway's card at its
  // types: which type is still the customer's to choose. Under one type it
  // chooses the driveway, if it has that type left; a sold-out one just
  // shows its card, which says whether there are walk-ups.
  function pickArea(siteId) {
    var r = rowsOfType().filter(function (x) { return x.site_id === siteId; })[0];
    if (!r) return;
    state.shown = [siteId].concat(
      nearestAreas(siteId, mapModel(state.pins).areas, 3).map(function (a) { return a.site_id; }));
    if (state.type === ALL) { openArea(siteId, true); return; }
    state.open = siteId;
    if (r.spots_left > 0) chooseBlock(r);
    renderBlocks();
  }

  /* ---- OpenStreetMap (Leaflet) ---- */

  function drawOsmMap(box, pins) {
    if (!window.L) { box.hidden = true; return; }
    if (!map) {
      map = window.L.map(box, { scrollWheelZoom: false, tap: true, zoomControl: false });
      window.L.control.zoom({ position: 'bottomright' }).addTo(map);
      // A light, quiet basemap so the price pills are what stands out.
      window.L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
        maxZoom: 19,
        subdomains: 'abcd',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> ' +
          'contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
      }).addTo(map);
      map.on('zoomend', paintOsmMap);
    }
    // Leaflet measures the box when it is drawn; the step may have only just
    // been un-hidden, so measure again before fitting.
    map.invalidateSize();
    if (fittedPins !== pins) {
      if (box.clientWidth > 0) fittedPins = pins;
      var model = mapModel(pins);
      var pad = { paddingTopLeft: [40, 52], paddingBottomRight: [40, 24], maxZoom: 16 };
      map.fitBounds(window.L.latLngBounds(model.framed), pad);
      if (map.getZoom() < 14) map.fitBounds(window.L.latLngBounds(model.near), pad);
    }
    paintOsmMap();
  }

  function paintOsmMap() {
    // Nothing can be placed until the map has a view (Leaflet throws).
    if (!map || !window.L || !map._loaded) return;
    if (mapLayer) mapLayer.remove();
    mapLayer = window.L.layerGroup().addTo(map);

    // Eden Park: a badge, not a pin. It is the thing everyone is walking to.
    window.L.marker(EDEN_PARK, {
      icon: window.L.divIcon({
        className: 'bk-map-venue',
        html: '<span class="bk-map-venue-dot" aria-hidden="true"></span>' +
              '<span class="bk-map-venue-name">Eden Park</span>',
        iconSize: null,
        iconAnchor: [14, 14],
      }),
      keyboard: false,
      interactive: false,
    }).addTo(mapLayer);

    bubbles(mapModel(state.pins).areas, map.getZoom()).forEach(function (b) {
      if (b.areas.length > 1) {
        b.areas.forEach(function (a) {
          window.L.circleMarker(a.at, {
            radius: 5, color: '#fff', weight: 2,
            fillColor: a.full ? '#9a9a9a' : '#2B4C7E', fillOpacity: 1, interactive: false,
          }).addTo(mapLayer);
        });
      }
      var marker = window.L.marker(b.at, {
        icon: window.L.divIcon({
          className: pillClass(b),
          html: '<span class="bk-map-pill"' + sitesAttr(b) + pillStyle(b) + '>' + pillHtml(b) + '</span>',
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        title: b.title,
        riseOnHover: true,
      }).addTo(mapLayer);
      marker.on('click', function () { tapBubble(b); });
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ------------------------------------------------ step 2a: the block */

  function whereToCome(row) {
    if (row && row.address) return shortAddress(row.address);
    return 'one of our parking addresses';
  }

  function shortAddress(a) { return String(a || '').split(',')[0]; }

  // A driveway's street address under its name, unless the name already is it.
  function siteAddress(r) {
    var a = shortAddress(r.address);
    return a && a.toLowerCase() !== String(r.site_name || '').trim().toLowerCase() ? a : '';
  }

  // One card per block that sells the type chip that is on: its price,
  // "<anchor> or within 100m", and what is left. Blocks that do not sell
  // that type are not shown at all — the chip is a filter.
  function renderBlocks() {
    var box = el('bk-blocks');
    box.innerHTML = '';
    var rows = rowsOfType();

    if (!rows.length) {
      box.appendChild(make('p', 'bk-empty', 'Nothing of this type for this night.'));
      return;
    }

    // With the map on the page, only the area picked on it is shown here,
    // and after a tap on a pill the nearest few beside it, in that order.
    if (state.mapReady && rows.length > 1) {
      var picked = rows.filter(function (r) { return r.site_id === state.open; });
      if (state.shown) {
        var bySite = {};
        rows.forEach(function (r) { bySite[r.site_id] = r; });
        var near = state.shown.map(function (id) { return bySite[id]; })
          .filter(function (r) { return !!r; });
        if (near.length) picked = near;
      }
      // A driveway that cannot be put on the map at all is never left
      // unbookable: it is listed below whatever was picked.
      var unplaced = rows.filter(function (r) {
        return !placeOf(r, state.pins) && picked.indexOf(r) === -1;
      });
      if (!picked.length) {
        box.appendChild(make('p', 'bk-card-meta bk-blocks-lead bk-map-prompt',
          'Tap a price on the map to choose where to park.'));
        if (!unplaced.length) {
          if (state.pins.length) drawMap(el('bk-map'), state.pins);
          return;
        }
      }
      rows = picked.concat(unplaced);
    }

    rows.forEach(function (r) {
      if (state.type === ALL) {
        box.appendChild(areaCard(r));
        return;
      }
      box.appendChild(blockCard(r));
      if (r.spots_left <= 0) box.appendChild(soldOutNote(r));
    });
    if (state.pins.length) drawMap(el('bk-map'), state.pins);
  }

  // Under "All": one card per area at "from $X", which opens in place to
  // the types that area sells, each with its own price. Choosing one of
  // those is choosing the block, exactly as a card under a type chip is.
  function areaCard(summary) {
    var siteId = summary.site_id;
    var open = state.open === siteId;
    var wrap = make('div', 'bk-area' + (open ? ' is-open' : ''));
    wrap.setAttribute('data-site-id', siteId);

    var soldOut = summary.spots_left <= 0;
    var head = make('button', 'bk-card bk-card-area' + (soldOut ? ' is-soldout' : ''));
    head.type = 'button';
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    var body = make('span', 'bk-card-body');
    body.appendChild(make('span', 'bk-card-title', summary.site_name));
    var where = siteAddress(summary);
    if (where) body.appendChild(make('span', 'bk-card-meta', where));
    head.appendChild(body);
    // The price and the arrow side by side, centred on the card.
    var side = make('span', 'bk-area-side');
    side.appendChild(make('span', 'bk-tier-price',
      soldOut ? 'Sold out online'
              : plus(summary.price_cents, dearerOnSale(siteRows(siteId), summary.price_cents))));
    side.appendChild(make('span', 'bk-area-caret', '\u203A'));
    head.appendChild(side);
    head.addEventListener('click', function () { openArea(open ? null : siteId, false); });
    wrap.appendChild(head);

    if (open) {
      var list = make('div', 'bk-area-types');
      rowsOfArea(siteId).forEach(function (r) {
        list.appendChild(areaTypeOption(r));
        if (r.spots_left <= 0) list.appendChild(soldOutNote(r));
      });
      wrap.appendChild(list);
    }
    return wrap;
  }

  function areaTypeOption(r) {
    var soldOut = r.spots_left <= 0;
    var label = make('label', 'bk-card bk-card-tier bk-area-type' + (soldOut ? ' is-soldout' : ''));
    label.setAttribute('data-code', r.code);
    var input = document.createElement('input');
    input.type = 'radio';
    input.name = 'bk-block';
    input.value = r.site_id + '|' + r.code;
    input.className = 'bk-radio';
    input.disabled = soldOut;
    input.checked = !!(state.tier && state.tier.site_id === r.site_id &&
                       state.tier.code === r.code && !soldOut);
    input.addEventListener('change', function () { chooseBlock(r); });

    var parts = splitLabel(r.label);
    var body = make('span', 'bk-card-body');
    var head = make('span', 'bk-tier-head');
    head.appendChild(titleWithTag(parts.name, r, false));
    head.appendChild(make('span', 'bk-tier-price', money(r.price_cents)));
    body.appendChild(head);
    if (parts.detail) body.appendChild(make('span', 'bk-card-meta', parts.detail));
    label.appendChild(input);
    label.appendChild(body);
    return label;
  }

  // Open one area under "All" (or close them all), and — when it came
  // from the map — bring its card into view.
  function openArea(siteId, scroll) {
    state.open = siteId;
    if (state.tier && state.tier.site_id !== siteId) {
      state.tier = null;
      state.site = null;
      el('bk-details').hidden = true;
      el('bk-extras-step').hidden = true;
    }
    renderBlocks();
    if (!scroll || !siteId) return;
    var card = el('bk-blocks').querySelector('.bk-area[data-site-id="' + siteId + '"]');
    if (card && card.scrollIntoView) land(card);
  }

  function blockCard(r) {
    var soldOut = r.spots_left <= 0;
    var label = make('label', 'bk-card bk-card-tier bk-card-block' + (soldOut ? ' is-soldout' : ''));
    label.setAttribute('data-site-id', r.site_id);

    var input = document.createElement('input');
    input.type = 'radio';
    input.name = 'bk-block';
    input.value = r.site_id;
    input.className = 'bk-radio';
    input.disabled = soldOut;
    input.checked = !!(state.site && state.site.site_id === r.site_id && !soldOut);
    input.addEventListener('change', function () { chooseBlock(r); });

    var body = make('span', 'bk-card-body');
    var head = make('span', 'bk-tier-head');
    head.appendChild(titleWithTag(r.site_name, r, true));
    head.appendChild(make('span', 'bk-tier-price', money(r.price_cents)));
    body.appendChild(head);
    var where = siteAddress(r);
    if (where) body.appendChild(make('span', 'bk-card-meta', where));

    label.appendChild(input);
    label.appendChild(body);
    return label;
  }

  // The card's title with its tag in the same row ("Standard  3 LEFT"),
  // not on a line of its own under the card. Sold out is tagged only where
  // asked: under "All" the type is already faded and says so beneath.
  function titleWithTag(title, r, tagSoldOut) {
    var wrap = make('span', 'bk-title-row');
    wrap.appendChild(make('span', 'bk-card-title', title));
    if (r.spots_left <= 0) {
      if (tagSoldOut) wrap.appendChild(make('span', 'bk-fact bk-fact-warn', 'Sold out online'));
    } else if (r.spots_left <= 3) {
      wrap.appendChild(make('span', 'bk-fact bk-fact-low', r.spots_left + ' left'));
    }
    return wrap;
  }

  // Under a sold-out card, in its own row so it is not faded with the card.
  // Walk-ups are promised only when the database says the gate still has
  // one; it never says how many.
  function soldOutNote(r) {
    return make('p', 'bk-soldout-note' + (r.walk_ups_on_the_night ? ' is-walk-up' : ''),
      r.walk_ups_on_the_night
        ? 'Sold out online — walk-up spaces on the night. Come to ' +
          whereToCome(r) + '.'
        : 'Sold out online for this type.');
  }

  // The tier labels in the database read as "Standard — best value, expect to
  // wait". Split on the dash: the short name is the heading, the rest is the
  // explanation underneath.
  function splitLabel(label) {
    var parts = String(label || '').split(/\s+—\s+/);
    return { name: parts[0], detail: parts.slice(1).join(' — ') };
  }

  /* -------------------------------------------------------- step 3: extras */

  // One catalogue, drawn twice: as steppers inside the booking flow, and as
  // the shop window further down the page. Both read the same rows, so a
  // price can never be right in one place and stale in the other.
  function loadExtras() {
    read('/addon?active=is.true&order=sort_order.asc' +
         '&select=code,name,blurb,image_path,price_cents,bundle_qty,bundle_price_cents,max_qty')
      .then(function (items) {
        state.extras = items || [];
        renderExtras();
        renderMerch();
      })
      .catch(function () {
        // Extras are a nicety. If the catalogue will not load, the booking
        // still has to work, so the step simply stays empty.
        state.extras = [];
      });
  }

  function renderExtras() {
    var wrap = el('bk-extras');
    wrap.innerHTML = '';
    if (!state.extras.length) return;
    state.extras.forEach(function (item) { wrap.appendChild(extraCard(item)); });
    // Every card starts at zero, so every minus starts dead. Without this the
    // buttons only settle into a correct state after the first tap.
    paintExtras();
  }

  // The catalogue stores pictures as site paths ("assets/poncho.jpg"). This
  // flow also runs on /events/<slug>, where a relative path would be looked
  // for under /events/ and not found, so it is taken from the site's root.
  function fromRoot(path) {
    var p = String(path || '');
    return /^(https?:)?\/\//.test(p) || p.charAt(0) === '/' ? p : '/' + p;
  }

  // Picture on the left, as tall as the card; name and blurb beside it;
  // on the right, the price at the top and the stepper at the bottom.
  function extraCard(item) {
    var card = make('div', 'bk-extra');
    card.dataset.code = item.code;

    if (item.image_path) {
      var shot = make('div', 'bk-extra-shot');
      var img = document.createElement('img');
      img.src = fromRoot(item.image_path);
      img.alt = '';
      img.loading = 'lazy';
      shot.appendChild(img);
      card.appendChild(shot);
    }

    var body = make('div', 'bk-extra-body');
    body.appendChild(make('span', 'bk-extra-name', item.name));
    if (item.blurb) body.appendChild(make('span', 'bk-extra-blurb', item.blurb));
    card.appendChild(body);

    var side = make('div', 'bk-extra-side');
    side.appendChild(make('span', 'bk-extra-price', extraPriceLine(item)));
    card.appendChild(side);

    var step = make('div', 'bk-step-count');

    var less = make('button', 'bk-count-btn', '\u2212');
    less.type = 'button';
    less.setAttribute('aria-label', 'One fewer ' + item.name);
    less.addEventListener('click', function () { bump(item, -1); });

    var count = make('span', 'bk-count', '0');

    var more = make('button', 'bk-count-btn', '+');
    more.type = 'button';
    more.setAttribute('aria-label', 'One more ' + item.name);
    more.addEventListener('click', function () { bump(item, 1); });

    step.appendChild(less);
    step.appendChild(count);
    step.appendChild(more);
    side.appendChild(step);

    return card;
  }

  function bump(item, by) {
    var max = item.max_qty || 10;
    var next = Math.min(Math.max((state.picked[item.code] || 0) + by, 0), max);
    if (next === 0) delete state.picked[item.code];
    else state.picked[item.code] = next;
    paintExtras();
    paintSummary();
  }

  function paintExtras() {
    var cards = el('bk-extras').querySelectorAll('.bk-extra');
    Array.prototype.forEach.call(cards, function (card) {
      var qty = state.picked[card.dataset.code] || 0;
      card.classList.toggle('is-picked', qty > 0);
      text(card.querySelector('.bk-count'), String(qty));
      var buttons = card.querySelectorAll('.bk-count-btn');
      buttons[0].disabled = qty === 0;
    });
  }

  // The same items again at the foot of the page, for anyone reading rather
  // than booking.
  function renderMerch() {
    var grid = el('bk-merch');
    if (!grid) return;
    grid.innerHTML = '';
    state.extras.forEach(function (item) {
      var cell = make('div', 'merch-item');
      if (item.image_path) {
        var photo = make('div', 'merch-photo');
        var img = document.createElement('img');
        img.src = fromRoot(item.image_path);
        img.alt = item.name;
        img.loading = 'lazy';
        photo.appendChild(img);
        cell.appendChild(photo);
      }
      var body = make('div', 'merch-body');
      body.appendChild(make('h3', null, item.name));
      body.appendChild(make('p', null, extraPriceLine(item)));
      cell.appendChild(body);
      grid.appendChild(cell);
    });
  }

  /* ------------------------------------------------------- the money so far */

  function paintSummary() {
    if (!state.tier) return;

    var lines = pickedList();
    var box = el('bk-summary-extras');
    box.innerHTML = '';

    lines.forEach(function (line) {
      var row = make('div', 'bk-summary-line bk-summary-extra');
      row.appendChild(make('span', null,
        line.item.name + (line.qty > 1 ? ' \u00d7 ' + line.qty : '')));
      row.appendChild(make('span', null, money(extraTotal(line.item, line.qty))));
      box.appendChild(row);
    });
    box.hidden = lines.length === 0;

    var subtotal = state.tier.price_cents + extrasTotal();
    var surcharge = surchargeOn(subtotal);

    var row = el('bk-summary-surcharge');
    if (surcharge > 0) {
      text(el('bk-summary-surcharge-price'), money(surcharge));
      row.hidden = false;
    } else {
      row.hidden = true;
    }

    // Worth spelling out whenever the total is not simply the price on the
    // card — which, once a surcharge exists, is every booking.
    var total = el('bk-summary-total');
    if (lines.length || surcharge > 0) {
      text(el('bk-summary-total-price'), money(subtotal + surcharge));
      total.hidden = false;
    } else {
      total.hidden = true;
    }
  }

  // A block chosen for the type that is on: that row is what is bought.
  function chooseBlock(tier) {
    if (tier.spots_left <= 0) return;
    state.open = tier.site_id;
    state.site = tier;
    state.tier = tier;
    clearError();
    if (state.pins.length) drawMap(el('bk-map'), state.pins);

    var parts = splitLabel(tier.label);
    text(el('bk-summary-tier'), parts.name + ' · ' + tier.site_name);
    text(el('bk-summary-price'), money(tier.price_cents));
    text(
      el('bk-summary-event'),
      state.event.name + ' · ' + asDate(state.event.starts_at) +
      (tier.address ? ' · ' + shortAddress(tier.address) : '')
    );

    var arrival = el('bk-summary-arrival');
    if (tier.arrival_from) {
      // The start of the window only, as the confirmation says it.
      text(arrival, 'Arrive from ' + asTime(tier.arrival_from) + '. Earlier is easier.');
      arrival.hidden = false;
    } else {
      arrival.hidden = true;
    }

    paintSummary();

    // Both remaining steps open together, and the scroll lands on the extras.
    // Nothing here has to be answered, so making it a gate would only be a
    // toll booth in front of the form.
    show(el('bk-details'));
    if (state.extras.length && extrasHere()) reveal(el('bk-extras-step'));
    else {
      el('bk-extras-step').hidden = true;
      reveal(el('bk-details'));
    }
  }

  /* ------------------------------------------------------- step 3: details */

  function submit(e) {
    e.preventDefault();
    if (state.submitting || !state.event || !state.tier) return;
    clearError();

    var form = el('bk-form');
    var payload = {
      event_id: state.event.id,
      // The driveway they picked, and are promised.
      property_id: state.tier.site_id,
      tier_code: state.tier.code,
      // The price this page showed. Not what is charged — the database
      // decides that — but checkout refuses if the two differ, so nobody
      // pays a figure they were never shown.
      expected_price_cents: state.tier.price_cents,
      name: form.name.value.trim(),
      email: form.email.value.trim(),
      phone: form.phone.value.trim(),
      vehicle_rego: form.rego.value.trim().toUpperCase(),
      // Advisory, not a product choice: it buys no different spot and costs
      // nothing. It exists so the marshal knows before waving the car in.
      vehicle_low_clearance: form.low.checked,
      addons: pickedList().map(function (line) {
        return { code: line.item.code, qty: line.qty };
      }),
    };

    state.submitting = true;
    var button = el('bk-submit');
    var original = button.textContent;
    button.disabled = true;
    text(button, 'Holding your spot…');

    fetch(FN + '/create-checkout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CFG.anonKey,
        Authorization: 'Bearer ' + CFG.anonKey,
      },
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json().then(function (data) {
          return { ok: res.ok, status: res.status, data: data };
        });
      })
      .then(function (result) {
        if (result.ok && result.data.url) {
          window.location.href = result.data.url;
          return;
        }

        // 503 means card payments are not switched on yet. That is our problem,
        // not the customer's, and "payments are not configured on this project"
        // is not something to say to someone trying to give us money. Point
        // them at the way that does work.
        if (result.data.code === 'NOT_CONFIGURED' || result.status === 503) {
          fail('Card payment isn\u2019t switched on just yet. Email ' +
               'bookings@talli.co.nz with your name, phone, plate and the ' +
               'event, and we\u2019ll hold a spot for you.');
          return;
        }

        failed('create-checkout', result.status, result.data);
        fail(result.data.error || 'Something went wrong starting checkout.');
        // Availability may have moved under us; refresh so the counts are honest.
        loadNight(state.event.id);
      })
      .catch(function (err) {
        failed('create-checkout', 0, null, err);
        fail('We could not reach the booking system. Check your connection and try again.');
      })
      .finally(function () {
        state.submitting = false;
        button.disabled = false;
        text(button, original);
      });
  }

  /* ------------------------------------------------------------------ init */

  // The sticky top bar is 73px on a desktop and twice that on a phone,
  // where its links wrap. Every jump on this page — the #ev-nights link
  // from What's on, a step opening, an area picked on the map — keeps that
  // height clear plus a little white space (style.css, scroll-padding-top).
  // Measured rather than guessed, and again when the phone turns.
  function measureTopbar() {
    var bar = document.querySelector('.topbar');
    if (bar) document.documentElement.style.setProperty('--topbar-h', bar.offsetHeight + 'px');
  }

  // The browser jumps to #ev-nights before the bar is measured, and before
  // the pictures above it and the booking flow below it have loaded, so it
  // can land short or long. Land it again as each arrives.
  function settleAnchor() {
    var id = window.location.hash.slice(1);
    var target = id && document.getElementById(id);
    if (target) land(target);
  }

  function init() {
    measureTopbar();
    window.addEventListener('resize', measureTopbar);
    settleAnchor();
    if (!CFG.supabaseUrl || !CFG.anonKey) return;

    el('bk-form').addEventListener('submit', submit);
    el('bk-interest-form').addEventListener('submit', submitInterest);
    el('bk-interest-close').addEventListener('click', function () {
      el('bk-interest').hidden = true;
    });

    loadExtras();
    loadSurcharge();

    // A series page: its nights are on the page already.
    var nights = el('bk-nights');
    if (nights) { bindNights(nights); return; }

    // /book. An old link to one night goes to that night's series page;
    // if that cannot be done, the night is chosen here instead.
    sendToSeries(param('event')).then(function (leaving) {
      if (!leaving) loadEvents();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
