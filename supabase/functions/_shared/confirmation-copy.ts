// =====================================================================
//  Talli Parking — the words every confirmation shares
//
//  The confirmation email (stripe-webhook) and the confirmation page
//  (get-booking, drawn by assets/confirmed.js) say the same two things
//  about the night, so they are written once, here. Both are Andrew's
//  wording and are used as written.
//
//  Plain functions and constants only, no Deno API, so tests/units can
//  load this file under node.
// =====================================================================

// A simple site has nobody standing at it. The driver is told the exact
// driveway, and asked to be the kind of neighbour who can be found.
export const COURTESY =
  'You may be blocking someone in. Please be courteous, come back promptly, ' +
  'and answer your phone if we call.'

const TZ = 'Pacific/Auckland'

// "3:30pm", in Auckland, whatever the server's own zone.
export function clockTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (isNaN(d.getTime())) return null
  return d.toLocaleTimeString('en-NZ', {
    timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true,
  }).replace(/\s/g, '').toLowerCase()
}

// The start of the booking's window only: a late arrival who has paid is
// fine, so no end is promised. Null when the booking has no window.
export function arrivalLine(arrivalFrom: string | null | undefined): string | null {
  const t = clockTime(arrivalFrom)
  return t ? `Arrive from ${t}. Earlier is easier.` : null
}

// Extras are handed over only where someone is there to hand them over:
// a site with property.sells_extras on. Said nowhere else.
export const EXTRAS_LINE =
  'Ponchos, earplugs and lolly bags are available on arrival, cash or bank transfer.'

// Somebody directs the cars only in an area with more than one driveway
// on sale. A single-driveway site has nobody standing at it.
export const MARSHAL_LINE =
  'Please follow the marshal’s directions on where to park. We double-park ' +
  'to fit everyone in, and on a full night that can mean being parked in ' +
  'an overflow area.'

// How many driveways in a block are selling this night: the same count
// the booking page makes from its map. With no block, or on any error, 0,
// so no promise is made that cannot be kept.
// deno-lint-ignore no-explicit-any
export async function sitesInBlock(db: any, eventId: string, blockId: string | null | undefined): Promise<number> {
  if (!blockId) return 0
  const { data: props, error } = await db.from('property').select('id').eq('block_id', blockId)
  if (error || !props?.length) return 0
  const { count, error: e2 } = await db.from('event_offer')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', eventId).eq('status', 'confirmed')
    // deno-lint-ignore no-explicit-any
    .in('property_id', props.map((r: any) => r.id))
  return e2 ? 0 : (count ?? 0)
}
