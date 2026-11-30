/* =====================================================================
   Settlement (plan B7), through gate-ops: Andrew's alone.

   The arithmetic — the split, moving cars, refunds, to the cent — is
   proved in the database suite (26_pay_by_site for each host paid by the
   cars at their own site; 11_host_settlement for the 'spaces' rule older
   nights keep). These check the function passes it through to the
   operator, refuses every part of it to a warden, that nothing in a
   request body becomes an amount owed, and — end to end — that a car the
   operator moves to another site pays that site's host.
   ===================================================================== */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { FIX, gate, rest, rpc, plate, forget } = require('../lib/stack');

const HOST_A = '11111111-1111-1111-1111-1111111111a1';

const made = [];
test.after(async () => {
  await forget(made);
  await rest(`host?id=eq.${HOST_A}`, {
    method: 'PATCH', body: { email: 'host.a@example.com', payout_notes: null },
  });
});

const ACTIONS = ['settlement', 'save_warden_allocation', 'settle_night', 'reopen_settlement',
  'save_settlement_setting', 'save_host_details'];

test('a warden is refused every part of settlement', async () => {
  for (const action of ACTIONS) {
    const r = await gate('wardenGrib', { action, event_id: FIX.night, block_id: 'x', lines: [] });
    assert.equal(r.status, 403, `${action} should be refused`);
    assert.equal(r.body.code, 'OPERATOR_ONLY', `${action} should be refused by name`);
  }
});

const gribOf = (report) => report.blocks.find((b) => b.name === 'Gribblehurst (test)');

test("the operator's report adds up, block by block, to the cent", async () => {
  const rego = plate('ST');
  made.push(rego);
  const id = await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: FIX.gribAnchor, p_tier_code: 'standard',
    p_email: 'settlement.test@example.com', p_rego: rego,
  });
  await rpc('confirm_booking', { p_booking_id: id, p_payment_intent_id: null });

  const r = await gate('operator', { action: 'settlement', event_id: FIX.night });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.blocks.length >= 2, 'both areas on the fixture night');
  for (const b of r.body.blocks) {
    const f = b.figures;
    assert.equal(f.talli_cents + f.wardens_cents + f.hosts_cents, f.net_cents,
      `${b.name}: the shares add up to the takings`);
    assert.equal(f.hosts.reduce((n, h) => n + h.amount_cents, 0), f.hosts_cents,
      `${b.name}: the host lines add up to the hosts' pool`);
  }
  const grib = gribOf(r.body);
  assert.ok(grib.figures.parking_cents > 0, 'the booking is in its area');
  assert.equal(grib.figures.hosts.length, 2, 'both hosts in the area are listed');
});

test('an allocation that does not add up is refused, and a night on sale is not settled', async () => {
  const r = await gate('operator', { action: 'settlement', event_id: FIX.night });
  const grib = gribOf(r.body);
  const who = grib.people[0]?.host_user_id;
  assert.ok(who, 'someone is offered to allocate to');

  const off = await gate('operator', {
    action: 'save_warden_allocation', event_id: FIX.night, block_id: grib.block_id,
    lines: [{ host_user_id: who, amount_cents: grib.figures.wardens_cents + 1 }],
  });
  assert.equal(off.status, 409);
  assert.equal(off.body.code, 'ALLOCATION_NOT_EQUAL');

  const settle = await gate('operator', {
    action: 'settle_night', event_id: FIX.night, block_id: grib.block_id,
  });
  assert.equal(settle.status, 409);
  assert.equal(settle.body.code, 'NIGHT_NOT_CLOSED');
});

test("a host's real email and payout notes are saved, and a bad email is refused", async () => {
  const bad = await gate('operator', { action: 'save_host_details', host_id: HOST_A, email: 'nope' });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, 'BAD_EMAIL');

  const ok = await gate('operator', {
    action: 'save_host_details', host_id: HOST_A,
    email: 'Host.A.Real@Example.com', payout_notes: 'Invented test account',
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.host.email, 'host.a.real@example.com');
  assert.equal(ok.body.host.payout_notes, 'Invented test account');
});

test('the percentages must add up to 100%', async () => {
  const r = await gate('operator', { action: 'save_settlement_setting', talli_parking_bps: 5000 });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'SPLIT_NOT_100');
});

// A night of its own, started yesterday and still on sale, with cash
// walk-ups at the two Gribblehurst (test) sites: $60 and $40 at the
// anchor, $40 at the neighbour.
async function payBySiteNight() {
  const id = crypto.randomUUID();
  const starts = new Date(Date.now() - 26 * 3600 * 1000);
  const at = (h) => new Date(starts.getTime() + h * 3600 * 1000).toISOString();
  await rest('event', { method: 'POST', body: {
    id, name: `TEST pay by site ${id.slice(0, 6)}`, venue: 'Eden Park',
    starts_at: starts.toISOString(), gates_open_at: at(-1.5), expected_end_at: at(3),
    online_sales_close_at: at(-1), status: 'on_sale',
  } });
  const offers = await rest('event_offer', { method: 'POST', prefer: 'return=representation', body: [
    { event_id: id, property_id: FIX.gribAnchor, status: 'confirmed' },
    { event_id: id, property_id: FIX.gribNeighbour, status: 'confirmed' },
  ] });
  await rest('offer_tier', { method: 'POST', body: offers.map((o) => ({
    event_offer_id: o.id, code: 'standard', label: 'Standard', price_cents: 4000,
    zone_codes: [], bay_kind: 'no_clear_exit', guarantees_clear_exit: false, sort_order: 1,
    active: true, capacity: 3, gate_reserve: 0,
    arrival_from: at(-3), arrival_until: at(0), departure_by: at(4),
  })) });
  const cars = await rest('booking', { method: 'POST', prefer: 'return=representation', body: [
    [FIX.gribAnchor, 6000], [FIX.gribAnchor, 4000], [FIX.gribNeighbour, 4000],
  ].map(([site, cents]) => ({
    event_id: id, property_id: site, booked_property_id: site, tier_code: 'standard',
    customer_email: 'settlement.test@example.com', vehicle_rego: plate('PS'),
    amount_cents: cents, channel: 'gate', status: 'paid', payment_method: 'cash',
    paid_at: new Date().toISOString(),
  })) });
  return { id, moved: cars.find((c) => c.amount_cents === 4000 && c.property_id === FIX.gribAnchor) };
}

test("each host is paid 70% of their own site's parking, and a moved car pays where it parked", async () => {
  const [before] = await rest('settlement_setting?select=talli_parking_bps,warden_parking_bps,host_parking_bps,warden_extras_bps');
  const night = await payBySiteNight();
  const owed = (grib, host) => grib.figures.hosts.find((h) => h.host_id === host).amount_cents;
  const HOST_B = '11111111-1111-1111-1111-1111111111a2';
  try {
    const split = await gate('operator', {
      action: 'save_settlement_setting', talli_parking_bps: 3000, warden_parking_bps: 0,
      host_parking_bps: 7000, warden_extras_bps: 0,
    });
    assert.equal(split.status, 200, JSON.stringify(split.body));

    let r = await gate('operator', { action: 'settlement', event_id: night.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let grib = gribOf(r.body);
    assert.equal(grib.host_rule, 'own_cars');
    assert.equal(owed(grib, HOST_A), 7000, "the anchor's host: 70% of $100");
    assert.equal(owed(grib, HOST_B), 2800, "the neighbour's host: 70% of $40");
    assert.equal(grib.figures.wardens_cents, 0);
    assert.equal(grib.figures.talli_cents, 4200, 'Talli $42.00');

    // The operator moves a $40 car from the anchor to the neighbour.
    const moved = await gate('operator', {
      action: 'place', booking_id: night.moved.id, property_id: FIX.gribNeighbour,
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    r = await gate('operator', { action: 'settlement', event_id: night.id });
    grib = gribOf(r.body);
    assert.equal(owed(grib, HOST_A), 4200, 'the anchor keeps only the $60 car');
    assert.equal(owed(grib, HOST_B), 5600, 'the neighbour is paid for the car that parked there');
    assert.equal(grib.figures.talli_cents + grib.figures.wardens_cents + grib.figures.hosts_cents,
      grib.figures.net_cents, 'and it adds up');

    // Nothing for the wardens: an empty split is fine, and it settles.
    await rest(`event?id=eq.${night.id}`, { method: 'PATCH', body: { status: 'closed' } });
    const none = await gate('operator', {
      action: 'save_warden_allocation', event_id: night.id, block_id: grib.block_id, lines: [],
    });
    assert.equal(none.status, 200, JSON.stringify(none.body));
    const settled = await gate('operator', {
      action: 'settle_night', event_id: night.id, block_id: grib.block_id,
    });
    assert.equal(settled.status, 200, JSON.stringify(settled.body));
    const [row] = await rest(`night_settlement?event_id=eq.${night.id}&select=host_rule`);
    assert.equal(row.host_rule, 'own_cars', 'settled by own cars');
  } finally {
    await rest('settlement_setting?id=eq.true', { method: 'PATCH', body: before });
    await rest(`booking?event_id=eq.${night.id}`, { method: 'DELETE' });
    await rest(`event?id=eq.${night.id}`, { method: 'DELETE' });
  }
});
