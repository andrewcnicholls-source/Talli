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
