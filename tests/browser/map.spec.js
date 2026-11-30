/* =====================================================================
   The booking map: a tapped pill shows its area and the three nearest.

   Every simple site is its own area, so the map has a pill per house and
   a tap can land on the wrong one. Tapping a pill shows that area's card
   first, then the nearest three other areas that have something to sell,
   in order of distance.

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

// A pill is a 0x0 anchor with a pill drawn on it, and at phone width the
// pills sit on top of each other, so the tap is sent to the pill itself.
const tapPill = (page, key) => page.locator(
  `#bk-map .leaflet-marker-icon[title^="${name(key)}"] .bk-map-pill`).dispatchEvent('click');

const titles = (page, sel) => page.locator(sel).evaluateAll((els) =>
  els.map((e) => e.querySelector('.bk-card-title').textContent));

test('tapping a pill under a type shows its area, then the nearest three by distance', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(NIGHT)}?night=${NIGHT}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill').first()).toBeVisible();

  // From A: B, C, D by distance. Not the fixture areas, which are further
  // than the third; not E, which has nothing to sell; not in sort order.
  await tapPill(page, 'A');
  const cards = '#bk-blocks label.bk-card-block';
  await expect(page.locator(cards)).toHaveCount(4);
  expect(await titles(page, cards)).toEqual([name('A'), name('B'), name('C'), name('D')]);
  // A has space, so it is chosen, as a tap on its pill was before.
  await expect(page.locator(`${cards}:has(input:checked) .bk-card-title`)).toHaveText(name('A'));

  // From D the line runs the other way: C, B, A.
  await tapPill(page, 'D');
  expect(await titles(page, cards)).toEqual([name('D'), name('C'), name('B'), name('A')]);
  await expect(page.locator(`${cards}:has(input:checked) .bk-card-title`)).toHaveText(name('D'));
});

test('under "All", a tapped area with several types opens and its neighbours stay shut', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(NIGHT)}?night=${NIGHT}`);
  await expect(page.locator('input[name="bk-type"][value="all"]')).toBeChecked();
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill').first()).toBeVisible();

  await tapPill(page, 'A');
  const areas = page.locator('#bk-blocks .bk-area');
  await expect(areas).toHaveCount(4);
  expect(await titles(page, '#bk-blocks .bk-area')).toEqual(
    [name('A'), name('B'), name('C'), name('D')]);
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
