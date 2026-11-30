/* =====================================================================
   Online checkout and the Stripe webhook.

   Stripe itself is not reachable from the local stack (its key there is
   a stand-in that Stripe refuses), so these cover what the functions
   decide before and after Stripe: what they refuse, that a refused
   checkout gives the space back, and that only a correctly signed
   webhook delivery confirms a booking — once.
   ===================================================================== */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FIX, callFn, rest, rpc, plate, forget } = require('../lib/stack');
const { deliver, sessionCompleted: completed } = require('../lib/stripe');

const made = [];
test.after(() => forget(made));

const checkout = (over = {}) => {
  const rego = over.vehicle_rego ?? plate('PC');
  made.push(rego);
  return callFn('create-checkout', {
    event_id: FIX.night, property_id: FIX.berm, tier_code: 'standard',
    email: 'buyer.test@example.com', name: 'Test Buyer', phone: '021 555 0142', vehicle_rego: rego, ...over,
  });
};

const spotsLeft = async (event, site, code) => {
  const [row] = await rest(`v_tier_availability?event_id=eq.${event}` +
    `&property_id=eq.${site}&code=eq.${code}&select=spots_left`);
  return row.spots_left;
};

test('checkout needs a number plate', async () => {
  const r = await checkout({ vehicle_rego: '' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'PLATE_REQUIRED');
});

// A phone call is what moves a car that is blocking someone in, so the
// online checkout will not take a booking without a number we can ring.
// Fewer than seven digits, once the spaces and dashes are gone, is no number.
test('checkout without a phone is refused', async () => {
  for (const phone of ['', '12', '--  --', undefined]) {
    const r = await checkout({ phone });
    assert.equal(r.status, 400, `phone ${JSON.stringify(phone)}: ${r.text}`);
    assert.equal(r.body.code, 'PHONE_REQUIRED');
    assert.equal(r.body.error, 'Add a mobile number so we can reach you on the night.');
  }
});

test('checkout will not sell a space held for the gate', async () => {
  const r = await checkout({ event_id: FIX.soldOutNight, property_id: FIX.paice });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'HELD_FOR_GATE');
});

test('a checkout Stripe refuses gives the space straight back', async () => {
  const before = await spotsLeft(FIX.night, FIX.berm, 'standard');
  const rego = plate('PR');
  // amount and price fields are not read; were they, this would be $0.01.
  const r = await checkout({ vehicle_rego: rego, amount_cents: 1, price_cents: 1 });
  assert.equal(r.status, 502, r.text);
  const rows = await rest(`booking?vehicle_rego=eq.${rego}&select=status,amount_cents`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'cancelled');
  assert.equal(rows[0].amount_cents, 3000, 'held at the database price, whatever was sent');
  assert.equal(await spotsLeft(FIX.night, FIX.berm, 'standard'), before);
});

// ------------------------------------------- extras go with a site that sells them
// An area with one site that sells extras and one that does not (86 Paice
// and the berm, in production). A car booked with extras must not be placed
// where they cannot be handed over; when the selling site is full the
// customer is told that, not "could not add those extras".

test('a booking with extras is placed at the site that sells them, or refused by name', async () => {
  const [{ id: blockId }] = await rest(`block?name=eq.${encodeURIComponent('Gribblehurst (test)')}&select=id`);
  const [offer] = await rest(`event_offer?event_id=eq.${FIX.night}&property_id=eq.${FIX.gribNeighbour}&select=id`);
  const [tier] = await rest(`offer_tier?event_offer_id=eq.${offer.id}&code=eq.standard&select=capacity`);
  const addons = [{ code: 'earplugs', qty: 1 }];
  try {
    await rest(`property?id=eq.${FIX.gribNeighbour}`, { method: 'PATCH', body: { sells_extras: true } });

    // The anchor is preferred, but it sells nothing: the neighbour is chosen.
    const rego = plate('PE');
    const placed = await checkout({ property_id: undefined, block_id: blockId, vehicle_rego: rego, addons });
    assert.equal(placed.status, 502, placed.text); // past placement, refused only by the stand-in Stripe key
    const [b] = await rest(`booking?vehicle_rego=eq.${rego}&select=property_id`);
    assert.equal(b.property_id, FIX.gribNeighbour, 'placed where extras can be handed over');

    // The neighbour is full. Without extras the anchor takes the car; with
    // extras there is nowhere, and the answer says so.
    await rest(`offer_tier?event_offer_id=eq.${offer.id}&code=eq.standard`,
      { method: 'PATCH', body: { capacity: 0 } });
    const refused = await checkout({ property_id: undefined, block_id: blockId, addons });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.code, 'EXTRAS_NOT_HERE');
    assert.match(refused.body.error, /Extras are only available at TEST Gribblehurst neighbour/);
    assert.match(refused.body.error, /Book without extras/);

    const plain = plate('PN');
    const without = await checkout({ property_id: undefined, block_id: blockId, vehicle_rego: plain });
    assert.equal(without.status, 502, without.text);
    const [c] = await rest(`booking?vehicle_rego=eq.${plain}&select=property_id`);
    assert.equal(c.property_id, FIX.gribAnchor, 'a car without extras still goes to the anchor');
  } finally {
    await rest(`offer_tier?event_offer_id=eq.${offer.id}&code=eq.standard`,
      { method: 'PATCH', body: { capacity: tier.capacity } });
    await rest(`property?id=eq.${FIX.gribNeighbour}`, { method: 'PATCH', body: { sells_extras: false } });
  }
});

// ------------------------------------------- the price shown is the price paid
// Plan B1. The page sends the price it displayed as an expectation; the
// database price is still what is charged, and a mismatch stops the sale.

test('checkout refuses by name when the price shown is not the price held', async () => {
  const before = await spotsLeft(FIX.night, FIX.berm, 'standard');
  const rego = plate('PX');
  made.push(rego);
  const r = await checkout({ vehicle_rego: rego, expected_price_cents: 2500 });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, 'PRICE_CHANGED');
  assert.equal(r.body.price_cents, 3000, 'and says what the price now is');
  const rows = await rest(`booking?vehicle_rego=eq.${rego}&select=status`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'cancelled', 'the held space is given back');
  assert.equal(await spotsLeft(FIX.night, FIX.berm, 'standard'), before);
});

test('checkout goes on to payment when the price shown matches', async () => {
  // 502: past the price check, refused only by the stand-in Stripe key.
  const r = await checkout({ expected_price_cents: 3000 });
  assert.equal(r.status, 502, r.text);
});

test('an expected price that is not whole cents is refused before anything is held', async () => {
  const r = await checkout({ expected_price_cents: 'thirty' });
  assert.equal(r.status, 400, r.text);
});

// ---------------------------------------------------------------- webhook

async function heldBooking() {
  const rego = plate('PW');
  made.push(rego);
  return rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: FIX.gribNeighbour, p_tier_code: 'standard',
    p_email: 'buyer.test@example.com', p_rego: rego,
  });
}

// Extras and a marshal are promised only where they are true. The answer
// says whether the booked site sells extras and how many driveways its area
// has on sale; the page and the email both decide from those.
async function confirmationAt(site) {
  const rego = plate('PX');
  made.push(rego);
  const id = await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: site, p_tier_code: 'standard',
    p_email: 'buyer.test@example.com', p_rego: rego,
  });
  const session = `cs_test_${plate('GX')}`;
  assert.equal((await deliver(completed(id, session))).status, 200);
  await rest(`booking?id=eq.${id}`, { method: 'PATCH', body: { stripe_checkout_session_id: session } });
  const r = await callFn('get-booking', { session_id: session });
  assert.equal(r.status, 200, r.text);
  // Given straight back: the other tests here count on the space.
  await forget([rego]);
  return r.body;
}

test('the confirmation answer says whether extras and a marshal are promised', async () => {
  // A neighbour's driveway: no extras, but a block of several sites.
  const neighbour = await confirmationAt(FIX.gribNeighbour);
  assert.equal(neighbour.sells_extras, false);
  assert.ok(neighbour.sites_in_area > 1, `several sites: ${neighbour.sites_in_area}`);

  // 86 Paice sells extras. With its berm paused it is a one-site area.
  const offer = `event_offer?event_id=eq.${FIX.night}&property_id=eq.${FIX.berm}`;
  const [was] = await rest(`${offer}&select=status`);
  await rest(offer, { method: 'PATCH', body: { status: 'paused' } });
  try {
    const paice = await confirmationAt(FIX.paice);
    assert.equal(paice.sells_extras, true);
    assert.equal(paice.sites_in_area, 1, 'a paused site is not on sale');
  } finally {
    await rest(offer, { method: 'PATCH', body: { status: was.status } });
  }
});

test('a webhook with no signature is refused', async () => {
  const r = await callFn('stripe-webhook', JSON.stringify(completed('x')));
  assert.equal(r.status, 400);
});

test('a webhook signed with the wrong secret confirms nothing', async () => {
  const id = await heldBooking();
  const r = await deliver(completed(id), 'whsec_somebody_else');
  assert.equal(r.status, 400);
  const [row] = await rest(`booking?id=eq.${id}&select=status`);
  assert.equal(row.status, 'held');
});

// The confirmation page's answer names the exact driveway the booking
// holds (the neighbour, not the block's anchor), says when to arrive, and
// asks for courtesy, in Andrew's words. No "within 100m", no warden.
test('the confirmation answer names the exact driveway, arrival and courtesy', async () => {
  const id = await heldBooking();
  const session = `cs_test_${plate('GB')}`;
  const sent = await deliver(completed(id, session));
  assert.equal(sent.status, 200, sent.text);
  // The page finds its booking by session id; 15:30 is Auckland time.
  await rest(`booking?id=eq.${id}`, { method: 'PATCH',
    body: { stripe_checkout_session_id: session, arrival_from: '2026-12-17T02:30:00Z' } });
  const [site] = await rest(`property?id=eq.${FIX.gribNeighbour}&select=address`);

  const r = await callFn('get-booking', { session_id: session });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.where.address, site.address, 'the booked driveway, not the block anchor');
  assert.equal(r.body.arrival_line, 'Arrive from 3:30pm. Earlier is easier.');
  assert.equal(r.body.courtesy,
    'You may be blocking someone in. Please be courteous, come back promptly, and answer your phone if we call.');
  assert.doesNotMatch(r.text, /within 100m|warden will meet you/i);
});

test('a correctly signed delivery confirms the booking, and a repeat is ignored', async () => {
  const id = await heldBooking();
  const event = completed(id);
  const first = await deliver(event);
  assert.equal(first.status, 200, first.text);
  const [row] = await rest(`booking?id=eq.${id}&select=status`);
  assert.equal(row.status, 'paid');

  const again = await deliver(event);
  assert.equal(again.status, 200);
  assert.match(again.text, /duplicate/);
  const seen = await rest(`processed_webhook_event?stripe_event_id=eq.${event.id}&select=stripe_event_id`);
  assert.equal(seen.length, 1, 'handled once');
});
