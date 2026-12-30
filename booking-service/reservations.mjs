import { randomUUID } from 'node:crypto';
import { queueBookingEmails, queueMutation } from './mail-schedule.mjs';
import { reference } from './migration.mjs';
import { SittingError, slotsFor, requireVenue } from './venues.mjs';

export const snapshot = ({ date, time, guests, service, status }) => ({
  date,
  time,
  guests,
  service,
  status,
});
export const active = (status) => ['pending', 'confirmed', 'arrived'].includes(status);

// These methods are synchronous. All writes run inside the calling channel's BEGIN IMMEDIATE.
export function reservationOperations(db, policies) {
  const get = (id) =>
    db
      .prepare(
        `SELECT b.*,c.phone,c.email FROM bookings b JOIN customers c ON c.id=b.customer_id
    WHERE b.id=?`
      )
      .get(id);
  function event(before, b, action, source, now) {
    const id = randomUUID();
    db.prepare('INSERT INTO booking_events VALUES(?,?,?,?,?,?,?,?)').run(
      id,
      b.id,
      +now,
      action,
      source,
      before ? JSON.stringify(snapshot(before)) : null,
      JSON.stringify(snapshot(b)),
      b.version
    );
    return id;
  }
  function slots(venue, date, guests, now, exclude = null) {
    return slotsFor(db, venue, policies[requireVenue(venue)], date, guests, now, exclude);
  }
  function sitting(venue, b, now, exclude = null) {
    if (venue === 'cafe' && !policies.cafe) return 'breakfast'; // legacy web form only
    if (b.guests > policies[venue]?.maxGuests)
      throw new SittingError('Please call 0436 340 324 to arrange a group table.', 422);
    const slot = slots(venue, b.date, b.guests, now, exclude).find((s) => s.time === b.time && s.available);
    if (!slot) throw new SittingError('This sitting is unavailable. Please choose another time.');
    return slot.service;
  }
  function duplicate(venue, b, phoneOnly = false) {
    return db
      .prepare(
        `SELECT 1 FROM bookings b JOIN customers c ON b.customer_id=c.id
      WHERE venue=? AND date=? AND time=? AND status IN ('confirmed','pending','arrived')
      AND (c.phone=? OR c.email=?) AND lower(trim(name))=lower(?) AND (?=0 OR source='Phone') LIMIT 1`
      )
      .get(venue, b.date, b.time, b.phone, b.email, b.name, Number(phoneOnly));
  }
  function insert(venue, b, now, key, hash, source) {
    const id = randomUUID();
    const service = sitting(venue, b, now);
    if (duplicate(venue, b, source === 'Website'))
      throw new SittingError('Please check this reservation with the team.');
    db.prepare('INSERT OR IGNORE INTO customers VALUES(?,?,?)').run(randomUUID(), b.email, b.phone);
    const customer = db.prepare('SELECT id FROM customers WHERE email=? AND phone=?').get(b.email, b.phone);
    db.prepare(
      `INSERT INTO bookings(id,customer_id,name,date,time,guests,notes,status,attribution,created_at,
      request_key,payload_hash,venue,service,reference,source) VALUES(?,?,?,?,?,?,?,'confirmed',?,?,?,?,?,?,?,?)`
    ).run(
      id,
      customer.id,
      b.name,
      b.date,
      b.time,
      b.guests,
      b.notes,
      JSON.stringify(b.attribution || {}),
      now.toISOString(),
      key,
      hash,
      venue,
      service,
      reference(db),
      source
    );
    const saved = get(id);
    event(null, saved, 'create', source, now);
    queueBookingEmails(db, id, saved, now, venue);
    return saved;
  }
  function change(before, next, now, source, notify = true) {
    const { id, version, venue } = before;
    const moved = before.date !== next.date || before.time !== next.time;
    const resized = before.guests !== next.guests;
    const restored = !active(before.status) && active(next.status);
    const statusChanged = before.status !== next.status;
    const service = moved || resized || restored ? sitting(venue, next, now, id) : before.service;
    const revision = before.revision + Number(moved || statusChanged);
    const result = db
      .prepare(
        `UPDATE bookings SET status=?,staff_notes=?,name=?,notes=?,date=?,time=?,guests=?,
      service=?,revision=?,version=version+1 WHERE id=? AND venue=? AND version=?`
      )
      .run(
        next.status,
        next.staff_notes,
        next.name,
        next.notes,
        next.date,
        next.time,
        next.guests,
        service,
        revision,
        id,
        venue,
        version
      );
    if (!result.changes) throw new SittingError('Booking changed. Please refresh.');
    const saved = get(id);
    const action = statusChanged
      ? next.status
      : moved
        ? 'move'
        : resized
          ? 'resize'
          : before.name !== next.name
            ? 'name'
            : source === 'Staff'
              ? 'staff notes'
              : 'guest requests';
    const eventId = event(before, saved, action, source, now);
    if (statusChanged || source === 'Phone') queueMutation(db, before, saved, eventId, now, notify);
    return saved;
  }
  return { policies, slots, get, duplicate, insert, change };
}

export function staffOverview(db, venue, policy) {
  const tasks = db
    .prepare(
      `SELECT t.ticket,t.reason,t.phone,t.date,t.time,t.guests,t.created,t.resolved,b.reference
    FROM callbacks t LEFT JOIN bookings b ON b.id=t.booking_id WHERE t.venue=?
    AND (t.resolved IS NULL OR t.ticket IN (SELECT ticket FROM callbacks WHERE venue=? AND resolved IS NOT NULL
    ORDER BY resolved DESC LIMIT 30)) ORDER BY t.resolved IS NOT NULL,t.created DESC`
    )
    .all(venue, venue);
  const exceptions = db
    .prepare(
      `SELECT b.reference,m.kind,m.state,m.due FROM booking_mail m LEFT JOIN bookings b
    ON b.id=m.booking_id LEFT JOIN approvals a ON a.id=m.approval_id
    WHERE coalesce(b.venue,a.venue)=? AND m.state IN ('uncertain','failed','accepted_obsolete') ORDER BY m.due DESC LIMIT 50`
    )
    .all(venue);
  return { policy, tasks, exceptions };
}
