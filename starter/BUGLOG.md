# Bug log

Here are the bugs I found and fixed from the soft-launch complaints. Each row is one root cause.

| # | Complaint(s) | What went wrong | Why it happened | How I fixed it | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | C1 | Two groups booked the same 8 PM box-cricket slot and both got a "Booked" screen. | `src/holds.js` (`createHold()`): the code checked if the slot was free, then `await`ed `priceFor()`, and only inserted after that. Requests arriving together both passed the check before either row was saved. There was no unique constraint on bookings in the DB either. | Moved `await priceFor()` above the DB work, wrapped the check-and-insert in a `BEGIN IMMEDIATE` transaction (with `busy_timeout = 5000` in `src/db.js`), and added unique indexes in `db/migrations/002_unique_bookings.sql`. | `test/holds.test.js`: "twenty people press Hold on the same slot at the same moment: exactly one wins" |
| 2 | C2 | The Vijay Nagar board said Fri-Sat is open till midnight, but the 11 PM–12 AM slot was missing on the site. | `src/slots.js` (`openHours()`): it always used `venue.closes` (`23:00`) and never looked at `venue.lateClose` (`24:00` for Fri/Sat). | Checked if the slot's weekday is in `venue.lateClose.days` and used `lateClose.closes` on those days. | `test/slots.test.js`: "VN-C1 on a Saturday also has the late 23:00 slot" |
| 3 | C3 | A Thursday 5 PM box-cricket slot cost ₹800 instead of ₹1,400. | `src/pricing.js` (`priceFor()`): peak hours checked `hour > 17` instead of `hour >= 17`, so 17:00 was priced as off-peak. | Changed `hour > 17` to `hour >= 17`. | `test/pricing.test.js`: "weekday box cricket: off-peak before 17:00, peak from 17:00" |
| 4 | C4 | On the US server, Mondays got the weekend surcharge, Saturdays did not, and 3 Dec had no surcharge at all. | `src/pricing.js` (`priceFor()`): `new Date(date).getDay()` parsed UTC midnight and converted it to the server's local timezone (`America/Los_Angeles`), shifting the day back by one. Also `special.dates.includes(date)` didn't work because `special-dates.json` has `{ date, label }` objects, not plain strings. | Used `weekdayOf(date)` from `src/ist.js` to get the IST weekday, and checked `special.dates.some((d) => d.date === date)` so the ₹200 surcharge is added once. | `test/pricing.test.js`: Monday, Saturday, special-date, and weekend+special-date tests |
| 5 | C5 | Customers typing numbers like `+91 98xxx xxxxx` got rejected as invalid. | `src/phone.js` (`normalisePhone()`): it only removed spaces and checked for 10 digits, so hyphens and `+91`/`91`/`0` prefixes failed. | Stripped spaces and hyphens, removed leading `+91`, `91` (if 12 digits left), or `0` (if 11 digits left), and then checked `/^[6-9]\d{9}$/`. | `test/holds.test.js`: "one phone number may hold at most 2 slots at a time, however it is written" & "invalid phone numbers are refused with 400 INVALID_PHONE" |
| 6 | C6, C7, C8 (expiry) | Holds stayed "held" after 10 minutes, still counted toward the 2-hold limit, and could still be confirmed late. | `src/holds.js` (`createHold()`, `confirmHold()`) and `src/slots.js` (`gridFor()`): queries only checked `status = 'active'` and never checked `expires_at` against `clock.now()`. | Added `expires_at > now` checks when counting holds, checking slot availability, and building the grid, and made `confirmHold()` throw `410 HOLD_EXPIRED` when `now >= hold.expires_at`. | `test/holds.test.js`: expiry tests; `test/my-rules.test.js`: "expired holds no longer count toward the 2-active-hold limit" |
| 7 | C8 (double-tap) | Tapping Confirm twice on slow mobile internet gave the same customer two booking references. | `src/holds.js` (`confirmHold()`): didn't check if `hold.status` was already `'confirmed'`, so the second tap inserted a brand-new booking row. | Inside `BEGIN IMMEDIATE`, if `hold.status === 'confirmed'`, look up and return the existing booking from `bookings` instead of creating another one. | `test/holds.test.js`: "confirming twice returns the same booking (safe to retry)" |
| 8 | C9 | The booking page showed ₹160,000 instead of ₹1,600 for a football slot. | `public/format.js` (`formatRupees()`): it formatted raw paise with `en-US` commas instead of dividing by 100 and using Indian grouping. | Divided `paise` by 100, formatted with `en-IN`, and only showed 2 decimal places when `paise % 100 !== 0`. | `test/format.test.js`: rupee conversion, lakh/crore grouping, and decimal paise tests |
| 9 | C10 | On a non-IST server, slots that already started or were less than 60 minutes away still looked free and could be held. | `src/slots.js` (`slotStartMs()`): `new Date(date + 'T' + hh(hour) + ':00')` (a local datetime string with no offset) used the computer's local timezone instead of IST. | Replaced it with `istMs(date, hour)` from `src/ist.js`. | `test/slots.test.js` & `test/holds.test.js`: notice-window and already-started slot tests |

I also fixed a small browser console `404` for `/favicon.ico` by adding `<link rel="icon" href="data:,">` in `public/index.html` and returning `204` for `/favicon.ico` in `src/app.js`.

## The migration I added

`db/migrations/001_create_tables.sql` sets up the `holds` and `bookings` tables with normal indexes, so nothing in the database actually stopped two bookings from being inserted for the same slot or hold. Since `001_create_tables.sql` has already run, I left it alone and added `db/migrations/002_unique_bookings.sql` with unique indexes on `bookings(slot_id)` and `bookings(hold_id)`.

Checking in JavaScript alone isn't enough because two requests can both pass the check before either one writes to SQLite (especially with an `await` in between, or across two server processes). Using `BEGIN IMMEDIATE` transactions (plus `PRAGMA busy_timeout = 5000`) along with the unique indexes ensures only one write happens at a time and makes double bookings impossible in the database itself.

## Replay results

- Self-check day (`2026-11-28`): every response matches what was expected (`111` bookings, `₹1,45,800`, fingerprint `43ce276db1`).
- Proof day (`2026-12-05`): ran cleanly (`98` bookings, `₹1,32,200`, fingerprint `c81cc53bd3`).

## End-to-end tests I added

I added `test/e2e-booking.test.js` to walk through full customer flows from loading the page and picking a venue to confirming and checking the DB:
1. Booking a Saturday late box-cricket slot (`VN-C2`, `23:00–24:00`) with a `+91` phone number, retrying Confirm twice, and checking `ALREADY_CONFIRMED`.
2. Booking a Friday football slot (`RAU-F1`), releasing it, and having another customer book the freed slot.
3. Hitting the 2-hold limit, letting a hold expire (`410 HOLD_EXPIRED`), and re-holding to finish the booking.
4. Checking the 60-minute notice cutoff (`422 TOO_SOON`) and booking a Christmas Day slot with the special-date surcharge.

## Verification

- `npm test` (inside `starter/`): all 44 tests pass (40 original/custom tests + 4 new end-to-end tests).
- Both replay files ran cleanly after the fixes.

## One thing I learned

Running the tests in `America/Los_Angeles` made it really obvious how sneaky timezone bugs are—any `new Date(...)` call without an explicit offset quietly depends on whatever machine runs the code, whereas using `src/ist.js` keeps everything consistent in IST. I also saw why concurrency issues can't just be solved with `if` checks in JS and need proper database transactions and unique constraints.
