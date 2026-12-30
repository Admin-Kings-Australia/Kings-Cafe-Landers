import { validate } from './store.mjs';
import { today, addDays } from './venues.mjs';
import { queueResend } from './mail-schedule.mjs';
import { challenge, describe, localDetails, opaque } from './voice-approval.mjs';

const minute = 60000;
const result = (result, fields = {}) => ({ result, ...fields });
const iso = (n) => new Date(n).toISOString();
const start = (b) => Date.parse(b.date + 'T' + b.time + ':00+10:00');
const safe = (b) => ({ ...localDetails(b), reference: b.reference, version: b.version, status: b.status });
const messageState = (s) => ({ waiting: 'queued', sending: 'queued', sent: 'accepted' })[s] || s;
const prepareOperation = {
  create: 'prepare_booking',
  change: 'prepare_booking_change',
  cancel: 'prepare_booking_cancellation',
};
function supersede(ctx, except = null) {
  ctx.db
    .prepare(
      `UPDATE voice_actions SET state='expired',payload=NULL
    WHERE conversation=? AND state='prepared' AND id IS NOT ?`
    )
    .run(ctx.conversation, except);
}
function retireAccess(ctx) {
  ctx.db
    .prepare(
      "UPDATE voice_access SET state='expired' WHERE conversation=? AND state IN ('pending','approved','verified')"
    )
    .run(ctx.conversation);
}

function beginLookup(ctx, d) {
  const { db, scope, conversation, venue, now, key, ops } = ctx;
  const identity = d.reference
    ? [d.reference.toUpperCase()]
    : [d.name.trim().toLowerCase(), d.phone, d.date, d.time || null];
  const fingerprint = key(scope, d.purpose, identity);
  const pending = (lookup_id) => result('verification_pending', { lookup_id });
  const previous = db
    .prepare(
      `SELECT id FROM voice_access WHERE scope=? AND fingerprint=? AND expires>?
    AND state IN ('pending','approved','verified','denied') ORDER BY rowid DESC LIMIT 1`
    )
    .get(scope, fingerprint, +now);
  if (previous) return pending(previous.id);
  supersede(ctx);
  retireAccess(ctx);
  const ids = d.reference
    ? db.prepare('SELECT id FROM bookings WHERE venue=? AND reference=?').all(venue, identity[0])
    : db
        .prepare(
          `SELECT b.id FROM bookings b JOIN customers c ON b.customer_id=c.id
      WHERE b.venue=? AND lower(trim(b.name))=? AND c.phone=? AND b.date=? AND (? IS NULL OR b.time=?) LIMIT 2`
        )
        .all(venue, ...identity, d.time || null);
  const b = ids.length === 1 ? ops.get(ids[0].id) : null;
  const id = opaque(),
    expires = +now + 10 * minute;
  db.prepare(
    `INSERT INTO voice_access(id,scope,conversation,venue,purpose,fingerprint,booking_id,owner,expires)
    VALUES(?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    scope,
    conversation,
    venue,
    d.purpose,
    fingerprint,
    b?.id ?? null,
    b?.customer_id ?? null,
    expires
  );
  // Suppression, ambiguity and a miss are deliberately indistinguishable to the caller.
  if (b && ctx.destination(b.email)) challenge(ctx, 'lookup', id, expires, b.id);
  return pending(id);
}

function eligibility(ctx, b, action) {
  if (b.status === 'cancelled') return 'already_cancelled';
  if (b.status !== 'confirmed' || start(b) <= +ctx.now) return 'staff_required';
  if (action === 'resend') return;
  const policy = ctx.ops.policies[b.venue];
  if (!policy) return b.venue === 'cafe' ? undefined : 'staff_required';
  if (b.guests > policy.maxGuests || b.date > addDays(today(ctx.now), policy.horizon))
    return 'staff_required';
  if (!ctx.ops.slots(b.venue, b.date, b.guests, ctx.now, b.id).some((s) => s.time === b.time && s.canEnquire))
    return 'staff_required';
}

function getBooking(ctx, d) {
  const { db, scope, ops, now } = ctx;
  const row = db.prepare('SELECT * FROM voice_access WHERE id=? AND scope=?').get(d.lookup_id, scope);
  if (!row || row.expires <= +now || row.state === 'expired' || row.state === 'used')
    return result('expired');
  if (!['approved', 'verified'].includes(row.state))
    return result('verification_pending', { lookup_id: d.lookup_id });
  const b = ops.get(row.booking_id);
  if (!b || row.owner !== b.customer_id || b.venue !== ctx.venue) return result('expired');
  const handle = row.handle || opaque();
  db.prepare("UPDATE voice_access SET state='verified',handle=? WHERE id=?").run(handle, row.id);
  const actions = ['check'];
  const operation = prepareOperation[row.purpose] ?? 'resend_booking_confirmation';
  if (
    row.purpose !== 'check' &&
    !eligibility(ctx, b, row.purpose) &&
    ctx.config.writes &&
    ctx.credential.operations.includes(operation)
  )
    actions.push(row.purpose);
  return result('verified', {
    booking: safe(b),
    booking_handle: handle,
    allowed_actions: actions,
    expires_at: iso(row.expires),
  });
}

function verified(ctx, handle, purpose, version) {
  const row = ctx.db
    .prepare("SELECT * FROM voice_access WHERE handle=? AND scope=? AND expires>? AND state='verified'")
    .get(handle, ctx.scope, +ctx.now);
  if (!row || (purpose && row.purpose !== purpose)) return { error: 'expired' };
  const b = ctx.ops.get(row.booking_id);
  if (!b || row.owner !== b.customer_id || b.venue !== ctx.venue) return { error: 'expired' };
  if (version != null && b.version !== version) return { error: 'conflict' };
  if (purpose) {
    const error = eligibility(ctx, b, purpose);
    if (error) return { error };
  }
  return { row, b };
}

function options(ctx, d, b = null) {
  const { db, ops, venue, now, scope } = ctx;
  const policy = ops.policies[venue];
  if (!policy) return result('staff_required');
  if (d.guests > policy.maxGuests) {
    // The caller may have corrected a smaller party. Retire the earlier offers.
    db.prepare('DELETE FROM voice_slots WHERE scope=?').run(scope);
    if (venue === 'steakhouse')
      return result('staff_required', {
        sentence: 'A manager handles steakhouse bookings for groups of this size.',
        next_step: 'offer_manager_transfer',
      });
    return result('staff_required');
  }
  const first = today(now),
    last = addDays(first, policy.horizon);
  if (d.date < first || d.date > last) return result('clarification_required');
  const slots = (day) => ops.slots(venue, day, d.guests, now, b?.id).map((s) => ({ ...s, date: day }));
  const offered = slots(d.date);
  const target = offered.find((s) => s.time === d.time);
  const at = (s) => start(s);
  const distance = (s) => (d.time ? Math.abs(at(s) - at(d)) : at(s));
  const candidates = offered.filter((s) => s.available).sort((x, y) => distance(x) - distance(y));
  if (!candidates.length) {
    for (const delta of [1, -1, 2, -2, 3, -3, 7]) {
      const day = addDays(d.date, delta);
      if (day >= first && day <= last) candidates.push(...slots(day).filter((s) => s.available));
      if (candidates.length >= 3) break;
    }
    if (d.time) candidates.sort((x, y) => distance(x) - distance(y));
  }
  const save = (s) => {
    const slot_id = opaque(),
      expires = +now + 5 * minute;
    db.prepare('INSERT INTO voice_slots VALUES(?,?,?,?,?,?,?,?)').run(
      slot_id,
      scope,
      s.date,
      s.time,
      d.guests,
      b?.id ?? null,
      b?.version ?? null,
      expires
    );
    return { ...localDetails({ ...s, venue, guests: d.guests }), slot_id, expires_at: iso(expires) };
  };
  const available = d.time ? target?.available : offered.some((s) => s.available);
  const main = available ? (d.time ? 1 : 3) : 0;
  const code = available
    ? 'available'
    : (d.time ? target?.canEnquire : offered.some((s) => s.canEnquire))
      ? 'unavailable'
      : 'closed';
  return result(code, {
    slots: candidates.slice(0, main).map(save),
    alternatives: candidates.slice(main, d.time ? main + 3 : 3).map(save),
  });
}

function checkSlot(ctx, d, b) {
  if (!ctx.ops.policies[ctx.venue]) return { error: result('staff_required') };
  const s = ctx.db
    .prepare('SELECT * FROM voice_slots WHERE id=? AND scope=? AND expires>?')
    .get(d.slot_id, ctx.scope, +ctx.now);
  if (!s || s.booking_id !== (b?.id ?? null) || s.version !== (b?.version ?? null))
    return { error: result('expired') };
  if (s.guests !== d.guests) return { error: result('clarification_required') };
  return liveSlot(ctx, s, b);
}

function liveSlot(ctx, s, b) {
  const { ops, venue, now } = ctx;
  const policy = ops.policies[venue];
  if (!policy || s.guests > policy.maxGuests) return { error: result('staff_required') };
  if (s.date < today(now) || s.date > addDays(today(now), policy.horizon))
    return { error: result('expired') };
  const slot = ops.slots(venue, s.date, s.guests, now, b?.id).find((x) => x.time === s.time);
  if (!slot?.available) {
    const { alternatives = [] } = options(ctx, s, b);
    return {
      error: result('conflict', {
        alternatives,
        ...(b ? { booking: safe(b), original_unchanged: true } : {}),
      }),
    };
  }
  return { date: s.date, time: s.time, guests: s.guests, service: slot.service };
}

function readback(a, p, b) {
  const extra =
    (p.name !== b?.name && b ? ' I will correct the booking name.' : '') +
    (p.notes !== (b?.notes || '')
      ? p.notes
        ? ' I will record the guest requests for staff review.'
        : ' I will clear the guest requests.'
      : '');
  if (a === 'cancel') return describe(b) + '. Shall I cancel this booking?';
  if (a === 'change')
    return (
      'Your current table is ' +
      describe(b) +
      '. The proposed table is ' +
      describe(p) +
      '.' +
      extra +
      ' Shall I make this change?'
    );
  return describe(p) + '.' + extra + ' Shall I book this table?';
}

function prepare(ctx, d, action) {
  const { db, ops, now, venue, scope, conversation } = ctx;
  const fp = ctx.key(
    scope,
    action,
    Object.keys(d)
      .sort()
      .map((k) => [k, d[k]])
  );
  const prior = db
    .prepare("SELECT * FROM voice_actions WHERE scope=? AND fingerprint=? AND state='prepared' AND expires>?")
    .get(scope, fp, +now);
  supersede(ctx, prior?.id);
  let b, access, p;
  if (action !== 'create') {
    const verifiedBooking = verified(ctx, d.booking_handle, action, d.expected_version);
    if (verifiedBooking.error) return result(verifiedBooking.error);
    ({ b, row: access } = verifiedBooking);
    p = {
      venue,
      date: b.date,
      time: b.time,
      guests: b.guests,
      service: b.service,
      name: b.name,
      notes: b.notes,
    };
  }
  if (d.slot_id) {
    const slot = checkSlot(ctx, d, b);
    if (slot.error) return slot.error;
    if (!b) {
      try {
        const input = validate(
          { ...slot, name: d.name, phone: d.phone, email: d.email, notes: d.guest_requests },
          now,
          venue
        );
        p = { ...input, venue, service: slot.service };
      } catch {
        return result('clarification_required');
      }
      if (ops.duplicate(venue, p)) return result('possible_duplicate');
    } else Object.assign(p, slot);
  }
  if (action === 'change') {
    if (d.name) p.name = d.name.trim();
    if (d.request_mode === 'clear') p.notes = '';
    if (d.request_mode === 'add') p.notes = [b.notes, d.guest_requests.trim()].filter(Boolean).join('\n');
    if (d.request_mode === 'replace') p.notes = d.guest_requests.trim();
    if (p.notes.length > 1000 || Object.keys(p).every((k) => p[k] === b[k]))
      return result('clarification_required');
  }
  const expires =
    prior?.expires ??
    Math.min(+now + 5 * minute, access?.expires ?? Infinity, start(p), b ? start(b) : Infinity);
  const id = prior?.id || opaque();
  if (!prior) {
    if (!ctx.destination(b?.email ?? p.email)) return result('rate_limited', { retry: 'later' });
    db.prepare(
      `INSERT INTO voice_actions(id,scope,conversation,venue,action,turn,expires,payload,
      access_id,booking_id,version,fingerprint,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'prepared')`
    ).run(
      id,
      scope,
      conversation,
      venue,
      action,
      ctx.turn,
      expires,
      JSON.stringify(p),
      access?.id ?? null,
      b?.id ?? null,
      b?.version ?? null,
      fp
    );
    challenge(ctx, 'action', id, expires, b?.id ?? null);
  }
  return result('prepared', {
    action_id: id,
    action,
    state: 'prepared',
    expires_at: iso(expires),
    readback: readback(action, p, b),
    ...(b ? { before: safe(b) } : {}),
    ...(action !== 'cancel' ? { after: localDetails(p) } : {}),
  });
}

function receipt(ctx, row) {
  const stored = ctx.db.prepare('SELECT * FROM voice_receipts WHERE action_id=?').get(row.id);
  if (!stored) return;
  const saved = JSON.parse(stored.saved);
  const current = ctx.ops.get(stored.booking_id);
  const changed = !current || current.version !== saved.booking.version;
  return {
    ...saved,
    replayed: true,
    current_changed: changed,
    ...(changed
      ? {
          next_step: 'verify_current',
          sentence:
            'That action was recorded, but the reservation has since changed. Please verify it again.',
        }
      : {}),
  };
}

function execute(ctx, d, statusOnly) {
  const { db, scope, ops, now, venue } = ctx;
  const row = db.prepare('SELECT * FROM voice_actions WHERE id=? AND scope=?').get(d.action_id, scope);
  const unknown = () => result('outcome_unknown', { state: 'unknown' });
  if (!row || !ctx.credential.operations.includes(prepareOperation[row.action])) return unknown();
  const saved = receipt(ctx, row);
  if (saved) return saved;
  const meta = { action_id: row.id, action: row.action };
  if (row.state === 'committed') return unknown();
  if (row.state === 'processing')
    return result('outcome_unknown', {
      ...meta,
      state: 'processing',
      next_step: 'check_status',
      retry: 'status_only',
    });
  if (row.state === 'failed') return result(row.failure, { ...meta, state: 'failed' });
  if (row.state === 'expired' || row.expires <= +now) return result('expired', { ...meta, state: 'expired' });
  if (statusOnly)
    return result('prepared', {
      ...meta,
      state: 'prepared',
      expires_at: iso(row.expires),
      ...(row.approved && ctx.config.writes ? { retry: 'same_action', next_step: 'retry_same_action' } : {}),
    });
  if (!ctx.config.writes) return result('staff_required');
  if (!row.approved || ctx.turn <= row.turn)
    return result('approval_required', { ...meta, state: 'prepared' });
  const fail = (outcome) => {
    db.prepare("UPDATE voice_actions SET state='failed',failure=?,payload=NULL WHERE id=?").run(
      outcome.result,
      row.id
    );
    return { ...outcome, ...meta, state: 'failed' };
  };
  const p = JSON.parse(row.payload);
  let before;
  if (row.action !== 'create') {
    const access = db
      .prepare('SELECT handle FROM voice_access WHERE id=? AND scope=?')
      .get(row.access_id, scope);
    if (!access) return fail(result('expired'));
    const check = verified(ctx, access.handle, row.action, row.version);
    if (check.error) return fail(result(check.error));
    before = check.b;
    if (before.id !== row.booking_id) return fail(result('expired'));
  }
  if (!before || ['date', 'time', 'guests'].some((k) => before[k] !== p[k])) {
    const slot = liveSlot(ctx, p, before);
    if (slot.error) return fail(slot.error);
    if (slot.service !== p.service) return fail(result('conflict'));
  }
  if (!before && ops.duplicate(venue, p)) return fail(result('possible_duplicate'));
  db.prepare("UPDATE voice_actions SET state='processing' WHERE id=?").run(row.id);
  const cancelled = row.action === 'cancel';
  const b = before
    ? ops.change(before, { ...before, ...p, status: cancelled ? 'cancelled' : 'confirmed' }, now, 'Phone')
    : ops.insert(venue, validate(p, now, venue), now, 'voice:' + row.id, row.fingerprint, 'Phone');
  const kind = cancelled ? 'cancellation_receipt' : before ? 'change_receipt' : 'confirmed';
  const response = result(cancelled ? 'cancelled' : before ? 'changed' : 'confirmed', {
    ...meta,
    state: 'committed',
    replayed: false,
    current_changed: false,
    booking: safe(b),
    notification: { kind, state: 'queued' },
  });
  db.prepare('INSERT INTO voice_receipts VALUES(?,?,?,?)').run(row.id, b.id, JSON.stringify(response), +now);
  db.prepare("UPDATE voice_actions SET state='committed',payload=NULL,booking_id=? WHERE id=?").run(
    b.id,
    row.id
  );
  if (row.access_id) db.prepare("UPDATE voice_access SET state='used' WHERE id=?").run(row.access_id);
  return response;
}

function resend(ctx, d) {
  const { db, now, scope } = ctx;
  const replay = db
    .prepare(
      `SELECT m.state FROM voice_access a JOIN booking_mail m ON m.event_id=a.resend JOIN bookings b ON b.id=a.booking_id
    WHERE a.scope=? AND a.handle=? AND a.state='used' AND a.expires>? AND a.purpose='resend' AND m.kind='resend' AND b.version=? AND b.status='confirmed'`
    )
    .get(scope, d.booking_handle, +now, d.expected_version);
  const response = (state) =>
    result(
      state === 'sent'
        ? 'resend_accepted'
        : ['waiting', 'sending'].includes(state)
          ? 'resend_queued'
          : 'staff_required',
      { notification: { kind: 'resend', state: messageState(state) } }
    );
  if (replay) return response(replay.state);
  const { row, b, error } = verified(ctx, d.booking_handle, 'resend', d.expected_version);
  if (error) return result(error);
  if (
    !ctx.destination(b.email) ||
    db
      .prepare("SELECT 1 FROM booking_mail WHERE booking_id=? AND kind='resend' AND due>?")
      .get(b.id, +now - 10 * minute)
  )
    return result('rate_limited', { retry: 'later' });
  const event = opaque();
  queueResend(db, b, event, now);
  db.prepare("UPDATE voice_access SET state='used',resend=? WHERE id=?").run(event, row.id);
  return response('waiting');
}

function callback(ctx, d) {
  const { db, now, scope, venue } = ctx;
  const { reason, callback_phone: phone, date = null, time = null, guests = null } = d;
  const fingerprint = ctx.key(scope, reason, phone, date, time, guests, d.booking_handle);
  const previous = db
    .prepare('SELECT ticket,resolved FROM callbacks WHERE fingerprint=? AND created>?')
    .get(fingerprint, +now - 30 * minute);
  if (previous)
    return result('requested', { ticket: previous.ticket, state: previous.resolved ? 'resolved' : 'open' });
  const linked = d.booking_handle ? verified(ctx, d.booking_handle) : null;
  if (linked?.error) return result(linked.error);
  if (date && (date < today(now) || (time && start(d) <= +now))) return result('clarification_required');
  if (!ctx.destination(phone)) return result('rate_limited', { retry: 'later' });
  const ticket = 'R' + opaque().slice(0, 9).toUpperCase();
  supersede(ctx);
  db.prepare('INSERT INTO callbacks VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?)').run(
    ticket,
    scope,
    venue,
    reason,
    phone,
    date,
    time,
    guests,
    linked?.b?.id ?? null,
    +now,
    fingerprint
  );
  return result('requested', { ticket, state: 'open' });
}

export function dispatch(ctx, path, d) {
  switch (path) {
    case 'lookup/start':
      return beginLookup(ctx, d);
    case 'lookup/result':
      return getBooking(ctx, d);
    case 'availability': {
      supersede(ctx);
      const access = d.booking_handle ? verified(ctx, d.booking_handle, 'change', d.expected_version) : null;
      if (access?.error) return result(access.error);
      return options(ctx, d, access?.b);
    }
    case 'prepare/create':
    case 'prepare/change':
    case 'prepare/cancel':
      return prepare(ctx, d, path.split('/')[1]);
    case 'commit':
    case 'actions/status':
      return execute(ctx, d, path === 'actions/status');
    case 'confirmation/resend':
      return resend(ctx, d);
    case 'staff-requests':
      return callback(ctx, d);
    default:
      throw Error('Unknown operation');
  }
}
