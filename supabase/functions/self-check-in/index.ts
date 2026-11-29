// =====================================================================
//  Talli Parking — self check-in at a site's sign (December release)
//
//  The sign at each house has a QR code for /go/<slug>. On a live night
//  that page asks for a plate and posts it here:
//
//    { slug, plate }                the driver at this sign
//    { slug, plate, picked_slug }   the site they picked when asked
//                                   "Where have you parked?"
//
//  and gets back self_check_in()'s answer as it is: not_live,
//  checked_in, pick_site, gave_up or no_booking.
//
//  Runs under the service role because self_check_in is granted to
//  nobody else: it reads tonight's bookings by plate, and its answers are
//  written so they never say where a car is. Every rule about what a
//  plate may learn, how many guesses it gets and what is recorded is the
//  database's (20261201120000_talli_self_check_in.sql); this file only
//  checks the shape of the request and carries it across.
//
//  No rate limit here, deliberately: there is no caller identity on a
//  public sign, and no reliable address to key one on. What a stranger
//  can learn is capped in the database instead (two guesses per plate a
//  night, then a warden).
// =====================================================================

import { createClient } from 'jsr:@supabase/supabase-js@2.119.0'
import { logger, serve } from '../_shared/log.ts'

const log = logger('self-check-in')

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  { auth: { persistSession: false } },
)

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

// The database names its refusals "CODE: what to tell the person".
const named = (err: { message?: string }) => {
  const message = err.message ?? ''
  const m = /^([A-Z_]+):\s*(.+)$/s.exec(message)
  return m ? { error: m[2], code: m[1] } : { error: 'That did not work', code: 'FAILED' }
}

// The shape of a slug, as property.slug's check has it. Anything else is
// not one of ours, and is not worth a trip to the database.
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const slugOf = (v: unknown) =>
  typeof v === 'string' && v.length <= 40 && SLUG.test(v.trim().toLowerCase())
    ? v.trim().toLowerCase()
    : null

// Long enough for any plate typed with spaces and dashes; NZ plates are
// six characters.
const MAX_PLATE = 20

serve('self-check-in', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    // not logged: the 400 is the answer, and the request line records it
    return json({ error: 'Body must be JSON' }, 400)
  }
  if (!body || typeof body !== 'object') return json({ error: 'Body must be JSON' }, 400)

  const slug = slugOf(body.slug)
  if (!slug) return json({ error: 'That sign is not one of ours.', code: 'NO_SITE' }, 400)

  const plate = typeof body.plate === 'string' ? body.plate.trim() : ''
  if (!plate) return json({ error: 'Type your number plate.', code: 'NO_PLATE' }, 400)
  if (plate.length > MAX_PLATE) {
    return json({ error: 'That is longer than a number plate.', code: 'BAD_PLATE' }, 400)
  }

  let picked: string | null = null
  if (body.picked_slug !== undefined && body.picked_slug !== null) {
    picked = slugOf(body.picked_slug)
    if (!picked) return json({ error: 'That sign is not one of ours.', code: 'NO_SITE' }, 400)
  }

  const { data, error } = await db.rpc('self_check_in', {
    p_slug: slug,
    p_plate: plate,
    p_picked_slug: picked,
  })

  if (error) {
    const out = named(error)
    if (out.code === 'FAILED') {
      log.error('self check-in failed', { err: error })
      return json({ error: 'Could not check you in just then. Try again?' }, 500)
    }
    return json(out, 400)
  }

  return json(data)
}, { cors })
