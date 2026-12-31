// End-to-end booking tests simulating complete customer journeys from browsing to confirmation.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatHour, formatRupees } from '../public/format.js';
import { slotAt, startServer } from './helpers/server.js';

const NOW = '2026-12-17T10:00:00+05:30';
let app;
beforeEach(async () => { app = await startServer(NOW); });
afterEach(async () => { await app.close(); });

test('E2E: customer browses, holds Saturday late box-cricket slot, confirms (with retry), and slot stays booked', async () => {
  // 1. Booking page shell and health check load cleanly without favicon 404.
  const page = await fetch(`${app.base}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Book a slot - Khelbaadi Turfs/);

  const favicon = await fetch(`${app.base}/favicon.ico`);
  assert.equal(favicon.status, 204);

  const health = await app.get('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { ok: true });

  // 2. Discover venues and choose Vijay Nagar Cricket Box 2 (VN-C2).
  const venuesRes = await app.get('/api/venues');
  assert.equal(venuesRes.status, 200);
  const vn = venuesRes.body.venues.find((v) => v.id === 'VN');
  assert.ok(vn);
  const pitch = vn.pitches.find((p) => p.id === 'VN-C2');
  assert.ok(pitch);

  // 3. Browse Saturday 2026-12-19 slots and verify late 23:00-24:00 slot & formatted display.
  const gridBefore = await app.get(`/api/slots?pitch=${pitch.id}&date=2026-12-19`);
  assert.equal(gridBefore.status, 200);
  assert.equal(gridBefore.body.slots.length, 18);

  const lateSlot = slotAt(gridBefore.body, '23:00');
  assert.ok(lateSlot);
  assert.equal(lateSlot.slotId, 'VN-C2-2026-12-19-23');
  assert.equal(lateSlot.end, '24:00');
  assert.equal(lateSlot.status, 'free');
  assert.equal(lateSlot.pricePaise, 120000);
  assert.equal(formatHour(lateSlot.start), '11 pm');
  assert.equal(formatHour(lateSlot.end), 'midnight');
  assert.equal(formatRupees(lateSlot.pricePaise), '₹1,200');

  // 4. Customer holds the slot using formatted +91 mobile number and trimmed name.
  const holdRes = await app.post('/api/holds', {
    slotId: lateSlot.slotId,
    name: '  Mehul Sharma  ',
    phone: '+91 98260-12345',
  });
  assert.equal(holdRes.status, 201);
  assert.equal(holdRes.body.slotId, lateSlot.slotId);
  assert.equal(holdRes.body.amountPaise, 120000);
  assert.equal(holdRes.body.expiresAt, '2026-12-17T10:10:00+05:30');

  // 5. Grid shows slot as held and blocks another customer from taking it.
  const gridHeld = await app.get(`/api/slots?pitch=${pitch.id}&date=2026-12-19`);
  assert.equal(slotAt(gridHeld.body, '23:00').status, 'held');

  const rivalHold = await app.post('/api/holds', {
    slotId: lateSlot.slotId,
    name: 'Rohan',
    phone: '9826099999',
  });
  assert.equal(rivalHold.status, 409);
  assert.equal(rivalHold.body.error.code, 'SLOT_TAKEN');

  // 6. Customer confirms 4 minutes later.
  app.setNow('2026-12-17T10:04:00+05:30');
  const confirm1 = await app.post(`/api/holds/${holdRes.body.holdId}/confirm`);
  assert.equal(confirm1.status, 200);
  assert.match(confirm1.body.bookingRef, /^KB-[A-Z0-9]{6}$/);
  assert.equal(confirm1.body.slotId, lateSlot.slotId);
  assert.equal(confirm1.body.amountPaise, 120000);

  // 7. Customer double-taps Confirm on slow network: idempotent response with same bookingRef.
  const confirm2 = await app.post(`/api/holds/${holdRes.body.holdId}/confirm`);
  assert.equal(confirm2.status, 200);
  assert.equal(confirm2.body.bookingRef, confirm1.body.bookingRef);

  // 8. Slot shows as booked, cannot be released via DELETE, and DB holds normalised 10-digit phone.
  const gridBooked = await app.get(`/api/slots?pitch=${pitch.id}&date=2026-12-19`);
  assert.equal(slotAt(gridBooked.body, '23:00').status, 'booked');

  const releaseRes = await app.del(`/api/holds/${holdRes.body.holdId}`);
  assert.equal(releaseRes.status, 409);
  assert.equal(releaseRes.body.error.code, 'ALREADY_CONFIRMED');

  const row = app.db.prepare('SELECT phone, name, status FROM holds WHERE id = ?').get(holdRes.body.holdId);
  assert.equal(row.phone, '9826012345');
  assert.equal(row.name, 'Mehul Sharma');
  assert.equal(row.status, 'confirmed');
});

test('E2E: customer holds football slot, releases it, and another customer books the freed slot', async () => {
  // 1. Discover Rau 5-a-side football pitch and browse Friday 2026-12-18 slots.
  const venuesRes = await app.get('/api/venues');
  const rau = venuesRes.body.venues.find((v) => v.id === 'RAU');
  const football = rau.pitches.find((p) => p.sport === 'football_5');
  assert.equal(football.id, 'RAU-F1');

  const grid1 = await app.get(`/api/slots?pitch=${football.id}&date=2026-12-18`);
  assert.equal(grid1.status, 200);
  assert.equal(grid1.body.slots.length, 16);
  const peakSlot = slotAt(grid1.body, '19:00');
  assert.equal(peakSlot.status, 'free');
  assert.equal(peakSlot.pricePaise, 160000);
  assert.equal(formatRupees(peakSlot.pricePaise), '₹1,600');

  // 2. Customer 1 holds with 12-digit '91...' phone format.
  const hold1 = await app.post('/api/holds', {
    slotId: peakSlot.slotId,
    name: 'Pooja',
    phone: '919826054321',
  });
  assert.equal(hold1.status, 201);

  const gridHeld = await app.get(`/api/slots?pitch=${football.id}&date=2026-12-18`);
  assert.equal(slotAt(gridHeld.body, '19:00').status, 'held');

  // 3. Customer 1 releases the hold (idempotent DELETE) and cannot confirm it afterwards.
  assert.equal((await app.del(`/api/holds/${hold1.body.holdId}`)).status, 204);
  assert.equal((await app.del(`/api/holds/${hold1.body.holdId}`)).status, 204);

  const confirmReleased = await app.post(`/api/holds/${hold1.body.holdId}/confirm`);
  assert.equal(confirmReleased.status, 409);
  assert.equal(confirmReleased.body.error.code, 'HOLD_RELEASED');

  // 4. Slot is free again; Customer 2 holds with leading-zero format and confirms booking.
  const gridFreed = await app.get(`/api/slots?pitch=${football.id}&date=2026-12-18`);
  assert.equal(slotAt(gridFreed.body, '19:00').status, 'free');

  const hold2 = await app.post('/api/holds', {
    slotId: peakSlot.slotId,
    name: 'Shreya',
    phone: '080000 99887',
  });
  assert.equal(hold2.status, 201);

  const booking = await app.post(`/api/holds/${hold2.body.holdId}/confirm`);
  assert.equal(booking.status, 200);
  assert.match(booking.body.bookingRef, /^KB-[A-Z0-9]{6}$/);

  const gridBooked = await app.get(`/api/slots?pitch=${football.id}&date=2026-12-18`);
  assert.equal(slotAt(gridBooked.body, '19:00').status, 'booked');
});

test('E2E: customer lets holds expire, gets 410 on stale confirm, then re-holds and completes booking', async () => {
  const phone = '098260 22334';
  const h1 = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-18', name: 'Farhan', phone });
  const h2 = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-19', name: 'Farhan', phone });
  assert.equal(h1.status, 201);
  assert.equal(h2.status, 201);

  // Third hold blocked while both are active.
  const h3Blocked = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-20', name: 'Farhan', phone });
  assert.equal(h3Blocked.status, 409);
  assert.equal(h3Blocked.body.error.code, 'HOLD_LIMIT');

  // After 12 minutes both holds have expired.
  app.setNow('2026-12-17T10:12:00+05:30');
  const staleConfirm = await app.post(`/api/holds/${h1.body.holdId}/confirm`);
  assert.equal(staleConfirm.status, 410);
  assert.equal(staleConfirm.body.error.code, 'HOLD_EXPIRED');

  // Slots show free again and customer can re-hold and confirm.
  const grid = await app.get('/api/slots?pitch=VN-C1&date=2026-12-17');
  assert.equal(slotAt(grid.body, '18:00').status, 'free');
  assert.equal(slotAt(grid.body, '19:00').status, 'free');

  const freshHold = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-18', name: 'Farhan', phone });
  assert.equal(freshHold.status, 201);

  const confirmed = await app.post(`/api/holds/${freshHold.body.holdId}/confirm`);
  assert.equal(confirmed.status, 200);
  assert.match(confirmed.body.bookingRef, /^KB-[A-Z0-9]{6}$/);

  const gridAfter = await app.get('/api/slots?pitch=VN-C1&date=2026-12-17');
  assert.equal(slotAt(gridAfter.body, '18:00').status, 'booked');
});

test('E2E: customer respects 60-minute notice window and books next available slot with special-date pricing', async () => {
  // At 17:30 IST on 2026-12-17, 18:00 is < 60 mins away (closed) while 19:00 is 90 mins away (free).
  app.setNow('2026-12-17T17:30:00+05:30');
  const todayGrid = await app.get('/api/slots?pitch=VN-C1&date=2026-12-17');
  assert.equal(slotAt(todayGrid.body, '17:00').status, 'closed');
  assert.equal(slotAt(todayGrid.body, '18:00').status, 'closed');
  assert.equal(slotAt(todayGrid.body, '19:00').status, 'free');

  const tooSoonHold = await app.post('/api/holds', {
    slotId: 'VN-C1-2026-12-17-18',
    name: 'Karan',
    phone: '9826077777',
  });
  assert.equal(tooSoonHold.status, 422);
  assert.equal(tooSoonHold.body.error.code, 'TOO_SOON');

  // Customer instead books Christmas Day (special date) evening football at Rau.
  const xmasGrid = await app.get('/api/slots?pitch=RAU-F1&date=2026-12-25');
  const xmasSlot = slotAt(xmasGrid.body, '19:00');
  assert.equal(xmasSlot.status, 'free');
  assert.equal(xmasSlot.pricePaise, 180000);
  assert.equal(formatRupees(xmasSlot.pricePaise), '₹1,800');

  const xmasHold = await app.post('/api/holds', {
    slotId: xmasSlot.slotId,
    name: 'Karan',
    phone: '9826077777',
  });
  assert.equal(xmasHold.status, 201);
  assert.equal(xmasHold.body.amountPaise, 180000);

  const xmasBooking = await app.post(`/api/holds/${xmasHold.body.holdId}/confirm`);
  assert.equal(xmasBooking.status, 200);
  assert.equal(xmasBooking.body.amountPaise, 180000);
});
