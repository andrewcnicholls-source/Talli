/* =====================================================================
   The sign's page on the night (December release, Task 8), as a driver
   standing at the house sees it.

   Done when: on a live night, /go/<slug> checks a driver in by plate and
   every path of the flow ends in Andrew's words — checked in, "where have
   you parked?", "check your booking email", and "no booking, book this
   space" — with Get help texting Andrew the site and the plate; and a page
   held in a cache from before (or after) the night does not stay in the
   wrong mode.

   The fixture night is the live one (seed-test-nights.sql), so these run
   against the real self-check-in function on the local stack.
   ===================================================================== */
'use strict';
const { test, expect } = require('./fixtures');
const { FIX, rest, rpc, plate, forget } = require('../lib/stack');

const COURTESY = 'You may be blocking someone in. Please be courteous, come back promptly, ' +
  'and answer your phone if we call.';

const made = [];
const keyOf = (p) => p.toUpperCase().replace(/[^A-Z0-9]/g, '');
test.afterEach(async () => {
  if (!made.length) return;
  const keys = made.map(keyOf).join(',');
  await rest(`gate_alert?plate=in.(${keys})`, { method: 'DELETE' });
  await rest(`self_check_in_try?plate_key=in.(${keys})`, { method: 'DELETE' });
  await forget(made.splice(0));
});

const slugOf = async (id) => (await rest(`property?id=eq.${id}&select=slug`))[0].slug;

async function booked(site, prefix) {
  const rego = plate(prefix);
  made.push(rego);
  await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: site, p_tier_code: 'standard',
    p_email: 'go.test@example.com', p_rego: rego,
  });
  return rego;
}

async function checkIn(page, typed) {
  await page.fill('#go-plate', typed);
  await page.click('#go-checkin-submit');
}

test('booked here: checked in, and what happens next', async ({ page }) => {
  const rego = await booked(FIX.paice, 'GA');
  await page.goto('/go/86paice');
  await expect(page.locator('h1')).toHaveText('86 Paice Avenue');
  await expect(page.locator('#go-checkin')).toBeVisible();
  await expect(page.locator('#go-arrive')).toHaveText(/^Arrive from \d{1,2}:\d{2}(am|pm)\. Earlier is easier\.$/);
  await expect(page.locator('#go-google')).toHaveText('Google Maps');
  await expect(page.locator('#go-apple')).toHaveText('Apple Maps');
  await expect(page.locator('#go-contact')).toHaveAttribute('href', '/contact');
  await expect(page.locator('#go-live')).not.toContainText('Come to');

  // One grid: Check in, both maps, Get help and Contact us all the same
  // width, Check in straight above Contact us; no box round the form.
  const width = async (sel) => (await page.locator(sel).boundingBox()).width;
  const checkIn = await page.locator('#go-checkin-submit').boundingBox();
  const contact = await page.locator('#go-contact').boundingBox();
  for (const sel of ['#go-google', '#go-apple', '#go-help']) {
    expect(Math.abs(await width(sel) - contact.width), sel).toBeLessThan(1.5);
  }
  expect(Math.abs(checkIn.width - contact.width)).toBeLessThan(1.5);
  expect(Math.abs(checkIn.x - contact.x)).toBeLessThan(1.5);
  await expect(page.locator('#go-checkin')).toHaveCSS('border-top-width', '0px');

  // Get help texts Andrew the site, and the plate once one is typed.
  const help = page.locator('#go-help');
  await expect(help).toHaveAttribute('href', /^sms:\+6421347028\?&body=.*86%20Paice%20Avenue.*no%20plate/);
  await page.fill('#go-plate', rego.toLowerCase());
  await expect(help).toHaveAttribute('href', new RegExp(`^sms:\\+6421347028\\?&body=.*86%20Paice%20Avenue.*${rego}`));

  await page.click('#go-checkin-submit');
  const answer = page.locator('#go-answer');
  await expect(answer.locator('.go-done')).toHaveText('Thanks, you\'re checked in ✓');
  await expect(answer.locator('.go-where')).toContainText('86 Paice Avenue');
  await expect(answer.locator('.go-courtesy')).toHaveText(COURTESY);
  await expect(answer.locator('a.go-help')).toHaveAttribute('href', new RegExp(`^sms:\\+6421347028\\?&body=.*${rego}`));
  await expect(answer.locator('a[href="/contact"]')).toBeVisible();
  await expect(page.locator('#go-checkin')).toBeHidden();
  // Checked in, the directions go with the form: nothing is left orphaned.
  await expect(page.locator('#go-apple')).toBeHidden();
  await expect(page.locator('#go-google')).toBeHidden();
});

test('booked elsewhere: "where have you parked?", and the right pick checks in', async ({ page }) => {
  const rego = await booked(FIX.gribNeighbour, 'GB');
  const neighbour = await slugOf(FIX.gribNeighbour);
  await page.goto('/go/86paice');
  await checkIn(page, rego);
  const answer = page.locator('#go-answer');
  await expect(answer.locator('.go-question')).toHaveText('Have you parked in the right spot? Where have you parked?');
  // Every site tonight, the right one unmarked.
  await expect(answer.locator('button.go-pick')).toHaveCount(4);
  await answer.locator(`button.go-pick[data-slug="${neighbour}"]`).click();
  await expect(answer.locator('.go-done')).toHaveText('Thanks, you\'re checked in ✓');
  await expect(answer.locator('.go-courtesy')).toHaveText(COURTESY);
});

test('a wrong pick: "check your booking email", and help is still there', async ({ page }) => {
  const rego = await booked(FIX.gribNeighbour, 'GC');
  const berm = await slugOf(FIX.berm);
  await page.goto('/go/86paice');
  await checkIn(page, rego);
  const answer = page.locator('#go-answer');
  await answer.locator(`button.go-pick[data-slug="${berm}"]`).click();
  await expect(answer.locator('.go-gave-up')).toHaveText('Check your booking email.');
  await expect(answer.locator('a.go-help')).toHaveAttribute('href', new RegExp(`^sms:\\+6421347028\\?&body=.*${rego}`));
  await expect(answer.locator('.go-done')).toHaveCount(0);
});

test('no booking: book this space now, on the booking page at this area', async ({ page }) => {
  const rego = plate('GD');
  made.push(rego);
  const anchor = await slugOf(FIX.gribAnchor);
  const [{ block_id: block }] = await rest(`property?id=eq.${FIX.gribAnchor}&select=block_id`);
  const [{ event_series: series }] = await rest(`event?id=eq.${FIX.night}&select=event_series(slug)`);

  await page.goto('/go/' + anchor);
  await checkIn(page, rego);
  const answer = page.locator('#go-answer');
  await expect(answer.locator('.go-none')).toHaveText('No booking under that plate. Book this space now →');
  await expect(answer.locator('.go-small')).toHaveText(
    'Booked in a different car? Get help, and have your booking reference ready.');
  await expect(answer.locator('.go-small a.go-help')).toHaveAttribute('href', /^sms:\+6421347028/);
  const book = answer.locator('#go-book');
  await expect(book).toHaveAttribute('href', `/events/${series.slug}?night=${FIX.night}&block=${block}`);

  // The booking page opens on that night, at that area rather than 86 Paice Ave.
  await book.click();
  await expect(page).toHaveURL(new RegExp(`/events/${series.slug}\\?night=${FIX.night}&block=${block}$`));
  const blocks = page.locator('#bk-blocks');
  await expect(blocks).toContainText('Gribblehurst');
  await expect(blocks).not.toContainText('Paice');
});

// What a phone does with the sign's page left open in a tab: it comes back
// into view, hours later. (A copy from a cache takes the same path on load;
// Playwright turns its HTTP cache off once a route is set, so this is the
// way to put an out-of-date page in front of go.js here.)
const backInView = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test('a page left open across the end or the start of the night puts itself right', async ({ page }) => {
  const rego = plate('GE');
  made.push(rego);
  await page.goto('/go/86paice');
  await expect(page.locator('#go-checkin')).toBeVisible();
  try {
    // The night ends: back to directions and booking.
    await rpc('set_live_event', { p_event_id: null });
    await backInView(page);
    await expect(page.locator('#go-google')).toHaveText('Open in Google Maps');
    await expect(page.locator('#go-checkin')).toHaveCount(0);

    // The next night goes live: the check-in comes back, and works.
    await rpc('set_live_event', { p_event_id: FIX.night });
    await backInView(page);
    await expect(page.locator('#go-checkin')).toBeVisible();
    await checkIn(page, rego);
    await expect(page.locator('#go-answer .go-none')).toContainText('No booking under that plate.');
  } finally {
    await rpc('set_live_event', { p_event_id: FIX.night });
  }
});

test('a night left live overnight stops checking in at 4am the next day', async ({ page }) => {
  const [was] = await rest(`event?id=eq.${FIX.night}&select=starts_at,gates_open_at,expected_end_at,online_sales_close_at`);
  await page.goto('/go/86paice');
  await expect(page.locator('#go-checkin')).toBeVisible();
  const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  try {
    // Still is_live, but it started thirty hours ago: past 4am the next day.
    await rest(`event?id=eq.${FIX.night}`, { method: 'PATCH', body: {
      starts_at: ago(30), gates_open_at: ago(31.5), expected_end_at: ago(27), online_sales_close_at: ago(31) } });
    await backInView(page);
    await expect(page.locator('#go-checkin')).toHaveCount(0);
    await expect(page.locator('#go-google')).toHaveText('Open in Google Maps');
  } finally {
    await rest(`event?id=eq.${FIX.night}`, { method: 'PATCH', body: was });
  }
});
