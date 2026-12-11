/* =====================================================================
   A customer on the booking page.

   Everything is real except Stripe's hosted page, which the local stack
   cannot reach: when the page posts to create-checkout, the test checks
   what was sent, takes the same hold the function would, has the real
   stripe-webhook confirm it from a correctly signed delivery, and sends
   the browser to the real confirmation page.
   ===================================================================== */
'use strict';
const { test, expect } = require('./fixtures');
const { FIX, rest, rpc, plate, forget } = require('../lib/stack');
const { deliver, sessionCompleted } = require('../lib/stripe');
const { pillOf, members, tapPillOf } = require('../lib/booking-map');

const made = [];
test.afterAll(() => forget(made));

// The fixture berm has no map position of its own. A test can give it one
// (as in production), and it is put back after.
const BERM = `property?id=eq.${FIX.berm}`;
const berm = (on) => rest(BERM, { method: 'PATCH',
  body: on ? { lat: -36.8801, lng: 174.7449 } : { lat: null, lng: null } });
test.afterAll(() => berm(false));

// A customer books one exact driveway (Andrew, 11 Dec). The two fixture
// Gribblehurst driveways are 20m apart, so on the map they are always one
// bubble: tapping it lists both, and the customer opens the one they want.
const GRIB = 'TEST Gribblehurst anchor';
const card = (page, name) => page.locator('#bk-blocks .bk-area', { hasText: name });
async function openGrib(page) {
  await tapPillOf(page, FIX.gribAnchor);
  await card(page, GRIB).locator('.bk-card-area').click();
  await expect(card(page, GRIB)).toHaveClass(/is-open/);
  return card(page, GRIB);
}

// Until the pins have been read and the map is drawn, every area is listed
// (the cards are all there is to pick from); once it is up, only the area
// picked on it is. So a test that means "the open area is Paice" waits for
// the list to shrink to one first: asserting on `.bk-card-area` straight
// away is a strict-mode failure whenever the pins are slow, which on a
// tablet they sometimes are.
async function expectOnlyPaiceOpen(page) {
  await expect(page.locator('#bk-blocks .bk-area')).toHaveCount(1);
  await expect(page.locator('#bk-blocks .bk-area .bk-card-area')).toContainText('Paice');
}

// Open the night's booking flow from the series page.
async function tap1(page) {
  await page.locator(`#night-${FIX.night}`).getByRole('link', { name: 'Book parking' }).click();
  await expect(page.locator('#bk-tiers-step')).toBeVisible();
}

async function seriesOf(night) {
  const [{ event_series: series }] = await rest(`event?id=eq.${night}&select=event_series(slug)`);
  return series.slug;
}

test('a customer books a driveway from the series page, and is sent to that driveway', async ({ page }) => {
  const rego = plate('BC');
  made.push(rego);
  const taps = [];
  const tap = async (locator) => { taps.push(locator); await locator.click(); };
  const tapPill = async (id) => { taps.push(id); await tapPillOf(page, id); };

  await page.goto(`/events/${await seriesOf(FIX.night)}`);
  await tap(page.locator(`#night-${FIX.night}`).getByRole('link', { name: 'Book parking' }));
  await expect(page.locator('#bk-tiers-step')).toBeVisible();

  // "All" is the chip that is on; areas are picked on the map, not from a
  // list, which only shows the one picked.
  await expect(page.locator('input[name="bk-type"][value="all"]')).toBeChecked();
  // 86 Paice Ave is selected to begin with: its area is open below the
  // map, so there is no prompt, and tapping another pin moves it.
  await expect(page.locator('#bk-blocks .bk-map-prompt')).toHaveCount(0);
  await expect(page.locator('#bk-blocks .bk-area')).toHaveCount(1);
  await expect(page.locator('#bk-blocks .bk-area .bk-card-area')).toContainText('Paice');
  // Every type's cheapest price on its chip, before any area is picked.
  await expect(page.locator('label.bk-chip', { hasText: 'Standard' }).locator('.bk-chip-price')).toHaveText('$30+');
  await expect(page.locator('label.bk-chip', { hasText: 'Priority' }).locator('.bk-chip-price')).toHaveText('$40+');
  await expect(page.locator('label.bk-chip', { hasText: 'Valet' }).locator('.bk-chip-price')).toHaveText('$45');
  // No "this address or a driveway within 100m": the driveway is the one booked.
  await expect(page.locator('#bk-blocks')).not.toContainText(/within 100m|warden/i);

  // The Gribblehurst bubble lists both its driveways; the anchor is opened.
  await tapPill(FIX.gribAnchor);
  await expect(card(page, 'TEST Gribblehurst neighbour')).toHaveCount(1);
  await tap(card(page, GRIB).locator('.bk-card-area'));
  await tap(card(page, GRIB).locator('.bk-area-type', { hasText: 'Standard' }));
  await expect(page.locator('#bk-summary-price')).toHaveText('$40');
  await expect(page.locator('#bk-summary-event')).not.toContainText('within 100m');
  await expect(page.locator('#bk-summary-arrival')).not.toContainText('between');
  await page.fill('#bk-name', 'Browser Buyer');
  await page.fill('#bk-email', 'browser.buyer@example.com');
  await page.fill('#bk-phone', '021 555 0142');
  await page.fill('#bk-rego', rego);

  // Said before the Pay button, not after: it is part of what they agree to.
  await expect(page.locator('#bk-courtesy')).toHaveText('You may be blocking someone in. Please be courteous, come back promptly, and answer your phone if we call.');
  const before = await page.evaluate(() =>
    !!(document.getElementById('bk-courtesy').compareDocumentPosition(
      document.getElementById('bk-submit')) & Node.DOCUMENT_POSITION_FOLLOWING));
  expect(before, 'the courtesy line comes before the Pay button').toBe(true);

  let sent = null;
  await page.route('**/functions/v1/create-checkout', async (route) => {
    sent = route.request().postDataJSON();
    const id = await rpc('hold_booking', {
      p_event_id: sent.event_id, p_property_id: sent.property_id, p_tier_code: sent.tier_code,
      p_email: sent.email, p_name: sent.name, p_rego: sent.vehicle_rego,
    });
    const event = sessionCompleted(id);
    await rest(`booking?id=eq.${id}`, { method: 'PATCH',
      body: { stripe_checkout_session_id: event.data.object.id } });
    const delivered = await deliver(event);
    expect(delivered.status).toBe(200);
    // The exact driveway chosen, not an area for the database to pick in.
    expect(sent.property_id).toBe(FIX.gribAnchor);
    expect(sent).not.toHaveProperty('block_id');
    await route.fulfill({ json: {
      url: `/booking-confirmed.html?session_id=${event.data.object.id}`, booking_id: id,
    } });
  });

  await tap(page.locator('#bk-submit'));
  await expect(page.locator('#cf-headline')).toHaveText(/booked in/);
  // The exact driveway, the arrival line and the courtesy line; no warden
  // promised and no "within 100m".
  await expect(page.locator('#cf-courtesy')).toHaveText('You may be blocking someone in. Please be courteous, come back promptly, and answer your phone if we call.');
  await expect(page.locator('#cf-arrive')).toHaveText(/^Arrive from \d{1,2}:\d{2}(am|pm)\. Earlier is easier\.$/);
  await expect(page.locator('#cf-come-to')).toHaveText(/^Come to .+\.$/);
  await expect(page.locator('.cf-next')).not.toContainText(/within 100m|warden will/i);
  // Night, the bubble on the map, the driveway in it, its type, pay: the
  // details are typed, not tapped. (Gribblehurst's two driveways are 20m
  // apart, one bubble at every zoom, so choosing between them is a tap.)
  expect(taps.length).toBeLessThanOrEqual(5);

  // What the page asked for: a night, an area, a type. Never an amount.
  // The one price-shaped field is the figure it showed, sent as an
  // expectation that checkout compares against the database and refuses on
  // (plan B1, PRICE_CHANGED) — it is never what is charged. Anything else
  // that looks like a price is still not allowed to leave the page.
  expect(sent).toMatchObject({ event_id: FIX.night, tier_code: 'standard', vehicle_rego: rego });
  expect(sent.expected_price_cents).toBe(4000);
  for (const key of Object.keys(sent)) {
    if (key === 'expected_price_cents') continue;
    expect(key).not.toMatch(/amount|price|cents|total/i);
  }

  await expect(page.locator('#cf-come-to')).toContainText('Gribblehurst');
  await expect(page.locator('#cf-come-to')).not.toContainText('Paice');
  // Directions are the booked block's /go/ page (plan A4), never Paice Ave's.
  const [booked] = await rest(`property?id=eq.${FIX.gribAnchor}&select=block:block_id(slug)`);
  await expect(page.locator('#cf-directions')).toHaveAttribute('href', '/go/' + booked.block.slug);
  // Eden Park's conditions of entry, for this kind of event, on the night's checklist.
  const [{ event_series: kindOf }] = await rest(`event?id=eq.${FIX.night}&select=event_series(kind)`);
  await expect(page.locator('#cf-conditions a')).toHaveAttribute('href', kindOf && kindOf.kind === 'concert'
    ? 'https://edenpark.co.nz/conditions-of-entry/conditions-of-entry-concerts/'
    : 'https://edenpark.co.nz/conditions-of-entry/');

  const [row] = await rest(`booking?vehicle_rego=eq.${rego}&select=status,amount_cents`);
  expect(row).toEqual({ status: 'paid', amount_cents: 4000 });
});

test('submitting with no phone number shows the field and sends nothing', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const grib = await openGrib(page);
  await grib.locator('.bk-area-type', { hasText: 'Standard' }).click();
  await page.fill('#bk-name', 'Browser Buyer');
  await page.fill('#bk-email', 'browser.nophone@example.com');
  await page.fill('#bk-rego', 'NOPHN1');

  let requests = 0;
  await page.route('**/functions/v1/create-checkout', async (route) => {
    requests += 1;
    await route.abort();
  });
  await page.locator('#bk-submit').click();
  expect(await page.locator('#bk-phone').evaluate((i) => i.validity.valueMissing)).toBe(true);
  await expect(page.locator('#bk-phone')).toHaveAttribute('required', '');
  expect(requests).toBe(0);
});

test('the type chips filter the map and its prices', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const blocks = page.locator('#bk-blocks');

  await page.locator('label.bk-chip', { hasText: 'Valet' }).click();
  // Only 86 Paice Ave sells Valet on this night. Nothing else has any to
  // sell, so nothing else is drawn: no pin, not even a full one.
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill', { hasText: '$45' })).toBeVisible();
  await expect(page.locator('#bk-map .bk-map-pin')).toHaveCount(1);
  expect(await members(pillOf(page, FIX.paice))).toEqual([FIX.paice]);
  await expect(page.locator('#bk-map .bk-map-pin.is-full')).toHaveCount(0);

  await page.locator('label.bk-chip', { hasText: 'Priority' }).click();
  // Both Gribblehurst driveways sell Priority at $50, in one bubble.
  await tapPillOf(page, FIX.gribAnchor);
  const grib = blocks.locator('label.bk-card-block', { hasText: GRIB });
  await expect(grib).toContainText('$50');
  await expect(blocks.locator('label.bk-card-block', { hasText: 'TEST Gribblehurst neighbour' })).toHaveCount(1);
  await grib.click();
  await expect(page.locator('#bk-summary-tier')).toContainText('Priority');
  await expect(page.locator('#bk-summary-tier')).toContainText(GRIB);
  await expect(page.locator('#bk-summary-price')).toHaveText('$50');

  // Changing the chip lets go of the block chosen for the other type.
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-details')).toBeHidden();
  await expect(page.locator('input[name="bk-block"]:checked')).toHaveCount(0);
});

test('"All" is on, each driveway shows from its cheapest price, and opens to its types', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const blocks = page.locator('#bk-blocks');
  await expect(page.locator('label.bk-chip').first()).toHaveText('All');
  await expect(page.locator('input[name="bk-type"][value="all"]')).toBeChecked();
  await expectOnlyPaiceOpen(page);

  // The bubble lists both Gribblehurst driveways, each from its cheapest.
  const grib = await openGrib(page);
  await expect(grib.locator('.bk-card-area .bk-tier-price')).toHaveText('$40+');
  await expect(grib.locator('.bk-area-type')).toHaveCount(2);
  await expect(grib.locator('.bk-area-type', { hasText: 'Priority' }).locator('.bk-tier-price'))
    .toHaveText('$50');
  await expect(card(page, 'TEST Gribblehurst neighbour')).not.toHaveClass(/is-open/);

  await grib.locator('.bk-area-type', { hasText: 'Priority' }).click();
  await expect(page.locator('#bk-summary-tier')).toContainText('Priority');
  await expect(page.locator('#bk-summary-price')).toHaveText('$50');
  // The chosen driveway is picked out on the map (in its bubble, if it is in one).
  await expect(page.locator('.bk-map-pin.is-chosen')).toHaveCount(1);

  // In the chosen colour, with a tick.
  const chosen = page.locator('.bk-map-pin.is-chosen .bk-map-pill');
  await expect(chosen).toHaveCSS('background-color', 'rgb(23, 112, 63)');

  // Picking 86 Paice Ave on the map lets go of the choice at Gribblehurst.
  await tapPillOf(page, FIX.paice);
  await expect(card(page, '86 Paice Ave')).toHaveCount(1);
  await expect(blocks.locator('input:checked')).toHaveCount(0);
  await expect(page.locator('#bk-details')).toBeHidden();
});

test('an extra shows its price top right and its stepper bottom right', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  // 86 Paice Ave is the open area, and the one that sells extras.
  await expectOnlyPaiceOpen(page);
  await page.locator('#bk-blocks .bk-area-type', { hasText: 'Standard' }).click();
  const card = page.locator('#bk-extras .bk-extra').first();
  await expect(card).toBeVisible();
  // The picture loads from the site root, on the series page too.
  await expect.poll(() => card.locator('img').evaluate((i) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
  // Measured in one go: the page is still scrolling to this step, so
  // separate measurements would each see it somewhere else.
  const m = await card.evaluate((c) => {
    const r = (sel) => c.querySelector(sel).getBoundingClientRect();
    return { box: c.getBoundingClientRect(), price: r('.bk-extra-price'),
      step: r('.bk-step-count'), name: r('.bk-extra-name') };
  });
  // Right-hand column, price above the stepper, both right of the name.
  expect(m.price.x).toBeGreaterThan(m.name.x + m.name.width);
  expect(m.step.x).toBeGreaterThan(m.name.x);
  expect(m.price.bottom).toBeLessThanOrEqual(m.step.top + 1);
  expect(m.price.top - m.box.top).toBeLessThan(m.box.height / 2);
  expect(m.step.bottom).toBeGreaterThan(m.box.top + m.box.height / 2);
});

// Extras are handed over by someone on site, which only 86 Paice Ave has
// (property.sells_extras). Elsewhere the step is not offered at all.
test('booking the second area skips the extras step; 86 Paice Ave still shows it', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  await expect(page.locator('#bk-tiers-step')).toBeVisible();

  const grib = await openGrib(page);
  await grib.locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-details')).toBeVisible();
  await expect(page.locator('#bk-extras-step')).toBeHidden();

  // Back to 86 Paice Ave: the step comes back.
  await tapPillOf(page, FIX.paice);
  const paice = card(page, '86 Paice Ave');
  if (!(await paice.getAttribute('class')).includes('is-open')) await paice.locator('.bk-card-area').click();
  await paice.locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-extras-step')).toBeVisible();
});

// A driveway with no map position of its own is drawn with its area's
// anchor, in one bubble with it, so it can still be booked from the map.
test('a driveway with no map position shares its area\u2019s bubble', async ({ page }) => {
  await berm(false);
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  // Always together: they are drawn at the same point. (On a phone the
  // bubble may hold Gribblehurst's driveways too.)
  expect(await members(pillOf(page, FIX.berm))).toEqual(expect.arrayContaining([FIX.paice, FIX.berm]));
  await tapPillOf(page, FIX.berm);
  await expect(page.locator('#bk-blocks label.bk-card-block', { hasText: '84 Paice Ave berm' })).toHaveCount(1);
  await expect(page.locator('#bk-blocks label.bk-card-block', { hasText: '86 Paice Ave' })).toHaveCount(1);
});

// The map is framed on every driveway on sale tonight, whichever chip is
// on, and changing chip goes back to that frame: no driveway is ever off
// the edge (Andrew, 12 Dec: it "jumped to the wrong zone").
test('every driveway is inside the map, whichever chip is on', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const inside = async () => {
    const map = await page.locator('#bk-map').boundingBox();
    const pills = page.locator('#bk-map .bk-map-pill');
    const n = await pills.count();
    for (let i = 0; i < n; i++) {
      const p = await pills.nth(i).boundingBox();
      if (!p || p.x < map.x || p.x + p.width > map.x + map.width ||
          p.y < map.y || p.y + p.height > map.y + map.height) return false;
    }
    return n > 0;
  };
  const chips = page.locator('label.bk-chip');
  for (let i = 0; i < await chips.count(); i++) {
    await chips.nth(i).click();
    if (!(await page.locator('#bk-map').isVisible())) continue;
    await expect.poll(inside, { message: `chip ${i}` }).toBe(true);
  }
  // And after a bubble's zoom, the next chip goes back to the whole night.
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await tapPillOf(page, FIX.gribAnchor);
  await chips.filter({ hasNotText: 'Standard' }).first().click();
  await chips.filter({ hasText: 'Standard' }).click();
  await expect.poll(inside).toBe(true);
});

// Tapping a bubble zooms in with the map kept in view and its driveways
// listed under it; houses next door, which never come apart by zooming,
// spread their pills side by side instead of staying a "2" (Andrew, 12 Dec).
test('a tapped bubble keeps the map in view, and next-door pills spread apart', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await expect(pillOf(page, FIX.gribAnchor).locator('.bk-map-count')).toBeVisible();
  await tapPillOf(page, FIX.gribAnchor);

  // Each Gribblehurst driveway now has its own pill, and they do not overlap.
  const own = (id) => page.locator(`#bk-map .bk-map-pill[data-sites="${id}"]`);
  await expect(own(FIX.gribAnchor)).toBeVisible();
  await expect(own(FIX.gribNeighbour)).toBeVisible();
  const [a, b] = [await own(FIX.gribAnchor).boundingBox(), await own(FIX.gribNeighbour).boundingBox()];
  const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  expect(apart, 'the two pills sit side by side, not on top of each other').toBe(true);

  // The map is on screen, and so is the first driveway listed under it.
  await expect.poll(async () => {
    const view = page.viewportSize();
    const map = await page.locator('#bk-map').boundingBox();
    const card = await page.locator('#bk-blocks label.bk-card-block').first().boundingBox();
    return map.y >= 0 && map.y < view.height / 2 && card.y < view.height;
  }).toBe(true);
  await expect(page.locator('#bk-blocks')).not.toContainText('Pick where you');
  // As wide as the list under it, on every screen; square where that fits.
  const map = await page.locator('#bk-map').boundingBox();
  const list = await page.locator('#bk-blocks').boundingBox();
  expect(Math.abs(map.width - list.width)).toBeLessThan(2);
  expect(map.height).toBeLessThanOrEqual(map.width + 1);

  // A spread pill picks its own driveway.
  await own(FIX.gribNeighbour).dispatchEvent('click');
  await expect(page.locator('#bk-summary-tier')).toContainText('TEST Gribblehurst neighbour');
});

// With no map to pick from, every driveway of the type is listed on its
// own, and none of them promises "or a driveway within 100m".
test('with no map, every driveway is its own card and none says "within 100m"', async ({ page }) => {
  // No map library at all, whatever the network allows: neither Leaflet nor
  // Google (talli-config carries a Google key in every environment).
  for (const lib of ['**/assets/vendor/leaflet/leaflet.js', '**://maps.googleapis.com/**', '**://maps.gstatic.com/**']) {
    await page.route(lib, (route) => route.abort());
  }
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  const blocks = page.locator('#bk-blocks');
  await expect(blocks.locator('label.bk-card-block')).toHaveCount(4);
  for (const name of ['86 Paice Ave', '84 Paice Ave berm', GRIB, 'TEST Gribblehurst neighbour']) {
    await expect(blocks.locator('label.bk-card-block', { hasText: name })).toHaveCount(1);
  }
  await expect(blocks).not.toContainText(/within 100m|warden/i);
  // The "3 left" tag sits in the title's row, not on a line of its own.
  await expect(blocks.locator('.bk-tier-facts')).toHaveCount(0);
  await blocks.locator('label.bk-card-block', { hasText: '86 Paice Ave' }).click();
  await expect(page.locator('#bk-summary-event')).not.toContainText('within 100m');
  await expect(page.locator('#bk-summary-event')).toContainText('Fixture night');
});

test('a night sold out online says walk-ups are still possible, never how many', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.soldOutNight)}?night=${FIX.soldOutNight}`);
  const blocks = page.locator('#bk-blocks');
  // One area on this night: it is listed under the map, nothing to pick.
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  const paice = blocks.locator('label.bk-card-block', { hasText: 'Paice' });
  await expect(paice).toHaveClass(/is-soldout/);
  await expect(paice.locator('input')).toBeDisabled();
  const note = blocks.locator('.bk-soldout-note');
  await expect(note).toHaveText(/Sold out online — walk-up spaces on the night/);
  await expect(note).toContainText('86 Paice Ave');
  await expect(note).not.toContainText(/warden/i);
  await expect(blocks).not.toContainText(/\b\d+ (left|walk-up|space)/);
  await expect(page.locator('#bk-details')).toBeHidden();

  // Priority still has one online, so it is still for sale.
  await page.locator('label.bk-chip', { hasText: 'Priority' }).click();
  await expect(blocks.locator('label.bk-card-block').first()).not.toHaveClass(/is-soldout/);
});

test('/book still sells a night chosen from its own list', async ({ page }) => {
  await page.goto('/book.html');
  await page.locator('label.bk-fixture', { hasText: 'TEST — Fixture night' }).first().click();
  await expect(page.locator('#bk-tiers-step')).toBeVisible();
  const grib = await openGrib(page);
  await grib.locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-summary-price')).toHaveText('$40');
  await expect(page.locator('#bk-details')).toBeVisible();
});

test('step 2 does not lean on the sign in the driveway, or announce the surcharge', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const step = page.locator('#bk-tiers-step');
  await expect(step).toBeVisible();
  await expect(page.locator('#bk-map .bk-map-pin .bk-map-pill').first()).toBeVisible();
  await expect(step).not.toContainText(/sign in the driveway/i);
  await expect(step).not.toContainText(/surcharge/i);
});

test('a series with one night on sale opens the booking on it without a tap', async ({ page }) => {
  // Find a series with exactly one night on sale, as Robbie Williams is.
  const nights = await rest('event?status=eq.on_sale&starts_at=gt.' + new Date().toISOString() +
    '&series_id=not.is.null&select=id,series_id,event_series(slug)');
  const bySeries = {};
  for (const n of nights) (bySeries[n.series_id] = bySeries[n.series_id] || []).push(n);
  const one = Object.values(bySeries).find((list) => list.length === 1);
  test.skip(!one, 'no series with a single night on sale in the fixtures');
  const night = one[0];
  await page.goto(`/events/${night.event_series.slug}#ev-nights`);
  await expect(page.locator(`#night-${night.id}`)).toHaveClass(/is-chosen/);
  await expect(page.locator('#bk-tiers-step')).toBeVisible();
  // Opened quietly: the page stays at 01 Pick your night, just under the
  // top bar, rather than running on past it to the parking.
  await page.waitForLoadState('load');
  await expect.poll(() => page.evaluate(() => {
    const bar = document.querySelector('.topbar').getBoundingClientRect().bottom;
    return Math.round(document.getElementById('ev-nights').getBoundingClientRect().top - bar);
  }), { timeout: 5000 }).toBeLessThanOrEqual(32);
});
