/* =====================================================================
   The words every confirmation shares (supabase/functions/_shared/
   confirmation-copy.ts): the courtesy line and the arrival line, which
   the email and the confirmation page both carry, and which are Andrew's
   wording to the letter.

   The email itself cannot be read back from the local stack (there is no
   mail key there), so the email's body is held to the same words by
   reading its source: it takes them from this module, and no longer says
   anything about a warden meeting the customer or a driveway "within
   100m", because a simple site has nobody standing at it.

     node --test tests/units/
   ===================================================================== */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const FN = (...p) => path.join(ROOT, 'supabase', 'functions', ...p);
const load = () => import(pathToFileURL(FN('_shared', 'confirmation-copy.ts')).href);

test('the courtesy line is Andrew\'s, word for word', async () => {
  const { COURTESY } = await load();
  assert.equal(COURTESY,
    'You may be blocking someone in. Please be courteous, come back promptly, and answer your phone if we call.');
});

test('the arrival line names the start of the window, in Auckland time', async () => {
  const { arrivalLine } = await load();
  // 15:30 NZDT on 17 Dec 2026 is 02:30 UTC the same day.
  assert.equal(arrivalLine('2026-12-17T02:30:00Z'), 'Arrive from 3:30pm. Earlier is easier.');
  // A winter booking is NZST (+12): 15:30 there is 03:30 UTC.
  assert.equal(arrivalLine('2026-07-04T03:30:00Z'), 'Arrive from 3:30pm. Earlier is easier.');
  assert.equal(arrivalLine('2026-12-17T08:05:00Z'), 'Arrive from 9:05pm. Earlier is easier.');
});

test('a booking with no window has no arrival line', async () => {
  const { arrivalLine } = await load();
  assert.equal(arrivalLine(null), null);
  assert.equal(arrivalLine(undefined), null);
  assert.equal(arrivalLine('not a date'), null);
});

test('the confirmation email carries those words and nothing about a warden meeting anyone', () => {
  const src = fs.readFileSync(FN('stripe-webhook', 'index.ts'), 'utf8');
  assert.match(src, /import \{[^}]*\bCOURTESY\b[^}]*\} from '\.\.\/_shared\/confirmation-copy\.ts'/);
  assert.match(src, /arrivalLine\(b\.arrival_from\)/);
  assert.match(src, /const onTheNight = \[\s*arrivalLine\(b\.arrival_from\),\s*COURTESY,/);
  assert.doesNotMatch(src, /within 100m|warden will (meet|show)/i);
});

test('the confirmation page and its answer carry no "within 100m" or warden promise', () => {
  for (const f of [
    FN('get-booking', 'index.ts'),
    path.join(ROOT, 'assets', 'confirmed.js'),
    path.join(ROOT, 'booking-confirmed.html'),
  ]) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /within 100m|warden will (meet|show)/i, f);
  }
});

test('both booking forms say the courtesy line before the Pay button', async () => {
  const { COURTESY } = await load();
  for (const f of [path.join(ROOT, 'book.html'), path.join(ROOT, 'functions', '_lib', 'site.js')]) {
    const src = fs.readFileSync(f, 'utf8');
    const at = src.indexOf(COURTESY);
    assert.ok(at > 0, `${f} carries the courtesy line`);
    assert.ok(at < src.indexOf('id="bk-submit"'), `${f}: before the button`);
  }
});

test('extras and the marshal are said only where they are true', async () => {
  const { EXTRAS_LINE, MARSHAL_LINE } = await load();
  assert.match(EXTRAS_LINE, /^Ponchos, earplugs and lolly bags are available on arrival/);
  assert.match(MARSHAL_LINE, /^Please follow the marshal/);
  // The email gates each line; neither is a bare string in its list.
  const src = fs.readFileSync(FN('stripe-webhook', 'index.ts'), 'utf8');
  assert.match(src, /areaSites > 1 \? MARSHAL_LINE : null/);
  assert.match(src, /sells_extras === true \? EXTRAS_LINE : null/);
  assert.doesNotMatch(src, /'Ponchos, earplugs/);
  // The page's two lines start hidden, and the server's answer shows them.
  const html = fs.readFileSync(path.join(ROOT, 'booking-confirmed.html'), 'utf8');
  assert.match(html, /id="cf-marshal" hidden/);
  assert.match(html, /id="cf-extras-line" hidden/);
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'confirmed.js'), 'utf8');
  assert.match(js, /b\.sites_in_area > 1/);
  assert.match(js, /b\.sells_extras === true/);
});

test('sitesInBlock counts the confirmed offers in the block, and says 0 when it cannot know', async () => {
  const { sitesInBlock } = await load();
  const fake = (props, count, perr) => ({
    from: (t) => {
      const q = {
        select: () => q, eq: () => q, in: () => q,
        then: (ok) => ok(t === 'property'
          ? { data: props, error: perr || null }
          : { count, error: null }),
      };
      return q;
    },
  });
  assert.equal(await sitesInBlock(fake([{ id: 'a' }, { id: 'b' }], 2), 'e', 'blk'), 2);
  assert.equal(await sitesInBlock(fake([{ id: 'a' }], 1), 'e', 'blk'), 1);
  assert.equal(await sitesInBlock(fake([], 0), 'e', 'blk'), 0);
  assert.equal(await sitesInBlock(fake([{ id: 'a' }], 5, new Error('x')), 'e', 'blk'), 0);
  assert.equal(await sitesInBlock(fake([{ id: 'a' }], 5), 'e', null), 0);
});

// The mail key is not on the local stack, so the subject is held by its source.
test('the host application subject collapses whitespace in the address', () => {
  const src = fs.readFileSync(FN('submit-contact', 'index.ts'), 'utf8');
  assert.ok(src.includes("Host application — ${m.address.replace(/\\s+/g, ' ')}"));
});
