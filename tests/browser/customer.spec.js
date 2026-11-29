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

const made = [];
test.afterAll(() => forget(made));

// The map counts a driveway only if it has a position, and the fixture berm
// has none. A test says whether 86 Paice's area has one driveway on the map
// or two (as in production), and it is put back after.
const BERM = `property?id=eq.${FIX.berm}`;
const berm = (on) => rest(BERM, { method: 'PATCH',
  body: on ? { lat: -36.8801, lng: 174.7449 } : { lat: null, lng: null } });
test.afterAll(() => berm(false));

// The fixture nights' series page (plan A3: the flow lives there).
// An area is picked on the map now; the pin itself is a 0x0 anchor and
// the pill drawn on it is what shows and takes the tap.
const pin = (page, text) => page.locator('#bk-map .bk-map-pin .bk-map-pill', { hasText: text });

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

test('a customer books a block from the series page, and is sent to that block', async ({ page }) => {
  const rego = plate('BC');
  made.push(rego);
  const taps = [];
  const tap = async (locator) => { taps.push(locator); await locator.click(); };

  await berm(true);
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
  // The area at 86 Paice Ave has two driveways on sale (the yard and the
  // berm) and is open by default, so the note about it is said under it.
  await expect(page.locator('#bk-blocks .bk-area-note')).toContainText('within 100m');

  await tap(pin(page, '$40+'));
  const grib = page.locator('#bk-blocks .bk-area', { hasText: 'Gribblehurst (test)' });
  // Said once the area is open, under its types: it has two driveways.
  await expect(page.locator('#bk-blocks .bk-area-note')).toContainText('or a driveway within 100m');
  // The tapped area, then the nearest other one (map.spec.js has the rest).
  await expect(page.locator('#bk-blocks .bk-area')).toHaveCount(2);
  await expect(page.locator('#bk-blocks .bk-area').first()).toContainText('Gribblehurst (test)');
  await tap(grib.locator('.bk-area-type', { hasText: 'Standard' }));
  await expect(page.locator('#bk-summary-price')).toHaveText('$40');
  // An area with several driveways keeps the promise in the summary.
  await expect(page.locator('#bk-summary-event')).toContainText('or within 100m');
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
    const [block] = await rest(`block?name=eq.${encodeURIComponent('Gribblehurst (test)')}&select=id`);
    const site = await rpc('pick_block_property', {
      p_event_id: sent.event_id, p_block_id: sent.block_id, p_tier_code: sent.tier_code,
    });
    const id = await rpc('hold_booking', {
      p_event_id: sent.event_id, p_property_id: site, p_tier_code: sent.tier_code,
      p_email: sent.email, p_name: sent.name, p_rego: sent.vehicle_rego,
    });
    const event = sessionCompleted(id);
    await rest(`booking?id=eq.${id}`, { method: 'PATCH',
      body: { stripe_checkout_session_id: event.data.object.id } });
    const delivered = await deliver(event);
    expect(delivered.status).toBe(200);
    expect(sent.block_id).toBe(block.id);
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
  // Night, area, type, pay: the details are typed, not tapped.
  expect(taps.length).toBeLessThanOrEqual(4);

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
  await pin(page, '$40+').click();
  const grib = page.locator('#bk-blocks .bk-area', { hasText: 'Gribblehurst (test)' });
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
  // Only Paice Ave sells Valet on this night. Gribblehurst has nothing to
  // sell for Valet, so it is not drawn at all: no pin, not even a full one.
  await expect(pin(page, '$45')).toBeVisible();
  await expect(page.locator('#bk-map .bk-map-pin')).toHaveCount(1);
  await expect(page.locator('#bk-map .bk-map-pin.is-full')).toHaveCount(0);

  await page.locator('label.bk-chip', { hasText: 'Priority' }).click();
  await expect(pin(page, '$50')).toBeVisible();
  await pin(page, '$50').click();
  await expect(blocks.locator('label.bk-card-block')).toHaveCount(2);
  await expect(blocks.locator('label.bk-card-block').first()).toContainText('Gribblehurst (test)');
  await expect(page.locator('#bk-summary-tier')).toContainText('Priority');
  await expect(page.locator('#bk-summary-price')).toHaveText('$50');

  // Changing the chip lets go of the block chosen for the other type.
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-details')).toBeHidden();
  await expect(page.locator('input[name="bk-block"]:checked')).toHaveCount(0);
});

test('"All" is on, each area shows from its cheapest price, and a pin opens its types', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const blocks = page.locator('#bk-blocks');
  await expect(page.locator('label.bk-chip').first()).toHaveText('All');
  await expect(page.locator('input[name="bk-type"][value="all"]')).toBeChecked();
  await expect(pin(page, '$30+')).toBeVisible();
  await expect(pin(page, '$40+')).toBeVisible();
  await expect(blocks.locator('.bk-area')).toHaveCount(1);
  await expect(blocks.locator('.bk-area .bk-card-area')).toContainText('Paice');

  // A pin on the map opens that area at its types.
  await pin(page, '$40+').click();
  const grib = blocks.locator('.bk-area', { hasText: 'Gribblehurst (test)' });
  await expect(grib.locator('.bk-card-area .bk-tier-price')).toHaveText('$40+');
  await expect(grib).toHaveClass(/is-open/);
  await expect(grib.locator('.bk-area-type')).toHaveCount(2);
  await expect(grib.locator('.bk-area-type', { hasText: 'Priority' }).locator('.bk-tier-price'))
    .toHaveText('$50');
  await expect(blocks.locator('.bk-area')).toHaveCount(2);

  await grib.locator('.bk-area-type', { hasText: 'Priority' }).click();
  await expect(page.locator('#bk-summary-tier')).toContainText('Priority');
  await expect(page.locator('#bk-summary-price')).toHaveText('$50');
  // The chosen area is picked out on the map.
  await expect(page.locator('.bk-map-pin.is-chosen')).toHaveCount(1);

  // In the chosen colour, with a tick.
  const chosen = page.locator('.bk-map-pin.is-chosen .bk-map-pill');
  await expect(chosen).toHaveCSS('background-color', 'rgb(23, 112, 63)');

  // Picking the other area on the map lets go of the choice in this one.
  // On a phone the two fixture areas (about 180m apart) overlap at this
  // zoom and the chosen pill sits on top, so the tap is sent to the pill
  // itself rather than to whatever is uppermost at that point.
  await pin(page, '$30+').dispatchEvent('click');
  const paice = blocks.locator('.bk-area', { hasText: 'Paice' });
  await expect(paice).toHaveClass(/is-open/);
  // Gribblehurst is now the neighbour: listed after Paice, and shut.
  await expect(grib).not.toHaveClass(/is-open/);
  await expect(grib.locator('input:checked')).toHaveCount(0);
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

  const grib = () => page.locator('#bk-blocks .bk-area', { hasText: 'Gribblehurst (test)' });
  await pin(page, '$40+').dispatchEvent('click');
  await grib().locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-details')).toBeVisible();
  await expect(page.locator('#bk-extras-step')).toBeHidden();

  // Back to Paice: the step comes back.
  await pin(page, '$30+').dispatchEvent('click');
  await page.locator('#bk-blocks .bk-area', { hasText: 'Paice' })
    .locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-extras-step')).toBeVisible();
});

// Nobody is stationed at a one-driveway area, and its confirmation names the
// exact driveway, so the booking page makes no "or a driveway within 100m"
// promise for it.
test('an area with one driveway on the map has no "within 100m" note', async ({ page }) => {
  await berm(false);
  await page.goto(`/events/${await seriesOf(FIX.night)}`);
  await tap1(page);
  await expectOnlyPaiceOpen(page);
  await expect(page.locator('#bk-blocks .bk-area-note')).toHaveCount(0);
  await expect(page.locator('#bk-blocks')).not.toContainText(/within 100m|warden/i);
  // Nor does the summary above the Pay button, once a type is chosen.
  await page.locator('#bk-blocks .bk-area', { hasText: 'Paice' })
    .locator('.bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-summary-price')).toHaveText(/\$\d+/);
  await expect(page.locator('#bk-summary-event')).not.toContainText('within 100m');
  await expect(page.locator('#bk-summary-event')).toContainText('Fixture night');
});

// Under a type chip with no map to pick from, every area of that type is
// listed. The note belongs to the card of the area that has several
// driveways, and not to the one beside it that has one.
test('under a type chip, only the multi-driveway card carries the note', async ({ page }) => {
  await berm(false); // 86 Paice: one driveway on the map. Gribblehurst: two.
  // No map library at all, whatever the network allows: neither Leaflet nor
  // Google (talli-config carries a Google key in every environment).
  for (const lib of ['**/assets/vendor/leaflet/leaflet.js', '**://maps.googleapis.com/**', '**://maps.gstatic.com/**']) {
    await page.route(lib, (route) => route.abort());
  }
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  await page.locator('label.bk-chip', { hasText: 'Standard' }).click();
  const blocks = page.locator('#bk-blocks');
  await expect(blocks.locator('label.bk-card-block')).toHaveCount(2);
  const note = ':scope + .bk-area-note';
  await expect(blocks.locator('label.bk-card-block', { hasText: 'Gribblehurst (test)' }).locator(note)).toHaveCount(1);
  await expect(blocks.locator('label.bk-card-block', { hasText: 'Paice' }).locator(note)).toHaveCount(0);
  await expect(blocks.locator('.bk-area-note')).toHaveCount(1);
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
  await pin(page, '$40+').click();
  await page.locator('#bk-blocks .bk-area-type', { hasText: 'Standard' }).click();
  await expect(page.locator('#bk-summary-price')).toHaveText('$40');
  await expect(page.locator('#bk-details')).toBeVisible();
});

test('step 2 does not lean on the sign in the driveway, or announce the surcharge', async ({ page }) => {
  await page.goto(`/events/${await seriesOf(FIX.night)}?night=${FIX.night}`);
  const step = page.locator('#bk-tiers-step');
  await expect(step).toBeVisible();
  await expect(pin(page, '$40+')).toBeVisible();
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
