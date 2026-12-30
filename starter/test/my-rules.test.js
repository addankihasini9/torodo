// YOUR tests. Add at least 5 tests here for rules that the provided tests do not cover.
// Give each test a name that says which rule it checks (see docs/booking-rules.md).
//
// Ideas: the 12-digit "91..." phone form; a hold placed exactly 60 minutes before
// the slot starts; the 23:00 slot at Vijay Nagar on a Friday (and that it does not
// exist on a Thursday); a phone whose hold limit frees up when one hold expires;
// releasing a hold twice; a released hold making the slot free again; the
// Christmas Day price of the Rau football pitch.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.js';

let app;
before(async () => { app = await startServer('2026-12-17T10:00:00+05:30'); });
after(async () => { await app.close(); });

test('example: the health check answers', async () => {
  const res = await app.get('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
});

test('expired holds no longer count toward the 2-active-hold limit', async () => {
  const phone = '9826011111';
  assert.equal((await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-18', phone, name: 'Farhan' })).status, 201);

  app.setNow('2026-12-17T10:05:00+05:30');
  assert.equal((await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-19', phone, name: 'Farhan' })).status, 201);

  const blocked = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-20', phone, name: 'Farhan' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, 'HOLD_LIMIT');

  // At 10:10 the first hold expires (now === expiresAt); the second is still active until 10:15.
  app.setNow('2026-12-17T10:10:00+05:30');
  assert.equal((await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-20', phone, name: 'Farhan' })).status, 201);

  const stillLimited = await app.post('/api/holds', { slotId: 'VN-C1-2026-12-17-21', phone, name: 'Farhan' });
  assert.equal(stillLimited.status, 409);
  assert.equal(stillLimited.body.error.code, 'HOLD_LIMIT');

  app.setNow('2026-12-17T10:00:00+05:30');
});
