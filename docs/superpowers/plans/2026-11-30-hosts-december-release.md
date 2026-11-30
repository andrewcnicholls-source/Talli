# Hosts, signs and check-in — December release: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the night work for many unattended neighbour sites. Each
house's sign checks a driver in by plate and sends them to book or get
help. The gate screen alerts wardens. Hosts are paid 70% of their own
site's cars.

**Architecture:**
- Database first. Every rule lives in a migration and is tested with
  pgTAP, as the repo already does.
- Public writes go through small service-role edge functions:
  `self-check-in`, and the existing `submit-contact`.
- Gate-screen changes go through `gate-ops`, keeping its three access
  checks.
- `/go/<slug>` stays a Cloudflare Pages Function. A new browser script
  turns on the live-night mode.

**Tech stack:** Plain HTML/CSS/JS (ES modules in `assets/admin/`),
Supabase Postgres and Deno edge functions, Cloudflare Pages Functions.
Tests: node:test (`tests/functions`, `tests/units`), pgTAP
(`supabase/tests/database`), Playwright (`tests/browser`).

**Spec:** `docs/superpowers/specs/2026-11-30-hosts-december-release-design.md`

## Global constraints

- Code freeze **10 Dec 2026**. Release target: the night of Thu 17 Dec
  2026 (Guns N' Roses).
- Validation is `bash scripts/check.sh` only (use `--fast` while
  iterating). A suite that didn't run is reported as skipped. Don't add
  `npm test` and the like.
- Never weaken, skip or special-case a server check to get a test
  through. `GUARDED_FNS` in `check.sh` keeps its entries.
- New migrations are timestamped `202612011xxxxx` onwards, one per task
  that needs one, and named `talli_<what>`. Additive. Nothing is
  dropped.
- Public answers never reveal where a car is parked, or that a
  particular plate is booked anywhere other than at this site.
- Public code never changes `booking.property_id`.
- Copy, verbatim:
  - Courtesy: **"You may be blocking someone in. Please be courteous,
    come back promptly, and answer your phone if we call."**
  - Arrival: **"Arrive from {time}. Earlier is easier."** `{time}` is
    the booking's `arrival_from`, local, e.g. `3:30pm`.
  - Checked in: **"Thanks, you're checked in ✓"**
  - Wrong site: **"Have you parked in the right spot? Where have you
    parked?"**
  - Gave up: **"Check your booking email."**
  - No booking: **"No booking under that plate. Book this space now →"**,
    with small print **"Booked in a different car? Get help, and have
    your booking reference ready."**
- The split from release: parking 30% Talli / 0% wardens / 70% hosts;
  extras 100% Talli. This is a settings change made after deploy (Task
  13), not hardcoded.
- Branch `feature/hosts-december` in `../Talli-hosts-december`. The PR
  goes into `staging`, never `main`.

## Review focus

1. **Plates typed loosely** (`abc 123`, `ABC-123`, lowercase) must match
   `ABC123`. Owned by Task 7: test `plate_key normalises`.
2. **No live night** (`event.is_live` false everywhere): the sign page
   shows its normal mode, and `self_check_in` answers `not_live`. It
   never searches bookings on other nights. Task 7: test `not live`.
3. **A double tap on Check in, or a resend after a slow network,** must
   not count a second wrong pick or make a second alert. Task 7: test
   `repeat is idempotent`.
4. **The same plate booked twice tonight** (a double booking we
   accept): checking in at one of the two sites checks in that booking
   only, and never says "booked elsewhere". Task 7: test `double booking
   checks in the one here`.
5. **The 86 Paice yard and the 84 berm share an area.** A car booked at
   86 that scans the berm's sign is checked in, not sent to "wrong
   site". A match means the same block. Task 7: test `same block
   counts`.

---

### Task 0: Get ready

**Files:** none.

- [ ] **Step 1:** Make sure `feature/contact-us` is merged into
  `staging`. Tasks 8 and 10 build on its `submit-contact`, its
  `CFG.contact.phone` and its Insights message list.
  - Its migration `20261130100000_talli_contact.sql` has the same
    timestamp as the merged `20261130100000_talli_booking_history.sql`.
    Rename it to `20261130110000_talli_contact.sql` on that branch
    before merging. Tell Andrew; don't merge it yourself.
- [ ] **Step 2:** `git merge origin/staging` into
  `feature/hosts-december`, then run `bash scripts/check.sh --fast`.
  Expected: everything that ran passed.
- [ ] **Step 3:** Commit the spec and this plan.
  `git commit -m "Hosts December release: design and plan"`

### Task 1: Add site can't make two sites from a double tap

**Files:** Modify `assets/admin/sites.js` (the `create_site`/`add_site`
call). Test: `tests/browser/sites.spec.js`.

- [ ] **Step 1: Failing test** `add site twice quickly makes one site`.
  Fill the new-site form, then `dblclick` the Add button. Assert that
  `rest('property?name=eq.<name>')` has length 1.
- [ ] **Step 2:** Run `bash scripts/check.sh`. Expected: FAIL, length 2.
- [ ] **Step 3:** Disable the button while the call is in flight and
  re-enable it in `finally`. Ignore a submit while busy.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Sites: a double tap on Add makes one site".

### Task 2: Mobile number required at booking

**Files:**
- Modify `book.html:132`: drop "optional" and add `required`.
- Modify `assets/booking.js:1382`.
- Modify `supabase/functions/create-checkout/index.ts` (validation near
  `PLATE_REQUIRED`, `:294`).
- Test: `tests/functions/payments.test.js`, `tests/browser/customer.spec.js`.

**Produces:** checkout error code `PHONE_REQUIRED`, message "Add a
mobile number so we can reach you on the night."

- [ ] **Step 1: Failing tests.**
  - `checkout without a phone is refused`: `callFn('create-checkout',
    {...valid, phone: ''})` gives 400 and `code === 'PHONE_REQUIRED'`.
  - The same with `phone: '12'`: fewer than 7 digits after stripping
    non-digits.
  - Browser: submitting the form with an empty phone shows the field's
    validation and sends no request.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Add `PHONE_REQUIRED` to `SALE_ERRORS`. Check before
  `hold_booking`. Fewer than 7 digits counts as missing. The gate's
  walk-up channel stays as it is: a warden may not have a number.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Booking: a mobile number is required".

### Task 3: Extras only at sites that sell them

**Files:**
- Create `supabase/migrations/20261201100000_talli_site_sells_extras.sql`.
- Modify `assets/booking.js` (the extras step, `:1156`).
- Modify `assets/admin/sites.js` (the Details section).
- Modify `supabase/functions/gate-ops/handlers/sites.ts`
  (`save_site_details`).
- Test: `supabase/tests/database/21_sells_extras.test.sql`,
  `tests/browser/customer.spec.js`.

**Produces:**
- `property.sells_extras boolean not null default false`. The migration
  sets it true for `22222222-2222-2222-2222-222222222222` (86 Paice Ave,
  the same id in both projects and in the seed).
- `add_booking_addons` raises `EXTRAS_NOT_HERE: Extras are only
  available at 86 Paice Ave.` when the booking's `property_id` doesn't
  sell extras, for every channel.
- `v_block_tier_availability` gains `sells_extras`, true if any site in
  the block sells them.

- [ ] **Step 1: Failing pgTAP.**
  - `throws_ok` adding an extra to a booking at the seeded second-block
    site gives `EXTRAS_NOT_HERE`.
  - `lives_ok` adding one at 86 Paice.
- [ ] **Step 2: Failing browser test.** Booking the second block skips
  the extras step (`#bk-extras-step` stays hidden). Booking 86 Paice
  still shows it.
- [ ] **Step 3:** Write the migration (`create or replace` of the
  latest `add_booking_addons` and of the view). Have the page read
  `sells_extras` from the row it already loads, and hide the step when
  it's false. Add a "Sells extras" tick to Sites → Details, saved
  through `save_site_details`.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Extras: only at sites that hand them over".

### Task 4: Confirmations name the driveway, and ask for courtesy

**Files:**
- Modify `supabase/functions/stripe-webhook/index.ts:242-251`.
- Modify `supabase/functions/get-booking/index.ts:~138`.
- Modify `assets/confirmed.js:55-62,156`.
- Modify `booking-confirmed.html:69`.
- Modify `functions/_lib/site.js` (`renderPlace`'s `where`).
- Modify `book.html` and `assets/booking.js` (the step before payment).
- Test: `tests/functions/payments.test.js` (email body),
  `tests/units/event-pages.test.js`, `tests/browser/customer.spec.js`.

**Consumes:** the exact Courtesy and Arrival copy in Global constraints.

- [ ] **Step 1: Failing tests.**
  - The email body and the `get-booking` answer contain neither
    `within 100m` nor `warden will meet you`.
  - They contain the booked site's street address, the Courtesy line
    verbatim, and `Arrive from 3:30pm. Earlier is easier.` for a
    fixture with a 15:30 window.
  - `renderPlace` output has no `within 100m`.
  - The browser booking page shows the Courtesy line before the Pay
    button.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Replace the wording. The address is the booking's
  `property_id` site. Drop the `nearby` branch in `whereText`.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Confirmations: the exact driveway, arrive
  early, come back promptly".

### Task 5: The nearest three, when a pill is tapped

**Files:** Modify `assets/booking.js` (`mapModel` `:833`, `pickArea`).
Test: `tests/browser/placement.spec.js` or a new `tests/browser/map.spec.js`.

**Interfaces:** Produces `nearestAreas(blockId: string, areas: Area[],
n = 3): Area[]`, exported for the unit test through the module's
existing test hook if it has one, or else tested in the browser.
Distance is great-circle between anchors. Areas that are full and have
no walk-ups are left out.

- [ ] **Step 1: Failing test.** Seed four single-site blocks at known
  positions, then tap the pill of block A. Expected: cards for A, then
  the nearest 3, in order of distance.
  - A block with one type shows as one choice.
  - A block with several types shows as an accordion, with A open.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it. On a pill tap, the card list shows the
  tapped area first, then `nearestAreas`. Under one type, the tapped
  area is chosen if it has space, as today.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Booking map: a tapped pill shows its three
  nearest neighbours".

### Task 5a: Getting Here — dots, no address list

**Files:** Modify `assets/getting-here.js` (`showAreas` `:59`,
`drawMap` `:96`), `getting-here.html:40-62`, `style.css`. Test:
`tests/browser/events.spec.js`, or a new `tests/browser/getting-here.spec.js`.

- [ ] **Step 1: Failing test.** With the seed's sites, the page draws
  one dot (`.gh-dot`) per active site. There's no `#gh-areas` list, and
  no street address text on the page. Tapping a dot goes to that site's
  `/go/<slug>`. `?block=<id>` still forwards.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Draw a small round marker per active site, with no
  label. Each one's accessible name is "Parking site — directions",
  numbered for screen readers. Remove the list. The intro becomes
  "Talli parks in driveways around Sandringham, a few minutes' walk
  from Eden Park. Your booking confirmation has your exact address and
  directions." The fallback when the map can't be drawn is that same
  sentence plus the email link.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Getting Here: a dot per site, no address
  list".

### Task 6: Edit an event's start time

**Files:**
- Create `supabase/migrations/20261201110000_talli_set_event_time.sql`.
- Modify `supabase/functions/gate-ops/handlers/events.ts`.
- Modify `supabase/functions/gate-ops/auth.ts` (add to `OPERATOR_ONLY`,
  `:162`).
- Modify `assets/admin/tonight.js` (the event's status area).
- Test: `supabase/tests/database/22_set_event_time.test.sql`,
  `tests/functions/gate-ops-access.test.js`, `tests/browser/gate.spec.js`.

**Produces:**
- `public.set_event_starts_at(p_event_id uuid, p_starts_at timestamptz,
  p_by uuid default null) returns timestamptz`. It refuses
  `EVENT_OVER: That night has finished.` when the status is `closed`.
  It changes `event.starts_at` only.
- gate-ops action `set_event_time`, with `body.starts_at` as an ISO
  string. Operator only.

- [ ] **Step 1: Failing tests.**
  - pgTAP: only `starts_at` changes, and `offer_tier.arrival_from` and
    `online_sales_close_at` are unchanged.
  - Access: a warden calling `set_event_time` gets 403 `OPERATOR_ONLY`.
  - Browser: the operator edits the time on Tonight and the new time
    shows after a reload. The field carries the note **"Arrival windows
    and online close stay as they are."**
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the function, the handler (in the pattern of
  `set_event_status`, `:96`) and the field, using a
  `datetime-local` input in Pacific/Auckland.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Gate screen: an event's start time can be
  corrected".

### Task 7: Self check-in in the database

**Files:**
- Create `supabase/migrations/20261201120000_talli_self_check_in.sql`.
- Test: `supabase/tests/database/23_self_check_in.test.sql`.

**Produces:**
- `booking.self_checked_in_at timestamptz` and
  `booking.self_checked_in_property_id uuid references property on
  delete set null`. Neither one touches `checked_in_at` or `property_id`.
- `self_check_in_try (event_id uuid, plate_key text, wrong_picks int not
  null default 0, gave_up_at timestamptz, primary key (event_id,
  plate_key))`. Service role only.
- `gate_alert (id uuid pk, created_at, event_id, property_id, booking_id
  null, plate text, kind text check in ('checked_in','gave_up'), urgent boolean, seen_at timestamptz, seen_by uuid
  references host_user)`. Service role only.
- `private.plate_key(text) returns text`: upper case, letters and digits
  only.
- `public.self_check_in(p_slug text, p_plate text, p_picked_slug text
  default null) returns jsonb`. Granted to `service_role` only.
  - `{result:'not_live'}`: no event has `is_live`, or the slug's site
    has no offer on it.
  - `{result:'checked_in', site:'<street>'}`. `site` is always the
    scanned site, or the picked site when that pick was right.
  - `{result:'pick_site', sites:[{slug,label}...]}`: every active site
    with an offer tonight, by street name, sorted by name. It never
    says which one is right.
  - `{result:'gave_up'}`.
  - `{result:'no_booking', book:{event_id, block_id, spots_left}}`. If
    this block has no space, it gives the nearest block with space
    tonight; if there's none, or online sales have closed, `book` is
    null.
  - A match is a non-cancelled, non-expired booking tonight whose
    `plate_key(vehicle_rego)` matches, and whose `property_id` or
    `booked_property_id` is in the same block as the scanned (or
    picked) site.
  - A wrong pick increments `wrong_picks`. At 1 it sets `gave_up_at` and
    answers `gave_up` from then on, for that plate and night.
  - Alerts:
    - every `checked_in` adds `kind='checked_in', urgent=false`, at most
      one per booking.
    - `gave_up` adds an urgent alert at the scanned site, once.
    - `no_booking` adds nothing.

- [ ] **Step 1: Failing pgTAP**, one test each:
  - `plate_key normalises`
  - `not live`
  - `checked in here sets self_checked_in_at, not checked_in_at, not
    property_id`
  - `same block counts`
  - `booked elsewhere offers every site, names none`
  - `right pick checks in`
  - `one wrong pick gives up and alerts urgent once`
  - `repeat is idempotent`
  - `double booking checks in the one here`
  - `no booking offers this block, or the nearest with space, or nothing`
  - `anon and authenticated cannot execute`
- [ ] **Step 2:** `bash scripts/check.sh --fast`. Expected: those FAIL.
- [ ] **Step 3:** Write the migration. Use `for update` on the
  `self_check_in_try` row so two quick taps count once.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: "Self check-in: by plate, telling nobody where
  a car is".

### Task 8: The sign's page on the night

**Files:**
- Create `supabase/functions/self-check-in/index.ts` (in the pattern of
  `submit-review/index.ts`).
- Modify `functions/_lib/site.js` (`loadPlace`, `renderPlace`).
- Create `assets/go.js`.
- Modify `style.css` (the `go-` classes).
- Modify `supabase/config.toml` if functions are listed there.
- Test: `tests/functions/self-check-in.test.js`,
  `tests/units/event-pages.test.js`, `tests/browser/go.spec.js`.

**Consumes:** `self_check_in` from Task 7, and `CFG.contact.phone` /
`phoneIntl` from contact-us.

**Produces:**
- `self-check-in` takes POST `{slug, plate, picked_slug?}` and returns
  `self_check_in`'s jsonb.
- `loadPlace` adds `place.live`, `{event_id, starts_at,
  arrival_from_min}` or null, and `place.yesterday`, true on the day
  after a night here.

- [ ] **Step 1: Failing tests.**
  - Function: each `result` comes through with the anon key. A missing
    plate gives 400. The service-role-only grant holds
    (`rpc('self_check_in')` with anon fails).
  - Unit: on a live night `renderPlace` includes `#go-checkin`, with the
    Directions, Get help and Contact us links and the Arrival line.
    `Cache-Control` is `max-age=60` when `place.live`.
  - Unit: `place.yesterday` renders the rating form link
    `/?review=<slug>#rate` and the nights to book.
  - Browser: each path of the spec's flow, ending in the verbatim copy.
    "Get help" is an `sms:` link whose body has the site and the plate.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it. `go.js` posts to the function and swaps
  the panel in place. The "what's next" panel after a check-in shows
  where they are, the Courtesy line, help and contact. "Book this space
  now" links to the series page with `?night=` and the block, using the
  booking page's existing query parameters (`booking.js:269`).
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Sign page: check in, get help and book on
  the night".

### Task 9: Alerts on the gate screen

**Files:**
- Modify `supabase/functions/gate-ops/handlers/arrivals.ts` (`list`,
  `:80`).
- Add a handler `ack_alert`.
- Modify `supabase/functions/gate-ops/auth.ts`: `ack_alert` is
  live-scoped like `list` (`LIVE_SCOPED`, `:158`).
- Modify `assets/admin/arrivals.js`, `assets/admin/main.js` (the
  refresh at `:147` already polls `list`), and `style.css`.
- Test: `tests/functions/warden-access.test.js`, `tests/browser/gate.spec.js`.

**Produces:**
- `list` adds `alerts:[{id, kind, urgent, plate, site, created_at}]`:
  unseen alerts for the live night, filtered to the caller's
  `allowed` properties.
- `ack_alert {alert_id}` sets `seen_at` and `seen_by`, and refuses an
  alert outside the caller's sites with `NOT_YOURS`.

- [ ] **Step 1: Failing tests.**
  - A warden sees only alerts at their blocks' sites, and acking another
    block's alert gives 403.
  - Browser: an alert appears within one refresh. An urgent one stays
    until tapped and carries the `urgent` class. Tapping removes it.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it. When a new urgent alert arrives:
  `navigator.vibrate?.([200,100,200])`, plus a short beep through a
  `WebAudio` oscillator after the first user gesture. Non-urgent alerts
  show as a quiet toast: "ABC123 checked in at 12 Smith St — go and say
  hello."
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Gate screen: check-ins and wrong sites pop
  up for the wardens".

### Task 10: "Host your driveway" application

**Files:**
- Create `supabase/migrations/20261201130000_talli_host_application.sql`.
- Create `host-your-driveway.html`.
- Modify `assets/contact-us.js` (or a small `assets/host-apply.js`).
- Modify `supabase/functions/submit-contact/index.ts`.
- Modify `assets/admin/insights.js` (the message list).
- Modify `functions/_lib/site.js` (`STATIC_PAGES`, `:76`), and add a
  footer link.
- Test: `supabase/tests/database/24_host_application.test.sql`,
  `tests/functions/contact.test.js`, `tests/browser/contact.spec.js`.

**Produces:**
- `contact_message.topic text not null default 'contact' check in
  ('contact','host')` and `contact_message.address text check (length
  <= 200)`.
- `submit_contact` accepts both. `topic='host'` requires an address and
  a phone.
- A database cap: more than 20 `host` messages in the past hour raises
  `TOO_MANY: Lots of applications just now — try again in an hour.`
- The email subject is `Host application — <address>`.

- [ ] **Step 1: Failing tests:**
  - a host application is stored with its topic and address
  - a missing address is refused
  - the honeypot stores nothing
  - the 21st in an hour is refused
  - Insights shows a "Host application" tag
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it. The page has address, name, email,
  mobile and a note ("I can fit about 4"), and says "Andrew will be in
  touch to come and have a look."
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Host your driveway: apply, and it comes to
  Andrew".

### Task 11: Host agreement and privacy

**Files:**
- Create `host-terms.html`.
- Modify `privacy.html`.
- Create `supabase/migrations/20261201140000_talli_host_agreement.sql`.
- Modify `supabase/migrations`' `save_host_details`, by
  `create or replace` in the new migration.
- Modify `assets/admin/sites.js` (the host details).
- Modify `functions/_lib/site.js` (`STATIC_PAGES`).
- Test: `supabase/tests/database/25_host_agreement.test.sql`,
  `tests/browser/sites.spec.js`.

**Produces:**
- `host.agreement_version text`, `host.agreement_accepted_at
  timestamptz` and `host.agreement_accepted_by uuid`.
- `save_host_details` takes `p_details.agreement_accepted = true` and
  stamps the current version, `'2026-12'`. The version string is a
  constant in the migration, and the page shows the same version.

- [ ] **Step 1: Failing tests.** Saving with `agreement_accepted` stamps
  the version and time. The Sites page shows "Agreement accepted
  1 Dec 2026 (version 2026-12)".
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Draft `host-terms.html`, in the style of
  `terms.html`. Headed: "Draft — to be reviewed by a lawyer before
  hosts sign." It covers:
  - what the host provides
  - pay of 70% of their site's takings
  - when they're paid
  - liability and insurance
  - cancelling a night
  - not cutting below what's sold
  - signage
  - privacy of drivers' details

  Add to `privacy.html`:
  - phone numbers are used to reach drivers on the night
  - reviews are collected
  - hosts see a reviewer's name and comment, never their contact
    details
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Host agreement: its own page, accepted per
  host".

### Task 12: Hosts paid for the cars at their own site

**Files:**
- Create `supabase/migrations/20261201150000_talli_pay_by_site.sql`.
- Modify `assets/admin/settle.js`.
- Test: `supabase/tests/database/26_pay_by_site.test.sql`,
  `tests/functions/settlement.test.js`, `tests/browser/settlement.spec.js`.

**Produces:**
- `private.settlement_lines` credits `bk.property_id` (it was
  `coalesce(bk.booked_property_id, bk.property_id)`, `:350`).
- `night_settlement.host_rule text not null default 'spaces' check in
  ('spaces','own_cars')`. Rows that already exist keep `'spaces'`.
- `private.block_figures`, under `'own_cars'`: each host line is
  `floor(host_bps × that site's parking_net / 10000)`. Talli has the
  remainder.
- `settle_night` and `reopen_settlement` keep the rule they settled
  with. A night settles under `'own_cars'` from this migration on.
- `settle.js` hides the wardens' amount and the allocation when
  `warden_parking_bps = 0` and `warden_extras_bps = 0`.

- [ ] **Step 1: Failing tests.**
  - With two sites in one block, a car moved from A to B pays B.
  - At 30/0/70, two sites with $100 and $40 net give host lines of
    $70.00 and $28.00, and Talli gets $42.00.
  - An already-settled `'spaces'` night reads back unchanged.
  - The browser shows no wardens section at 0 / 0.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run check.sh. Expected: PASS.
- [ ] **Step 5:** Commit: "Settlement: each host paid from the cars at
  their site".

### Task 13: Release checklist for Andrew

**Files:** Create `RELEASE-NOTES-2026-12.md` in the format of the
November notes.

- [ ] **Step 1:** List the manual steps, in order:
  1. Migrations and the new `self-check-in` function go to production
     before Cloudflare.
  2. On Sites, move 87 Paice, 70 and 72 Gribblehirst into their own
     areas and set each area's prices.
  3. On Settlement, set the split to 30 / 0 / 70 and extras wardens to 0.
  4. Set each December night as live on its day.
  5. Print the signs with the web address under the QR code.
  6. Before any host signs: a lawyer reviews the host agreement.
- [ ] **Step 2:** Run the full `bash scripts/check.sh`. Expected: every
  suite ran and passed. Name any that were skipped.
- [ ] **Step 3:** Commit, then `/finish-agent` for the PR into
  `staging`.
