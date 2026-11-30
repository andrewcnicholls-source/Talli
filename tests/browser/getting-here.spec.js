/* =====================================================================
   Getting Here: a dot per site, no address list.

   With one area per house, a list of every host's address is the thing
   this page must not be. It is a map of plain dots, one per active site,
   with no label. Each dot opens that site's own /go/ page, not the
   block's. Done when the page has no address text, the dots match the
   active sites in the database, and an old ?block= link still forwards.
   ===================================================================== */
'use strict';
const { test, expect } = require('./fixtures');
const { FIX, rest } = require('../lib/stack');

const INTRO = "Talli parks in driveways around Sandringham, a few minutes' walk from Eden Park. " +
  'Your booking confirmation has your exact address and directions.';

async function activeSites() {
  return rest('property?active=is.true&lat=not.is.null&lng=not.is.null&slug=not.is.null' +
              '&select=id,slug,address&order=slug.asc');
}

test('one dot per active site, no address list, no address text', async ({ page }) => {
  const sites = await activeSites();
  expect(sites.length).toBeGreaterThan(1);

  await page.goto('/getting-here');
  const dots = page.locator('#gh-map .gh-dot');
  await expect(dots).toHaveCount(sites.length);

  // Each dot goes to its own site's page.
  const hrefs = await dots.evaluateAll((els) => els.map((e) => e.getAttribute('data-href')).sort());
  expect(hrefs).toEqual(sites.map((s) => '/go/' + s.slug).sort());

  // Named for screen readers, numbered, and carrying no address.
  await expect(dots.first()).toHaveAttribute('aria-label', /^Parking site \d+ — directions$/);
  const names = await dots.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(new Set(names).size).toBe(sites.length);

  await expect(page.locator('#gh-areas')).toHaveCount(0);
  await expect(page.locator('.gh-area')).toHaveCount(0);
  await expect(page.locator('#gh-map .bk-map-pill')).toHaveCount(0);

  const main = await page.locator('main').innerText();
  const header = await page.locator('header.hero').innerText();
  for (const s of sites) {
    const street = s.address.split(',')[0].replace(/\s*\(.*?\)\s*/g, ' ').trim();
    expect(main).not.toContain(street);
    expect(header).not.toContain(street);
  }
  await expect(page.locator('header.hero')).toContainText(INTRO);
  await expect(page.locator('meta[name="description"]'))
    .not.toHaveAttribute('content', /Pick your area/);
});

test('tapping a dot opens that site\'s /go/ page', async ({ page }) => {
  await page.goto('/getting-here');
  const dots = page.locator('#gh-map .gh-dot');
  await expect(dots.first()).toBeVisible();
  // Neighbouring houses can sit a few pixels apart; the topmost is the
  // last drawn, and is the one a thumb lands on.
  const last = dots.last();
  const href = await last.getAttribute('data-href');
  await last.click();
  await expect(page).toHaveURL(new RegExp(href.replace(/[/]/g, '\/') + '$'));
});

test('an old ?block= link still goes to its /go/ page', async ({ page }) => {
  const block = (await rest(`property?id=eq.${FIX.gribAnchor}&select=block:block_id(id,slug)`))[0].block;
  await page.goto('/getting-here?block=' + block.id);
  await expect(page).toHaveURL(new RegExp('/go/' + block.slug + '$'));
});

test('with no map library the intro and the email link are what is left', async ({ page }) => {
  await page.route(/leaflet\.js|maps\.googleapis\.com|maps\.gstatic\.com/, (route) => route.abort());
  await page.goto('/getting-here');
  const note = page.locator('#gh-note');
  await expect(note).toBeVisible();
  await expect(note).toContainText(INTRO);
  await expect(note.locator('a[href="mailto:bookings@talli.co.nz"]')).toBeVisible();
  await expect(page.locator('.gh-dot')).toHaveCount(0);
  await expect(page.locator('#gh-areas')).toHaveCount(0);
});
