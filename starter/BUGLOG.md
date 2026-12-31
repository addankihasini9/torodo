# Bug log

Each row below covers one root cause we tracked down and fixed from the soft-launch complaints.

| # | Complaint(s) | What people saw | Root cause | Fix | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | C1 | Two groups showed up for the same 8 PM box-cricket slot and both had a "Booked" confirmation. | `src/holds.js` (`createHold()`): we checked availability and then `await`ed `priceFor()` before inserting, so simultaneous requests slipped through before the first insert landed. There were also no DB-level unique constraints on bookings. | Resolved pricing before starting a `BEGIN IMMEDIATE` transaction (with `busy_timeout = 5000` in `src/db.js`) and added unique indexes on `bookings(slot_id)` and `bookings(hold_id)` in `db/migrations/002_unique_bookings.sql`. | `test/holds.test.js`: "twenty people press Hold on the same slot at the same moment: exactly one wins" |
| 2 | C2 | Vijay Nagar's board advertised midnight closing on Fridays and Saturdays, but the 11 PM–12 AM slot never appeared online. | `src/slots.js` (`openHours()`): it always read `venue.closes` (`23:00`) and ignored `venue.lateClose` (`24:00` on Fri/Sat). | Checked `venue.lateClose` for the slot's weekday and used `lateClose.closes` when it matches. | `test/slots.test.js`: "VN-C1 on a Saturday also has the late 23:00 slot" |
| 3 | C3 | A Thursday 5 PM box-cricket booking was charged ₹800 instead of the ₹1,400 peak rate. | `src/pricing.js` (`priceFor()`): peak pricing checked `hour > 17` instead of `hour >= 17`, so 17:00 fell back to off-peak. | Changed the threshold to `hour >= 17`. | `test/pricing.test.js`: "weekday box cricket: off-peak before 17:00, peak from 17:00" |
| 4 | C4 | On the US test server, Monday slots had a weekend surcharge, Saturdays did not, and special dates like 3 Dec had no surcharge. | `src/pricing.js` (`priceFor()`): `new Date(date).getDay()` shifted UTC midnight into the server's local timezone (`America/Los_Angeles`), and `special.dates.includes(date)` checked strings against `{ date, label }` objects. | Switched to `weekdayOf(date)` from `src/ist.js` for IST weekdays and `special.dates.some((d) => d.date === date)` for special dates, applying the ₹200 surcharge once. | `test/pricing.test.js`: Monday, Saturday, special-date, and weekend+special-date tests |
| 5 | C5 | Customers typing valid mobile numbers like `+91 98xxx xxxxx` were rejected. | `src/phone.js` (`normalisePhone()`): only stripped spaces and immediately required 10 digits, failing on hyphens, `+91`, `91`, and leading `0`. | Stripped spaces and hyphens, then removed a leading `+91`, `91` (when 12 digits remain), or `0` (when 11 digits remain) before checking `/^[6-9]\d{9}$/`. | `test/holds.test.js`: "one phone number may hold at most 2 slots at a time, however it is written" & "invalid phone numbers are refused with 400 INVALID_PHONE" |
| 6 | C6, C7, C8 (expiry) | Unconfirmed holds stayed marked "held" after 10 minutes, kept counting toward a customer's 2-hold limit, and could still be confirmed late. | `src/holds.js` (`createHold()`, `confirmHold()`) and `src/slots.js` (`gridFor()`): queries checked `status = 'active'` without comparing `expires_at` against `clock.now()`. | Filtered active holds by `expires_at > now` in slot checks, hold-limit counts, and grid rendering, and rejected expired holds in `confirmHold()` with `410 HOLD_EXPIRED`. | `test/holds.test.js`: expiry tests; `test/my-rules.test.js`: "expired holds no longer count toward the 2-active-hold limit" |
| 7 | C8 (double-tap) | Tapping Confirm twice on a slow connection generated two different booking references for one game. | `src/holds.js` (`confirmHold()`): didn't check whether the hold was already `confirmed`, so a retry created a fresh `KB-...` booking row. | Inside `BEGIN IMMEDIATE`, if `hold.status === 'confirmed'`, look up and return the existing booking from `bookings` instead of inserting a new one. | `test/holds.test.js`: "confirming twice returns the same booking (safe to retry)" |
| 8 | C9 | The booking page showed ₹160,000 instead of ₹1,600 for an hour of football. | `public/format.js` (`formatRupees()`): formatted raw paise with `en-US` grouping instead of converting to rupees with Indian grouping. | Divided paise by 100, formatted with `en-IN` grouping, and showed two decimals only when paise are non-zero. | `test/format.test.js`: rupee conversion, lakh/crore grouping, and decimal paise tests |
| 9 | C10 | On a server running outside IST, slots that had already started or were under 60 minutes away still showed as free and could be held. | `src/slots.js` (`slotStartMs()`): `new Date(`${date}T${hh(hour)}:00`)` parsed the slot time in the host's local timezone instead of IST. | Replaced it with `istMs(date, hour)` from `src/ist.js`. | `test/slots.test.js` & `test/holds.test.js`: notice-window and already-started slot tests |

*(Also cleaned up a browser console `404` on `/favicon.ico` by adding `<link rel="icon" href="data:,">` in `public/index.html` and returning `204` for `/favicon.ico` in `src/app.js`.)*

## Why a new migration was needed

`db/migrations/001_create_tables.sql` creates `holds` and `bookings` with lookup indexes, but nothing in the schema prevented two bookings for the same slot or two booking rows for the same hold. Because `001_create_tables.sql` has already run, I left it untouched and added `db/migrations/002_unique_bookings.sql` to create unique indexes on `bookings(slot_id)` and `bookings(hold_id)`.

Checking availability in JavaScript alone isn't enough when requests arrive in the same millisecond (especially across an `await`) or when two server processes share one SQLite file. Combining `BEGIN IMMEDIATE` transactions (with `PRAGMA busy_timeout = 5000`) and database unique indexes ensures only one writer can check-and-insert at a time and makes duplicate bookings impossible at the storage layer.

## Replay results

- **Self-check day (`2026-11-28`):** Every response now matches what was expected (`111` bookings, `₹1,45,800`, fingerprint `43ce276db1`).
- **Proof day (`2026-12-05`):** Completed cleanly (`98` bookings, `₹1,32,200`, fingerprint `c81cc53bd3`).

## End-to-end booking tests

Added `test/e2e-booking.test.js` with four full customer journeys from landing page and venue discovery through confirmation and post-booking checks:
1. Saturday late box-cricket booking (`VN-C2`, `23:00–24:00`), `+91` phone normalization, double-tap confirm retry, and `ALREADY_CONFIRMED` guard.
2. Friday 5-a-side football (`RAU-F1`), hold release (`DELETE`), and a second customer booking the freed slot.
3. Hitting the 2-hold limit, letting a hold expire (`410 HOLD_EXPIRED`), and re-holding to complete the booking.
4. Enforcing the 60-minute notice window (`422 TOO_SOON`) and booking a Christmas Day slot with the special-date surcharge.

## Verification

- Local test suite (`npm test` inside `starter/`): **44 passed, 0 failed** (all 40 provided/custom tests plus the 4 new end-to-end tests).
- Both replay logs pass with matching expectations on `2026-11-28`.

## One thing I learned

Running tests in `America/Los_Angeles` made timezone bugs impossible to hide: parsing date or datetime strings without an explicit offset silently depends on the server's clock, whereas keeping every calculation anchored to IST (`src/ist.js`) gives identical behaviour anywhere. I also saw firsthand why concurrency bugs need database transactions (`BEGIN IMMEDIATE`) and schema constraints rather than application-level checks separated by `await`.
