import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, guest, breakfast, dinner, access, approval } from './rehearsal.mjs';

for (const venue of ['steakhouse', 'cafe'])
  test(venue + ' HTTPS booking, saved receipt, sender and shared staff totals', async (t) => {
    const f = await fixture(t);
    f.venue = venue;
    const visit = venue === 'cafe' ? breakfast : dinner;
    const a = await f.create(visit, { guest_requests: '<chair> if possible' });
    assert.equal(f.store.list(visit.date, venue).length, 0);
    assert.match(a.readback, /Saturday,? 9 January 2027/);
    const saved = await f.commit(a);
    assert.equal(saved.result, 'confirmed');
    assert.equal(saved.booking.status, 'confirmed');
    assert.equal(saved.notification.state, 'queued');
    const daily = await f.staff('/api/bookings?date=' + visit.date + '&venue=' + venue);
    assert.equal(daily.body.bookings.length, 1);
    const [b] = daily.body.bookings;
    assert.equal(b.reference, saved.booking.reference);
    assert.equal(b.source, 'Phone');
    assert.equal(b.events.length, 1);
    assert.equal(f.store.history(b.customer_id).length, 1);
    assert.equal(daily.body.calendar[0].total, 1);
    assert.equal(daily.body.policy.maxGuests, venue === 'cafe' ? 6 : 14);
    await f.flush();
    assert.equal(f.inbox.length, 2);
    assert.ok(f.inbox[1].text.includes(b.reference));
    assert.equal(
      f.inbox[1].from.address,
      venue === 'cafe' ? 'info@kingsaustralia.com' : 'bookings@kingssteaksandseafood.com.au'
    );
    if (venue === 'steakhouse') assert.match(f.inbox[1].html, /&lt;chair&gt;/);
    const reminders = f.db
      .prepare("SELECT kind FROM booking_mail WHERE state='waiting' ORDER BY due")
      .all()
      .map((x) => x.kind);
    assert.deepEqual(
      reminders,
      venue === 'cafe' ? ['threeDays', 'oneDay', 'evening', 'threeHours'] : ['oneDay', 'twoHours']
    );
    await f.web({}, 409);
    const checked = await f.lookup(b.reference, 'check');
    assert.deepEqual(checked.booking, saved.booking);
    assert.deepEqual(checked.allowed_actions, ['check']);
    assert.equal((await f.voice('prepare/cancel', access(checked))).result, 'expired');
  });

test('website to phone, lunch to dinner, requests, resend and cancellation', async (t) => {
  const f = await fixture(t);
  const web = await f.web({ time: '13:00', notes: 'Window', attribution: { campaign: 'web' } });
  f.store.update(web.id, { status: 'confirmed', staff_notes: 'Private', version: 1 }, f.venue);
  const original = f.store.operations.get(web.id);
  const b = await f.lookup(web.reference);
  const next = { ...dinner, date: '2027-01-10', guests: 6, ...access(b) };
  const move = await f.voice('prepare/change', {
    ...access(b),
    ...(await f.slot(next)),
    name: 'Al Example',
    request_mode: 'add',
    guest_requests: 'Quiet',
  });
  assert.equal(move.before.service, 'lunch');
  assert.equal(move.after.service, 'dinner');
  const saved = await f.commit(move);
  assert.equal(saved.result, 'changed');
  assert.equal(saved.booking.status, 'confirmed');
  assert.equal(saved.booking.version, 3);
  const updated = f.store.operations.get(web.id);
  for (const key of ['reference', 'customer_id', 'staff_notes', 'created_at', 'source', 'attribution'])
    assert.equal(updated[key], original[key]);
  assert.equal(updated.notes, 'Window\nQuiet');
  assert.equal(updated.name, 'Al Example');
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
  assert.equal(f.store.list(next.date, f.venue)[0].events.length, 3);
  assert.equal(f.store.calendar(next.date, f.venue)[0].date, next.date);
  assert.equal(f.store.received('2027-01-02', '2027-01-02', 1, f.venue).rows[0].date, next.date);
  await f.flush();
  assert.match(f.inbox.at(-1).text, /13:00.*\n\n.*18:30/);
  const waiting = () =>
    f.db.prepare("SELECT * FROM booking_mail WHERE state='waiting' AND kind IN ('oneDay','twoHours')").all();
  const reminders = waiting();
  assert.equal(reminders.length, 2);
  const notes = await f.lookup(web.reference);
  const clear = await f.voice('prepare/change', { ...access(notes), request_mode: 'clear' });
  await f.commit(clear);
  await f.flush();
  assert.equal(f.store.operations.get(web.id).notes, '');
  assert.deepEqual(waiting(), reminders);
  const resend = await f.lookup(web.reference, 'resend');
  const request = { ...access(resend), requested: true };
  await f.voice('confirmation/resend', { ...request, email: guest.email }, 400);
  await f.voice('confirmation/resend', request);
  await f.voice('confirmation/resend', request);
  await f.flush();
  assert.equal(f.db.prepare("SELECT count(*) n FROM booking_mail WHERE kind='resend'").get().n, 1);
  assert.deepEqual(waiting(), reminders);
  f.now = reminders.find((x) => x.kind === 'oneDay').due;
  await f.flush();
  const cancel = await f.lookup(web.reference, 'cancel');
  const proposal = await f.voice('prepare/cancel', access(cancel));
  assert.match(proposal.readback, /Shall I cancel this booking\?/);
  assert.equal(f.store.operations.get(web.id).status, 'confirmed');
  const done = await f.commit(proposal);
  assert.equal(done.result, 'cancelled');
  assert.equal(done.notification.kind, 'cancellation_receipt');
  assert.equal((await f.voice('commit', approval(proposal))).replayed, true);
  f.restart();
  await f.flush();
  assert.match(f.inbox.at(-1).subject, /cancelled/);
  assert.equal(waiting().length, 0);
  const again = await f.lookup(web.reference, 'cancel');
  assert.equal((await f.voice('prepare/cancel', access(again))).result, 'already_cancelled');
});

test('Brisbane midnight, real dates, approved covers, fixtures for holidays, blocks, lead time and horizon', async (t) => {
  const f = await fixture(t);
  const check = async (extra) => (await f.voice('availability', { ...dinner, ...extra })).result;
  for (const bad of [
    { date: '2027-02-29' },
    { date: 'tomorrow' },
    { time: '7pm' },
    { guests: 1.5 },
    { guests: 0 },
    { venue: undefined },
    { venue: 'lunch' },
    { adults: 3 },
  ])
    await f.voice('availability', { ...dinner, ...bad }, 400);
  assert.equal(await check({ date: '2027-04-03' }), 'clarification_required');
  assert.equal(await check({ guests: 14 }), 'available');
  assert.equal(await check({ guests: 13 + 2 }), 'staff_required');
  for (const time of ['12:30', '21:00', '18:15']) assert.equal(await check({ time }), 'closed');
  f.now = Date.parse('2027-01-02T13:59:59.999Z');
  assert.equal(await check({ date: '2027-01-02' }), 'closed');
  f.now++;
  assert.equal(await check({ date: '2027-01-02' }), 'clarification_required');
  f.venue = 'cafe';
  assert.equal(await check({ ...breakfast, guests: 100 }), 'staff_required');
  await f.web({ guests: 100 }, 422);
  assert.equal(await check({ time: '12:00' }), 'closed');
  assert.equal(await check({ time: '11:30' }), 'available');
  assert.equal(await check({ ...breakfast, date: '2027-01-22' }), 'clarification_required');
  const holiday = await f.voice('availability', { ...breakfast, date: '2027-01-12' });
  assert.equal(holiday.result, 'closed');
  assert.equal(holiday.alternatives.length, 3);
  assert.ok(holiday.alternatives.every((s) => s.date !== '2027-01-12'));
  assert.equal(await check({ date: '2027-01-10', time: '09:00' }), 'closed');
  f.now = Date.parse('2027-01-09T09:15:00+10:00');
  assert.equal(await check(breakfast), 'available');
  f.now++;
  assert.equal(await check(breakfast), 'closed');
  await f.web({}, 409);
});

test('unapproved cafe limits keep website intact and prohibit voice capacity changes', async (t) => {
  const f = await fixture(t, { cafe: null });
  f.venue = 'cafe';
  const b = await f.web({ guests: 100 });
  assert.equal(b.status, 'confirmed');
  assert.equal((await f.voice('availability', breakfast)).result, 'staff_required');
  const slot_id = 's'.repeat(32);
  assert.equal(
    (await f.voice('prepare/create', { slot_id, guests: 4, ...guest, permission: true })).result,
    'staff_required'
  );
  const checked = await f.lookup(b.reference);
  assert.equal(
    (await f.voice('prepare/change', { ...access(checked), guests: 5, slot_id })).result,
    'staff_required'
  );
  const note = await f.voice('prepare/change', {
    ...access(checked),
    request_mode: 'add',
    guest_requests: 'Pram',
  });
  assert.equal((await f.commit(note)).result, 'changed');
});

test('neutral verification on absent, shared, denied, wrong venue, expired or reused links and isolated cross-call handles', async (t) => {
  const f = await fixture(t);
  const a = await f.web();
  await f.web({ email: 'family@example.invalid' });
  const start = (data) =>
    f.voice('lookup/start', { purpose: 'cancel', permission: true, ...data }, 200, {
      'x-caller-id': '+61491570007',
    });
  const lookup = (lookup_id) => f.voice('lookup/result', { lookup_id });
  const unknown = await start({ reference: 'K2222222' });
  const other = await start({ venue: 'cafe', reference: a.reference });
  const legacy = { phone: guest.phone, name: guest.name, date: dinner.date, time: dinner.time };
  const ambiguous = await start(legacy);
  await f.flush();
  assert.equal(f.inbox.length, 2);
  const denied = await start({ reference: a.reference });
  for (const body of [unknown, other, ambiguous, denied]) {
    assert.equal(body.result, 'verification_pending');
    assert.deepEqual(Object.keys(body).sort(), [
      'lookup_id',
      'next_step',
      'result',
      'retry',
      'sentence',
      'trace',
      'venue',
    ]);
    assert.equal(body.sentence, unknown.sentence);
  }
  assert.equal((await start({ reference: a.reference })).lookup_id, denied.lookup_id);
  const link = await f.link();
  assert.equal(f.inbox.length, 3);
  assert.equal(f.inbox.at(-1).to.address, guest.email);
  const page = await f.raw('/reservation-approval');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.doesNotMatch(page.body, /Alex|K2222222/);
  assert.equal((await f.decide(link, 'review')).state, 'review');
  assert.equal((await lookup(denied.lookup_id)).result, 'verification_pending');
  assert.equal((await f.decide(link, 'deny')).state, 'denied');
  assert.equal((await f.decide(link)).state, 'unavailable');
  assert.equal((await lookup(denied.lookup_id)).result, 'verification_pending');
  f.call = 'another';
  const expiry = await start({ reference: a.reference });
  const stale = await f.link();
  f.now += 600001;
  assert.equal((await f.decide(stale)).state, 'unavailable');
  assert.equal((await lookup(expiry.lookup_id)).result, 'expired');
  const verified = await f.lookup(a.reference, 'cancel');
  assert.equal((await f.decide(await f.link())).state, 'unavailable');
  assert.equal((await f.voice('prepare/cancel', { ...access(verified), venue: 'cafe' })).result, 'expired');
  f.call = 'other';
  assert.equal((await f.voice('prepare/cancel', access(verified))).result, 'expired');
  assert.equal(
    (
      await f.voice('staff-requests', {
        reason: 'other',
        permission: true,
        callback_phone: guest.phone,
        booking_handle: verified.booking_handle,
      })
    ).result,
    'expired'
  );
  assert.equal(f.db.prepare('SELECT count(*) n FROM callbacks').get().n, 0);
  assert.doesNotMatch(
    JSON.stringify(f.db.prepare('SELECT * FROM voice_audit').all()),
    /Alex|491570006|example.invalid/
  );
});

test('legacy name and phone with time select exactly one booking from a family', async (t) => {
  const f = await fixture(t);
  const b = await f.web();
  await f.web({ time: '19:00', email: 'family@example.invalid' });
  const data = {
    name: guest.name,
    phone: guest.phone,
    date: dinner.date,
    permission: true,
    purpose: 'check',
  };
  await f.voice('lookup/start', data);
  await f.flush();
  assert.equal(f.inbox.length, 2);
  const { lookup_id } = await f.voice('lookup/start', { ...data, time: dinner.time });
  await f.approve();
  const verified = await f.voice('lookup/result', { lookup_id });
  assert.equal(verified.booking.reference, b.reference);
  assert.deepEqual((await f.voice('lookup/result', { lookup_id })).booking, verified.booking);
  assert.equal(f.store.operations.get(b.id).version, 1);
});

test('consent gate, interrupted calls, immutable payload, stale slots, superseded and denied proposals', async (t) => {
  const f = await fixture(t);
  const slot = await f.slot();
  const prepare = (extra) => f.voice('prepare/create', { ...guest, ...slot, permission: true, ...extra });
  f.call = 'other';
  assert.equal((await prepare()).result, 'expired');
  f.call = 'another';
  const a = await f.create();
  assert.equal((await f.voice('commit', approval(a))).result, 'approval_required');
  const link = await f.link();
  await f.decide(link);
  assert.equal((await f.voice('commit', approval(a))).result, 'approval_required');
  await f.voice('commit', { action_id: a.action_id }, 400);
  await f.voice('commit', { ...approval(a), caller_confirmed: false }, 400);
  await f.voice('commit', { ...approval(a), guests: 4 }, 400);
  assert.equal((await f.voice('commit', { ...approval(a), action_id: 'q'.repeat(32) })).state, 'unknown');
  f.turn++;
  const b = await f.create(dinner, { name: 'Alex Revised' });
  assert.equal((await f.voice('commit', approval(a))).result, 'expired');
  await f.decide(await f.link(), 'deny');
  assert.equal((await f.voice('commit', approval(b))).state, 'failed');
  const dropped = await f.create();
  await f.approve();
  f.now += 300001;
  assert.equal((await f.voice('commit', approval(dropped))).result, 'expired');
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM booking_mail WHERE kind!='verification'").get().n, 0);
});

test('last seats, exclude original exactly once, staff version conflict and saved original', async (t) => {
  const f = await fixture(t);
  const web = await f.web();
  for (const [i, n] of [14, 14, 14, 4].entries())
    await f.web({ guests: n, email: 'x' + i + '@example.invalid', name: 'Other ' + i });
  assert.equal((await f.voice('availability', dinner)).result, 'unavailable');
  const b = await f.lookup(web.reference);
  const smaller = await f.slot({ ...dinner, guests: 3, ...access(b) });
  assert.equal((await f.voice('availability', { ...dinner, guests: 5, ...access(b) })).result, 'unavailable');
  assert.equal(
    (await f.voice('prepare/change', { ...access(b), ...smaller, guests: 2 })).result,
    'clarification_required'
  );
  const resize = await f.voice('prepare/change', { ...access(b), ...smaller });
  assert.equal((await f.commit(resize)).booking.guests, 3);
  const next = await f.lookup(web.reference);
  const target = { ...dinner, date: '2027-01-10', time: '19:00', guests: 6 };
  const a = await f.voice('prepare/change', {
    ...access(next),
    ...(await f.slot({ ...target, ...access(next) })),
  });
  await f.approve();
  const before = f.store.operations.get(web.id);
  const jobs = () => f.db.prepare('SELECT * FROM booking_mail WHERE booking_id=?').all(web.id);
  const prior = jobs();
  await Promise.all([14, 14, 14, 4].map((n, i) => f.web({ ...target, guests: n, name: 'Other ' + i })));
  const failed = await f.voice('commit', approval(a));
  assert.equal(failed.result, 'conflict');
  assert.equal(failed.original_unchanged, true);
  assert.equal(failed.alternatives.length, 3);
  assert.deepEqual(f.store.operations.get(web.id), before);
  assert.deepEqual(jobs(), prior);
  const conflict = await f.voice('prepare/change', { ...access(next), name: 'Name Change' });
  await f.approve();
  const staff = await f.staff('/api/bookings/' + web.id + '?venue=steakhouse', {
    version: 2,
    status: 'confirmed',
    staff_notes: 'Private',
  });
  assert.equal(staff.code, 200);
  assert.equal((await f.voice('commit', approval(conflict))).result, 'conflict');
  assert.equal(f.store.operations.get(web.id).staff_notes, 'Private');
  assert.equal(f.store.operations.get(web.id).name, guest.name);
});

test('commit race and restart recover one receipt, report a later change without leaking state', async (t) => {
  const f = await fixture(t);
  const a = await f.create();
  await f.approve();
  const status = () => f.voice('actions/status', { action_id: a.action_id });
  assert.equal((await status()).state, 'prepared');
  const commits = await Promise.all(Array.from({ length: 4 }, () => f.voice('commit', approval(a))));
  assert.equal(commits.filter((x) => !x.replayed).length, 1);
  f.restart();
  f.now += 600000;
  const saved = await status();
  assert.equal(saved.state, 'committed');
  assert.equal((await f.voice('commit', approval(a))).replayed, true);
  await f.voice('commit', { ...approval(a), name: 'Other' }, 400);
  for (const table of ['voice_receipts', 'booking_events', 'bookings', 'customers'])
    assert.equal(f.db.prepare('SELECT count(*) n FROM ' + table).get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM booking_mail WHERE kind='confirmed'").get().n, 1);
  const [b] = f.store.list(dinner.date, f.venue);
  f.store.update(b.id, { version: 1, status: 'arrived', staff_notes: '' }, f.venue);
  const changed = await status();
  assert.equal(changed.current_changed, true);
  assert.equal(changed.booking.status, 'confirmed');
  assert.equal(changed.next_step, 'verify_current');
  f.call = 'intruder';
  assert.equal((await status()).state, 'unknown');
  assert.equal((await f.voice('commit', approval(a))).booking, undefined);
});

test('race website against phone, no overbooking and no duplicate across calls', async (t) => {
  const f = await fixture(t);
  for (const [i, n] of [14, 14, 14, 4].entries()) await f.web({ name: 'Other ' + i, guests: n });
  const a = await f.create();
  await f.approve();
  const [web, phone] = await Promise.all([
    f.raw(
      '/api/venues/steakhouse/bookings',
      { ...dinner, ...guest, name: 'Last' },
      { 'idempotency-key': 'web-last-seat-2027' }
    ),
    f.voice('commit', approval(a)),
  ]);
  assert.ok(
    (web.code === 201 && phone.result === 'conflict') || (web.code === 409 && phone.result === 'confirmed')
  );
  assert.equal(
    f.store.list(dinner.date, f.venue).reduce((n, b) => n + b.guests, 0),
    50
  );
  await f.web({ time: '15:00' });
  f.call = 'second_call';
  const slot = await f.slot({ ...dinner, time: '15:00' });
  assert.equal(
    (await f.voice('prepare/create', { ...slot, ...guest, permission: true })).result,
    'possible_duplicate'
  );
  await f.create({ ...dinner, time: '20:30' });
});
