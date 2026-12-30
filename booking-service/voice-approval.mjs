import { randomBytes, createHash, createHmac } from 'node:crypto';
import { venues } from './venues.mjs';
import { transaction } from './migration.mjs';

export const opaque = () => randomBytes(24).toString('base64url');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export const keyed = (key, ...values) =>
  createHmac('sha256', key).update(JSON.stringify(values)).digest('base64url');
const tokenFor = (config, id) => keyed(config.linkKey, 'approval', config.environment, id);
export function localDetails({ venue, service, date, time, guests }) {
  const moment = new Date(date + 'T' + time + ':00+10:00');
  const format = (options) =>
    moment.toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', ...options }).replace(/\s+/g, ' ');
  return {
    venue,
    service,
    date,
    time,
    guests,
    weekday: format({ weekday: 'long' }),
    spoken_date: format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    spoken_time: format({ hour: 'numeric', minute: '2-digit', hour12: true }),
  };
}
export function describe(b) {
  const d = localDetails(b);
  return (
    venues[b.venue].name +
    ' ' +
    b.service +
    ' on ' +
    d.spoken_date +
    ' at ' +
    d.spoken_time +
    ' for ' +
    b.guests
  );
}

export function challenge(ctx, category, target, expires, bookingId) {
  const { db, config, venue, now } = ctx;
  const id = opaque();
  db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,?,NULL)').run(
    id,
    digest(tokenFor(config, id)),
    target,
    category,
    venue,
    expires
  );
  db.prepare(
    `INSERT INTO booking_mail(booking_id,kind,due,expires,next_try,event_id,approval_id)
    VALUES(?,'verification',?,?,?,?,?)`
  ).run(bookingId, +now, expires, +now, id, id);
}

// Resolve against the stored owner even at dispatch. Only a new table can supply an address.
function resolve(db, a, now) {
  if (!a || a.used != null || a.expires <= now) return;
  const action = a.category === 'action';
  const row = db
    .prepare(action ? 'SELECT * FROM voice_actions WHERE id=?' : 'SELECT * FROM voice_access WHERE id=?')
    .get(a.target);
  if (!row || row.venue !== a.venue || row.state !== (action ? 'prepared' : 'pending') || row.expires <= now)
    return;
  const proposal = action ? JSON.parse(row.payload) : null;
  const booking = row.booking_id
    ? db
        .prepare(
          `SELECT b.*,c.email,c.phone FROM bookings b JOIN customers c
    ON c.id=b.customer_id WHERE b.id=? AND b.venue=?`
        )
        .get(row.booking_id, a.venue)
    : null;
  if (row.booking_id && !booking) return;
  if (action && row.action !== 'create') {
    const access = db
      .prepare("SELECT * FROM voice_access WHERE id=? AND scope=? AND state='verified' AND expires>?")
      .get(row.access_id, row.scope, now);
    if (
      !access ||
      access.purpose !== row.action ||
      access.booking_id !== booking.id ||
      access.owner !== booking.customer_id ||
      booking.version !== row.version ||
      booking.status !== 'confirmed'
    )
      return;
  }
  if (!action && (!booking || row.owner !== booking.customer_id)) return;
  const email = booking?.email ?? proposal?.email;
  if (!email) return;
  return { row, proposal, booking, email };
}

export function verificationJob(db, config, job, now) {
  if (!config) return;
  const a = db.prepare('SELECT * FROM approvals WHERE id=?').get(job.approval_id);
  const r = resolve(db, a, now);
  if (!r || a.digest !== digest(tokenFor(config, a.id)) || !config.venues.includes(a.venue)) return;
  if (a.category === 'action' && !config.writes) return;
  return {
    ...job,
    venue: a.venue,
    email: r.email,
    name: '',
    purpose: r.row.action || r.row.purpose,
    review: config.origin + '/reservation-approval#' + tokenFor(config, a.id),
  };
}

export function decide(store, config, data) {
  const { db, clock } = store;
  const invalid = { state: 'unavailable' };
  if (
    !data ||
    typeof data.token !== 'string' ||
    !/^[\w-]{43}$/.test(data.token) ||
    !['review', 'approve', 'deny'].includes(data.decision) ||
    Object.keys(data).length !== 2
  )
    return invalid;
  return transaction(db, () => {
    const now = clock();
    const a = db.prepare('SELECT * FROM approvals WHERE digest=?').get(digest(data.token));
    const value = resolve(db, a, now);
    if (!value || !config.venues.includes(a.venue) || a.digest !== digest(tokenFor(config, a.id)))
      return invalid;
    const { row, proposal, booking } = value;
    if (a.category === 'action' && !config.writes) return invalid;
    if (data.decision === 'review') {
      const summary = (b) => describe(b) + '\nBooking name — ' + b.name;
      let details;
      if (a.category === 'lookup') {
        const purpose = {
          check: 'check the time and status',
          resend: 'request another confirmation to this address',
          change: 'review a change',
          cancel: 'review cancellation',
        }[row.purpose];
        details =
          'Allow the caller on your current call to ' +
          purpose +
          ' for this table?\n' +
          summary(booking) +
          '\nReference ' +
          booking.reference +
          '. This lets the caller see reservation details.' +
          (['change', 'cancel'].includes(row.purpose)
            ? ' A separate email will ask you to approve the exact action.'
            : '');
      } else if (row.action === 'cancel') {
        details =
          'Authorise cancellation of this one table?\n' +
          summary(booking) +
          '\nReference ' +
          booking.reference;
      } else {
        details =
          (booking
            ? 'Authorise this change to ' +
              booking.reference +
              '?\nPrevious booking\n' +
              summary(booking) +
              '\nProposed booking\n'
            : 'Authorise this new booking?\n') +
          summary(proposal) +
          '\nGuest requests — ' +
          (proposal.notes || 'None') +
          (booking ? '' : '\nContact — ' + proposal.phone + ' · ' + proposal.email);
      }
      return { state: 'review', details, expires: new Date(a.expires).toISOString() };
    }
    const yes = data.decision === 'approve';
    db.prepare('UPDATE approvals SET used=? WHERE id=? AND used IS NULL').run(now, a.id);
    if (a.category === 'lookup') {
      db.prepare('UPDATE voice_access SET state=? WHERE id=?').run(yes ? 'approved' : 'denied', row.id);
    } else if (yes) {
      db.prepare('UPDATE voice_actions SET approved=? WHERE id=?').run(now, row.id);
    } else {
      db.prepare("UPDATE voice_actions SET state='failed',failure='expired',payload=NULL WHERE id=?").run(
        row.id
      );
    }
    db.prepare('INSERT INTO voice_audit VALUES(?,?,?,?,?,?)').run(
      opaque(),
      now,
      row.scope,
      'private_' + a.category,
      data.decision,
      200
    );
    return { state: yes ? 'approved' : 'denied' };
  });
}
