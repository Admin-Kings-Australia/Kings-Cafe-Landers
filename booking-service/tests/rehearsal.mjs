import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { createHash, randomBytes, randomUUID, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { openStore } from '../store.mjs';
import { makeHandler } from '../server.mjs';
import { mailBatch, createMailRoutes } from '../mail-worker.mjs';
import { operations, prefix, validateResponse } from '../voice-contract.mjs';
import { voiceConfig } from '../voice-http.mjs';

export const liveBreakfast = JSON.parse(readFileSync(new URL('../cafe-schedule.json', import.meta.url)));
export const steakhouse = JSON.parse(readFileSync(new URL('../steakhouse-schedule.json', import.meta.url)));
// Fictional rehearsal limits only. Never load this module from the server.
export const cafe = {
  covers: 9,
  maxGuests: 6,
  horizon: 18,
  leadMinutes: 15,
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  closedDates: ['2027-01-12'],
  blocks: [{ date: '2027-01-10', time: '09:00' }],
};
export const guest = { name: 'Alex Example', phone: '0491570006', email: 'alex@example.invalid' };
export const dinner = { date: '2027-01-09', time: '18:30', guests: 4 };
export const breakfast = { date: '2027-01-09', time: '09:30', guests: 4 };
export const randomSecret = () => randomBytes(32).toString('base64url');
export const access = (b) => ({ booking_handle: b.booking_handle, expected_version: b.booking.version });
export const approval = (a) => ({ action_id: a.action_id, caller_confirmed: true });
let tls;
function certificate(folder) {
  if (tls) return tls;
  const config = join(folder, 'server.cnf'),
    key = join(folder, 'key'),
    cert = join(folder, 'cert');
  writeFileSync(
    config,
    '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n'
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-config',
      config,
    ],
    { stdio: 'ignore' }
  );
  tls = { key: readFileSync(key), cert: readFileSync(cert) };
  return tls;
}

export async function fixture(t, opts = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'kings-rehearsal-'));
  const path = join(folder, 'book.sqlite');
  const token = 'test_' + randomSecret(),
    agent = 'agent_fixture',
    pin = String(randomInt(10000)).padStart(4, '0');
  const cert = certificate(folder);
  let handler;
  const server = https.createServer(cert, (req, res) => handler(req, res));
  const client = new https.Agent({ ca: cert.cert, keepAlive: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'https://127.0.0.1:' + server.address().port;
  const env = {
    VOICE_ENABLED: 'true',
    VOICE_WRITES: 'true',
    VOICE_LINK_KEY: randomSecret(),
    VOICE_ACCESS_JSON: JSON.stringify({
      environment: 'test',
      origin,
      credentials: [{ token, agents: [agent], venues: ['cafe', 'steakhouse'], operations }],
    }),
  };
  const config = voiceConfig(env, 'test');
  const f = {
    folder,
    path,
    env,
    config,
    origin,
    now: Date.parse('2027-01-02T06:00:00+10:00'),
    inbox: [],
    venue: 'steakhouse',
    turn: 1,
    call: randomUUID(),
  };
  const routes = createMailRoutes(
    {
      GOOGLE_MAIL_APP_PASSWORD: randomSecret(),
      STEAKHOUSE_RESEND_API_KEY: randomSecret(),
      STEAKHOUSE_MAIL_FROM: 'bookings@kingssteaksandseafood.com.au',
    },
    () => ({
      async sendMail(m) {
        assert.match(m.to.address, /\.invalid$/);
        if (f.transport) return f.transport(m);
        f.inbox.push(m);
        return { accepted: [m.to.address] };
      },
    })
  );
  const clock = () => f.now;
  f.restart = () => {
    f.store?.db.close();
    f.store = openStore(path, { steakhouse, cafe, ...opts, clock, environment: 'test' });
    f.db = f.store.db;
    f.flush = mailBatch(f.db, routes, clock, config);
    handler = makeHandler({ store: f.store, pin, origins: [origin], voice: opts.disabled ? null : config });
  };
  t.after(async () => {
    client.destroy();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    f.db?.close();
    rmSync(folder, { force: true, recursive: true });
  });
  f.restart();
  if (opts.manual) {
    writeFileSync(join(folder, 'ca.pem'), cert.cert, { mode: 0o600 });
    writeFileSync(
      join(folder, 'headers'),
      [
        'Authorization: Bearer ' + token,
        'Content-Type: application/json',
        'X-Agent-Id: ' + agent,
        'X-Conversation-Id: ' + f.call,
      ].join('\n') + '\n',
      { mode: 0o600 }
    );
  }
  f.raw = (path, body, headers = {}, method = body === undefined ? 'GET' : 'POST') =>
    new Promise((resolve, reject) => {
      const req = https.request(
        origin + path,
        { agent: client, method, headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          let out = '';
          res.setEncoding('utf8');
          res.on('data', (part) => (out += part));
          res.on('end', () =>
            resolve({
              code: res.statusCode,
              headers: res.headers,
              body: res.headers['content-type']?.includes('application/json') ? JSON.parse(out) : out,
            })
          );
        }
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  f.voice = async (path, data = {}, code = 200, headers = {}) => {
    const r = await f.raw(
      prefix + path,
      { venue: f.venue, ...data },
      {
        authorization: 'Bearer ' + token,
        'x-agent-id': agent,
        'x-conversation-id': f.call,
        'x-agent-turns': String(f.turn),
        ...headers,
      }
    );
    assert.equal(r.code, code, path + ' got ' + r.code + ' ' + r.body.result);
    if (code !== 404) assert.ok(validateResponse(r.body));
    assert.doesNotMatch(
      JSON.stringify(r.body),
      /@|staff_notes|customer_id|attribution|guest_requests|\+614|token|payload_hash/
    );
    return r.body;
  };
  f.web = async (data = {}, code = 201) => {
    const r = await f.raw(
      f.venue === 'cafe' ? '/api/bookings' : '/api/venues/steakhouse/bookings',
      { ...guest, ...(f.venue === 'cafe' ? breakfast : dinner), ...data },
      { 'idempotency-key': randomUUID() }
    );
    assert.equal(r.code, code, r.body.error);
    return r.body;
  };
  f.staff = async (path, body) => {
    const session = randomSecret();
    const hash = createHash('sha256')
      .update(pin + '|' + session)
      .digest('hex');
    f.db.prepare('INSERT INTO sessions VALUES(?,?)').run(hash, Date.now() + 60000);
    return f.raw(path, body, { cookie: 'kings_session=' + session }, body ? 'PATCH' : 'GET');
  };
  f.link = async () => {
    await f.flush();
    const mail = f.inbox.findLast((m) => m.text.includes('/reservation-approval#'));
    assert.ok(mail, 'private link sent to fake transport');
    return mail.text.match(/reservation-approval#([\w-]+)/)[1];
  };
  f.decide = async (token, decision = 'approve') =>
    (await f.raw('/reservation-approval', { token, decision }, { origin })).body;
  f.approve = async () => {
    const token = await f.link();
    assert.equal((await f.decide(token, 'review')).state, 'review');
    assert.equal((await f.decide(token)).state, 'approved');
    f.turn++;
  };
  f.lookup = async (reference, purpose = 'change') => {
    const start = await f.voice('lookup/start', { reference, purpose, permission: true });
    await f.approve();
    const b = await f.voice('lookup/result', { lookup_id: start.lookup_id });
    assert.equal(b.result, 'verified');
    return b;
  };
  f.slot = async (data = dinner) => {
    const response = await f.voice('availability', data);
    assert.equal(response.result, 'available');
    return { slot_id: response.slots[0].slot_id, guests: data.guests };
  };
  f.create = async (data = dinner, other = {}) => {
    const saved = await f.voice('prepare/create', {
      ...(await f.slot(data)),
      ...guest,
      ...other,
      permission: true,
    });
    assert.equal(saved.result, 'prepared');
    return saved;
  };
  f.commit = async (a) => {
    await f.approve();
    return f.voice('commit', approval(a));
  };
  return f;
}
