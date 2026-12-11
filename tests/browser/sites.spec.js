/* =====================================================================
   The Sites page (plan B3), on a phone, a tablet and a desktop.

   Done when: a new site goes from address to on sale at three nights
   with no SQL and no visit to the Event tab. The first test is exactly
   that, by tapping. There is no Google Maps key locally, so the address
   and position are typed: the fallback the page keeps for when Places is
   unavailable.

   Each run makes its own site and, at the end, takes it off its nights
   and switches it off, so the other suites see the calendar they expect.
   ===================================================================== */
'use strict';
const crypto = require('node:crypto');
const { test, expect, signedIn } = require('./fixtures');
const { FIX, gate, rest } = require('../lib/stack');

let siteId = null;

test.afterEach(async () => {
  if (!siteId) return;
  const setup = await gate('operator', { action: 'sites_setup' });
  const mine = setup.body.sites.find((s) => s.property_id === siteId);
  if (mine) {
    await gate('operator', { action: 'set_site_nights', property_id: siteId,
      remove: mine.nights.map((n) => n.event_id) });
  }
  await gate('operator', { action: 'save_site_details', property_id: siteId, active: false });
  siteId = null;
});

async function openSites(page) {
  await page.goto('/admin');
  await expect(page.locator('#ad-app')).toBeVisible();
  await page.click('#ad-tab-sites');
  await expect(page.locator('#ad-site-form')).toContainText('Details');
}

test('Sites is one site; who may open the screen and what a night paid out are under the menu', async ({ page }) => {
  await signedIn(page, 'operator');
  await openSites(page);
  await expect(page.locator('#ad-pane-sites #ad-people')).toHaveCount(0);
  await expect(page.locator('#ad-pane-sites #ad-settle')).toHaveCount(0);

  // Admin is not a tab: the bar keeps its five, and they fit on a phone.
  await expect(page.locator('.ad-tab:visible')).toHaveCount(5);
  const overflow = await page.locator('.ad-tab:visible').evaluateAll(
    (tabs) => tabs.filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.textContent));
  expect(overflow).toEqual([]);

  // The menu opens, and a tap elsewhere or Escape closes it.
  const menu = page.locator('#ad-menu');
  await expect(menu).toBeHidden();
  await page.click('#ad-menu-open');
  await expect(menu).toBeVisible();
  await expect(page.locator('#ad-menu-open')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.click('#ad-menu-open');
  await page.locator('#ad-site-form').click({ position: { x: 5, y: 5 } });
  await expect(menu).toBeHidden();

  await page.click('#ad-menu-open');
  await page.click('#ad-menu-admin');
  await expect(menu).toBeHidden();
  await expect(page.locator('#ad-pane-sites')).toBeHidden();
  await expect(page.locator('#ad-pane-admin #ad-people')).toBeVisible();
  await expect(page.locator('#ad-pane-admin #ad-settle')).toBeVisible();
  await expect(page.locator('.ad-tab.is-on')).toHaveCount(0);

  // And back to working the night from the tab bar.
  await page.click('#ad-tab-gate');
  await expect(page.locator('#ad-pane-admin')).toBeHidden();
  await expect(page.locator('#ad-tab-gate')).toHaveClass(/is-on/);
});

test('a new site goes from an address to on sale at three nights, by tapping', async ({ page }) => {
  const tag = crypto.randomBytes(3).toString('hex');
  const name = `TEST B3 ${tag}`;
  await signedIn(page, 'operator');
  await openSites(page);

  // 1. Its address and where it is.
  await page.selectOption('#ad-site-pick', '__new');
  const form = page.locator('#ad-site-form');
  await expect(form).toContainText('A new site');
  await expect(form).toContainText('type the address'); // no Places key here
  await form.getByLabel('Address', { exact: true }).fill(`${tag} Invented Road, Sandringham (test)`);
  await form.getByLabel('Site name').fill(name);
  await form.getByLabel('New host — name').fill(`TEST B3 host ${tag}`);
  await form.getByLabel('Area', { exact: true }).selectOption('__new');
  await form.getByLabel('New area — name').fill(`TEST B3 area ${tag}`);
  await form.getByLabel('Walk to the venue (minutes)').fill('12');
  // No position, no site: customers book a driveway by tapping it on the map.
  await form.getByRole('button', { name: 'Add site' }).click();
  await expect(form).toContainText('Every site needs a map position');
  await expect(page.locator('#ad-site-pick')).toHaveValue('__new');
  await form.getByLabel('Map position').fill('-36.881200, 174.741500');
  await form.getByRole('button', { name: 'Add site' }).click();

  await expect(form).toContainText('Usual spaces');
  siteId = await page.locator('#ad-site-pick').inputValue();
  expect(siteId).not.toBe('__new');
  await expect(form).toContainText(`This is the anchor of TEST B3 area ${tag}`);

  // 2. Its usual spaces.
  await form.getByLabel('Standard spaces').fill('3');
  await form.getByLabel('Standard sold online').fill('2');
  await form.getByRole('button', { name: 'Save usual spaces' }).click();
  await expect(page.locator('#ad-toast')).toContainText(`${name} saved`);

  // 3. Three nights, ticked.
  const nights = form.locator('.ad-site-nights');
  await nights.locator('.ad-site-night-pick', { hasText: 'Fixture night ·' }).locator('input').check();
  await nights.locator('.ad-site-night-pick', { hasText: 'sold out online' }).locator('input').check();
  await nights.locator('.ad-site-night .ad-site-night-pick')
    .filter({ hasNotText: 'Fixture night' }).first().locator('input').check();
  await form.getByRole('button', { name: 'Save nights' }).click();
  await expect(nights.locator('.ad-chip.is-pending')).toHaveCount(3);

  // 4. On sale, one deliberate tap per night.
  for (let i = 0; i < 3; i += 1) {
    await nights.getByRole('button', { name: 'Put on sale' }).first().click();
    await expect(nights.locator('.ad-chip.is-confirmed')).toHaveCount(i + 1);
  }

  // The website can now sell its online share on all three.
  const avail = await rest(`v_tier_availability?property_id=eq.${siteId}&code=eq.standard` +
    '&select=event_id,spots_left');
  expect(avail).toHaveLength(3);
  for (const a of avail) expect(a.spots_left).toBe(2);
});

test('one night\'s spaces are set from the Sites page, never below what has sold', async ({ page }) => {
  await signedIn(page, 'operator');
  await openSites(page);
  await page.selectOption('#ad-site-pick', FIX.gribNeighbour);
  await page.selectOption('#ad-site-night', FIX.night);
  const form = page.locator('#ad-site-form');
  await expect(form).toContainText('Spaces on TEST — Fixture night');
  await expect(form.getByLabel('Standard spaces')).toBeVisible();
  // Online above the spaces is caught before it is sent.
  await form.getByLabel('Standard sold online').fill('99');
  await form.getByRole('button', { name: 'Save spaces for this night' }).click();
  await expect(form.locator('.ad-sheet-error:visible')).toContainText('online can’t be more');
});

test('the Event tab keeps the reference price and sends spaces to the Sites page', async ({ page }) => {
  await signedIn(page, 'operator');
  await page.goto('/admin');
  await expect(page.locator('#ad-app')).toBeVisible();
  await expect(page.locator('#ad-tab-night')).toHaveText('Event');
  await page.click('#ad-tab-night');
  await page.selectOption('#ad-event', FIX.night);
  const prices = page.locator('#ad-prices');
  await expect(prices.locator('.ad-price').first()).toBeVisible();
  // No per-site counts or walk-up holds here any more, and no adding sites.
  await expect(prices.locator('.ad-count-btn')).toHaveCount(0);
  await expect(prices.locator('select')).toHaveCount(0);
  // Only the reference site's cards carry a price to move.
  await expect(prices.locator('.ad-price')).toHaveCount(3);
  await expect(prices).toContainText('Every site tonight');

  await prices.getByRole('button', { name: /Change spaces or sites/ }).click();
  await expect(page.locator('#ad-pane-sites')).toBeVisible();
  await expect(page.locator('#ad-site-night')).toHaveValue(FIX.night);
});

// Prices by ring (20261124100000). The fixture puts Gribblehurst (test) in
// ring 5 by hand; by its anchor's distance it shares 86 Paice Ave's ring.
test('an area on a boundary is put in a ring by hand, and taken back', async ({ page }) => {
  const priceAt = async (site) => (await rest(
    `v_tier_availability?event_id=eq.${FIX.night}&property_id=eq.${site}&code=eq.standard&select=price_cents`))[0].price_cents;
  const [{ block_id: grib }] = await rest(`property?id=eq.${FIX.gribAnchor}&select=block_id`);
  try {
    await signedIn(page, 'operator');
    await openSites(page);
    await page.selectOption('#ad-site-pick', FIX.gribAnchor);
    const form = page.locator('#ad-site-form');
    await expect(form.locator('.ad-site-ring-now'))
      .toContainText('Ring 5 (beyond 800m from Eden Park), put there by hand — by its anchor’s distance it would be ring 4');
    await expect(form).toContainText('Prices in ring 5');
    expect(await priceAt(FIX.gribAnchor)).toBe((await priceAt(FIX.paice)) + 1000);

    // Back to its ring by distance: the reference's ring, so the reference price.
    await form.getByLabel('Ring', { exact: true }).selectOption('');
    await form.getByRole('button', { name: /Save ring for/ }).click();
    await expect(page.locator('#ad-toast')).toContainText('ring saved');
    await expect(form.locator('.ad-site-ring-now')).toContainText('by its anchor’s distance.');
    await expect(form).toContainText('reference site’s ring');
    expect(await priceAt(FIX.gribAnchor)).toBe(await priceAt(FIX.paice));
  } finally {
    await gate('operator', { action: 'set_block_ring', block_id: grib, ring: 5 });
  }
});

// In production a double tap on Add site made two "87 Paice Avenue" sites
// 1.4s apart: the first call was still in flight when the second click
// arrived. Add is one tap, however many fingers land.
test('add site twice quickly makes one site', async ({ page }) => {
  const tag = crypto.randomBytes(3).toString('hex');
  const name = `TEST B3 dbl ${tag}`;
  await signedIn(page, 'operator');
  await openSites(page);

  // A slow phone: the answer comes back after the second tap has landed.
  await page.route('**/functions/v1/gate-ops', async (route) => {
    if (route.request().postDataJSON()?.action === 'add_site') {
      await new Promise((r) => setTimeout(r, 800));
    }
    await route.continue();
  });

  await page.selectOption('#ad-site-pick', '__new');
  const form = page.locator('#ad-site-form');
  await expect(form).toContainText('A new site');
  await form.getByLabel('Address', { exact: true }).fill(`${tag} Invented Road, Sandringham (test)`);
  await form.getByLabel('Map position').fill('-36.881200, 174.741500');
  await form.getByLabel('Site name').fill(name);
  // An existing host and area, as the real double tap used: nothing new
  // to collide on, so only the button decides how many sites there are.
  await form.getByLabel('Host', { exact: true }).selectOption({ index: 0 });
  await form.getByLabel('Area', { exact: true }).selectOption({ index: 0 });
  await form.getByLabel('Walk to the venue (minutes)').fill('12');
  await form.getByRole('button', { name: 'Add site' }).dblclick();

  await expect(form).toContainText('Usual spaces');
  const made = await rest(`property?name=eq.${encodeURIComponent(name)}&select=id`);
  // Switch off whatever was made, so the other suites see their calendar.
  for (const p of made) {
    await gate('operator', { action: 'save_site_details', property_id: p.id, active: false });
  }
  expect(made).toHaveLength(1);
});

// A refused add must leave the button usable: the host fixes the form and
// taps again.
test('add site comes back to life after a refused add', async ({ page }) => {
  const tag = crypto.randomBytes(3).toString('hex');
  await signedIn(page, 'operator');
  await openSites(page);
  await page.route('**/functions/v1/gate-ops', async (route) => {
    if (route.request().postDataJSON()?.action === 'add_site') {
      await route.fulfill({ status: 500, contentType: 'application/json',
        body: JSON.stringify({ error: 'Something went wrong.' }) });
    } else {
      await route.continue();
    }
  });

  await page.selectOption('#ad-site-pick', '__new');
  const form = page.locator('#ad-site-form');
  await expect(form).toContainText('A new site');
  await form.getByLabel('Address', { exact: true }).fill(`${tag} Invented Road, Sandringham (test)`);
  await form.getByLabel('Map position').fill('-36.881200, 174.741500');
  await form.getByLabel('Site name').fill(`TEST B3 500 ${tag}`);
  await form.getByLabel('Host', { exact: true }).selectOption({ index: 0 });
  await form.getByLabel('Area', { exact: true }).selectOption({ index: 0 });
  const add = form.getByRole('button', { name: 'Add site' });
  await add.click();
  await expect(form.locator('.ad-sheet-error')).toBeVisible();
  await expect(add).toBeEnabled();
  expect(await rest(`property?name=eq.${encodeURIComponent(`TEST B3 500 ${tag}`)}&select=id`)).toHaveLength(0);
});

// The host agreement (Task 11): Hosts do not sign in yet, so Andrew records
// that a host accepted host-terms.html. The line sits under the Host picker.
const HOST_A = '11111111-1111-1111-1111-1111111111a1';

test.describe('the host agreement', () => {
  test.afterEach(async () => {
    await rest(`host?id=eq.${HOST_A}`, { method: 'PATCH', body: {
      agreement_version: null, agreement_accepted_at: null, agreement_accepted_by: null } });
  });

  test('a host who accepted shows the day and version', async ({ page }) => {
    await rest(`host?id=eq.${HOST_A}`, { method: 'PATCH', body: {
      agreement_version: '2026-12', agreement_accepted_at: '2026-12-01T09:00:00+13:00' } });
    await signedIn(page, 'operator');
    await openSites(page);
    await page.selectOption('#ad-site-pick', FIX.gribAnchor);
    await expect(page.locator('#ad-site-agreement'))
      .toHaveText('Agreement accepted 1 Dec 2026 (version 2026-12)');
    await expect(page.getByRole('button', { name: 'Record that they accepted the host agreement' }))
      .toBeHidden();
  });

  test('one tap records it, as the signed-in operator', async ({ page }) => {
    await signedIn(page, 'operator');
    await openSites(page);
    await page.selectOption('#ad-site-pick', FIX.gribAnchor);
    await expect(page.locator('#ad-site-agreement')).toHaveText('Agreement not yet accepted');
    await page.getByRole('button', { name: 'Record that they accepted the host agreement' }).click();
    await expect(page.locator('#ad-site-agreement'))
      .toContainText('Agreement accepted');
    await expect(page.locator('#ad-site-agreement')).toContainText('(version 2026-12)');
    const [h] = await rest(`host?id=eq.${HOST_A}&select=agreement_version,agreement_accepted_by`);
    expect(h.agreement_version).toBe('2026-12');
    expect(h.agreement_accepted_by).not.toBeNull();
  });
});
