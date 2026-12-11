/* =====================================================================
   The booking map: a pill per driveway, bubbles where they overlap.

   A customer books an exact driveway (Andrew, 11 Dec), so the map has a
   pill per house. Pills that would sit on top of each other at the zoom
   the map is at are one bubble with a count; tapping it zooms in and
   lists every driveway in it. Tapping a driveway's own pill shows its
   card first, then the nearest three others that have something to
   sell, in order of distance.

   Five single-site areas are made here, in a line running north from a
   point well away from the fixture areas (which are further off than any
   of these):

       A -- B -- C -- D          E sits beside A but has nothing to sell

   Their sort order is deliberately not their distance order, so a list
   in the database's order would fail. They are removed afterwards.
   ===================================================================== */
'use strict';
const { test, expect } = require('./fixtures');
const { FIX, rest } = require('../lib/stack');
const { pillOf, ownPill, members, tapPillOf, tapOwnPill } = require('../lib/booking-map');

const NIGHT = FIX.night;
const HOST = '33333333-3333-4333-8333-3333333333a1';
const STEP = 0.0005; // about 55m of latitude
const LAT0 = -36.8700;
const LNG0 = 174.7450;

// Steps north of A, sort order, the types it sells, capacity, gate reserve.
const AREAS = [
  { key: 'A', north: 0, sort: 1, types: ['standard', 'priority'], cap: 3, reserve: 0 },
  { key: 'B', north: 1, sort: 4, types: ['standard'], cap: 3, reserve: 0 },
  { key: 'C', north: 2, sort: 2, types: ['standard'], cap: 3, reserve: 0 },
  { key: 'D', north: 3, sort: 3, types: ['standard'], cap: 3, reserve: 0 },
  // Nothing online and nothing held for the gate: not to be offered.
  { key: 'E', north: 0.2, sort: 5, types: ['standard'], cap: 0, reserve: 0 },
];
const name = (k) => `Map ${k} (test)`;
const siteId = (i) => `33333333-3333-4333-8333-3333333333b${i}`;
const names = () => AREAS.map((a) => `"${name(a.key)}"`).join(',');

async function cleanUp() {
  const ids = AREAS.map((_, i) => siteId(i)).join(',');
  await rest(`event_offer?property_id=in.(${ids})`, { method: 'DELETE' });
  await rest(`block?name=in.(${names()})`, { method: 'PATCH', body: { anchor_property_id: null } });
  await rest(`property?id=in.(${ids})`, { method: 'DELETE' });
  await rest(`block?name=in.(${names()})`, { method: 'DELETE' });
  await rest(`host?id=eq.${HOST}`, { method: 'DELETE' });
}

test.beforeAll(async () => {
  await cleanUp();
  await rest('host', { method: 'POST', body: {
    id: HOST, name: 'TEST Map host', email: 'host.map@example.com',
    platform_share: 0.5, payout_method: 'manual_bank',
  } });
  const blocks = await rest('block', { method: 'POST', prefer: 'return=representation',
    body: AREAS.map((a) => ({ name: name(a.key), sort_order: a.sort })) });
  const blockOf = Object.fromEntries(blocks.map((b) => [b.name, b.id]));
  await rest('property', { method: 'POST', body: AREAS.map((a, i) => ({
    id: siteId(i), host_id: HOST, name: `TEST Map ${a.key}`,
    address: `${i + 1} Map Road, Auckland (test site)`, walk_minutes: 9, active: true,
    block_id: blockOf[name(a.key)], lat: LAT0 + a.north * STEP, lng: LNG0,
  })) });
  for (const [i, a] of AREAS.entries()) {
    await rest(`block?id=eq.${blockOf[name(a.key)]}`, { method: 'PATCH',
      body: { anchor_property_id: siteId(i) } });
  }
  const offers = await rest('event_offer', { method: 'POST', prefer: 'return=representation',
    body: AREAS.map((a, i) => ({ event_id: NIGHT, property_id: siteId(i), status: 'confirmed' })) });
  const at = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
  const tiers = [];
  offers.forEach((o) => {
    const a = AREAS[AREAS.findIndex((_, i) => siteId(i) === o.property_id)];
    a.types.forEach((code, n) => tiers.push({
      event_offer_id: o.id, code, label: code === 'standard' ? 'Standard' : 'Priority exit',
      price_cents: code === 'standard' ? 3500 : 4500, zone_codes: [],
      bay_kind: code === 'standard' ? 'no_clear_exit' : 'free_exit',
      guarantees_clear_exit: code !== 'standard', sort_order: n + 1, active: true,
      capacity: a.cap, gate_reserve: a.reserve,
      arrival_from: at(100), arrival_until: at(110), departure_by: at(114),
    }));
  });
  await rest('offer_tier', { method: 'POST', body: tiers });
});
test.afterAll(cleanUp);

async function seriesOf(night) {
  const [{ event_series: series }] = await rest(`event?id=eq.${night}&select=event_series(slug)`);
  return series.slug;
}

const card = (k) => `TEST Map ${k}`;
const id = (k) => siteId(AREAS.findIndex((a) => a.key === k));

const titles = (page, sel) => page.locator(sel).evaluateAll((els) =>
  els.map((e) => e.querySelector('.bk-card-title').textContent));

test('driveways whose pills would overlap are one bubble, and tapping it zooms in and lists them', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(NIGHT)}?night=${NIGHT}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  // A to D are 55m apart in a line: at the zoom a whole night is framed
  // at, A shares a bubble with at least B (how many more depends on the
  // screen). E has nothing to sell and is in no pill at all.
  const bubble = pillOf(page, id('A'));
  await expect(bubble).toHaveCount(1);
  const inIt = await members(bubble);
  expect(inIt).toEqual(expect.arrayContaining([id('A'), id('B')]));
  await expect(bubble.locator('.bk-map-count')).toHaveText(String(inIt.length));
  await expect(page.locator(`#bk-map .bk-map-pill[data-sites*="${id('E')}"]`)).toHaveCount(0);
  // Its houses are still marked, each with its own dot.
  expect(await page.locator('#bk-map .leaflet-overlay-pane path').count()).toBeGreaterThanOrEqual(inIt.length);

  await tapPillOf(page, id('A'));
  // Every driveway that was in it, to choose from below the map.
  const cards = '#bk-blocks label.bk-card-block';
  await expect(page.locator(cards)).toHaveCount(inIt.length);
  const byId = Object.fromEntries(AREAS.map((a) => [id(a.key), card(a.key)]));
  expect((await titles(page, cards)).sort()).toEqual(inIt.map((x) => byId[x]).sort());
  // Nothing is chosen for them: the bubble was not one driveway.
  await expect(page.locator(`${cards}:has(input:checked)`)).toHaveCount(0);
  // And zoomed in far enough that each now has its own pill.
  for (const x of inIt) await expect(ownPill(page, x)).toHaveCount(1);
});

test('tapping a driveway under a type shows it, then the nearest three by distance', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(NIGHT)}?night=${NIGHT}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill').first()).toBeVisible();

  // From A: B, C, D by distance. Not the fixture driveways, which are
  // further than the third; not E, which has nothing to sell; not in sort
  // order.
  await tapOwnPill(page, id('A'));
  const cards = '#bk-blocks label.bk-card-block';
  await expect(page.locator(cards)).toHaveCount(4);
  await expect.poll(() => titles(page, cards)).toEqual(['A', 'B', 'C', 'D'].map(card));
  // A has space, so it is chosen.
  await expect(page.locator(`${cards}:has(input:checked) .bk-card-title`)).toHaveText(card('A'));

  // From D the line runs the other way: C, B, A.
  await tapOwnPill(page, id('D'));
  await expect.poll(() => titles(page, cards)).toEqual(['D', 'C', 'B', 'A'].map(card));
  await expect(page.locator(`${cards}:has(input:checked) .bk-card-title`)).toHaveText(card('D'));
});

test('under "All", a tapped driveway with several types opens and its neighbours stay shut', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(NIGHT)}?night=${NIGHT}`);
  await expect(page.locator('input[name="bk-type"][value="all"]')).toBeChecked();
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill').first()).toBeVisible();

  await tapOwnPill(page, id('A'));
  const areas = page.locator('#bk-blocks .bk-area');
  await expect(areas).toHaveCount(4);
  await expect.poll(() => titles(page, '#bk-blocks .bk-area')).toEqual(['A', 'B', 'C', 'D'].map(card));
  // A sells two types and is the one open, at both of them.
  await expect(areas.nth(0)).toHaveClass(/is-open/);
  await expect(areas.nth(0).locator('.bk-area-type')).toHaveCount(2);
  for (const i of [1, 2, 3]) await expect(areas.nth(i)).not.toHaveClass(/is-open/);

  // A neighbour with one type is one choice when it is opened.
  await areas.nth(1).locator('.bk-card-area').click();
  await expect(areas.nth(1)).toHaveClass(/is-open/);
  await expect(areas.nth(1).locator('.bk-area-type')).toHaveCount(1);
  await expect(areas).toHaveCount(4);
});
