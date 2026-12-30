import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';

const choice = (...values) => ({ type: 'string', enum: values });
const str = (maxLength, pattern, minLength = 1) => ({
  type: 'string',
  minLength,
  maxLength,
  ...(pattern ? { pattern } : {}),
});
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const count = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const id = str(32, '^[a-zA-Z0-9_-]{32}$', 32);
const venue = choice('cafe', 'steakhouse'),
  service = choice('breakfast', 'lunch', 'dinner');
const date = { ...str(10, '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', 10), format: 'date' };
const time = str(5, '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$', 5);
const name = str(100, '^(?!.*[\\x00-\\x1f\\x7f])(?=.*\\S).+$');
const phone = str(30, '^\\+?[0-9 ()-]+$', 8);
const requests = str(1000, '\\S');
const yes = { type: 'boolean', const: true };
const access = { booking_handle: id, expected_version: count };
const visit = { date, time, guests: count };
const slot = { slot_id: id, guests: count };
const reference = str(8, '^[Kk][a-zA-Z2-9]{7}$', 8);
const purpose = choice('check', 'change', 'cancel', 'resend');
const action = choice('create', 'change', 'cancel');
const reason = choice(
  'group',
  'special_arrangement',
  'uncertain_outcome',
  'verification',
  'no_email',
  'contact_change',
  'other'
);
const requireFields = (...required) => ({ required });
const both = (a, b) => ({ dependentRequired: { [a]: [b], [b]: [a] } });
const routes = {};
function tool(suffix, operationId, summary, fields, required = Object.keys(fields), rules = {}) {
  routes[suffix] = {
    operationId,
    summary,
    schema: { ...object({ venue, ...fields }, ['venue', ...required]), ...rules },
  };
}
tool(
  'availability',
  'check_availability',
  'Offer real Brisbane starts for the total including infants. No hold.',
  { ...visit, ...access },
  ['date', 'guests'],
  both('booking_handle', 'expected_version')
);
tool(
  'lookup/start',
  'start_booking_lookup',
  'With permission, request private access for one purpose. Supply a reference or the exact legacy identity.',
  { permission: yes, purpose, reference, name, phone, date, time },
  ['permission', 'purpose'],
  {
    oneOf: [
      {
        ...requireFields('reference'),
        not: { anyOf: ['name', 'phone', 'date', 'time'].map((k) => requireFields(k)) },
      },
      { ...requireFields('name', 'phone', 'date'), not: requireFields('reference') },
    ],
  }
);
tool(
  'lookup/result',
  'get_booking',
  'Check one private approval when prompted by the guest. No lists or changes.',
  { lookup_id: id }
);
tool(
  'prepare/create',
  'prepare_booking',
  'After choosing a slot, confirm phone and spelling of email. Ask permission to email a private review.',
  {
    ...slot,
    name,
    phone,
    email: { ...str(254), format: 'email' },
    guest_requests: requests,
    permission: yes,
  },
  ['slot_id', 'guests', 'name', 'phone', 'email', 'permission']
);
tool(
  'prepare/change',
  'prepare_booking_change',
  'Propose edits to one verified future booking. Omission preserves the field.',
  { ...access, ...slot, name, request_mode: choice('add', 'replace', 'clear'), guest_requests: requests },
  Object.keys(access),
  {
    ...both('slot_id', 'guests'),
    anyOf: ['name', 'slot_id', 'request_mode'].map((k) => requireFields(k)),
    if: { properties: { request_mode: choice('add', 'replace') }, required: ['request_mode'] },
    then: requireFields('guest_requests'),
    else: { not: requireFields('guest_requests') },
  }
);
tool(
  'prepare/cancel',
  'prepare_booking_cancellation',
  'Prepare only after an actual cancellation request.',
  access
);
tool(
  'commit',
  'commit_booking_action',
  'Commit only the privately approved proposal after a fresh affirmative caller turn.',
  { action_id: id, caller_confirmed: yes }
);
tool(
  'actions/status',
  'get_booking_action_status',
  'Recover the scoped receipt or state without another mutation.',
  { action_id: id }
);
tool(
  'confirmation/resend',
  'resend_booking_confirmation',
  'Queue the latest confirmation to the existing address after an explicit request.',
  { ...access, requested: yes }
);
tool(
  'staff-requests',
  'request_booking_help',
  'Log an agreed callback. No table is held.',
  { permission: yes, reason, callback_phone: phone, ...visit, booking_handle: id },
  ['permission', 'reason', 'callback_phone']
);

export const outcomes = {
  available: ['These times are available now.', 'choose_slot'],
  unavailable: ['That time is unavailable.', 'offer_alternatives'],
  closed: ['That sitting is closed.', 'offer_alternatives'],
  staff_required: ['I can ask the team to help.', 'offer_callback'],
  clarification_required: ['Please confirm the details before we continue.', 'clarify'],
  verification_pending: [
    'If the details match, please check your email and approve privately.',
    'wait_for_guest',
  ],
  verified: ['Your booking details are available.', 'read_booking'],
  prepared: [
    'Please check the proposal and approve it privately before we proceed.',
    'await_explicit_confirmation',
  ],
  confirmed: ['Your table is confirmed.', 'read_saved_details'],
  changed: ['Your booking has been changed.', 'read_saved_details'],
  cancelled: ['Your booking is cancelled.', 'read_saved_details'],
  already_cancelled: ['That booking was already cancelled.', 'stop'],
  possible_duplicate: [
    'Please verify the booking details with the team before booking again.',
    'offer_callback',
  ],
  conflict: ['I could not apply that proposal. Please check the current booking.', 'recheck'],
  expired: ['This request has expired.', 'restart'],
  rate_limited: ['Please try again later.', 'stop'],
  temporarily_unavailable: ['I cannot reach the booking service right now.', 'offer_callback'],
  outcome_unknown: ['I cannot verify the outcome. Please let the team check it.', 'reconcile'],
  requested: ['Your callback request is recorded. No table has been reserved.', 'read_ticket'],
  resend_accepted: ['The email provider has accepted the confirmation.', 'read_notification'],
  resend_queued: ['The confirmation was queued for the address on file.', 'read_notification'],
  approval_required: [
    'Please review the exact proposal privately and confirm it on the call.',
    'await_explicit_confirmation',
  ],
  invalid_request: ['I need to check the information again.', 'clarify'],
  forbidden: ['This booking service is unavailable.', 'stop'],
};
const spoken = { ...visit, weekday: str(12), spoken_time: str(20), spoken_date: str(60), service, venue };
const booking = object({
  ...spoken,
  reference,
  status: choice('pending', 'confirmed', 'arrived', 'cancelled', 'no_show'),
  version: count,
});
const options = {
  type: 'array',
  maxItems: 3,
  items: object({ ...spoken, slot_id: id, expires_at: { type: 'string', format: 'date-time' } }),
};
const envelope = object(
  {
    result: choice(...Object.keys(outcomes)),
    trace: id,
    sentence: str(500),
    next_step: choice(
      ...new Set(
        Object.values(outcomes)
          .map((x) => x[1])
          .concat(['check_status', 'retry_same_action', 'verify_current', 'offer_manager_transfer'])
      )
    ),
    retry: choice('never', 'same_action', 'status_only', 'later'),
    venue,
    slots: options,
    alternatives: options,
    lookup_id: id,
    booking_handle: id,
    booking,
    allowed_actions: { type: 'array', items: purpose, uniqueItems: true },
    action,
    action_id: id,
    before: booking,
    after: object(spoken),
    readback: str(1000),
    expires_at: { type: 'string', format: 'date-time' },
    replayed: { type: 'boolean' },
    current_changed: { type: 'boolean' },
    original_unchanged: { type: 'boolean' },
    state: choice('prepared', 'processing', 'committed', 'failed', 'expired', 'unknown', 'open', 'resolved'),
    ticket: str(16),
    notification: object({
      kind: choice('confirmed', 'change_receipt', 'cancellation_receipt', 'resend'),
      state: choice('queued', 'accepted', 'failed', 'uncertain', 'skipped', 'accepted_obsolete'),
    }),
  },
  ['result', 'trace', 'sentence', 'next_step', 'retry']
);
export const prefix = '/api/voice/v1/reservations/';
export const operations = Object.values(routes).map((r) => r.operationId);
const headers = [
  ['X-Conversation-Id', 'system__conversation_id', true, str(160, '^[a-zA-Z0-9_-]+$')],
  ['X-Agent-Id', 'system__agent_id', true, str(160, '^[a-zA-Z0-9_-]+$')],
  ['X-Current-Agent-Id', 'system__current_agent_id', false, str(160, '^[a-zA-Z0-9_-]+$')],
  ['X-Agent-Turns', 'system__agent_turns', true, { type: 'integer', minimum: 0, maximum: 1000000 }],
  ['X-Caller-Id', 'system__caller_id', false, str(80)],
  ['X-Call-Sid', 'system__call_sid', false, str(160)],
].map(([name, description, required, schema]) => ({ in: 'header', name, description, required, schema }));
export const spec = {
  openapi: '3.1.0',
  info: {
    title: 'KINGS private reservations',
    version: '1.0.0',
    description:
      'Brisbane local dates only. Create to confirmed. Only future confirmed bookings may change to confirmed or cancelled. Staff control all other transitions. Approve the exact proposal privately and obtain a separate yes.',
  },
  security: [{ service: [] }],
  components: {
    securitySchemes: { service: { type: 'http', scheme: 'bearer' } },
    schemas: { Result: envelope },
  },
  paths: Object.fromEntries(
    Object.entries(routes).map(([path, { operationId, summary, schema }]) => [
      prefix + path,
      {
        post: {
          operationId,
          summary,
          parameters: headers,
          requestBody: { required: true, content: { 'application/json': { schema } } },
          responses: Object.fromEntries(
            Object.entries({
              200: 'Business result',
              400: 'Invalid JSON or fields',
              401: 'Authentication required',
              403: 'Scope or TLS denied',
              405: 'POST required',
              413: 'Too large',
              415: 'JSON required',
              429: 'Rate limited',
              503: 'Service unavailable',
            }).map(([code, description]) => [
              code,
              {
                description,
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Result' } } },
              },
            ])
          ),
        },
      },
    ])
  ),
};
const ajv = formats(new Ajv({ strictRequired: false, ownProperties: true }));
export const validateResponse = ajv.compile(envelope);
export const endpoints = new Map(
  Object.entries(routes).map(([path, definition]) => [
    prefix + path,
    { operation: definition.operationId, validate: ajv.compile(definition.schema), path },
  ])
);
