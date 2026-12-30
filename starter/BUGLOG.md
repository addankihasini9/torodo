# Bug log

Write one row per bug fixed.

| # | Complaint(s) | Symptom (what people saw) | Root cause (file, function, why it was wrong) | Fix | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| 1 | C2 | Vijay Nagar did not show the 11 PM Saturday booking slot, even though the venue advertised opening until midnight. | `src/slots.js`, `openHours()`: the function always used the normal closing time and ignored the configured `lateClose` days. | Use `venue.lateClose.closes` on configured late-closing days; otherwise use the normal closing time. | `test/slots.test.js`: "VN-C1 on a Saturday also has the late 23:00 slot" |
| 2 | C3 | A Thursday 5 PM box cricket booking was charged ₹800 instead of ₹1,400. | `src/pricing.js`: the peak-hour condition used `hour > 17`, so exactly 17:00 was treated as off-peak. | Changed the condition to `hour >= 17` so 5 PM is included in peak pricing. | `test/pricing.test.js`: "weekday box cricket: off-peak before 17:00, peak from 17:00" |
| 3 | C5 | A valid Indian mobile number with the +91 country code was rejected. | `src/phone.js`, `normalisePhone()`: the function did not remove supported country-code prefixes and hyphens before validating the number. | Normalize spaces and hyphens, remove supported +91, 91 or 0 prefixes, then validate the remaining 10-digit mobile number. | `test/holds.test.js`: "invalid phone numbers are refused with 400 INVALID_PHONE" |
| 4 | C4 | Monday slots were charged the ₹200 weekend surcharge, Saturday slots missed the surcharge, and special dates like 3 Dec received no surcharge. | `src/pricing.js`, `priceFor()`: `new Date(date).getDay()` evaluated UTC midnight in the server's local timezone (shifting weekdays in non-IST zones), and `special.dates.includes(date)` compared strings against `{ date, label }` objects in `data/special-dates.json`. | Use `weekdayOf(date)` from `src/ist.js` to check IST weekends (`'Sat'` or `'Sun'`) and `special.dates.some((d) => d.date === date)` for special dates, adding `surchargePaise` once. | `test/pricing.test.js`: "a Monday is not a weekend", "Saturday adds Rs 200 to every slot", "the late 23:00 slot on a Saturday costs Rs 1,200", "a special date on a weekday adds Rs 200", "a special date that is also a weekend adds Rs 200 only once" |

## The migration I added

`db/migrations/001_create_tables.sql` creates the `holds` and `bookings` tables. The holds table stores temporary slot reservations and their status and expiry; the bookings table stores confirmed bookings linked to holds. It also creates indexes for looking up holds by slot and phone number.

JavaScript-only checks cannot safely prevent two simultaneous requests from both passing a check before either writes its booking. Database-level constraints and transaction handling are needed to protect against this race condition.

## Replay results

- Self-check day 2026-11-28: lines 91-93 (burst b4, VN-C1-2026-12-05-21): expected [201, 409 SLOT_TAKEN, 409 SLOT_TAKEN] got [201, 201, 201]
- Proof day 2026-12-05: fingerprint bf4c1935f3

## One thing I learned

I learned that small boundary conditions can cause real booking and pricing problems. I also learned that input normalization is important because customers may enter the same valid phone number in different formats. Tests help identify whether a fix works and reveal other bugs that still need attention.

## Remaining bugs under investigation

| Complaint | Symptom | Current status | Tests still failing |
| --- | --- | --- | --- |
| C8 | Confirming twice creates two different booking references instead of returning the same booking reference. | Investigated; fix pending. | `test/holds.test.js`: confirming twice returns the same booking (safe to retry). |
| C9 | Booking page displays incorrect price formatting, including amounts without proper Indian rupee grouping. | Investigated; fix pending. | `test/format.test.js`: paise are shown as rupees; large amounts use Indian grouping; paise are shown only when they are not zero. |
| C10 | Slots that have already started or are less than 60 minutes away can still appear available and be held. | Investigated; fix pending. | `test/slots.test.js` and `test/holds.test.js`: notice-window tests. |

### Next steps

- C8: Implement safe, idempotent booking confirmation.
- C9: Correct rupee formatting and Indian number grouping.
- C10: Correct the timezone and 60-minute booking notice-window validation.

These issues remain outstanding and require further testing.