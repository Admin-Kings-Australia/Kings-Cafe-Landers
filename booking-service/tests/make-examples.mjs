import { fixture, guest, dinner, approval, access } from './rehearsal.mjs';
import { endpoints, prefix } from '../voice-contract.mjs';
import { writeFileSync } from 'node:fs';

let stop;
const f = await fixture({ after: (fn) => (stop = fn) });
const cases = [];
const identifiers = new Map();
function replace(value, kind) {
  if (!identifiers.has(value))
    identifiers.set(
      value,
      kind + (identifiers.size + 1).toString().padStart(value.length - kind.length, '0')
    );
  return identifiers.get(value);
}
const request = async (path, data, code = 200) => {
  const request = { venue: f.venue, ...data };
  const response = await f.voice(path, request, code);
  const endpoint = endpoints.get(prefix + path);
  cases.push({ operationId: endpoint.operation, turn: f.turn, request, http: code, response });
  return response;
};
async function lookup(reference, purpose) {
  const { lookup_id } = await request('lookup/start', { reference, purpose, permission: true });
  await f.approve();
  return access(await request('lookup/result', { lookup_id }));
}
async function commit(a) {
  await f.approve();
  return request('commit', approval(a));
}
try {
  const {
    slots: [first],
  } = await request('availability', dinner);
  const a = await request('prepare/create', {
    ...guest,
    guests: 4,
    slot_id: first.slot_id,
    permission: true,
  });
  await request('commit', approval(a)); // rejected before approval
  const {
    booking: { reference },
  } = await commit(a);
  await request('actions/status', { action_id: a.action_id });
  await lookup(reference, 'check');
  const edit = await lookup(reference, 'change');
  const {
    slots: [next],
  } = await request('availability', { ...dinner, time: '19:00', guests: 6, ...edit });
  const move = await request('prepare/change', { ...edit, guests: 6, slot_id: next.slot_id });
  await commit(move);
  const resend = await lookup(reference, 'resend');
  await request('confirmation/resend', { ...resend, requested: true });
  const b = await lookup(reference, 'cancel');
  const cancel = await request('prepare/cancel', b);
  await commit(cancel);
  await request('availability', { ...dinner, guests: 15 });
  await request('staff-requests', {
    ...dinner,
    guests: 15,
    permission: true,
    reason: 'group',
    callback_phone: guest.phone,
  });
  await request('availability', { ...dinner, time: '12:30' });
  await request('actions/status', { action_id: 'x'.repeat(32) });
  await request('commit', { ...approval(a), guests: 9 }, 400);
  await request('availability', { ...dinner, date: '2027-02-29' }, 400);
  const sanitized = JSON.stringify(
    cases,
    (k, v) => {
      if (typeof v !== 'string') return v;
      if (['trace', 'action_id', 'slot_id', 'lookup_id', 'booking_handle'].includes(k))
        return replace(v, k + '_');
      if (k === 'reference') return 'K7M42PX2';
      if (k === 'ticket') return 'RDEMO22222';
      return v;
    },
    2
  );
  writeFileSync(new URL('../voice-examples.json', import.meta.url), sanitized + '\n');
} finally {
  await stop();
}
