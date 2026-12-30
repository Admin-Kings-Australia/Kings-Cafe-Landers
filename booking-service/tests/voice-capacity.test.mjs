import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, dinner, breakfast, liveBreakfast, access, approval } from './rehearsal.mjs';
import { peakCovers } from '../venues.mjs';
import { voiceConfig } from '../voice-http.mjs';
import { digest } from '../voice-approval.mjs';

test('two hours checks the peak, including later arrivals and simultaneous departures, without double-counting', () => {
  const rows = [
    { time: '13:00', covers: 35 },
    { time: '15:00', covers: 40 },
    { time: '15:30', covers: 10 },
  ];
  const peak = peakCovers(rows, 120);
  assert.equal(peak(13 * 60), 35);
  assert.equal(peak(13 * 60 + 30), 40);
  assert.equal(peak(14 * 60), 50);
  assert.equal(peak(17 * 60), 10);
  assert.equal(peak(17 * 60 + 30), 0);
  for (let minute = 660; minute < 1320; minute += 5) {
    const expected = Math.max(
      ...Array.from({ length: 120 }, (_, offset) =>
        rows.reduce((total, row) => {
          const start = Number(row.time.slice(0, 2)) * 60 + Number(row.time.slice(3));
          return total + (start <= minute + offset && minute + offset < start + 120 ? row.covers : 0);
        }, 0)
      )
    );
    assert.equal(peak(minute), expected);
  }
});

test('one dining room: breakfast overlaps lunch until the exact 120-minute boundary', async (t) => {
  const f = await fixture(t, { cafe: liveBreakfast });
  f.venue = 'cafe';
  const cafe = await f.web({ time: '11:30', guests: 48 });
  await f.web({ time: '10:00', guests: 3 }, 409);
  await f.web({ time: '07:00', guests: 51 }, 422);
  f.venue = 'steakhouse';
  const lunch = { ...dinner, time: '13:00', guests: 3 };
  assert.equal((await f.voice('availability', lunch)).result, 'unavailable');
  assert.equal((await f.voice('availability', { ...lunch, time: '13:30' })).result, 'available');
  const site = await f.raw('/api/venues/steakhouse/availability?date=' + lunch.date + '&guests=3');
  assert.equal(site.body.slots.find((s) => s.time === '13:00').available, false);
  await f.web(lunch, 409);
  await f.web({ ...lunch, guests: 2, name: 'Lunch Guest' });
  f.store.update(cafe.id, { version: 1, status: 'cancelled', staff_notes: '' }, 'cafe');
  assert.equal((await f.voice('availability', lunch)).result, 'available');
  await f.web({ ...lunch, name: 'Other Guest' });
  assert.throws(() => f.store.update(cafe.id, { version: 2, status: 'confirmed', staff_notes: '' }, 'cafe'));
});

test('a later website start can take the last seats of a proposed phone move, preserving the original', async (t) => {
  const f = await fixture(t, { cafe: liveBreakfast });
  f.venue = 'cafe';
  const web = await f.web({ time: '07:00', guests: 5 });
  const read = await f.lookup(web.reference);
  const target = { ...breakfast, time: '10:00', guests: 5, ...access(read) };
  const a = await f.voice('prepare/change', { ...access(read), ...(await f.slot(target)) });
  await f.approve();
  await f.web({ name: 'Later', time: '11:30', guests: 46 });
  const result = await f.voice('commit', approval(a));
  assert.equal(result.result, 'conflict');
  assert.equal(result.original_unchanged, true);
  assert.equal(result.booking.time, '07:00');
  assert.equal(f.store.operations.get(web.id).version, 1);
  assert.equal((await f.voice('availability', { ...breakfast, time: '10:00' })).result, 'available');
});

test('a hashed read-only credential grants only availability and the server key persists privately', async (t) => {
  const f = await fixture(t, { cafe: liveBreakfast });
  const vars = JSON.parse(f.env.VOICE_ACCESS_JSON);
  const c = vars.credentials[0];
  c.authorizationSha256 = digest('Bearer ' + c.token);
  delete c.token;
  c.operations = ['check_availability'];
  const env = {
    ...f.env,
    VOICE_ACCESS_JSON: JSON.stringify(vars),
    VOICE_LINK_KEY: undefined,
    VOICE_WRITES: 'false',
  };
  const config = voiceConfig(env, 'test', f.folder);
  assert.equal(statSync(join(f.folder, 'voice-approval.key')).mode & 0o777, 0o600);
  assert.equal(config.linkKey, voiceConfig(env, 'test', f.folder).linkKey);
  Object.assign(f.config, config);
  assert.equal((await f.voice('availability', dinner)).result, 'available');
  await f.voice('lookup/start', { permission: true, reference: 'K2222222', purpose: 'check' }, 403);
  await f.voice('commit', { action_id: 'a'.repeat(32), caller_confirmed: true }, 403);
  assert.equal(f.inbox.length, 0);
});
