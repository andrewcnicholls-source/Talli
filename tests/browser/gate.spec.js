/* =====================================================================
   The gate screen, signed in as the operator and as a warden.

   gate-ops decides what each may see and do (tests/functions covers
   that it refuses the rest). These check the screen offers the right
   things, at phone, tablet and desktop size.
   ===================================================================== */
'use strict';
const { test, expect, signedIn } = require('./fixtures');
const { FIX, PASSWORD, gate, rest, rpc, plate, forget } = require('../lib/stack');

const made = [];
let gribCar;
let paiceCar;
let refundedCar;

test.beforeAll(async () => {
  gribCar = plate('GG');
  paiceCar = plate('GP');
  made.push(gribCar, paiceCar);
  for (const [site, rego] of [[FIX.gribAnchor, gribCar], [FIX.paice, paiceCar]]) {
    const id = await rpc('hold_booking', {
      p_event_id: FIX.night, p_property_id: site, p_tier_code: 'standard',
      p_email: 'gate.browser@example.com', p_rego: rego,
    });
    await rpc('confirm_booking', { p_booking_id: id, p_payment_intent_id: null });
  }
  // Paid, then refunded in full, as stripe-webhook leaves it.
  refundedCar = plate('GR');
  made.push(refundedCar);
  const rid = await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: FIX.gribAnchor, p_tier_code: 'standard',
    p_email: 'gate.browser@example.com', p_rego: refundedCar,
  });
  await rpc('confirm_booking', { p_booking_id: rid, p_payment_intent_id: null });
  await rpc('record_refund', { p_booking_id: rid, p_refunded_cents: 999999 });
  await rpc('release_booking', { p_booking_id: rid, p_status: 'refunded' });
});
test.afterAll(() => forget(made));

// Arrivals opens on the live night (plan B2) — the seed makes it the
// fixture night — with no picker to choose another.
async function openNight(page) {
  await page.goto('/admin');
  await expect(page.locator('#ad-app')).toBeVisible();
  await expect(page.locator('#ad-live')).toContainText('Fixture night');
  await expect(page.locator('#ad-list .ad-row').first()).toBeVisible();
}

const setLive = (body) => gate('operator', { action: 'set_live_event', ...body });

test('a warden sees their own block and nothing else', async ({ page }) => {
  await signedIn(page, 'wardenGrib');
  await openNight(page);

  await expect(page.locator('#ad-list')).toContainText(gribCar);
  await expect(page.locator('#ad-list')).not.toContainText(paiceCar);

  // The selector (plan B6): their block and its sites, and no "all".
  const scopes = await page.locator('#ad-scope option').evaluateAll(
    (opts) => opts.map((o) => o.value + ' ' + o.textContent));
  expect(scopes.join(' ')).toMatch(/Gribblehurst/);
  expect(scopes.join(' ')).not.toMatch(/Paice/);
  expect(scopes.some((s) => s.startsWith('all '))).toBe(false);

  // Arrivals and Site info only.
  await expect(page.locator('#ad-tab-night')).toBeHidden();
  await expect(page.locator('#ad-tab-sites')).toBeHidden();
  await expect(page.locator('#ad-tab-insights')).toBeHidden();
});

test('a warden sells a walk-up: cash by default, no tap to pay', async ({ page }) => {
  const rego = plate('GW');
  made.push(rego);
  await signedIn(page, 'wardenGrib');
  await openNight(page);

  await page.click('#ad-sell-open');
  await expect(page.locator('#ad-sell')).toBeVisible();
  await expect(page.locator('#ad-sell-payment')).toHaveValue('cash');
  await expect(page.locator('#ad-sell-payment option[value="tap_to_pay"]')).toHaveCount(0);

  await page.fill('#ad-sell-rego', rego);
  await page.click('#ad-sell-submit');
  await expect(page.locator('#ad-sell')).toBeHidden();
  await expect(page.locator('#ad-list')).toContainText(rego);

  const [row] = await rest(`booking?vehicle_rego=eq.${rego}&select=status,channel,payment_method,property_id`);
  expect(row.status).toBe('paid');
  expect(row.channel).toBe('gate');
  expect(row.payment_method).toBe('cash');
  expect([FIX.gribAnchor, FIX.gribNeighbour]).toContain(row.property_id);
});

// Extras are handed over by someone on site and the server refuses them
// elsewhere, so a warden is never shown a price for them where they cannot
// be sold. A site switched on to sell extras offers them again.
test('the walk-up sheet offers extras only at a site that sells them', async ({ page }) => {
  await signedIn(page, 'wardenGrib');
  await openNight(page);
  await page.click('#ad-sell-open');
  await expect(page.locator('#ad-sell')).toBeVisible();
  await expect(page.locator('#ad-sell-extras')).toBeHidden();
  await expect(page.locator('#ad-sell-extras-label')).toBeHidden();

  const sites = [FIX.gribAnchor, FIX.gribNeighbour];
  try {
    for (const id of sites) {
      await rest(`property?id=eq.${id}`, { method: 'PATCH', body: { sells_extras: true } });
    }
    await page.reload();
    await openNight(page);
    await page.click('#ad-sell-open');
    await expect(page.locator('#ad-sell-extras')).toBeVisible();
    await expect(page.locator('#ad-sell-extras .ad-sell-extra').first()).toBeVisible();
  } finally {
    for (const id of sites) {
      await rest(`property?id=eq.${id}`, { method: 'PATCH', body: { sells_extras: false } });
    }
  }
});

test('picking bank transfer on a walk-up shows the account to pay into', async ({ page }) => {
  const rego = plate('GB');
  made.push(rego);
  await signedIn(page, 'wardenGrib');
  await openNight(page);

  await page.click('#ad-sell-open');
  await expect(page.locator('#ad-sell-bank')).toBeHidden();

  await page.selectOption('#ad-sell-payment', 'bank_transfer');
  await expect(page.locator('#ad-sell-bank')).toBeVisible();
  await expect(page.locator('#ad-sell-bank-name')).toHaveText('TEST Talli');
  await expect(page.locator('#ad-sell-bank-number')).toHaveText('00-0000-0000000-00');
  await expect(page.locator('#ad-sell-bank-reference')).not.toHaveText(/^(—)?$/);

  await page.selectOption('#ad-sell-payment', 'cash');
  await expect(page.locator('#ad-sell-bank')).toBeHidden();

  // Sold as a transfer, then opened again: the edit sheet shows it too.
  await page.selectOption('#ad-sell-payment', 'bank_transfer');
  await page.fill('#ad-sell-rego', rego);
  await page.click('#ad-sell-submit');
  await expect(page.locator('#ad-sell')).toBeHidden();
  const [row] = await rest(`booking?vehicle_rego=eq.${rego}&select=payment_method`);
  expect(row.payment_method).toBe('bank_transfer');

  await page.getByRole('button', { name: 'Edit ' + rego }).click();
  await expect(page.locator('#ad-edit')).toBeVisible();
  await expect(page.locator('#ad-edit-bank-number')).toHaveText('00-0000-0000000-00');
  await page.selectOption('#ad-edit-payment', 'cash');
  await expect(page.locator('#ad-edit-bank')).toBeHidden();
});

// The night that started booking history: a warden adds a walk-up who
// will pay later, then marks it paid by transfer. Opened again, the
// booking says who added it, when, and who marked it paid.
test('a booking says who added it and who marked it paid', async ({ page }) => {
  const rego = plate('GH');
  made.push(rego);
  await signedIn(page, 'wardenGrib');
  await openNight(page);

  await page.click('#ad-sell-open');
  await page.selectOption('#ad-sell-payment', 'unpaid');
  await page.fill('#ad-sell-rego', rego);
  await page.click('#ad-sell-submit');
  await expect(page.locator('#ad-sell')).toBeHidden();

  await page.getByRole('button', { name: 'Edit ' + rego }).click();
  const history = page.locator('#ad-edit-history');
  await expect(history).toContainText('Added at the gate · Not paid yet');
  const [me] = await rest('host_user?email=eq.warden.test@example.com&select=name');
  await expect(history).toContainText(me.name);

  await page.selectOption('#ad-edit-payment', 'bank_transfer');
  await page.click('#ad-edit-submit');
  await expect(page.locator('#ad-edit')).toBeHidden();

  await page.getByRole('button', { name: 'Edit ' + rego }).click();
  await expect(history.locator('.ad-history-line')).toHaveCount(2);
  await expect(history.locator('.ad-history-line').nth(1))
    .toContainText('Payment: Not paid yet → Bank transfer');
});

test('the operator sees every block, and the operator tabs', async ({ page }) => {
  await signedIn(page, 'operator');
  await openNight(page);
  await expect(page.locator('#ad-list')).toContainText(gribCar);
  await expect(page.locator('#ad-list')).toContainText(paiceCar);
  await expect(page.locator('#ad-tab-night')).toBeVisible();
});

test('a signed-in stranger is told they are not a host', async ({ page }) => {
  await signedIn(page, 'outsider');
  await page.goto('/admin');
  await expect(page.locator('#ad-app')).toBeHidden();
  await expect(page.locator('#ad-lock')).toContainText(/not set up as a Talli host/);
});

test('on the test site, the card signs in as a test user with no Google account', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.locator('#ad-lock-test')).toBeVisible();
  await page.selectOption('#ad-test-user', 'warden.test@example.com');
  // No password is built into the page: it has to be typed.
  await page.click('#ad-test-signin');
  await expect(page.locator('#ad-app')).toBeHidden();
  await page.fill('#ad-test-password', 'not the password');
  await page.click('#ad-test-signin');
  await expect(page.locator('#ad-lock-error')).toBeVisible();
  await page.fill('#ad-test-password', PASSWORD);
  await page.click('#ad-test-signin');
  await expect(page.locator('#ad-app')).toBeVisible();
  await expect(page.locator('#ad-who')).toHaveText('warden.test@example.com');
  await expect(page.locator('#ad-tab-night')).toBeHidden();
});

/* ------------------------------------------------ the live night (B2) */

test('Arrivals has no event picker, for a warden or the operator', async ({ page }) => {
  for (const who of ['wardenGrib', 'operator']) {
    await signedIn(page, who);
    await openNight(page);
    await expect(page.locator('#ad-event')).toBeHidden();
    await expect(page.locator('#ad-live')).toBeVisible();
  }
});

test('the operator makes a night live from Tonight, and Arrivals follows', async ({ page }) => {
  await signedIn(page, 'operator');
  await openNight(page);
  try {
    await page.click('#ad-tab-night');
    await expect(page.locator('#ad-event')).toBeVisible();
    await page.selectOption('#ad-event', FIX.soldOutNight);
    await expect(page.locator('#ad-status-name')).toContainText('sold out online');
    await expect(page.locator('#ad-status-live')).toContainText('Not live');
    await page.click('#ad-status-live button');
    await expect(page.locator('#ad-status-live')).toContainText('Live at the gate');

    await page.click('#ad-tab-gate');
    await expect(page.locator('#ad-live')).toContainText('sold out online');
    await expect(page.locator('#ad-list')).not.toContainText(gribCar);
  } finally {
    await setLive({ event_id: FIX.night });
  }
});

test('the operator corrects the start time on Tonight, and it holds after a reload', async ({ page }) => {
  await signedIn(page, 'operator');
  await openNight(page);
  const [was] = await rest(`event?id=eq.${FIX.night}&select=starts_at`);
  try {
    await page.click('#ad-tab-night');
    await expect(page.locator('#ad-status-time-note'))
      .toHaveText('Arrival windows and online close stay as they are.');
    await page.fill('#ad-status-time', '2026-12-17T19:45');
    await page.click('#ad-status-time-save');
    await expect(page.locator('#ad-status-when')).toContainText('7:45pm');
    await page.reload();
    await page.click('#ad-tab-night');
    await expect(page.locator('#ad-status-when')).toContainText('7:45pm');
    await expect(page.locator('#ad-status-time')).toHaveValue('2026-12-17T19:45');
  } finally {
    await gate('operator', { action: 'set_event_time', event_id: FIX.night, starts_at: was.starts_at });
  }
});

test("a warden's phone follows the live night, and says when there is none", async ({ page }) => {
  await signedIn(page, 'wardenGrib');
  await openNight(page);
  try {
    await setLive({ live: false });
    await page.click('#ad-refresh');
    await expect(page.locator('#ad-live')).toContainText('No event is live');
    await expect(page.locator('#ad-list')).toContainText('No event is live at the gate yet');
    await expect(page.locator('#ad-sell-open')).toBeHidden();

    await setLive({ event_id: FIX.night });
    await page.click('#ad-refresh');
    await expect(page.locator('#ad-live')).toContainText('Fixture night');
    await expect(page.locator('#ad-list')).toContainText(gribCar);
  } finally {
    await setLive({ event_id: FIX.night });
  }
});

test('a car refunded in full is found, greyed, and cannot be ticked in', async ({ page }) => {
  await signedIn(page, 'wardenGrib');
  await openNight(page);

  const refunded = page.locator('#ad-list .ad-row.is-refunded', { hasText: refundedCar });
  await expect(refunded).toBeVisible();
  await expect(refunded).toContainText(/refunded \$[\d.]+ · not booked/);
  await expect(refunded.locator('.ad-tick, .ad-pay, [role="button"]')).toHaveCount(0);
  await expect(page.locator('#ad-list .ad-group.is-refunded')).toBeVisible();

  // Searched for at the gate, it still comes back, and says what happened.
  await page.fill('#ad-search', refundedCar);
  await expect(refunded).toBeVisible();
  await expect(page.locator('#ad-list .ad-row:not(.is-refunded)')).toHaveCount(0);
  await expect(page.locator('#ad-list')).not.toContainText('Nothing matches');
});

test('a car that checked in at the sign shows a badge, and is still not ticked in', async ({ page }) => {
  const rego = plate('GS');
  made.push(rego);
  const id = await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: FIX.gribAnchor, p_tier_code: 'standard',
    p_email: 'gate.browser@example.com', p_rego: rego,
  });
  await rpc('confirm_booking', { p_booking_id: id, p_payment_intent_id: null });
  await rest(`booking?id=eq.${id}`, { method: 'PATCH', body: {
    self_checked_in_at: '2026-12-17T03:40:00Z', self_checked_in_property_id: FIX.gribAnchor,
  } });

  await signedIn(page, 'wardenGrib');
  await openNight(page);
  const row = page.locator('#ad-list .ad-row', { hasText: rego });
  await expect(row.locator('.ad-chip.is-signed')).toContainText(/Checked in at sign \d{1,2}:\d{2}\s?[ap]m/i);
  // Display only: the gate has not ticked it, so it is still to arrive.
  await expect(row).not.toHaveClass(/is-arrived/);
  // And a car nobody signed for has no badge.
  await expect(page.locator('#ad-list .ad-row', { hasText: gribCar }).locator('.ad-chip.is-signed')).toHaveCount(0);
});

/* ------------------------------------------------ alerts (Task 9)
   The list is polled every REFRESH_MS; the page clock is faked so a test
   can let one refresh pass instead of sitting through it. */

async function alertsPage(page, who) {
  await page.addInitScript(() => {
    window.__buzz = [];
    navigator.vibrate = (p) => { window.__buzz.push(p); return true; };
  });
  await page.clock.install();
  await signedIn(page, who);
  await openNight(page);
}
const oneRefresh = (page) => page.clock.runFor(31000);

test('a check-in pops up as a quiet toast, and tapping it puts it away', async ({ page }) => {
  await alertsPage(page, 'wardenGrib');
  const [prop] = await rest(`property?id=eq.${FIX.gribAnchor}&select=address,name`);
  const street = (prop.address || prop.name).split(',')[0].replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const [b] = await rest(`booking?vehicle_rego=eq.${gribCar}&select=id`);
  const [a] = await rest('gate_alert', { method: 'POST', prefer: 'return=representation', body: {
    event_id: FIX.night, property_id: FIX.gribAnchor, booking_id: b.id, plate: gribCar,
    kind: 'checked_in', urgent: false } });
  try {
    await expect(page.locator('#ad-alerts .ad-alert')).toHaveCount(0);
    await oneRefresh(page);
    const toast = page.locator('#ad-alerts .ad-alert');
    await expect(toast).toHaveCount(1);
    await expect(toast).toContainText(`${gribCar} checked in at ${street} — go and say hello.`);
    await expect(toast).not.toHaveClass(/urgent/);
    expect(await page.evaluate(() => window.__buzz)).toEqual([]);

    await toast.click();
    await expect(toast).toHaveCount(0);
    await expect.poll(async () =>
      (await rest(`gate_alert?id=eq.${a.id}&select=seen_at`))[0].seen_at).not.toBeNull();
    await oneRefresh(page);
    await expect(page.locator('#ad-alerts .ad-alert')).toHaveCount(0);
  } finally {
    await rest(`gate_alert?id=eq.${a.id}`, { method: 'DELETE' });
  }
});

test('a wrong-site alert is urgent, buzzes, stays until tapped, and opens the car', async ({ page }) => {
  await alertsPage(page, 'wardenGrib');
  const [a] = await rest('gate_alert', { method: 'POST', prefer: 'return=representation', body: {
    event_id: FIX.night, property_id: FIX.gribAnchor, plate: gribCar,
    kind: 'gave_up', urgent: true } });
  try {
    await oneRefresh(page);
    const alert = page.locator('#ad-alerts .ad-alert');
    await expect(alert).toHaveCount(1);
    await expect(alert).toHaveClass(/urgent/);
    await expect(alert).toContainText(gribCar);
    expect(await page.evaluate(() => window.__buzz)).toEqual([[200, 100, 200]]);

    // It does not fade, and a later refresh neither repeats the buzz nor drops it.
    await page.clock.runFor(120000);
    await expect(alert).toHaveCount(1);
    expect(await page.evaluate(() => window.__buzz)).toHaveLength(1);

    // Tapping it opens that plate's booking, and puts the alert away.
    await alert.click();
    await expect(alert).toHaveCount(0);
    await expect(page.locator('#ad-edit')).toBeVisible();
    await expect(page.locator('#ad-edit-title')).toHaveText(gribCar);
    await expect.poll(async () =>
      (await rest(`gate_alert?id=eq.${a.id}&select=seen_at`))[0].seen_at).not.toBeNull();
  } finally {
    await rest(`gate_alert?id=eq.${a.id}`, { method: 'DELETE' });
  }
});

test('an urgent alert whose acknowledgement fails shows again', async ({ page }) => {
  await alertsPage(page, 'wardenGrib');
  const [a] = await rest('gate_alert', { method: 'POST', prefer: 'return=representation', body: {
    event_id: FIX.night, property_id: FIX.gribAnchor, plate: gribCar,
    kind: 'gave_up', urgent: true } });
  // The acknowledgement never reaches the server.
  await page.route('**/functions/v1/gate-ops', async (route) => {
    if (route.request().postDataJSON().action === 'ack_alert') {
      return route.fulfill({ status: 500, json: { error: 'Network trouble' } });
    }
    return route.continue();
  });
  try {
    await oneRefresh(page);
    const alert = page.locator('#ad-alerts .ad-alert.urgent');
    await expect(alert).toHaveCount(1);
    await alert.click();
    // Not acknowledged, so it is not put away: it is still there to act on.
    await expect(page.locator('#ad-alerts .ad-alert.urgent')).toHaveCount(1);
    expect((await rest(`gate_alert?id=eq.${a.id}&select=seen_at`))[0].seen_at).toBeNull();
  } finally {
    await rest(`gate_alert?id=eq.${a.id}`, { method: 'DELETE' });
  }
});

test('an urgent alert for a plate with no booking here shows the plate in the search', async ({ page }) => {
  const stranger = plate('GX');
  await alertsPage(page, 'wardenGrib');
  const [a] = await rest('gate_alert', { method: 'POST', prefer: 'return=representation', body: {
    event_id: FIX.night, property_id: FIX.gribAnchor, plate: stranger,
    kind: 'gave_up', urgent: true } });
  try {
    await oneRefresh(page);
    const alert = page.locator('#ad-alerts .ad-alert.urgent');
    await expect(alert).toContainText(stranger);
    await alert.click();
    await expect(alert).toHaveCount(0);
    await expect(page.locator('#ad-edit')).toBeHidden();
    await expect(page.locator('#ad-search')).toHaveValue(stranger);
  } finally {
    await rest(`gate_alert?id=eq.${a.id}`, { method: 'DELETE' });
  }
});

test('a warden is not shown an alert from another block', async ({ page }) => {
  await alertsPage(page, 'wardenGrib');
  const stranger = plate('GY');
  const [a] = await rest('gate_alert', { method: 'POST', prefer: 'return=representation', body: {
    event_id: FIX.night, property_id: FIX.paice, plate: stranger, kind: 'gave_up', urgent: true } });
  try {
    await oneRefresh(page);
    await expect(page.locator('#ad-list')).toBeVisible();
    await expect(page.locator('#ad-alerts .ad-alert')).toHaveCount(0);
  } finally {
    await rest(`gate_alert?id=eq.${a.id}`, { method: 'DELETE' });
  }
});
