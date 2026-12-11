/* =====================================================================
   functions/_lib/site.js — the events pages (plan A2), without a network.

   1. The function picks its database by the same rule as the browser.
      assets/talli-config.js is run here, as a browser would run it, for
      each hostname, and the answer compared with projectFor(). If the
      two ever disagree, a page could render production data on a test
      host, or the other way round.
   2. What a series can hold cannot break the page: its text is escaped,
      and nothing in it can close the JSON-LD script early.
   3. noindex everywhere but production.

     node --test tests/units/
   ===================================================================== */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = fs.readFileSync(path.join(ROOT, 'assets', 'talli-config.js'), 'utf8');
const load = () => import(pathToFileURL(path.join(ROOT, 'functions', '_lib', 'site.js')).href);

// What assets/talli-config.js decides for this hostname.
function browserProject(hostname) {
  const el = () => ({ setAttribute() {}, appendChild() {}, insertBefore() {} });
  const window = { location: { hostname } };
  const document = {
    readyState: 'complete',
    documentElement: el(),
    head: el(),
    body: Object.assign(el(), { firstChild: null }),
    createElement: el,
    querySelector: () => null,
    addEventListener() {},
  };
  vm.runInNewContext(CONFIG, { window, document });
  return { name: window.TALLI.environment, supabaseUrl: window.TALLI.supabaseUrl, anonKey: window.TALLI.anonKey };
}

const HOSTS = [
  'talli.co.nz', 'www.talli.co.nz', 'TALLI.CO.NZ',
  'talli.pages.dev', 'staging.talli.pages.dev', 'abc123.talli.pages.dev',
  'localhost', '127.0.0.1', 'talli.co.nz.example.com', 'eviltalli.co.nz', '',
];

test('the function and the browser choose the same project for every host', async () => {
  const site = await load();
  for (const host of HOSTS) {
    const fn = site.projectFor(host);
    const br = browserProject(host);
    assert.equal(fn.name, br.name, host);
    assert.equal(fn.supabaseUrl, br.supabaseUrl, host);
    assert.equal(fn.anonKey, br.anonKey, host);
  }
  assert.equal(site.projectFor('talli.co.nz').name, 'production');
  assert.equal(site.projectFor('staging.talli.pages.dev').name, 'test');
});

const NOW = new Date('2026-11-20T00:00:00Z');
const PROJECT = { name: 'test', supabaseUrl: 'https://proj.supabase.co', anonKey: 'k' };
const nasty = '</script><img src=x onerror=alert(1)>"\'&';
const series = () => ({
  id: 's1', slug: 'bruno-mars', name: 'Bruno ' + nasty, kind: 'concert', venue: 'Eden Park',
  summary: 'Three nights. ' + nasty, picture_path: 'series/s1/a b.png',
  nights: [
    { id: 'e1', name: 'Bruno Mars (one)', night_label: 'First show', venue: 'Eden Park',
      starts_at: '2026-11-27T07:00:00+00:00', online_sales_close_at: '2026-11-27T06:00:00+00:00',
      status: 'on_sale', picture_path: null },
    { id: 'e2', name: 'Bruno Mars (two)', night_label: null, venue: 'Eden Park',
      starts_at: '2026-11-28T07:00:00+00:00', online_sales_close_at: null,
      status: 'announced', picture_path: 'nights/e2.jpg' },
  ],
});

test('series text is escaped in the page and cannot end the JSON-LD early', async () => {
  const site = await load();
  const html = site.renderSeries(PROJECT, series(), { now: NOW, noindex: false });
  assert.ok(!html.includes('<img src=x'), 'markup from a series must not reach the page');
  const scripts = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g);
  assert.equal(scripts.length, 1);
  const ld = JSON.parse(scripts[0].replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));
  assert.equal(ld.length, 2, 'one Event per night');
  assert.equal(ld[0]['@type'], 'MusicEvent');
  assert.equal(ld[0].name, 'Bruno ' + nasty + ' — First show');
  assert.equal(ld[0].startDate, '2026-11-27T07:00:00+00:00');
  assert.equal(ld[0].location.name, 'Eden Park');
  assert.deepEqual(ld[0].image, ['https://proj.supabase.co/storage/v1/object/public/event-pictures/series/s1/a%20b.png']);
  assert.deepEqual(ld[1].image, ['https://proj.supabase.co/storage/v1/object/public/event-pictures/nights/e2.jpg'],
    'a night with its own picture uses it');
  assert.ok(!('offers' in ld[0]), 'prices are loaded in the browser, never in the markup');
});

test('a series page has its title, canonical, Open Graph and each night', async () => {
  const site = await load();
  const html = site.renderSeries(PROJECT, series(), { now: NOW, noindex: false });
  assert.match(html, /<link rel="canonical" href="https:\/\/talli\.co\.nz\/events\/bruno-mars">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/proj\.supabase\.co\/storage/);
  assert.match(html, /<title>Bruno &lt;\/script&gt;/);
  assert.ok(!/name="robots"/.test(html), 'production with nights to come is indexable');
  assert.match(html, /id="night-e1"[\s\S]*Book parking[\s\S]*id="night-e2"[\s\S]*Tell me when it opens/);
  // Plan A3: the flow is on this page, so a night opens it here.
  assert.match(html, /href="\/events\/bruno-mars\?night=e1"/);
  assert.match(html, /data-night-id="e1" data-night-state="on_sale"/);
  assert.match(html, /data-night-id="e2" data-night-state="soon"/);
  assert.match(html, /id="bk-nights"/);
  assert.match(html, /<script src="\/assets\/booking\.js"><\/script>/);
  assert.ok(!/\/book\?event=/.test(html), 'no night leaves the page to book');
  // A night's row carries no picture of its own, even when the night has
  // one: the series picture at the top is the page's only picture.
  assert.ok(!/nights\/e2\.jpg/.test(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '')),
    'a night picture is not shown in its row');
  assert.ok(!/ev-night-pic/.test(html), 'no picture element in the night rows');
});

test('a series with nothing to come carries no booking flow', async () => {
  const site = await load();
  const html = site.renderSeries(PROJECT, Object.assign(series(), { nights: [] }), { now: NOW, noindex: false });
  assert.ok(!/booking\.js/.test(html));
  assert.ok(!/id="bk-tiers-step"/.test(html));
});

// assets/booking.js looks elements up by id. Both pages that run it must
// carry every one, or a step silently never appears.
test('book.html and the series page both carry every element booking.js uses', async () => {
  const site = await load();
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'booking.js'), 'utf8');
  const ids = [...new Set([...js.matchAll(/\bel\('([a-z0-9-]+)'\)/g)].map((m) => m[1]))]
    // Step 1 differs by page: the list of nights is rendered by the series
    // page, and fetched by book.html. The merch grid is book.html's alone.
    .filter((id) => !['bk-events', 'bk-nights', 'bk-merch'].includes(id));
  assert.ok(ids.length > 20, 'found the ids booking.js uses');
  const book = fs.readFileSync(path.join(ROOT, 'book.html'), 'utf8');
  const seriesPage = site.renderSeries(PROJECT, series(), { now: NOW, noindex: false });
  for (const id of ids) {
    assert.match(book, new RegExp(`id="${id}"`), `book.html has #${id}`);
    assert.match(seriesPage, new RegExp(`id="${id}"`), `the series page has #${id}`);
  }
  assert.match(book, /id="bk-events"/);
  assert.match(seriesPage, /id="bk-nights"/);
});

test('noindex on every non-production page, and on a series with nothing to come', async () => {
  const site = await load();
  const robots = /<meta name="robots" content="noindex, nofollow, noarchive">/;
  assert.match(site.renderSeries(PROJECT, series(), { now: NOW, noindex: true }), robots);
  assert.match(site.renderCatalogue(PROJECT, [], { noindex: true }), robots);
  assert.match(site.renderSeries(PROJECT, Object.assign(series(), { nights: [] }), { now: NOW, noindex: false }), robots);
  assert.match(site.renderNotFound({}), robots);
});

test('a night past its online close says so, and so does one not yet on sale', async () => {
  const site = await load();
  const n = series().nights[0];
  assert.equal(site.nightState(n, NOW).key, 'on_sale');
  assert.equal(site.nightState(n, new Date('2026-11-27T06:30:00Z')).key, 'closed');
  assert.equal(site.nightState(series().nights[1], NOW).key, 'soon');
});

test('the sitemap lists the static pages, the catalogue and every series', async () => {
  const site = await load();
  const xml = site.renderSitemap([{ slug: 'bruno-mars' }, { slug: 'blues' }]);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, [
    ...site.STATIC_PAGES.map((p) => 'https://talli.co.nz' + p),
    'https://talli.co.nz/events',
    'https://talli.co.nz/events/bruno-mars',
    'https://talli.co.nz/events/blues',
  ]);
});

test('a slug that is not a slug is not looked up', async () => {
  const site = await load();
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(url); return new Response('[]'); };
  try {
    for (const slug of ['', '../etc', 'a,b', 'Bruno', 'x)&or=(1', 'a--b']) {
      assert.equal(await site.loadSeries(PROJECT, slug, NOW), null, slug);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(calls, []);
});

test('a database that will not answer gives 503, not a page that says nothing is on', async () => {
  const site = await load();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('down', { status: 500 });
  try {
    const cat = await site.handleCatalogue(new Request('https://talli.co.nz/events'), PROJECT, NOW);
    assert.equal(cat.status, 503);
    assert.equal(cat.headers.get('cache-control'), 'no-store');
    const map = await site.handleSitemap(new Request('https://talli.co.nz/sitemap.xml'), PROJECT, NOW);
    assert.equal(map.status, 200, 'the sitemap still lists the static pages');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('each route file reads the project its hostname names, and no other', async () => {
  const routes = [
    ['functions/events/index.js', {}],
    ['functions/events/[slug].js', { slug: 'bruno-mars' }],
    ['functions/sitemap.xml.js', {}],
  ];
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return new Response('[]'); };
  try {
    for (const [file, params] of routes) {
      const mod = await import(pathToFileURL(path.join(ROOT, file)).href);
      for (const [host, ref] of [['talli.co.nz', 'oxzwfemyavznykqixhvk'],
                                 ['staging.talli.pages.dev', 'uhdoverwvlxvyyctskle']]) {
        seen.length = 0;
        const res = await mod.onRequestGet({ request: new Request(`https://${host}/x`), params });
        assert.ok(res.status === 200 || res.status === 404, `${file} on ${host}: ${res.status}`);
        assert.ok(seen.length > 0, `${file} read nothing`);
        for (const url of seen) assert.ok(url.startsWith(`https://${ref}.supabase.co/rest/v1/`), `${file} on ${host} read ${url}`);
        assert.equal(res.headers.get('x-robots-tag'), host === 'talli.co.nz' ? null : 'noindex, nofollow, noarchive',
          `${file} on ${host}`);
      }
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a series page does not carry the conditions of entry; the confirmation page does', () => {
  // The series page is for choosing a night and a place to park. The
  // conditions are on the night's checklist, once the booking is paid.
  const site = fs.readFileSync(path.join(ROOT, 'functions', '_lib', 'site.js'), 'utf8');
  assert.doesNotMatch(site, /conditionsOfEntry/);
  assert.doesNotMatch(site, /Before you go/);
});

test('the confirmation page carries both of Eden Park\'s conditions-of-entry addresses', () => {
  const confirmed = fs.readFileSync(path.join(ROOT, 'assets', 'confirmed.js'), 'utf8');
  assert.match(confirmed, /https:\/\/edenpark\.co\.nz\/conditions-of-entry\/conditions-of-entry-concerts\//);
  assert.match(confirmed, /https:\/\/edenpark\.co\.nz\/conditions-of-entry\/'/);
});

test('a series page is one column: the picture above the nights, which open at the top', async () => {
  const { renderSeries } = await load();
  const project = { supabaseUrl: 'https://example.supabase.co' };
  const night = { id: 'n1', name: 'X', starts_at: '2030-01-01T07:00:00Z', status: 'on_sale', venue: null };
  const series = { slug: 'x', name: 'X', kind: 'concert', venue: 'Eden Park', picture_path: 'x.jpg', nights: [night] };
  const html = renderSeries(project, series, { now: new Date('2029-12-01') });
  assert.match(html, /<main class="wrap tight">/);
  assert.doesNotMatch(html, /ev-with-pic|ev-pic-col|ev-main-col/);
  assert.match(html, /<img class="ev-hero-pic"/);
  assert.match(html, /<div class="bk-step-head ev-step-head" id="ev-nights">/);
  assert.match(html, /<span class="ev-night-venue">Eden Park<\/span>\s*<span class="ev-night-status">/);
});

test('the What\'s on cards open their series at the nights', async () => {
  const { renderCatalogue } = await load();
  const project = { supabaseUrl: 'https://example.supabase.co' };
  const night = { id: 'n1', name: 'X', starts_at: '2030-01-01T07:00:00Z', status: 'on_sale', venue: null };
  const series = { slug: 'x', name: 'X', kind: 'concert', venue: 'Eden Park', picture_path: null, nights: [night] };
  const html = renderCatalogue(project, [series], { now: new Date('2029-12-01') });
  assert.match(html, /href="\/events\/x#ev-nights"/);
});

test('a /go page promises no warden and no "within 100m", for a site or a block', async () => {
  const site = await load();
  const project = site.projectFor('talli.co.nz');
  const base = { slug: 'x', name: 'X', address: '70 Gribblehurst Rd, Sandringham', pictures: [], nights: [] };
  for (const place of [
    { ...base, kind: 'site' },
    { ...base, kind: 'block', several: true },
    { ...base, kind: 'block', several: false },
  ]) {
    const html = site.renderPlace(project, place, { now: new Date('2026-12-01T00:00:00Z') });
    assert.doesNotMatch(html, /within 100m|warden will/i, JSON.stringify(place));
    assert.match(html, /70 Gribblehurst Rd/, 'the street is named');
  }
});

// --- the sign's page on the night (December release, Task 8) -------------
//
// A database that answers loadPlace's questions from a short list, the way
// PostgREST would: one site, 86 Paice Ave, in a block of its own, with one
// night, and the filters on starts_at applied for real, so the day
// boundaries are tested and not assumed.
const SIGN = {
  id: '22222222-2222-2222-2222-222222222222', name: '86 Paice Ave',
  address: '86 Paice Avenue, Sandringham, Auckland 1025', lat: -36.88, lng: 174.74,
  walk_minutes: 12, slug: '86paice', block_id: null, site_picture: [],
};
const GNR = {
  id: 'e-gnr', name: 'Guns N Roses', night_label: null, venue: 'Eden Park',
  // 8pm on Thursday 17 December in Auckland (NZDT, UTC+13).
  starts_at: '2026-12-17T07:00:00+00:00', online_sales_close_at: '2026-12-17T06:00:00+00:00',
  status: 'on_sale', picture_path: null,
  event_series: { id: 's-gnr', slug: 'guns-n-roses', name: 'Guns N Roses', kind: 'concert',
    venue: 'Eden Park', summary: null, picture_path: null, sort_order: 0 },
};

function fakeDb({ live = true, offerHere = true } = {}) {
  const answer = (u) => {
    const url = new URL(u);
    const q = decodeURIComponent(url.search);
    const p = url.pathname.replace('/rest/v1', '');
    if (p === '/property' && q.includes('slug=eq.')) return [SIGN];
    if (p === '/event_offer' && q.includes('offer_tier')) {
      return offerHere ? [{ offer_tier: [{ arrival_from: '2026-12-17T03:30:00+00:00' },
        { arrival_from: '2026-12-17T02:30:00+00:00' }] }] : [];
    }
    if (p === '/event_offer') return offerHere ? [{ event_id: GNR.id, property_id: SIGN.id }] : [];
    if (p === '/event' && q.includes('is_live=is.true')) return live ? [GNR] : [];
    if (p === '/event') {
      const after = /starts_at=gt\.([^&]+)/.exec(q);
      const from = /starts_at=gte\.([^&]+)/.exec(q);
      const until = /starts_at=lt\.([^&]+)/.exec(q);
      return [GNR].filter((n) => {
        const t = Date.parse(n.starts_at);
        return (!after || t > Date.parse(after[1])) && (!from || t >= Date.parse(from[1])) &&
          (!until || t < Date.parse(until[1]));
      });
    }
    throw new Error('the fake database was not asked that: ' + u);
  };
  return async (u) => new Response(JSON.stringify(answer(String(u))));
}

async function withDb(db, fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = db;
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
}

const ON_THE_NIGHT = new Date('2026-12-17T05:00:00Z'); // 6pm, Thursday 17 December

test('loadPlace knows the live night here, and when its arrivals start', async () => {
  const site = await load();
  const place = await withDb(fakeDb(), () => site.loadPlace(PROJECT, '86paice', ON_THE_NIGHT));
  assert.deepEqual(place.live, {
    event_id: GNR.id, starts_at: GNR.starts_at, arrival_from_min: '2026-12-17T02:30:00+00:00',
    online_sales_close_at: GNR.online_sales_close_at, series_slug: 'guns-n-roses',
  });
  assert.equal(place.yesterday, false);

  // A live night somewhere else is not a live night here.
  const elsewhere = await withDb(fakeDb({ offerHere: false }),
    () => site.loadPlace(PROJECT, '86paice', ON_THE_NIGHT));
  assert.equal(elsewhere.live, null);
  const none = await withDb(fakeDb({ live: false }), () => site.loadPlace(PROJECT, '86paice', ON_THE_NIGHT));
  assert.equal(none.live, null);
});

test('a night left live overnight is over at 4am: the morning after takes over', async () => {
  const site = await load();
  // is_live still set on Thursday's night (the fake answers it for every
  // query), so only loadPlace's own rule can end it.
  const at = (iso) => withDb(fakeDb(), () => site.loadPlace(PROJECT, '86paice', new Date(iso)));
  const late = await at('2026-12-17T14:59:00Z'); // 3:59am Friday
  assert.ok(late.live, 'still the night at 3:59am');
  assert.equal(late.yesterday, false);
  const morning = await at('2026-12-17T15:00:00Z'); // 4:00am Friday
  assert.equal(morning.live, null, 'no check-in from 4am');
  assert.equal(morning.yesterday, true, 'the rating instead');
  const html = site.renderPlace(PROJECT, morning, { now: new Date('2026-12-17T15:00:00Z') });
  assert.doesNotMatch(html, /go-checkin/);
  assert.match(html, /go-rate-link/);
});

test('the morning after is the next calendar day in Auckland, all of it and no more', async () => {
  const site = await load();
  const at = (iso) => withDb(fakeDb({ live: false }), () => site.loadPlace(PROJECT, '86paice', new Date(iso)));
  // Friday 18 December in Auckland runs from 11:00Z on the 17th to 10:59Z on the 18th.
  assert.equal((await at('2026-12-17T11:00:00Z')).yesterday, true, '12:00am Friday');
  assert.equal((await at('2026-12-17T20:00:00Z')).yesterday, true, '9am Friday');
  assert.equal((await at('2026-12-18T10:59:00Z')).yesterday, true, '11:59pm Friday');
  assert.equal((await at('2026-12-17T10:59:00Z')).yesterday, false, '11:59pm Thursday is still the night');
  assert.equal((await at('2026-12-18T11:00:00Z')).yesterday, false, 'Saturday is too late');
});

test('on a live night the sign checks in by plate, with directions, help and contact', async () => {
  const site = await load();
  const place = await withDb(fakeDb(), () => site.loadPlace(PROJECT, '86paice', ON_THE_NIGHT));
  const html = site.renderPlace(PROJECT, place, { now: ON_THE_NIGHT });
  assert.match(html, /<form[^>]* id="go-checkin"/);
  assert.match(html, /id="go-plate"/);
  assert.match(html, /I&rsquo;ve parked/);
  assert.match(html, /id="go-google" href="https:\/\/www\.google\.com\/maps\/dir\/[^"]*"[^>]*>Google Maps</);
  // Apple Maps is a button beside it, not a line of small print under it.
  assert.match(html, /<a class="btn btn-outline" id="go-apple" href="https:\/\/maps\.apple\.com\/[^"]*"[^>]*>Apple Maps</);
  assert.doesNotMatch(html, /Or open in Apple Maps|Come to /);
  // Get help texts Andrew, with the site and (until one is typed) no plate.
  const help = /<a [^>]*id="go-help"[^>]*>/.exec(html)[0];
  assert.match(help, /href="sms:\+6421347028\?&amp;body=[^"]*86%20Paice%20Avenue[^"]*no%20plate/);
  assert.match(help, /data-talli-sms/);
  assert.match(/<a [^>]*id="go-contact"[^>]*>/.exec(html)[0], /href="\/contact"/);
  assert.match(html, /Arrive from 3:30pm\. Earlier is easier\./);
  // What the browser needs to post the check-in and to book.
  assert.match(html, /data-go-slug="86paice"/);
  assert.match(html, new RegExp(`data-go-live="${GNR.id}"`));
  assert.match(html, /data-go-series="guns-n-roses"/);
  assert.match(html, /<script src="\/assets\/contact-us\.js"><\/script>\s*<script src="\/assets\/go\.js"><\/script>/);

  // Any other day: none of it, and go.js is still there to notice a night starting.
  const quiet = site.renderPlace(PROJECT, Object.assign({}, place, { live: null }), { now: ON_THE_NIGHT });
  assert.doesNotMatch(quiet, /go-checkin|go-help|Earlier is easier/);
  assert.match(quiet, /data-go-live=""/);
  assert.match(quiet, /<script src="\/assets\/go\.js"><\/script>/);
  assert.match(quiet, /id="go-google"[^>]*>Open in Google Maps</);
});

test('a live night is cached for a minute, any other day for five', async () => {
  const site = await load();
  const req = new Request('https://talli.co.nz/go/86paice');
  const live = await withDb(fakeDb(), () => site.handlePlace(req, PROJECT, '86paice', ON_THE_NIGHT));
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('cache-control'), 'public, max-age=60');
  const quiet = await withDb(fakeDb({ live: false }), () => site.handlePlace(req, PROJECT, '86paice', ON_THE_NIGHT));
  assert.equal(quiet.headers.get('cache-control'), 'public, max-age=300');
});

test('the morning after, the sign asks how the night was, with the site filled in', async () => {
  const site = await load();
  const morning = new Date('2026-12-17T21:00:00Z'); // 10am Friday
  const place = await withDb(fakeDb({ live: false }), () => site.loadPlace(PROJECT, '86paice', morning));
  assert.equal(place.yesterday, true);
  // The next night to book, so the list is not empty.
  place.nights = [Object.assign({}, GNR, { id: 'e-next', starts_at: '2027-01-09T07:00:00+00:00' })];
  const html = site.renderPlace(PROJECT, place, { now: morning });
  assert.match(html, new RegExp(`id="go-rate-link" href="/\\?site=${SIGN.id}#rate"`));
  assert.ok(html.indexOf('go-rate-link') < html.indexOf('Book your space here'), 'the rating comes first');
  assert.match(html, /href="\/events\/guns-n-roses\?night=e-next"/, 'and the nights to book are still there');
  assert.doesNotMatch(html, /go-checkin/);

  const later = site.renderPlace(PROJECT, Object.assign({}, place, { yesterday: false }), { now: morning });
  assert.doesNotMatch(later, /go-rate-link/);
});

test('the sign\'s phone number is the one talli-config.js gives every page', async () => {
  const site = await load();
  const window = { location: { hostname: 'talli.co.nz' } };
  const el = () => ({ setAttribute() {}, appendChild() {}, insertBefore() {} });
  vm.runInNewContext(CONFIG, { window, document: {
    readyState: 'complete', documentElement: el(), head: el(), body: Object.assign(el(), { firstChild: null }),
    createElement: el, querySelector: () => null, addEventListener() {},
  } });
  assert.deepEqual(site.CONTACT, { phone: window.TALLI.contact.phone, phoneIntl: window.TALLI.contact.phoneIntl });
});
