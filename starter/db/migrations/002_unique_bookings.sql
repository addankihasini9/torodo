-- Enforce booking uniqueness at the database level so concurrent processes
-- cannot double-book a slot or create duplicate bookings for the same hold.
CREATE UNIQUE INDEX bookings_unique_slot ON bookings (slot_id);
CREATE UNIQUE INDEX bookings_unique_hold ON bookings (hold_id);
