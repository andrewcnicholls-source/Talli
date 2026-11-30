/* =====================================================================
   Self check-in at a site's sign (December release, Task 8), through
   the self-check-in edge function as the /go/<slug> page calls it: the
   anon key, a slug and a plate.

   The rules are the database's (self_check_in, Task 7, and its pgTAP
   file 23_self_check_in.test.sql). Here: every answer comes through the
   function unchanged, bad input is a named 400, and the function is the
   only way in: the anon key cannot call self_check_in itself.
   ===================================================================== */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FIX, stack, callFn, gate, rest, rpc, plate, forget } = require('../lib/stack');

const made = [];
const keyOf = (p) => p.toUpperCase().replace(/[^A-Z0-9]/g, '');

test.after(async () => {
  if (!made.length) return;
  const keys = made.map(keyOf).join(',');
  await rest(`gate_alert?plate=in.(${keys})`, { method: 'DELETE' });
  await rest(`self_check_in_try?plate_key=in.(${keys})`, { method: 'DELETE' });
  await forget(made);
});

const send = (body) => callFn('self-check-in', body);

const slugOf = async (id) => (await rest(`property?id=eq.${id}&select=slug`))[0].slug;

// A held booking on tonight's (the live) fixture night, as the online
// flow leaves it before payment: self_check_in counts an unexpired hold.
async function booked(site, prefix) {
  const rego = plate(prefix);
  made.push(rego);
  const id = await rpc('hold_booking', {
    p_event_id: FIX.night, p_property_id: site, p_tier_code: 'standard',
    p_email: 'checkin.test@example.com', p_rego: rego,
  });
  return { rego, id };
}

let paice, berm, neighbour;
test.before(async () => {
  paice = await slugOf(FIX.paice);
  berm = await slugOf(FIX.berm);
  neighbour = await slugOf(FIX.gribNeighbour);
});

test('a plate booked here checks in, however it is typed', async () => {
  const { rego, id } = await booked(FIX.paice, 'SA');
  // "sa1b2c3" as "sa 1b-2c3": lower case, a space and a dash.
  const loose = rego.toLowerCase().slice(0, 3) + ' ' + rego.toLowerCase().slice(3, 5) + '-' +
    rego.toLowerCase().slice(5);
  const r = await send({ slug: paice, plate: loose });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body, { result: 'checked_in', site: '86 Paice Avenue' });

  const [row] = await rest(`booking?id=eq.${id}&select=property_id,checked_in_at,self_checked_in_at`);
  assert.equal(row.property_id, FIX.paice, 'public check-in never moves the car');
  assert.equal(row.checked_in_at, null, 'nor checks it in at the gate');
  assert.ok(row.self_checked_in_at, 'the driver\'s own check-in is recorded');
});

// The gate screen's Arrivals list shows a "Checked in at sign" badge from
// this field. It rides beside checked_in_at and never replaces it.
test('the gate list carries when a driver checked in at the sign, and arrived stays false', async () => {
  const { rego, id } = await booked(FIX.paice, 'SG');
  const before = await gate('operator', { action: 'list' });
  assert.equal(before.status, 200, before.text);
  const quiet = before.body.rows.find((r) => r.booking_id === id);
  assert.ok(quiet, 'the booking is in the list');
  assert.equal(quiet.self_checked_in_at, null, 'nothing yet');

  assert.equal((await send({ slug: paice, plate: rego })).body.result, 'checked_in');
  const after = await gate('operator', { action: 'list' });
  const row = after.body.rows.find((r) => r.booking_id === id);
  assert.ok(row.self_checked_in_at, 'the time comes back');
  assert.equal(row.self_checked_in_property_id, FIX.paice);
  assert.equal(row.arrived, false, 'the gate has not checked the car in');
});

test('booked elsewhere: the sites to pick from, and the right pick checks in', async () => {
  const { rego } = await booked(FIX.gribNeighbour, 'SB');
  const first = await send({ slug: paice, plate: rego });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.result, 'pick_site');
  assert.deepEqual(Object.keys(first.body).sort(), ['result', 'sites']);
  assert.ok(first.body.sites.some((s) => s.slug === neighbour), 'the right one is in the list');
  assert.ok(first.body.sites.some((s) => s.slug === paice), 'and so is the one scanned');

  const pick = await send({ slug: paice, plate: rego, picked_slug: neighbour });
  assert.equal(pick.status, 200, pick.text);
  assert.equal(pick.body.result, 'checked_in');
});

test('a wrong pick gives up for the night, at every sign', async () => {
  const { rego } = await booked(FIX.gribNeighbour, 'SC');
  assert.equal((await send({ slug: paice, plate: rego })).body.result, 'pick_site');
  const wrong = await send({ slug: paice, plate: rego, picked_slug: berm });
  assert.equal(wrong.status, 200, wrong.text);
  assert.deepEqual(wrong.body, { result: 'gave_up' });
  assert.deepEqual((await send({ slug: neighbour, plate: rego })).body, { result: 'gave_up' });
});

test('a plate nobody booked is offered tonight, and leaves nothing behind', async () => {
  const rego = plate('SD');
  made.push(rego);
  const r = await send({ slug: paice, plate: rego });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.result, 'no_booking');
  assert.ok(r.body.book, 'the fixture night still sells online');
  assert.equal(r.body.book.event_id, FIX.night);
  assert.match(r.body.book.block_id, /^[0-9a-f-]{36}$/);
  assert.ok(r.body.book.spots_left > 0);
  assert.deepEqual(await rest(`self_check_in_try?plate_key=eq.${keyOf(rego)}&select=plate_key`), []);
});

test('a sign that is not selling tonight is not live', async () => {
  const r = await send({ slug: 'no-such-site', plate: 'ABC123' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body, { result: 'not_live' });
});

test('bad input is refused by name', async () => {
  const missing = await send({ slug: paice });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'NO_PLATE');
  assert.equal((await send({ slug: paice, plate: '   ' })).status, 400);
  // Nothing left once the punctuation goes: the database's refusal, by name.
  const dashes = await send({ slug: paice, plate: '- - -' });
  assert.equal(dashes.status, 400);
  assert.equal(dashes.body.code, 'NO_PLATE');
  assert.equal((await send({ slug: paice, plate: 'X'.repeat(21) })).body.code, 'BAD_PLATE');
  assert.equal((await send({ plate: 'ABC123' })).body.code, 'NO_SITE');
  assert.equal((await send({ slug: '../etc', plate: 'ABC123' })).body.code, 'NO_SITE');
  assert.equal((await send({ slug: paice, plate: 'ABC123', picked_slug: 7 })).body.code, 'NO_SITE');
  const pick = await send({ slug: paice, plate: 'ABC123', picked_slug: 'no-such-site' });
  assert.equal(pick.status, 400);
  assert.equal(pick.body.code, 'BAD_PICK');
  assert.equal((await send('not json')).status, 400);
});

test('only POST, and a browser on another page may call it', async () => {
  const get = await fetch(`${stack.functionsUrl}/self-check-in`, {
    headers: { apikey: stack.anonKey, Authorization: `Bearer ${stack.anonKey}` },
  });
  assert.equal(get.status, 405);
  await get.text();
  const pre = await fetch(`${stack.functionsUrl}/self-check-in`, {
    method: 'OPTIONS',
    headers: { apikey: stack.anonKey, Authorization: `Bearer ${stack.anonKey}` },
  });
  assert.equal(pre.status, 200);
  assert.match(pre.headers.get('access-control-allow-methods') || '', /POST/);
  await pre.text();
});

test('the anon key cannot call self_check_in, or read what it keeps', async () => {
  const anon = { apikey: stack.anonKey, Authorization: `Bearer ${stack.anonKey}`, 'Content-Type': 'application/json' };
  const call = await fetch(`${stack.apiUrl}/rest/v1/rpc/self_check_in`, {
    method: 'POST', headers: anon, body: JSON.stringify({ p_slug: paice, p_plate: 'ABC123' }),
  });
  assert.ok(call.status === 401 || call.status === 403 || call.status === 404,
    `self_check_in is service role only, got ${call.status}`);
  await call.text();
  for (const table of ['self_check_in_try', 'gate_alert']) {
    const res = await fetch(`${stack.apiUrl}/rest/v1/${table}?select=*`, { headers: anon });
    const rows = res.ok ? await res.json() : (await res.text(), []);
    assert.equal(rows.length, 0, `${table} is not readable with the anon key`);
  }
});
