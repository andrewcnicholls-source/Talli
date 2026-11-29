# Hosts, signs and check-in — the December release

Date: 30 November 2026. Release target: Guns N' Roses, Thu 17 Dec 2026.
Code freeze around **10 Dec**, so there's time for device testing on staging
and the manual Supabase step before `/release-production`.

## Why

Talli was built around 86 Paice Ave: a managed yard where someone places
cars, with a lot of Priority. To grow, it needs many neighbours with
**simple sites**: a long driveway or an obvious spot, cars nose to tail,
mostly Standard, and nobody standing at the gate. Wardens roam the area
instead of being stationed at one site.

The growth plan is signage. One Talli sign per house, each with a QR code
for *book*, *check in* and *help*. Enough of them on a street becomes the
way people find parking. The value is **pre-booking**: catching drivers
before the neighbours who aren't on Talli sell to them on the night.

This release makes the night work for that model. The host portal, where
hosts run their own sites, comes after 17 Dec and gets its own design.

## Goals (by 17 Dec)

### G1. The sign's page: `/go/<slug>` changes with the night

`/go/<slug>` is already what a site's QR code opens
(`functions/_lib/site.js:634`). It gains a mode that depends on whether a
night is on at that site.

**Any other day** — as it is now: directions, pictures, nights to book.

**On the night (live night at this site)**:

```
86 Paice Ave
┌ I've parked ─────────────┐
│ Plate [ABC123] [Check in]│
└──────────────────────────┘
[Directions]  [Get help]  [Contact us]
Arrive from 3:30. Earlier is easier.
```

Check-in by plate, nothing else asked:

```
Enter plate
 ├─ booked here       → "Thanks, you're checked in ✓" → what's next
 ├─ booked elsewhere  → "Have you parked in the right spot? Where have you parked?"
 │     ├─ picks the right address → "Thanks, you're checked in ✓"
 │     └─ wrong pick              → "Check your booking email" + high-priority flag
 └─ no booking found  → "No booking under that plate. Book this space now →"
                        small print: "Booked in a different car? Get help,
                        and have your booking reference ready."
```

Rules:

- **The answer never reveals a location.** A successful check-in says
  "checked in" and nothing about the site it matched beyond the one the
  driver is standing at. "Booked elsewhere" never names the right
  address; the driver has to pick it.
- **One wrong address pick per plate per night**, then only "check your
  booking email". Otherwise someone could type a stranger's plate and step
  through the addresses until one says "checked in". The count is kept in
  the database, not the browser. No edge function has rate limiting, and
  there's no reliable caller IP to key one on.
- **Plates are compared as letters and digits only**, ignoring case.
- **Public check-in never changes `booking.property_id`.** Hosts are paid
  for where the car parked (G7), so a public form must not be able to
  move money. It records a separate self-check-in time and, for a
  mismatch, a flag. Only a warden or Andrew moves a car.
- **No booking means book.** Most of these drivers simply haven't booked,
  so the page sends them to book this site for tonight. If this site is
  full, it offers the nearest site with room. If online sales have
  closed, it says so and offers *help*. A double booking is accepted;
  Andrew reconciles it and refunds afterwards if needed.
- **No lookup by booking reference plus phone.** A different car from the
  one booked goes to *help*, which asks for the booking reference.
- **When they check in doesn't matter.** Check-in exists so a warden
  knows to come by and say hello, not to police arrival times.

**After a check-in**, a "what's next" panel:
- where you are
- when to be back
- **a clear note about coming back promptly and being considerate**
  (see G4)
- help and contact

**Get help** is a "Text Andrew" `sms:` link with the site and plate
already filled in, plus the phone number. It's slice 2 of
`docs/plans/reviews-and-contact.md`. The night's phone is that plan's
open question.

**The morning after** (the day after a night at this site): the
existing rating form, with the site filled in, plus nights to book.

**Alerts on the gate screen (in scope).** Wardens are paid to keep the
gate screen open on the night, so that's where the alerts go. Every
self check-in pops up on the open gate screen for the wardens covering
that site: "ABC123 checked in at 12 Smith St — go and say hello."

A wrong pick, or a "check your booking email", pops up as **high
priority**: it stands out, stays until someone taps it, and plays a
sound or vibrates where the phone allows. It only reaches a screen that's
open. Real push notifications to a locked phone come later.

**Caching.** `/go` is cached for 5 minutes (`site.js:851`). Work out the
mode in the browser from the live night's times, or cut the cache on live
nights, so the page doesn't stay in the wrong mode.

### G2. Mobile number is required at booking

On the night, a phone call is what moves a car whose driver went to the
pub. Make the mobile field required on the booking form, and in
`create-checkout`'s server check. Bookings already sold may have no
number, and nothing in G1 relies on one.

### G3. An event's start time can be edited on the gate screen

There's no way to change it once created. Add the field, operator only,
through `gate-ops`. In this release a change doesn't move arrival windows,
`online_sales_close_at` or existing bookings, and emails nobody. The
screen says so next to the field ("arrival windows and online close stay
as they are"), so you know to set those too.

### G4. Confirmations tell the truth about simple sites, and about leaving

- Remove "or a driveway within 100m. A Talli warden will show you where"
  (`stripe-webhook/index.ts:251`, `get-booking/index.ts:~138`, and the
  same wording on `/go` for a block, `site.js` `where`). Each booking
  names its exact driveway.
- Arrival wording: **"Arrive from 3:30. Earlier is easier."** A late
  arrival who has paid is fine. Nothing turns them away.
- **Coming back promptly**, said in four places:
  - the booking page, before payment
  - the confirmation email
  - the confirmation page
  - the check-in "what's next" panel

  Andrew's wording: *"You may be blocking someone in. Please be
  courteous, come back promptly, and answer your phone if we call."*

### G5. Each address has its own pill on the booking map

Andrew's call (30 Nov): a pill per address, the same price pill the map
draws today ("$25", or "$25+" under All). Pills may cluster; that's
accepted.

- **How:** each simple site becomes its own area (block) on the Sites
  page. 86 Paice Ave and the 84 berm stay together. The map already
  draws one pill per area at its anchor, so one house per area gives
  one pill per house with no rebuild. None of the other sites had a
  night on sale or a booking on 30 Nov, so moving them is free. Each
  new area gets its prices set once.
- **Nearest three:** tapping a pill opens that site's card plus the 3
  nearest other sites with something to sell, in order of distance.
  A site with several types opens as an accordion; a site with one type
  is a single choice. A fat-fingered tap still finds the right house.
- **Getting Here shows dots, not addresses** (Andrew, 30 Nov). With a
  pill per house, a list of every address would be too much. The page's
  map draws one dot per active site, around Eden Park, with no address
  labels and no list. A tap on a dot opens that site's `/go/` page. The
  page says that your confirmation has your exact address. `?block=`
  forwarding stays.
- **Later, zones:** a zoomed-out map of zones around Eden Park (north,
  south, priced by the direction people come from). Tapping a zone
  zooms in to its houses. Not this release.

### G5a. Extras only where they can be handed over

Extras are only sold at managed sites, which today means 86 Paice Ave.
Booking at any other site offers no extras step, and the server refuses
extras on those bookings too, not just the page. Implement it as a
setting on each site, off by default and on for 86 Paice Ave, rather than
hardcoding the address.

### G6. "Host your driveway" application

A short public form: address, name, email, mobile, a free note ("I can
fit about 4"). It's stored, and Andrew is emailed. Spam protection is a
hidden honeypot field, as in `submit-review`, plus a cap on applications
per hour in the database. No account is made. Andrew visits, approves,
and sets the site up on the existing Sites page.

### G7. Hosts are paid for where the car parked

Settlement credits the site a car was *booked* at
(`coalesce(bk.booked_property_id, bk.property_id)`,
`20261121100000_talli_host_settlement.sql:350`). Change it to the site it
*parked* at (`property_id`), and pay each host from their own site's cars
instead of sharing out the block's pool by spaces.

- **The split becomes 30% Talli and 70% host. Wardens drop out of it.**
  They're likely to be employees, paid separately, so they aren't a share
  of takings. `settlement_setting` stores the split in basis points, so
  the change is 3000 / 0 / 7000. Extras go 100% to Talli (was 90% Talli,
  10% wardens). Hide the wardens' lines and `warden_allocation` on the
  settlement screen rather than deleting them, so nights already settled
  still read correctly.
- Each night is settled under the split in force at the time, as it is
  today.
- Record on each `night_settlement` which rule it was settled under, so a
  reopened or closed-but-unsettled night never quietly recalculates under
  the other rule.
- Not needed on the night. It has to land **before the 17 Dec night is
  settled**, so it can be the last thing in, or follow straight after.

### G8. A separate host agreement

A new page (e.g. `host-terms.html`), separate from the customer terms,
covering host liability. Andrew accepts it on the host's behalf when
setting them up, and that's recorded on the host. Claude drafts it; it
needs a lawyer's review before real hosts sign. Also update
`privacy.html`: phone numbers are used to contact drivers on the night,
reviews are collected, and hosts see a reviewer's name and comment.

## Already done (production, 29–30 Nov)

The duplicate "87 Paice Avenue" site (`87paice-2`, created 1.4s after
`87paice` by a double tap on Add site) is switched off.

Guns N' Roses (17 Dec) and the three Bruno Mars nights (13, 14, 16 Mar):
every parking type's arrival window is 3:30–7pm, and online sales close
at 7pm. Existing bookings moved with it; nobody was emailed. Start times
still say 5pm (7:05pm on 16 Mar) until G3 lets them be corrected.

## Non-goals for this release

- **The host portal** (`/host`, its own `host-ops` function). Hosts don't
  sign in yet. Andrew sets each one up and goes through their details and
  disclosures with them.
- **"Leaving" mode** on `/go` (find your car, from a set time after
  kickoff or the headliner), and per-event-type switch times.
  Directions stay on the live-night page in the meantime.
- **Moving arrival windows and emailing drivers** when an event's time is
  edited.
- **Push notifications to a locked phone**, the availability choices and their
  nudges, host photos, host earnings and reviews, transfers with the
  driver's consent, email-code sign-in, and a custom auth domain.
- **Driver-to-driver messaging.** Andrew is the go-between.

## Anti-goals (failure even if it works)

- The public check-in tells a stranger where a car is tonight.
- Anything public moves a booking between sites, and so moves money.
- Any of gate-ops' three access checks is weakened or skipped.
- Production's email sign-in provider is turned on (the release check
  depends on `email_provider_disabled`, `DEPLOYMENT.md:736`).
- A driver who would park is turned away while there's free space on the
  network.

## Constraints

- `bash scripts/check.sh` is the validation, including tests for each
  change. Add to the existing suites.
- Migrations and edge functions are a manual Supabase step that runs
  before the Cloudflare release.
- Branches: build in a `feature/<task>` worktree; the PR goes into
  `staging`.
- Staging uses only test Stripe keys and invented data.

## Approaches considered

**Host access (decided for later).**
- A: add hosts to the gate screen.
- B: a separate host page with its own `host-ops` function.
- C: let the host's browser read the database directly, with row-level
  rules.

**Picked B.** The gate screen is a tool for the night. C would open a
second way into booking and payout data. Hosts will need their own
membership table: `host_user` allows one row per email and `scope`
defaults to `'all'`, so a neighbour can't be both a host and a warden.

**Check-in identity.**
- Plate plus the last 3 digits of the mobile.
- Plate only, with an answer that reveals nothing.

**Picked plate only**, with the one-wrong-pick guard. The 3 digits were
1,000 guesses, added friction at the gate, and protected nothing that a
reveal-nothing answer doesn't already protect.

**Sign-in.** Google only for now. Email codes need custom SMTP, careful
sign-up settings and a rewritten release check. They come with the
portal, later.

## After 17 Dec, in order (from the review)

1. Host membership table, and a read-only host page: per-site statements
   and reviews, Google sign-in.
2. Availability choices: every event, usual spaces plus extras, or
   opt-in per event, with nudges. The "never below sold" rule already
   exists (`BELOW_SOLD`).
3. Push notifications to a warden's locked phone (the open-screen alerts
   ship in December).
4. Transfers with the driver's consent: a named alternative, or a refund.
5. Host photos, with moderation, since they're public.
6. Email-code sign-in.
7. Custom auth domain (cosmetic, and it touches every API URL and the
   OAuth redirect).

Also later:
- `property.kind` (simple or managed), and a "can't be blocked in" flag
  before Priority is sold on a stacked driveway
- proper bank, IRD and GST fields instead of `payout_notes`
- a way to suspend a site on the night
- hosts see only reviews tied to a booking (`submit-review` accepts any
  site)

## Outside the code (Andrew)

- **Lawyer:** the host agreement. The customer terms' "no liability"
  line is weak under the Consumer Guarantees Act.
- **Accountant:**
  - whether GST is due on the full price or only Talli's cut
  - NZ digital-platform reporting of hosts' income
  - whether wardens paid a share of takings are employees
- **Insurance broker:** Talli's liability cover, and how hosts' home
  policies treat paying parkers.
- **Signs:** Auckland Council's signage rules (nothing on the road
  reserve or poles). Print the web address under the QR code, so a fake
  sticker is easy to spot.

## Left to the builder

- The exact schema for self-check-in, wrong-pick counts and flags.
- How the live night is detected for a site, and the cache approach.
- Copy wording, within the tone above.
- Where the application email goes (`bookings@talli.co.nz` unless told
  otherwise).
- How the gate screen shows flags. A badge on the site in Arrivals is
  enough.

## My calls (Claude's), for Andrew to check

- Alerts reach an open gate screen only. No SMS or push this release.
- Extras go 100% to Talli now that wardens are out of the split.
- Whether extras are sold is a setting on each site, on only for 86 Paice
  Ave.
- One wrong address pick, then stop.
- The live-night page keeps directions, since leaving mode is deferred.
- Editing an event's time moves nothing else, and the screen says so.
- G7 can land just after 17 Dec, as long as it's in before that night is
  settled.
