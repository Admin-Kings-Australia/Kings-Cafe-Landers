import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { copyBook } from '../book-backup.mjs';
import { voiceConfig } from '../voice-http.mjs';
import { prefix, spec, operations } from '../voice-contract.mjs';
import { fixture, dinner, breakfast, access, approval, guest, randomSecret } from './rehearsal.mjs';
import { Validator } from '@seriousme/openapi-schema-validator';

test('OpenAPI 3.1 matches runtime validation and all ten unique operation IDs', async () => {
  const file = JSON.parse(readFileSync(new URL('../reservations.openapi.json', import.meta.url)));
  assert.deepEqual(file, spec);
  const v = await new Validator().validate(file);
  assert.equal(v.valid, true);
  assert.equal(new Set(operations).size, 10);
  for (const [path, definition] of Object.entries(spec.paths)) {
    assert.ok(path.startsWith(prefix));
    assert.equal(definition.post.requestBody.content['application/json'].schema.additionalProperties, false);
  }
});

test('safe callback retry over restart, staff resolution and exceptions stay venue scoped', async (t) => {
  const f = await fixture(t);
  const r = { ...dinner, reason: 'group', guests: 18, callback_phone: '+1 202 555 0123', permission: true };
  await f.voice('staff-requests', { ...r, permission: false }, 400);
  await f.voice('staff-requests', { ...r, staff_notes: 'test' }, 400);
  await f.voice('staff-requests', { ...r, callback_phone: '0000' }, 400);
  const request = await f.voice('staff-requests', r);
  assert.equal(request.state, 'open');
  f.restart();
  assert.equal((await f.voice('staff-requests', r)).ticket, request.ticket);
  assert.equal((await f.raw('/api/bookings')).code, 401);
  const daily = await f.staff('/api/bookings?date=' + dinner.date + '&venue=steakhouse');
  assert.equal(daily.body.tasks.length, 1);
  assert.equal(daily.body.tasks[0].phone, '+12025550123');
  assert.equal(daily.body.bookings.length, 0);
  assert.equal((await f.staff('/api/bookings?venue=cafe')).body.tasks.length, 0);
  const path = '/api/callbacks/' + request.ticket + '?venue=';
  assert.equal((await f.staff(path + 'cafe', { state: 'resolved' })).code, 404);
  assert.equal((await f.staff(path + 'steakhouse', { state: 'resolved' })).code, 200);
  assert.equal((await f.voice('staff-requests', r)).state, 'resolved');
  assert.equal(f.store.overview(f.venue).tasks[0].resolved, f.now);
  const assets = await f.raw('/bookings/app.js');
  assert.match(assets.body, /escape\(t.phone\)/);
  assert.match(assets.body, /escape\(b.notes/);
  assert.match(assets.body, /escape\(e.action\)/);
  assert.match((await f.raw('/bookings')).body, /Staff follow-up/);
  f.db.exec(
    "CREATE TRIGGER fail_ticket BEFORE INSERT ON callbacks BEGIN SELECT RAISE(ABORT,'private failure'); END;"
  );
  assert.equal((await f.voice('staff-requests', { ...r, reason: 'other' }, 503)).ticket, undefined);
});

test('credential scope, channel isolation, disabled switch, strict JSON, caller and request limits', async (t) => {
  const f = await fixture(t);
  const read = (h, code = 403) => f.voice('availability', dinner, code, h);
  await read({ authorization: 'Bearer ' + randomSecret() }, 401);
  for (const h of [
    { 'x-current-agent-id': 'transferred' },
    { 'x-agent-id': 'other' },
    { 'x-conversation-id': '' },
    { 'x-agent-turns': '-1' },
    { origin: f.origin },
    { cookie: 'test' },
  ])
    await read(h);
  await read({ 'content-type': 'text/plain' }, 415);
  await f.voice('availability', { ...dinner, str: 'x'.repeat(16500) }, 413);
  await f.voice('prepare/create', { ...guest, ...(await f.slot()), permission: true, source: 'Staff' }, 400);
  await f.voice(
    'prepare/create',
    { ...guest, ...(await f.slot()), permission: true, email: 'a@a.invalid,b@b.invalid' },
    400
  );
  const a = await f.create();
  await f.approve();
  f.config.writes = false;
  assert.equal((await f.voice('commit', approval(a))).result, 'staff_required');
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
  const c = f.config.credentials[0];
  c.operations = ['check_availability'];
  c.venues = ['cafe'];
  await read({});
  f.venue = 'cafe';
  assert.equal((await f.voice('availability', breakfast)).result, 'available');
  await f.voice('actions/status', { action_id: a.action_id }, 403);
  const off = await fixture(t, { disabled: true });
  await off.voice('availability', dinner, 404);
  await off.web();
  assert.equal(
    (await off.staff('/api/bookings?venue=steakhouse&date=' + dinner.date)).body.bookings.length,
    1
  );
  const limited = await fixture(t);
  const req = { purpose: 'check', permission: true, reference: 'K2222222' };
  for (let i = 0; i < 16; i++) await limited.voice('lookup/start', req);
  limited.restart();
  await limited.voice('lookup/start', req, 429);
  limited.now += 900001;
  await limited.voice('lookup/start', req);
});

test('migration, integrity checked restore, restart, credential and database environment fences', async (t) => {
  const f = await fixture(t);
  const saved = await f.commit(await f.create());
  const backup = join(f.folder, 'copy.sqlite'),
    restored = join(f.folder, 'restore.sqlite');
  assert.equal(copyBook(f.path, backup), 1);
  assert.throws(() => copyBook(f.path, backup));
  assert.equal(copyBook(backup, restored), 1);
  assert.throws(() => openStore(restored, { environment: 'production' }), /mismatch/);
  const reopened = openStore(restored, { environment: 'test', clock: () => f.now });
  assert.equal(reopened.list(dinner.date, 'steakhouse')[0].reference, saved.booking.reference);
  assert.equal(reopened.db.prepare('SELECT count(*) n FROM voice_receipts').get().n, 1);
  assert.equal(reopened.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  reopened.db.close();
  assert.throws(() => voiceConfig({ ...f.env, NODE_ENV: 'production' }, 'production'));
  const old = join(f.folder, 'legacy.sqlite');
  const legacy = new DatabaseSync(old);
  legacy.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY,email TEXT,phone TEXT,UNIQUE(email,phone));
    CREATE TABLE bookings(id TEXT PRIMARY KEY,customer_id TEXT,name TEXT,date TEXT,time TEXT,guests INTEGER,
    notes TEXT,staff_notes TEXT,status TEXT,attribution TEXT,created_at TEXT,version INTEGER,request_key TEXT UNIQUE,
    payload_hash TEXT,venue TEXT,service TEXT);
    CREATE TABLE booking_mail(booking_id TEXT,kind TEXT,due INTEGER,expires INTEGER,next_try INTEGER,attempts INTEGER,
      state TEXT, PRIMARY KEY(booking_id,kind));
    INSERT INTO customers VALUES('c','old@example.invalid','+61491570006');
    INSERT INTO bookings VALUES('b','c','Old','2027-01-09','18:30',4,'','','confirmed','{}','2027-01-01',2,
      'k','h','steakhouse','dinner');
    INSERT INTO booking_mail VALUES('b','confirmed',1,2,3,4,'sent');`);
  legacy.close();
  assert.throws(() => openStore(old, { environment: 'staging' }), /mismatch/);
  const upgraded = openStore(old, { clock: () => f.now });
  assert.match(upgraded.operations.get('b').reference, /^K/);
  assert.equal(
    upgraded.db.prepare("SELECT attempts FROM booking_mail WHERE kind='confirmed'").get().attempts,
    4
  );
  upgraded.db.close();
  const folder = join(f.folder, 'backups');
  const snapshot = join(
    folder,
    readdirSync(folder).find((x) => x.startsWith('before-voice-'))
  );
  const rolled = join(f.folder, 'rolled-back.sqlite');
  copyBook(snapshot, rolled);
  const original = new DatabaseSync(rolled, { readOnly: true });
  assert.ok(
    !original
      .prepare('PRAGMA table_info(bookings)')
      .all()
      .some((x) => x.name === 'reference')
  );
  assert.deepEqual(
    { ...original.prepare('SELECT state,attempts FROM booking_mail').get() },
    { state: 'sent', attempts: 4 }
  );
  original.close();
});

test('transaction abort preserves the original and all reminders, status permits only exact retry', async (t) => {
  const f = await fixture(t);
  const web = await f.web();
  const b = await f.lookup(web.reference, 'cancel');
  const a = await f.voice('prepare/cancel', access(b));
  await f.approve();
  const rows = () => f.db.prepare('SELECT * FROM booking_mail').all();
  const prior = rows();
  f.db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON voice_receipts BEGIN SELECT RAISE(ABORT,'private error'); END;"
  );
  const error = await f.voice('commit', approval(a), 503);
  assert.equal(error.retry, 'status_only');
  assert.equal(f.store.operations.get(web.id).version, 1);
  assert.deepEqual(rows(), prior);
  assert.equal((await f.voice('actions/status', { action_id: a.action_id })).retry, 'same_action');
  f.db.exec('DROP TRIGGER fail_receipt');
  assert.equal((await f.voice('commit', approval(a))).result, 'cancelled');
});

test('delayed provider acceptance cannot mark newer mail sent, and ambiguous failure remains visible', async (t) => {
  const f = await fixture(t);
  const web = await f.web();
  let release, started;
  const wait = new Promise((done) => (release = done));
  const pending = new Promise((done) => (started = done));
  f.transport = async () => {
    started();
    await wait;
  };
  const dispatch = f.flush();
  await pending;
  const patch = await f.staff('/api/bookings/' + web.id + '?venue=steakhouse', {
    status: 'cancelled',
    version: 1,
    staff_notes: 'Private',
  });
  assert.equal(patch.code, 200);
  assert.equal(f.store.overview(f.venue).exceptions[0].state, 'uncertain');
  f.transport = async () => {
    throw Error('ambiguous response');
  };
  release();
  await dispatch;
  const states = Object.fromEntries(
    f.db
      .prepare('SELECT kind,state FROM booking_mail')
      .all()
      .map((x) => [x.kind, x.state])
  );
  assert.equal(states.confirmed, 'accepted_obsolete');
  assert.equal(states.cancellation_receipt, 'uncertain');
  assert.equal(states.twoHours, 'skipped');
  f.restart();
  f.transport = null;
  await f.flush();
  assert.equal(f.inbox.length, 0);
  assert.equal(f.store.overview(f.venue).exceptions.length, 2);
  assert.equal(f.store.list(dinner.date, f.venue).length, 1);
});

test('bounded mail retries, a missed confirmation does not block reminders', async (t) => {
  const f = await fixture(t);
  await f.web();
  let calls = 0;
  f.transport = async () => {
    calls++;
    throw Object.assign(Error(), { responseCode: 451 });
  };
  for (let i = 0; i < 6; i++) {
    await f.flush();
    f.now += 60 * 60 * 1000;
  }
  assert.equal(calls, 5);
  assert.equal(f.store.overview(f.venue).exceptions[0].state, 'failed');
  f.now = Date.parse('2027-01-08T18:30:00+10:00');
  f.transport = null;
  f.restart();
  await f.flush();
  assert.equal(f.inbox.length, 1);
  assert.match(f.inbox[0].subject, /tomorrow/);
});

test('a second move, closures at commit and restart retain only eligible current reminders', async (t) => {
  const f = await fixture(t);
  const b = await f.web();
  const ids = new Set();
  for (const time of ['19:30', '20:00', '19:30']) {
    const book = await f.lookup(b.reference);
    const params = access(book);
    const slot = await f.slot({ ...params, ...dinner, time });
    const proposal = await f.voice('prepare/change', { ...params, ...slot });
    await f.approve();
    if (ids.size === 2)
      f.store.operations.policies.steakhouse = {
        ...f.store.operations.policies.steakhouse,
        blocks: [{ date: dinner.date, time }],
      };
    const done = await f.voice('commit', approval(proposal));
    if (ids.size === 2) {
      assert.equal(done.result, 'conflict');
      break;
    }
    assert.equal(done.result, 'changed');
    await f.flush();
    ids.add(f.inbox.at(-1).headers['Resend-Idempotency-Key']);
    f.restart();
  }
  assert.equal(ids.size, 2);
  f.restart();
  const pending = f.db.prepare("SELECT * FROM booking_mail WHERE state='waiting'").all();
  assert.equal(pending.length, 2);
  assert.ok(pending.every((x) => x.revision === 3));
  assert.equal(f.store.operations.get(b.id).time, '20:00');
});

test('all builder examples match their schemas including invalid requests', async () => {
  const { endpoints, validateResponse } = await import('../voice-contract.mjs');
  const examples = JSON.parse(readFileSync(new URL('../voice-examples.json', import.meta.url)));
  assert.equal(new Set(examples.map((e) => e.operationId)).size, 10);
  for (const sample of examples) {
    const endpoint = [...endpoints.values()].find((x) => x.operation === sample.operationId);
    assert.equal(endpoint.validate(sample.request), sample.http !== 400, sample.operationId);
    assert.ok(validateResponse(sample.response));
  }
});

test('phone workflow only offers commit for an uninterrupted later affirmative turn with unchanged scope', async (t) => {
  const { readbackGate } = await import('./turn-gate.mjs');
  const f = await fixture(t);
  const a = await f.create();
  const context = { call: f.call, venue: f.venue, turn: f.turn, action_id: a.action_id };
  const complete = { ...context, type: 'readback_completed' };
  const yes = { ...context, type: 'explicit_yes', turn: f.turn + 1 };
  await f.approve();
  for (const event of [
    { turn: context.turn },
    { call: 'other' },
    { venue: 'cafe' },
    { action_id: 'different' },
    ...['silence', 'no', 'maybe', 'correction', 'disconnect', 'interruption'].map((type) => ({ type })),
  ]) {
    const gate = readbackGate(a, context);
    gate(complete);
    assert.equal(gate({ ...yes, ...event }), undefined);
    assert.equal(gate(yes), undefined);
  }
  const stopped = readbackGate(a, context);
  stopped({ ...complete, type: 'interruption' });
  stopped(complete);
  assert.equal(stopped(yes), undefined);
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
  const gate = readbackGate(a, context);
  gate(complete);
  assert.equal((await f.voice('commit', gate(yes))).result, 'confirmed');
  assert.equal(gate(yes), undefined);
});

test('café cover budget shared by the form, staff and voice with exact release and reinstatement checks', async (t) => {
  const f = await fixture(t);
  f.venue = 'cafe';
  const saved = await f.commit(await f.create(breakfast));
  const b = await f.web({ name: 'Second', guests: 5 });
  assert.equal((await f.voice('availability', { ...breakfast, guests: 1 })).result, 'unavailable');
  await f.web({ name: 'Third', guests: 1 }, 409);
  const status = (status, version) => f.store.update(b.id, { status, staff_notes: '', version }, f.venue);
  status('arrived', 1);
  status('pending', 2);
  assert.equal((await f.voice('availability', { ...breakfast, guests: 1 })).result, 'unavailable');
  status('no_show', 3);
  const a = await f.create({ ...breakfast, guests: 5 }, { name: 'Third', email: 'third@example.invalid' });
  assert.equal((await f.commit(a)).result, 'confirmed');
  assert.throws(() => status('confirmed', 4));
  assert.equal((await f.lookup(saved.booking.reference, 'check')).booking.status, 'confirmed');
});

test('short-lived slots, protected bookings and purpose changes cannot be bypassed', async (t) => {
  const f = await fixture(t);
  const slot = await f.slot();
  const details = { ...slot, ...guest, permission: true };
  assert.equal((await f.voice('prepare/create', { ...details, venue: 'cafe' })).result, 'expired');
  f.now += 300001;
  assert.equal((await f.voice('prepare/create', details)).result, 'expired');
  const web = await f.web();
  const verified = await f.lookup(web.reference);
  await f.voice('prepare/change', { ...access(verified), phone: '+61491570007' }, 400);
  await f.voice('prepare/change', { ...access(verified), staff_notes: 'test' }, 400);
  await f.voice('prepare/change', { ...access(verified), guests: 5 }, 400);
  await f.voice('prepare/change', { ...access(verified), time: '20:00' }, 400);
  const revised = await f.lookup(web.reference, 'cancel');
  assert.equal((await f.voice('prepare/change', { ...access(verified), name: 'Other' })).result, 'expired');
  f.store.update(web.id, { version: 1, status: 'arrived', staff_notes: 'Private' }, f.venue);
  assert.equal((await f.voice('prepare/cancel', access(revised))).result, 'conflict');
  f.call = 'fresh_call';
  const seated = await f.lookup(web.reference, 'cancel');
  assert.deepEqual(seated.allowed_actions, ['check']);
  assert.equal((await f.voice('prepare/cancel', access(seated))).result, 'staff_required');
});

test('unknown and processing statuses do not mutate or re-submit a booking', async (t) => {
  const f = await fixture(t);
  const a = await f.create();
  const status = () => f.voice('actions/status', { action_id: a.action_id });
  f.db.prepare("UPDATE voice_actions SET state='processing' WHERE id=?").run(a.action_id);
  assert.equal((await status()).state, 'processing');
  assert.equal((await f.voice('commit', approval(a))).result, 'outcome_unknown');
  f.db.prepare("UPDATE voice_actions SET state='committed' WHERE id=?").run(a.action_id);
  assert.equal((await status()).state, 'unknown');
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
});

test('plaintext and spoofed proxy headers rejected before any slot issues', async (t) => {
  const { Readable } = await import('node:stream');
  const { voiceHandler } = await import('../voice-http.mjs');
  const f = await fixture(t);
  const handle = voiceHandler(f.store, f.config, false);
  const req = Object.assign(Readable.from([]), {
    method: 'POST',
    socket: {},
    headers: { 'x-forwarded-proto': 'https' },
  });
  const code = await handle(
    req,
    {},
    new URL(f.origin + prefix + 'availability'),
    {},
    (status) => status,
    () => false
  );
  assert.equal(code, 403);
  assert.equal(f.db.prepare('SELECT count(*) n FROM voice_slots').get().n, 0);
});

test('an invalid correction or venue change revokes an otherwise approved action', async (t) => {
  const f = await fixture(t);
  const a = await f.create();
  await f.approve();
  await f.voice('prepare/create', { ...guest, name: 'Corrected' }, 400);
  assert.equal((await f.voice('commit', approval(a))).result, 'expired');
  const b = await f.create();
  await f.approve();
  await f.voice('availability', { ...breakfast, venue: 'cafe' });
  assert.equal((await f.voice('commit', approval(b))).result, 'expired');
  assert.equal(f.store.list(dinner.date, f.venue).length, 0);
});

test('delayed sends are suppressed at a shared destination without leaking a match', async (t) => {
  const f = await fixture(t);
  const { reference } = await f.web();
  for (let i = 0; i < 10; i++) {
    f.call = 'destination_' + i;
    assert.equal(
      (await f.voice('lookup/start', { reference, permission: true, purpose: 'check' })).result,
      'verification_pending'
    );
  }
  await f.flush();
  assert.equal(f.inbox.filter((m) => m.text.includes('reservation-approval')).length, 8);
  for (const row of f.db.prepare('SELECT * FROM approvals').all())
    assert.ok(!f.inbox.some((m) => m.text.includes(row.digest)));
});
