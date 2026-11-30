// =====================================================================
//  Talli Parking — read one booking back for the confirmation page
//
//  The customer lands here straight from Stripe, often before the webhook
//  has been delivered. So this reports the booking exactly as it stands and
//  lets the page decide whether to wait: "held" means paid-but-not-yet-
//  confirmed from the browser's point of view, and the page polls.
//
//  Keyed on the Checkout Session id, which is long and unguessable and
//  only ever appears in the URL Stripe redirects to. Nothing sensitive is
//  returned — no email, no payment identifiers.
// =====================================================================

import { createClient } from 'jsr:@supabase/supabase-js@2.119.0'
import { logger, serve } from '../_shared/log.ts'
import { arrivalLine, COURTESY, sitesInBlock } from '../_shared/confirmation-copy.ts'

const log = logger('get-booking')

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } },
)

// A row as PostgREST hands it back. The select strings in this file are
// checked against a schema this project does not generate types for, so the
// client's inference gives up and returns an error-shaped type instead of a
// row. Saying "it is a row" once is honest about what is actually known;
// the alternative is generated types for every table, which is a bigger
// commitment than this function needs.
type Row = Record<string, any>

const ALLOWED_ORIGIN = Deno.env.get('ALLOWED_ORIGIN') ?? '*'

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

serve('get-booking', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    // not logged: the 400 is the answer, and the request line records it
    return json({ error: 'Body must be JSON' }, 400)
  }

  const sessionId = String(body.session_id ?? '').trim()
  if (!sessionId.startsWith('cs_')) {
    return json({ error: 'A Checkout Session id is required' }, 400)
  }

  const { data: bookingRow, error } = await db
    .from('booking')
    .select(
      'id, status, tier_code, customer_name, vehicle_rego, vehicle_low_clearance, ' +
      'amount_cents, addons_cents, ' +
      'surcharge_cents, currency, arrival_from, arrival_until, must_depart_by, ' +
      'event_id, property_id',
    )
    .eq('stripe_checkout_session_id', sessionId)
    .maybeSingle()

  if (error) {
    log.error('booking lookup failed', { err: error })
    return json({ error: 'Could not look that booking up' }, 500)
  }
  if (!bookingRow) return json({ error: 'No booking found for that session' }, 404)
  const booking = bookingRow as Row

  const [{ data: ev }, { data: property }, { data: tier }, { data: addons }] =
    await Promise.all([
      // The series' kind and venue: the page links the venue's conditions of
      // entry, which differ for a concert and for sport.
      db.from('event').select('name, venue, starts_at, series:series_id(kind, venue)')
        .eq('id', booking.event_id).maybeSingle(),
      db.from('property')
        .select('name, address, walk_minutes, slug, sells_extras, block_id, ' +
                'block:block_id(name, slug, anchor:anchor_property_id(address))')
        .eq('id', booking.property_id)
        .maybeSingle(),
      db.from('offer_tier').select('label').eq('code', booking.tier_code).limit(1).maybeSingle(),
      db.from('booking_addon').select('code, name, qty, amount_cents')
        .eq('booking_id', booking.id).order('code'),
    ])

  // What the page may promise: extras only where they can be handed over,
  // and a marshal only in an area with more than one driveway on sale.
  const areaSites = await sitesInBlock(db, booking.event_id, (property as Row | null)?.block_id)

  return json({
    // Short enough to read down the phone, long enough not to collide.
    reference: booking.id.slice(0, 8).toUpperCase(),
    status: booking.status,
    tier_label: tier?.label ?? booking.tier_code,
    customer_name: booking.customer_name,
    vehicle_rego: booking.vehicle_rego,
    // Echoed back so the customer can see the note landed, and knows to say
    // nothing further on the night.
    vehicle_low_clearance: booking.vehicle_low_clearance === true,
    amount_cents: booking.amount_cents,
    addons_cents: booking.addons_cents ?? 0,
    // Itemised on the confirmation page for the same reason it is itemised at
    // checkout: the customer paid it, so they get to see it.
    surcharge_cents: booking.surcharge_cents ?? 0,
    // Named on the page so the customer knows to ask for them, and knows
    // they are already paid for.
    addons: addons ?? [],
    currency: booking.currency,
    arrival_from: booking.arrival_from,
    arrival_until: booking.arrival_until,
    must_depart_by: booking.must_depart_by,
    event: ev ?? null,
    property: property ?? null,
    // Where to come: the exact driveway the booking holds, as in the
    // confirmation email. Nobody stands at a simple site to show anyone in.
    where: property ? { address: (property as Row).address ?? null } : null,
    // The same two lines the email carries, written once in _shared.
    arrival_line: arrivalLine(booking.arrival_from),
    courtesy: COURTESY,
    sells_extras: (property as Row | null)?.sells_extras === true,
    sites_in_area: areaSites,
  })
}, { cors })
