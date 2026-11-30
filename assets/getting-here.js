/* =====================================================================
   Talli Parking — Getting Here

   A map of plain dots: one per active site, Eden Park in the middle.
   There is one area per house now, so a list of every host's address is
   exactly what this page must not be. A dot has no label; its accessible
   name is "Parking site N — directions". Tapping one opens that site's
   own /go/<slug> page (plan A4): the directions, the pictures of where
   to park, and what is on next. The booking confirmation has the exact
   address; this page is for someone who has not booked yet, or who came
   in from the menu.

   ?block=<id> is the address confirmations used before /go/ existed.
   It still works: it forwards to that block's /go/ page. If the block
   cannot be found it says so and draws the dots, rather than guessing
   one. Wrong directions are worse than none: the customer still has
   the address in their email.

   When the map cannot be drawn there is nothing to fall back to but the
   words: the intro sentence and the email link.

   Read with the anon key from `property`, which the booking page already
   reads: a slug and a position, nothing private.
   ===================================================================== */
(function () {
  'use strict';

  var CFG = window.TALLI || {};
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function el(id) { return document.getElementById(id); }

  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function read(path) {
    return fetch(CFG.supabaseUrl + '/rest/v1/' + path, {
      headers: { apikey: CFG.anonKey, Authorization: 'Bearer ' + CFG.anonKey },
    }).then(function (res) {
      if (!res.ok) throw new Error('lookup ' + res.status);
      return res.json();
    });
  }

  function say(message) {
    var note = el('gh-note');
    note.textContent = message || '';
    note.hidden = !message;
  }

  // The intro, and the one thing to do when the map cannot help.
  var INTRO = "Talli parks in driveways around Sandringham, a few minutes' walk from Eden Park. " +
    'Your booking confirmation has your exact address and directions.';

  function fallback() {
    var note = el('gh-note');
    note.textContent = INTRO + ' ';
    var a = make('a', null, 'bookings@talli.co.nz');
    a.href = 'mailto:bookings@talli.co.nz';
    note.appendChild(a);
    note.hidden = false;
    var box = el('gh-map');
    if (box) box.hidden = true;
  }

  // One dot per site, in the order read. The name is a number, never an
  // address: "Parking site 3 — directions".
  function showSites(rows) {
    var sites = rows.filter(function (p) {
      return p.slug && p.lat != null && p.lng != null;
    }).map(function (p, i) {
      return {
        at: [Number(p.lat), Number(p.lng)],
        name: 'Parking site ' + (i + 1) + ' — directions',
        href: '/go/' + encodeURIComponent(p.slug),
      };
    });
    drawMap(sites);
  }

  // Eden Park's main entrance area, as on the booking page.
  var EDEN_PARK = [-36.8749, 174.7448];

  // One dot per site, framed around Eden Park (every point mirrored
  // through the stadium, so it sits in the middle). Google Maps, as on the
  // booking page, when there is a key and it loads; OpenStreetMap only if
  // it will not. If neither can draw, the words are all there is.
  function drawMap(sites) {
    var box = el('gh-map');
    if (!box || !sites.length) { fallback(); return; }
    var framed = [EDEN_PARK];
    sites.forEach(function (a) {
      framed.push(a.at, [2 * EDEN_PARK[0] - a.at[0], 2 * EDEN_PARK[1] - a.at[1]]);
    });
    el('gh-areas-wrap').hidden = false;
    box.hidden = false;
    if (CFG.googleMapsKey) {
      loadGoogleMaps()
        .then(function () { drawGoogle(box, sites, framed); })
        .catch(function () { drawOsm(box, sites, framed); });
    } else {
      drawOsm(box, sites, framed);
    }
  }

  function loadGoogleMaps() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.maps) { resolve(); return; }
      var cb = '__talliGhMapsReady';
      window[cb] = function () { resolve(); };
      window.gm_authFailure = function () { reject(new Error('maps auth')); };
      var s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' +
        encodeURIComponent(CFG.googleMapsKey) + '&callback=' + cb + '&loading=async';
      s.async = true;
      s.onerror = function () { reject(new Error('maps script')); };
      document.head.appendChild(s);
      setTimeout(function () { reject(new Error('maps timeout')); }, 8000);
    });
  }

  // A piece of HTML pinned to a point, styled by the booking page's CSS.
  function htmlOverlay(g, at, className, html, onClick, site) {
    var ov = new g.OverlayView();
    var div = null;
    ov.onAdd = function () {
      div = document.createElement('div');
      div.className = className;
      div.innerHTML = html;
      if (site) dotAttrs(div, site);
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

  // What makes a div a dot a screen reader can use and a test can find.
  function dotAttrs(node, site) {
    node.setAttribute('role', 'link');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', site.name);
    node.setAttribute('data-href', site.href);
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') window.location.href = site.href;
    });
  }

  function drawGoogle(box, areas, framed) {
    var g = window.google.maps;
    var gmap = new g.Map(box, {
      center: { lat: EDEN_PARK[0], lng: EDEN_PARK[1] },
      zoom: 15,
      disableDefaultUI: true,
      zoomControl: true,
      clickableIcons: false,
      gestureHandling: 'cooperative',
      styles: [
        { featureType: 'poi', stylers: [{ visibility: 'off' }] },
        { featureType: 'poi.park', stylers: [{ visibility: 'on' }] },
        { featureType: 'poi.sports_complex', stylers: [{ visibility: 'on' }] },
        { featureType: 'transit.station', stylers: [{ visibility: 'simplified' }] },
      ],
    });
    htmlOverlay(g, EDEN_PARK, 'bk-map-venue bk-map-venue-g',
      '<span class="bk-map-venue-dot" aria-hidden="true"></span>' +
      '<span class="bk-map-venue-name">Eden Park</span>').setMap(gmap);
    areas.forEach(function (a) {
      htmlOverlay(g, a.at, 'gh-dot gh-dot-g',
        '', function () { window.location.href = a.href; }, a).setMap(gmap);
    });
    var bounds = new g.LatLngBounds();
    framed.forEach(function (pt) { bounds.extend({ lat: pt[0], lng: pt[1] }); });
    gmap.fitBounds(bounds, { top: 52, left: 40, right: 40, bottom: 24 });
    g.event.addListenerOnce(gmap, 'idle', function () {
      if (gmap.getZoom() > 16) gmap.setZoom(16);
      if (gmap.getZoom() < 14) { gmap.setCenter({ lat: EDEN_PARK[0], lng: EDEN_PARK[1] }); gmap.setZoom(14); }
    });
  }

  // The fallback: OpenStreetMap through the vendored Leaflet.
  function drawOsm(box, areas, framed) {
    if (!window.L) { fallback(); return; }

    var map = window.L.map(box, { scrollWheelZoom: false, tap: true, zoomControl: false });
    window.L.control.zoom({ position: 'bottomright' }).addTo(map);
    window.L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      subdomains: 'abcd',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> ' +
        'contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    }).addTo(map);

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
    }).addTo(map);

    areas.forEach(function (a) {
      var marker = window.L.marker(a.at, {
        icon: window.L.divIcon({
          className: 'gh-dot',
          html: '',
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        }),
        keyboard: false,
        riseOnHover: true,
      });
      // The icon's element exists only once the map has a view (set below).
      marker.on('add', function () { dotAttrs(marker.getElement(), a); });
      marker.addTo(map);
      marker.on('click', function () { window.location.href = a.href; });
    });

    map.invalidateSize();
    map.fitBounds(window.L.latLngBounds(framed), {
      paddingTopLeft: [40, 52], paddingBottomRight: [40, 24], maxZoom: 16,
    });
    if (map.getZoom() < 14) map.setView(EDEN_PARK, 14);
  }

  function loadAreas() {
    return read('property?active=is.true&lat=not.is.null&lng=not.is.null&slug=not.is.null' +
                '&order=slug.asc&select=slug,lat,lng')
      .then(function (rows) { showSites(rows || []); })
      .catch(function () { fallback(); });
  }

  function load() {
    if (!CFG.supabaseUrl) { fallback(); return; }
    var asked = new URLSearchParams(window.location.search).get('block');
    if (!asked) { loadAreas(); return; }

    if (!UUID.test(asked)) {
      say('That directions link is not one we recognise. Tap a dot on the map for your parking.');
      loadAreas();
      return;
    }
    say('Finding your parking…');
    read('block?active=is.true&select=slug&id=eq.' + asked.toLowerCase())
      .then(function (rows) {
        var slug = rows && rows[0] && rows[0].slug;
        if (!slug) throw new Error('no such block');
        window.location.replace('/go/' + encodeURIComponent(slug));
      })
      .catch(function () {
        say('We could not find the parking for that booking just now. Your parking address is ' +
            'in your confirmation email, or tap a dot on the map.');
        loadAreas();
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
