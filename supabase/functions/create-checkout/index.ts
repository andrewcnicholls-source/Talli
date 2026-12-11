// =====================================================================
//  Talli Parking — create a Checkout Session for one parking booking
//
//  Flow, and the order matters:
//    1. hold_booking() allocates a real bay inside one transaction. If the
//       yard is full it raises and we never touch Stripe.
//    2. add_booking_addons() prices any extras — server side, from the
//       catalogue, never from the request body.
//    3. Only then do we create the Checkout Session, priced from the rows
//       the database just wrote.
//    4. Stripe stops accepting payment before the bay goes back on sale,
//       so a customer can never pay for a spot that has just been given
//       away. Far from kickoff that is free — the hold simply outlasts
//       Stripe's own expiry. Inside the last few hours the hold is shorter
//       than Stripe's floor, and `expire-holds` closes the session early.
//
//  No price is ever sent from here. A browser does not get to choose what
//  it pays — not for the bay, and not for a poncho.
// =====================================================================

import Stripe from 'https://esm.sh/stripe@18.5.0?target=denonext'
import { createClient } from 'jsr:@supabase/supabase-js@2.119.0'
import { annotate, logger, serve } from '../_shared/log.ts'

const log = logger('create-checkout')

// Built lazily so a missing secret returns a readable error instead of
// crashing the whole function at module load.
let _stripe: Stripe | null = null
function getStripe(): Stripe {
  if (!_stripe) {
    const key = Deno.env.get('STRIPE_SECRET_KEY')
    if (!key) throw new Error('STRIPE_SECRET_KEY is not set on this project')
    _stripe = new Stripe(key)
  }
  return _stripe
}

// Service role: this function is the only thing allowed to write bookings.
const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } },
)

// ---------------------------------------------------------------------
//  TEST-PROJECT FALLBACKS
//
//  The test Supabase project has no secrets of its own, so this block
//  supplies workable defaults there and ONLY there. IS_TEST compares the
//  project's own SUPABASE_URL — injected by Supabase, not settable by a
//  caller — against the test project's ref. On production it is false and
//  every fallback below is unreachable. A real secret always wins: these
//  are fallbacks, never overrides.
// ---------------------------------------------------------------------
const TEST_PROJECT_REF = 'uhdoverwvlxvyyctskle'
const IS_TEST = (Deno.env.get('SUPABASE_URL') ?? '').includes(TEST_PROJECT_REF)

// ---------------------------------------------------------------------
//  WHERE STRIPE SENDS THE CUSTOMER BACK
//
//  Getting this wrong is not cosmetic. assets/talli-config.js picks its
//  backend from the hostname, so a customer who paid on talli.co.nz and is
//  returned to any other host lands on a page wired to the TEST database,
//  which cannot find the booking they have just paid for. That happened
//  on 8 September 2026: SITE_URL on the production project had been set by
//  hand to the staging address, and the first real customer paid, was sent
//  to the test site, and saw an error under a red TEST SITE banner.
//
//  So the return address is no longer taken on trust from a secret:
//
//    1. the Origin the browser actually started checkout from, if this
//       project is allowed to return anyone there;
//    2. SITE_URL, if it passes the same test;
//    3. the built-in default for this project.
//
//  Origin first is what makes it self-correcting. A browser on talli.co.nz
//  reached THIS function, so talli.co.nz is by definition both the right
//  way back and a host that talks to this project. A wrong secret can no
//  longer send anyone to the wrong site, because rule 2 has to pass the
//  same test before it is used at all.
// ---------------------------------------------------------------------

// The hosts assets/talli-config.js hands the PRODUCTION backend. Every
// other host there loads the TEST config. scripts/check.sh keeps this list
// and that one in step.
const PRODUCTION_HOSTS = ['talli.co.nz', 'www.talli.co.nz']

const DEFAULT_SITE_URL = IS_TEST
  ? 'https://staging.talli.pages.dev'
  : 'https://talli.co.nz'

const CONFIGURED_SITE_URL = Deno.env.get('SITE_URL') ?? ''

// A return address is safe when the site there talks to THIS project. On
// production that is exactly the production hosts; on test it is exactly
// the hosts that are NOT production — the Pages domains and a local
// checkout. Returns the normalised origin, so a trailing slash or a stray
// path in a secret can no longer produce a broken URL.
function returnBase(candidate: string): string | null {
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    // not logged: siteUrlFor() logs the one case that matters, a bad secret
    return null
  }

  const host = url.hostname.toLowerCase()
  const isProductionHost = PRODUCTION_HOSTS.includes(host)

  if (!IS_TEST) {
    return url.protocol === 'https:' && isProductionHost ? url.origin : null
  }

  // The test project must never send anyone to the live site: they would
  // arrive at a confirmation page querying production for a test booking.
  if (isProductionHost) return null
  if (host === 'localhost' || host === '127.0.0.1') return url.origin
  return url.protocol === 'https:' &&
      (host === 'talli.pages.dev' || host.endsWith('.talli.pages.dev'))
    ? url.origin
    : null
}

// Resolved per request, because rule 1 depends on who is asking.
function siteUrlFor(req: Request): string {
  const fromBrowser = returnBase(req.headers.get('Origin') ?? '')
  if (fromBrowser) return fromBrowser

  const fromSecret = returnBase(CONFIGURED_SITE_URL)
  if (fromSecret) return fromSecret

  // Loud, because it means a secret is wrong and only the default is
  // saving the customer. Silence here is how the last one went unnoticed.
  if (CONFIGURED_SITE_URL) {
    log.error('SITE_URL is not an address for this project; using the default', {
      site_url: CONFIGURED_SITE_URL, fallback: DEFAULT_SITE_URL })
  }
  return DEFAULT_SITE_URL
}
// A row as PostgREST hands it back. The select strings in this file are
// checked against a schema this project does not generate types for, so the
// client's inference gives up and returns an error-shaped type instead of a
// row. Saying "it is a row" once is honest about what is actually known;
// the alternative is generated types for every table, which is a bigger
// commitment than this function needs.
type Row = Record<string, any>

const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') ?? '*'

// How long an unpaid checkout keeps a bay out of the yard, and how long the
// customer has to pay for it. Two regimes, because a held bay does not cost
// the same thing at all times.
//
// A bay held half an hour a fortnight out costs nothing: there is all the
// time in the world to sell it again. The same half hour at quarter past
// six, with online sales closing at T-45, is a space that never gets sold
// at all. So the squeeze goes where it buys something, and everywhere else
// the customer gets time to find their card.
//
// Far from kickoff this is exactly the behaviour that shipped before: the
// hold outlives Stripe's own 30-minute expiry, the session dies of old age,
// the webhook returns the bay. No sweep is involved and none is needed.
const CRUNCH_HOURS = 3
const FAR_HOLD_MINUTES = 34

// Inside CRUNCH_HOURS the hold is short, and that is where it gets awkward:
// Stripe will not create a session expiring sooner than 30 minutes, so the
// session now OUTLIVES the hold and `expire-holds` has to shut it off at
// NEAR_PAY_MINUTES. That window closes first, always — money must never
// land on a bay that has already gone back on sale.
const NEAR_HOLD_MINUTES = 10
const NEAR_PAY_MINUTES = 8

// Stripe's floor. Far out it is the real deadline; near kickoff it is only
// the backstop for a sweep that did not run.
const STRIPE_FLOOR_MINUTES = 30

const cors = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })

// The database raises these deliberately. Each one means something different
// to the customer, so pass the distinction through rather than flattening it
// into "sorry, unavailable".
// Said when extras were asked for and no site that sells them has room.
// The sites are named from the database, so a change on the Sites page is
// what the customer reads.
// The area a driveway is in, so a refusal for one driveway can still name
// the sites nearby that do sell extras. '' when it cannot be read.
async function blockOf(propertyId: string): Promise<string> {
  const { data } = await db.from('property').select('block_id').eq('id', propertyId).maybeSingle()
  return data?.block_id ? String(data.block_id) : ''
}

async function extrasFullMessage(blockId: string): Promise<string> {
  let names: string[] = []
  if (blockId) {
    const { data } = await db.from('property').select('name')
      .eq('block_id', blockId).eq('active', true).eq('sells_extras', true).order('name')
    names = ((data ?? []) as Array<{ name: string }>).map((r) => r.name)
  }
  const where = names.length ? names.join(' and ') : 'some sites'
  return `Extras are only available at ${where}, and there is no space left there. ` +
    'Book without extras, or pick another night.'
}

const SALE_ERRORS: Record<string, { status: number; message: string }> = {
  SOLD_OUT: {
    status: 409,
    message: 'That option has just sold out.',
  },
  HELD_FOR_GATE: {
    status: 409,
    message:
      'Online sales for that option have finished — there are still spaces, ' +
      'but they are held for arrivals on the night. Come to the parking address and ' +
      'ask the warden.',
  },
  ONLINE_SALES_CLOSED: {
    status: 409,
    message:
      'Online booking has closed for this event. There may still be space on ' +
      'the night — come to the parking address and ask the warden.',
  },
  PLATE_REQUIRED: {
    status: 400,
    message: 'Please add your number plate — it is how we find you on the night.',
  },
  PHONE_REQUIRED: {
    status: 400,
    message: 'Add a mobile number so we can reach you on the night.',
  },
  SITE_NOT_CONFIRMED: {
    status: 409,
    message: 'That option has just come off sale. Pick again and we will find you a space nearby.',
  },
  CONSENT_REQUIRED: {
    status: 409,
    message:
      'The only space left is on the street verge, which we place by hand on ' +
      'the night. Come to the parking address and ask the warden.',
  },
  PRICE_CHANGED: {
    status: 409,
    message:
      'The price for that option has just changed. Check the new price and book again.',
  },
}

// What the page showed the customer for the space, sent as an expectation
// and never as an amount: it is compared with what the database charged and
// can only stop a sale, never change one. Absent (an older cached page) the
// check is skipped — the database price is charged either way.
function expectedPrice(body: Record<string, unknown>): number | null {
  const v = body.expected_price_cents
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return Number.isInteger(n) ? n : NaN
}

serve('create-checkout', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  // Where this customer gets sent back to. Decided from the request, not
  // from a secret alone — see the block above.
  const siteUrl = siteUrlFor(req)

  // With no key at all, production must refuse. The test project instead
  // falls through to the stub below, so the booking flow stays testable
  // before anyone has pasted a Stripe test key in.
  let stripe: Stripe | null = null
  try {
    stripe = getStripe()
  } catch (err) {
    // On test, no key means stubbed payments, below. Production refuses.
    if (IS_TEST) {
      log.info('no Stripe key; payments are stubbed', { err })
    } else {
      log.error('no Stripe key', { err })
      return json({ error: 'Payments are not configured on this project yet' }, 503)
    }
  }
  const stubPayments = stripe === null

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    // not logged: the 400 is the answer, and the request line records it
    return json({ error: 'Body must be JSON' }, 400)
  }

  const eventId = String(body.event_id ?? '')
  // The booking page sends property_id: the customer picks the exact
  // driveway on the map and is promised that address (Andrew, 11 Dec).
  // block_id is still accepted, for a link or page that names an area: the
  // database then picks the driveway within it.
  const blockId = String(body.block_id ?? '')
  let propertyId = String(body.property_id ?? '')
  const tierCode = String(body.tier_code ?? '')
  const email = String(body.email ?? '').trim()

  if (!eventId || (!propertyId && !blockId) || !tierCode || !email) {
    return json(
      { error: 'event_id, property_id (or block_id), tier_code and email are all required' },
      400,
    )
  }
  if (!String(body.vehicle_rego ?? '').trim()) {
    return json({ error: SALE_ERRORS.PLATE_REQUIRED.message, code: 'PLATE_REQUIRED' }, 400)
  }
  // A call is what moves a car that is blocking someone in. Fewer than seven
  // digits, once spaces, dashes and a leading + are gone, is not a number.
  // Only online checkout asks: the gate's walk-up sale does not, because a
  // warden may not have one to give.
  if (String(body.phone ?? '').replace(/\D/g, '').length < 7) {
    return json({ error: SALE_ERRORS.PHONE_REQUIRED.message, code: 'PHONE_REQUIRED' }, 400)
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return json({ error: 'That email address does not look right' }, 400)
  }
  const expected = expectedPrice(body)
  if (Number.isNaN(expected)) {
    return json({ error: 'expected_price_cents must be whole cents' }, 400)
  }

  // Extras arrive as {code, qty} and are taken no further than that. The
  // database looks up what each code costs and how many one booking may have.
  const addonsRequested = Array.isArray(body.addons)
    ? (body.addons as Array<Record<string, unknown>>)
        .map((a) => ({ code: String(a?.code ?? ''), qty: Number(a?.qty ?? 0) }))
        .filter((a) => a.code && Number.isFinite(a.qty) && a.qty > 0)
    : []

  // Only sell what is actually on sale. Draft and closed fixtures are invisible
  // to the public key anyway, but this function runs as service role, which
  // bypasses RLS — so check explicitly.
  const { data: ev, error: evErr } = await db
    .from('event')
    .select('id, name, status, starts_at')
    .eq('id', eventId)
    .maybeSingle()

  if (evErr) return json({ error: 'Could not load that event' }, 500)
  if (!ev) return json({ error: 'No such event' }, 404)
  if (ev.status !== 'on_sale') {
    return json({ error: 'That event is not on sale', code: 'NOT_ON_SALE' }, 409)
  }

  // Which regime this booking falls in — decided from the event's own
  // kickoff time, never from anything the browser said. A fixture with no
  // start time counts as far out: the tight window is a deliberate act, not
  // something a missing column should switch on by accident.
  const msToKickoff = ev.starts_at
    ? new Date(ev.starts_at).getTime() - Date.now()
    : Number.POSITIVE_INFINITY
  const nearKickoff = msToKickoff <= CRUNCH_HOURS * 3600_000
  const holdMinutes = nearKickoff ? NEAR_HOLD_MINUTES : FAR_HOLD_MINUTES

  // ---- 1. Allocate a bay. Atomic: booking and allocation, or neither.
  //
  // Nothing is asked about the overflow verge any more. Where a car actually
  // ends up is a judgement made in the driveway on the night, by someone
  // standing next to it — not a checkbox ticked a fortnight earlier.
  // A car booked with extras only goes to a site that can hand them over.
  const pick = async (needsExtras = addonsRequested.length > 0) => {
    const { data, error } = await db.rpc('pick_block_property', {
      p_event_id: eventId, p_block_id: blockId, p_tier_code: tierCode,
      p_needs_extras: needsExtras,
    })
    if (error) throw error
    return data ? String(data) : ''
  }
  if (blockId && !propertyId) {
    try {
      propertyId = await pick()
    } catch (err) {
      log.error('pick_block_property failed', { block: blockId, err })
      return json({ error: 'Could not hold a space just then' }, 500)
    }
    if (!propertyId) {
      // Nothing with extras, but something without: say that, not "sold out".
      if (addonsRequested.length) {
        const without = await pick(false).catch((err) => {
          log.warn('pick without extras failed', { block: blockId, err })
          return ''
        })
        if (without) return json({ error: await extrasFullMessage(blockId), code: 'EXTRAS_NOT_HERE' }, 409)
      }
      return json({ error: SALE_ERRORS.SOLD_OUT.message, code: 'SOLD_OUT' }, 409)
    }
  }

  const hold = () => db.rpc('hold_booking', {
    p_event_id: eventId,
    p_property_id: propertyId,
    p_tier_code: tierCode,
    p_email: email,
    p_name: body.name ? String(body.name) : null,
    p_phone: body.phone ? String(body.phone) : null,
    p_rego: body.vehicle_rego ? String(body.vehicle_rego) : null,
    p_hold_minutes: holdMinutes,
    p_channel: 'online',
    p_accepts_street: false,
    p_payment_method: 'stripe',
    // Advisory only — it changes no price and narrows no allocation. Coerced
    // rather than passed through, so a stray string in the body cannot end up
    // deciding what a boolean column says.
    p_low_clearance: body.vehicle_low_clearance === true,
  })
  let { data: bookingId, error: holdErr } = await hold()

  // Two people raced for the last space at the driveway the block picked.
  // Pick again once: another driveway in the block may still have room.
  if (holdErr && blockId && (holdErr.message ?? '').startsWith('SOLD_OUT')) {
    const again = await pick().catch((err) => {
      log.warn('second pick_block_property failed', { block: blockId, err })
      return ''
    })
    if (again && again !== propertyId) {
      propertyId = again
      ;({ data: bookingId, error: holdErr } = await hold())
    }
  }

  if (holdErr) {
    const code = (holdErr.message ?? '').split(':')[0].trim()
    const known = SALE_ERRORS[code]
    if (known) {
      annotate({ code })
      return json({ error: known.message, code }, known.status)
    }
    log.error('hold_booking failed', { event: eventId, property: propertyId, tier: tierCode, err: holdErr })
    return json({ error: 'Could not hold a space just then' }, 500)
  }

  // Give the bay back rather than leave it held for half an hour.
  const abandon = async () => {
    await db.rpc('release_booking', { p_booking_id: bookingId, p_status: 'cancelled' })
  }

  // ---- 2. Price the extras, if any.
  if (addonsRequested.length) {
    const { error: addonErr } = await db.rpc('add_booking_addons', {
      p_booking_id: bookingId,
      p_items: addonsRequested,
      p_channel: 'online',
    })
    if (addonErr) {
      log.error('add_booking_addons failed', { booking: bookingId, err: addonErr })
      await abandon()
      if ((addonErr.message ?? '').startsWith('EXTRAS_NOT_HERE')) {
        return json({ error: await extrasFullMessage(blockId || await blockOf(propertyId)), code: 'EXTRAS_NOT_HERE' }, 409)
      }
      return json({ error: 'We could not add those extras. Try again without them.' }, 400)
    }
  }

  // ---- 3. Read back what the database actually wrote. Prices come from here.
  //
  // surcharge_cents is written by a database trigger the moment addons_cents
  // moves, so by the time this read runs it is already the surcharge on the
  // full order — bay and extras together. Reading it here rather than working
  // it out is the whole point: Stripe charges what the database decided.
  const [{ data: bookingRow, error: bErr }, { data: addonRows }] =
    await Promise.all([
      db.from('booking')
        .select('id, amount_cents, addons_cents, surcharge_cents, currency, ' +
                'arrival_from, arrival_until, must_depart_by, tier_code')
        .eq('id', bookingId)
        .single(),
      db.from('booking_addon')
        .select('code, name, qty, amount_cents')
        .eq('booking_id', bookingId)
        .order('code'),
    ])

  if (bErr || !bookingRow) {
    await abandon()
    return json({ error: 'Could not read the booking back' }, 500)
  }
  const booking = bookingRow as Row

  // ---- 3b. The price shown is the price paid (plan B1). A surge between
  // the page loading and the tap on Pay, or a block whose sites disagree,
  // would otherwise charge a figure the customer never saw. Give the space
  // back and say so by name; the page reloads and shows the new price.
  if (expected !== null && booking.amount_cents !== expected) {
    await abandon()
    return json({
      error: SALE_ERRORS.PRICE_CHANGED.message,
      code: 'PRICE_CHANGED',
      price_cents: booking.amount_cents,
    }, SALE_ERRORS.PRICE_CHANGED.status)
  }

  const [{ data: tier }, { data: property }] = await Promise.all([
    db.from('offer_tier').select('label, event_offer_id').eq('code', tierCode)
      .limit(1).maybeSingle(),
    db.from('property').select('name, address, walk_minutes').eq('id', propertyId)
      .maybeSingle(),
  ])

  const tz = 'Pacific/Auckland'
  const hhmm = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleTimeString('en-NZ', {
          timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
        })
      : null

  const arrival = booking.arrival_from && booking.arrival_until
    ? `Arrive ${hhmm(booking.arrival_from)}–${hhmm(booking.arrival_until)}`
    : null
  // No return deadline here, or anywhere else a customer reads. Everyone is
  // wanted back promptly and the stack most of all, but it is a thing we do
  // at the gate rather than a promise we extract at checkout.
  const description = [
    property?.name,
    property?.walk_minutes ? `${property.walk_minutes} min walk to the ground` : null,
    arrival,
  ].filter(Boolean).join(' · ')

  const currency = booking.currency ?? 'nzd'

  // One line per item at quantity 1, carrying the count in the name. Bundle
  // pricing means unit × qty does not equal what is owed — "2 for $5" is not
  // expressible as a Stripe unit price — so the line total is the honest one.
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{
    quantity: 1,
    price_data: {
      currency,
      unit_amount: booking.amount_cents,   // <- from the database, always
      product_data: {
        name: `${tier?.label ?? tierCode} — ${ev.name}`,
        description: description || undefined,
      },
    },
  }]

  for (const line of addonRows ?? []) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency,
        unit_amount: line.amount_cents,
        product_data: {
          name: line.qty > 1 ? `${line.name} × ${line.qty}` : line.name,
          description: 'Collect from the marshal when you arrive',
        },
      },
    })
  }

  // Its own line, never folded into the bay price. The customer is entitled to
  // see what the card costs them, and Stripe's receipt is the record of it.
  // The rate itself is never named: the dollars are the fact, the percentage
  // is the arithmetic behind it, and only one of those belongs on a receipt.
  const surcharge = booking.surcharge_cents ?? 0
  if (surcharge > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency,
        unit_amount: surcharge,
        product_data: {
          name: 'Card payment surcharge',
          description: 'What it costs us to accept a card. Cash at the gate does not attract it.',
        },
      },
    })
  }

  // ---- 3a. TEST ONLY: stand in for the entire Stripe round-trip.
  // Writes a recognisable fake session id, confirms the booking exactly as
  // the webhook would, and hands back the same confirmation URL the real
  // flow uses — so every screen after this point is still exercised for
  // real, extras included. Unreachable on production: see IS_TEST above.
  if (stubPayments) {
    const fakeSession = `cs_test_stub_${crypto.randomUUID().replace(/-/g, '')}`
    await db.from('booking')
      .update({ stripe_checkout_session_id: fakeSession })
      .eq('id', bookingId)
    await db.rpc('confirm_booking', {
      p_booking_id: bookingId,
      p_payment_intent_id: `pi_test_stub_${fakeSession.slice(-12)}`,
    })
    log.info('stubbed payment', { booking: bookingId, extras: (addonRows ?? []).length })
    return json({
      url: `${siteUrl}/booking-confirmed.html?session_id=${fakeSession}`,
      booking_id: bookingId,
      stubbed_payment: true,
    })
  }

  // ---- 4. Create the session. The number handed to Stripe is the same
  // either way; what differs is whether anything shuts the session off
  // early. Far from kickoff nothing does, and nothing needs to.
  const expiresAt = Math.floor(Date.now() / 1000) + STRIPE_FLOOR_MINUTES * 60
  const payBy = nearKickoff
    ? new Date(Date.now() + NEAR_PAY_MINUTES * 60_000)
    : null

  try {
    const session = await stripe!.checkout.sessions.create({
      mode: 'payment',
      customer_email: email,
      expires_at: expiresAt,
      line_items: lineItems,
      // Session metadata does NOT reach the PaymentIntent; set both, so a
      // refund or dispute months later still points at the booking.
      metadata: {
        booking_id: String(bookingId),
        event_id: eventId,
        property_id: propertyId,
        tier_code: tierCode,
      },
      payment_intent_data: {
        metadata: { booking_id: String(bookingId) },
      },
      success_url: `${siteUrl}/booking-confirmed.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteUrl}/?cancelled=1`,
    })

    // Both in one write: the sweep only ever looks at rows that carry a
    // session id, so it can never see a deadline it has no way to enforce.
    // Null far from kickoff, which is how the sweep knows to leave the row
    // alone — that session is allowed to die of old age.
    await db.from('booking')
      .update({
        stripe_checkout_session_id: session.id,
        checkout_expires_at: payBy ? payBy.toISOString() : null,
      })
      .eq('id', bookingId)

    log.info('checkout started', {
      booking: bookingId, session: session.id, event: eventId, tier: tierCode,
      near_kickoff: nearKickoff })

    // The deadline the customer is actually working to.
    return json({
      url: session.url,
      booking_id: bookingId,
      expires_at: payBy ? Math.floor(payBy.getTime() / 1000) : expiresAt,
    })
  } catch (err) {
    // Stripe refused.
    log.error('stripe session failed', { booking: bookingId, err })
    await abandon()
    return json({ error: 'Could not start checkout just then' }, 502)
  }
}, { cors })
