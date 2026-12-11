/* =====================================================================
   The booking map, as a test drives it.

   Every driveway has a price pill. Pills that would overlap at the zoom
   the map is at are one bubble, so which pill a driveway is in depends on
   the screen: a phone is zoomed out further than a desktop. Each pill
   says which driveways it stands for (data-sites), and a test finds a
   driveway by that, never by where it happens to be drawn.

   Pills are 0x0 anchors with the pill drawn on them, and on a phone they
   can sit under one another, so the tap is sent to the pill itself.
   ===================================================================== */
'use strict';
const { expect } = require('@playwright/test');

const pillOf = (page, id) => page.locator(`#bk-map .bk-map-pill[data-sites*="${id}"]`);
const ownPill = (page, id) => page.locator(`#bk-map .bk-map-pill[data-sites="${id}"]`);
const members = async (locator) => (await locator.getAttribute('data-sites')).split(',');

// Tap whatever is drawn for this driveway: its own pill, or the bubble it
// is in (which zooms in and lists every driveway in it below the map).
async function tapPillOf(page, id) {
  await expect(pillOf(page, id)).toHaveCount(1);
  await pillOf(page, id).dispatchEvent('click');
}

// Tap the driveway's own pill, zooming in through bubbles until it has
// one. Only for a driveway that does come apart from its neighbours.
async function tapOwnPill(page, id) {
  for (let i = 0; i < 4; i += 1) {
    if (await ownPill(page, id).count()) {
      await ownPill(page, id).dispatchEvent('click');
      return;
    }
    const before = (await members(pillOf(page, id))).length;
    await tapPillOf(page, id);
    await expect.poll(async () => (await members(pillOf(page, id))).length).toBeLessThan(before);
  }
  throw new Error(`driveway ${id} never got a pill of its own`);
}

module.exports = { pillOf, ownPill, members, tapPillOf, tapOwnPill };
