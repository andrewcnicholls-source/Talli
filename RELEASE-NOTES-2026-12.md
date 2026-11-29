# Release prep: staging → talli.co.nz (December 2026)

Last release: the November release (see `RELEASE-NOTES-2026-11.md`).
Staging tip when this was written: `d22bb76` (28 Nov 2026).
Branch `feature/hosts-december`, code at `6d579de` plus the commit that updates this file: 35 commits, 87 files, **7 migrations**, **6 edge functions to deploy** (one of them new), plus Cloudflare Pages changes.
Target: the night of Thu 17 Dec 2026 (Guns N' Roses). Code freeze 10 Dec.
Design: `docs/superpowers/specs/2026-11-30-hosts-december-release-design.md`.

---

## 1. What's changed

### On the night: the sign page checks cars in
- **`/go/<slug>` changes with the night.** Any other day it is what it was: directions, pictures, nights to book. On a live night at that site it shows **I've parked**: type your plate and tap **Check in**. A live night ends on its own at 04:00 the next day, so a night left live overnight does not keep the page in the wrong mode.
- **Check in by plate, nothing else asked.** Plates are compared as letters and digits only, so `abc 123`, `ABC-123` and `ABC123` are the same.
  - Booked here: "Thanks, you're checked in ✓", then a "What happens next" panel (where you are, when to be back, the come-back-promptly note, help and contact).
  - Booked somewhere else tonight: "Have you parked in the right spot? Where have you parked?" The driver picks an address. Right pick: checked in. Wrong picks: see § 3. After the last one: "Check your booking email."
  - No booking: "No booking under that plate. Book this space now →", with "Booked in a different car? Get help, and have your booking reference ready." If this site is full the page offers the nearest site with room. If online sales have closed it says so and offers help.
- **Public check-in never moves a car.** It records a self-check-in time and, for a wrong pick, a flag. It never changes `booking.property_id`, so it can't move money. Only a warden or you move a car. A repeat or a double tap counts once.
- **Get help** is a "Text Andrew" `sms:` link with the site and plate filled in, and the phone number. **Contact us** is on the page too. The morning after a night, the page shows the rating form for that site, plus nights to book.
- **The gate screen shows alerts.** Every self check-in pops up for the wardens covering that site ("ABC123 checked in at …"). A wrong pick or "check your booking email" is a high-priority alert: it stays until tapped, and plays a sound or vibrates where the phone allows. It reaches only a screen that is open, not a locked phone. A night's alerts end at 04:00, and a give-up is never crowded out by other alerts. On Arrivals, a car whose driver checked in at the sign carries a small green **"Checked in at sign 3:40pm"** badge on its row. It is display only: it never ticks the car in or changes its check-in time, so the warden still ticks it as usual. A wrong pick or give-up is the high-priority alert above; it has no badge.

### Booking
- **A pill for every address on the booking map.** Each simple site is its own area (set up on Sites, see § 2). Tapping a pill opens that site's card plus its **three nearest** other sites with something to sell, in order of distance. A site with several types opens as an accordion, one with a single type is one choice. The "within 100m" note shows only for an area with several driveways, and under its own card; the same rule decides whether the summary above the Pay button says "or within 100m". That summary also says "Arrive from 3:30pm. Earlier is easier." rather than a window.
- **Getting Here shows dots, not addresses.** One dot per active site around Eden Park, no labels, no list. A tap opens that site's `/go/` page. The page says your confirmation has your exact address. `?block=` forwarding still works.
- **A mobile number is required** on the booking form and in `create-checkout`.
- **Extras only where they can be handed over.** A setting on each site, "Sells extras", off by default and on for 86 Paice only. Booking elsewhere has no extras step, and the server refuses extras on those bookings. A car with extras is only placed at a site that sells them.
- **Confirmations tell the truth.** The "or a driveway within 100m" wording is gone: each booking names its exact driveway. "Arrive from 3:30pm. Earlier is easier." And the courtesy line, "You may be blocking someone in. Please be courteous, come back promptly, and answer your phone if we call.", appears on the booking page before payment, the confirmation email, the confirmation page and the check-in panel. The email and the confirmation page also say the extras line ("Ponchos, earplugs and lolly bags are available on arrival") only for a site that sells extras, and the marshal / overflow line only for an area with more than one driveway on sale. A simple site has nobody there to say either.

### Gate screen
- **An event's start time can be corrected** (operator only). It moves nothing else; the screen says "arrival windows and online close stay as they are".
- **Check-in alerts** (above). A double tap on Add site now makes one site, and Add stays off until the page has rebuilt.

### Hosts and settlement
- **Host your driveway** (`host-your-driveway.html`): a short public form (address, name, email, mobile, a note). It is stored and emailed to you; no account is made. Spam protection is a hidden honeypot field and a cap on applications per hour in the database.
- **Host agreement** (`host-terms.html`), separate from the customer terms. You accept it for the host when you set them up, and that is recorded on the host. `privacy.html` now covers phone numbers used to contact drivers, reviews, and hosts seeing a reviewer's name and comment. **Draft: a lawyer must review it before any host signs.**
- **Hosts are paid for where the car parked**, not where it was booked, and each host is paid from their own site's cars (rule `own_cars`). A no-show is not a car parked. The split in the release is 30% Talli / 0% wardens / 70% hosts; extras 100% Talli. Those are settings, changed after deploy (step 3). The wardens' lines are hidden on the settlement screen, not deleted. Each night records the rule it was settled under (`spaces`, the old rule, or `own_cars`), so a night already settled still reads as it did.

### Under the hood
- 7 additive migrations. `self-check-in` is a new edge function. The contact form (`submit-contact`) arrived with the merge of `feature/contact-us`.
- New tests for everything above are in the existing suites in `tests/` and run in `scripts/check.sh`.

---

## 2. Release steps for Andrew (in this order)

0. **Before deploying, decide what happens to past nights.** In production, no night from August to November is settled (about 185 paid bookings). Once this release is live, settling any of them pays hosts by where the car parked (`own_cars`), at whatever split is in force at the time. If they should be paid the old way, **settle them on the gate screen BEFORE the release and BEFORE the split changes.** Also: "BLACKCAPS v India (ODI)" on 4 Nov is still marked `on_sale`.
1. **Supabase first, then Cloudflare.** This applies to **staging too**: merging into `staging` deploys the static site at once, so apply the 7 migrations and deploy the 6 edge functions to the test project `uhdoverwvlxvyyctskle` first, or straight after the merge. Until they are there, `/go` check-in 404s and the extras step vanishes from staging.
   - **Production gap.** Once the new `create-checkout` is deployed, the live form still calls the phone "optional" while the server refuses an empty phone. Keep the time between deploying `create-checkout` and the Cloudflare release short.
   - **Before applying `20261201100000`,** confirm production's 86 Paice id is `22222222-2222-2222-2222-222222222222` (the migration switches extras on for it by id). It has been checked and is.
   1. Apply the migrations to `oxzwfemyavznykqixhvk`, one at a time, in this order:
      `20261130110000_talli_contact` · `20261201100000_talli_site_sells_extras` · `20261201110000_talli_set_event_time` · `20261201120000_talli_self_check_in` · `20261201130000_talli_host_application` · `20261201140000_talli_host_agreement` · `20261201150000_talli_pay_by_site`
      (Compare with `list_migrations` first: production may already have some of the earlier ones, and staging's `20261128`–`20261130` migrations for reviews, booking history and transfers must be there too.)
   2. Deploy the edge functions: **`self-check-in` (new)**, `create-checkout`, `stripe-webhook`, `get-booking`, `gate-ops` (all its files), `submit-contact`. They share the `_shared` module, so deploy them together.
   3. Then Cloudflare: fast-forward `main` with `/release-production`.
2. **On Sites,** give **87 Paice, 70 Gribblehirst and 72 Gribblehirst** each an area of their own, and set each area's prices. Tick **Sells extras** for the 84 Paice Ave berm if it should sell extras as 86's overflow (only 86 Paice is on by default).
3. **On Settlement,** set the split to **30 / 0 / 70** and extras wardens to **0**.
4. **Mark each December night live on its day.** A live night now ends on its own at 04:00 the next day.
5. **Print signs with the web address under the QR code,** so a fake sticker is easy to spot.
6. **Checks outside the code, before any host signs:**
   - A **lawyer** reviews `host-terms.html`. The customer terms' "no liability" line is also weak under the Consumer Guarantees Act.
   - An **accountant**: whether GST is due on the full price or only Talli's cut, NZ digital-platform reporting of hosts' income, and whether wardens paid a share of takings are employees.
   - An **insurance broker**: Talli's liability cover, and how hosts' home policies treat paying parkers.
   - **Auckland Council's signage rules**: nothing on the road reserve or poles.

---

## 3. Decisions for Andrew to confirm

1. **The check-in leak trade-off.** "Have you parked in the right spot?" shows that the plate is booked somewhere tonight. It never says where, but each wrong guess rules out an area, and after two misses the plate is locked out for the night until a warden checks it in.
2. **Wording the builders wrote themselves:** "Online booking has closed for tonight.", "Every space is taken online tonight.", "What happens next", "You're parked at …", "Check-in is not open here just now."
3. **The rating link is `/?site=<id>`.**
4. **House numbers still appear in `/go/` links** on the Getting Here dots (the dots have no labels, but the link address carries the site).
5. **The host-application cap is global,** 20 an hour, not per person.
6. **Each host's pay is rounded down per site,** so the leftover cents stay with Talli.
7. **A reopened old night is re-settled at the percentages in force at that time,** not the ones it was first settled under.

---

## 4. Device testing on staging

### Sign page (`/go/<slug>`), with a night marked live
- [ ] Booked here: "Thanks, you're checked in ✓" and the "What happens next" panel with the come-back-promptly note.
- [ ] Booked elsewhere: "Have you parked in the right spot?", then a right pick checks in; a wrong pick shows a message that names no address.
- [ ] Two wrong picks: "Check your booking email." The plate stays locked out until a warden checks it in.
- [ ] No booking: "No booking under that plate. Book this space now →" and the small print. Try a full site (nearest site offered) and a closed night.
- [ ] Plate typed loosely (`abc 123`, lowercase, `ABC-123`) matches. A double tap on Check in counts once.
- [ ] No live night: the page shows its normal mode. The morning after, it shows the rating form.
- [ ] Get help opens a text with the site and plate in it.

### Gate alerts (a real phone)
- [ ] A self check-in pops up on an open gate screen for the right wardens only.
- [ ] A wrong pick and a "check your booking email" are high priority: they stay until tapped, with **sound and vibration on a real phone**.
- [ ] After a self check-in, the car's row in Arrivals shows a "Checked in at sign" badge with the time, and is still not ticked in. Alerts stop at 04:00.

### Booking
- [ ] A pill per address on the map; tapping one shows its card plus the **nearest three** by distance. Try a fat-fingered tap beside a house, on a phone.
- [ ] **Getting Here dots:** one per active site, no labels or list. **The two Gribblehirst dots overlap**, so check each can still be tapped and opens the right `/go/` page.
- [ ] The **mobile is required**: the form refuses without it.
- [ ] **Extras show only at 86 Paice.** Booking at any other site has no extras step, and its email and confirmation page leave out the ponchos line.
- [ ] **The marshal line** is in the email and on the confirmation page for an area with several driveways, and absent for a single-driveway site. The booking summary says "or within 100m" only for the former.
- [ ] **Confirmation copy:** the booking page, email and confirmation page all carry the courtesy line, the exact driveway and "Arrive from 3:30pm. Earlier is easier.", with no "within 100m".

### Gate screen and settlement
- [ ] Edit an event's start time; the note beside it is shown.
- [ ] Settle a night with cars checked in at a different site from where they booked. Each host is paid from their own site's cars at 30 / 0 / 70, with extras all to Talli. Reopen a night settled the old way and check it still reads as before.

### Host pages
- [ ] `host-your-driveway.html` stores an application and emails you. A filled honeypot is dropped.
- [ ] `host-terms.html` and the updated `privacy.html` open and are linked from the footer.

### Automated
- [ ] `bash scripts/check.sh` (the full run, with Docker). Report any skipped suite as skipped.
