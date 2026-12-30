import { timingSafeEqual, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isValidPhoneNumber } from 'libphonenumber-js/max';
import { decide, digest, opaque, keyed } from './voice-approval.mjs';
import { endpoints, outcomes, operations, validateResponse } from './voice-contract.mjs';
import { transaction } from './migration.mjs';
import { normalizePhone } from './store.mjs';
import { dispatch } from './voice.mjs';

// The private approval key never leaves the service. Like the existing staff
// credential, it can be provisioned on first boot on the persistent disk.
function signingKey(directory) {
  if (!directory) return;
  const path = join(directory, 'voice-approval.key');
  try {
    writeFileSync(path, randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return readFileSync(path, 'utf8').trim();
}

export function voiceConfig(env, environment, directory) {
  if (env.VOICE_ENABLED !== 'true') return null;
  let vars;
  try {
    vars = JSON.parse(env.VOICE_ACCESS_JSON || '{}');
  } catch {
    throw Error('Malformed reservation credentials');
  }
  const key = env.VOICE_LINK_KEY ?? signingKey(directory);
  if (
    environment !== vars.environment ||
    !['production', 'test', 'staging'].includes(environment) ||
    (environment === 'production' &&
      (env.NODE_ENV !== 'production' ||
        env.RENDER_SERVICE_TYPE === 'preview' ||
        env.IS_PULL_REQUEST === 'true')) ||
    !vars.origin?.startsWith('https://') ||
    new URL(vars.origin).origin !== vars.origin ||
    !/^[a-z0-9_-]{43,128}$/i.test(key || '') ||
    !Array.isArray(vars.credentials) ||
    !vars.credentials.length
  )
    throw Error('Check reservation access configuration');
  for (const c of vars.credentials) {
    if (
      (c.token !== undefined && c.authorizationSha256 !== undefined) ||
      !(c.authorizationSha256 !== undefined
        ? /^[a-f0-9]{64}$/.test(c.authorizationSha256)
        : new RegExp('^' + environment + '_[A-Za-z0-9_-]{43,128}$').test(c.token)) ||
      ![c.agents, c.venues, c.operations].every((a) => Array.isArray(a) && a.length) ||
      !c.operations.every((x) => operations.includes(x)) ||
      !c.venues.every((v) => ['cafe', 'steakhouse'].includes(v))
    )
      throw Error('Invalid voice credential configuration');
  }
  return {
    environment,
    origin: vars.origin,
    trustedIngress: env.VOICE_TRUST_PROXY === 'true',
    credentials: vars.credentials,
    linkKey: key,
    venues: vars.credentials.flatMap((c) => c.venues),
    writes:
      env.VOICE_WRITES === 'true' && (environment !== 'production' || env.VOICE_OWNER_LAUNCH === 'approved'),
  };
}

const assets = {
  '/reservation-approval': ['approval.html', 'text/html'],
  '/reservation-approval.js': ['approval.js', 'text/javascript'],
  '/reservation-approval.css': ['approval.css', 'text/css'],
};
const allowedID = (x) => typeof x === 'string' && /^[\w-]{1,160}$/.test(x);
const reject = (http) => {
  throw Object.assign(Error('Request declined'), { http });
};
async function readJSON(req) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) reject(415);
  const chunks = [];
  let size = 0;
  for await (const data of req) {
    const part = Buffer.from(data);
    if ((size += part.length) > 16384) reject(413);
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    reject(400);
  }
}

function limit(db, key, max, now) {
  const row = db
    .prepare(
      `INSERT INTO voice_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET
    count=count+1 RETURNING count`
    )
    .get(key, now + 900000);
  return row.count <= max;
}

export function voiceHandler(store, config, trustProxy) {
  const { db, clock } = store;
  if (config && store.environment !== config.environment) throw Error('Book environment mismatch');
  return async function voice(req, res, url, headers, send, limited) {
    const trace = opaque(),
      endpoint = endpoints.get(url.pathname),
      h = req.headers;
    const page = url.pathname.startsWith('/reservation-approval');
    let scope = null;
    const reply = (http, data) => {
      const [sentence, next_step] = outcomes[data.result];
      const body = { sentence, next_step, retry: 'never', trace, ...data };
      if (!validateResponse(body)) throw Error('Unexpected reservation response');
      if (config) {
        try {
          db.prepare('INSERT INTO voice_audit VALUES(?,?,?,?,?,?)').run(
            trace,
            clock(),
            scope,
            page ? 'approval' : endpoint?.operation || 'unknown',
            body.result,
            http
          );
        } catch {
          console.error('Reservation audit unavailable', trace);
        }
      }
      return send(http, body);
    };
    try {
      if (!config || (!page && !endpoint)) return send(404, { error: 'Not found.' });
      if (
        !req.socket.encrypted &&
        !((config.trustedIngress || trustProxy) && h['x-forwarded-proto'] === 'https')
      )
        reject(403);
      if (url.search) reject(400);
      if (limited(req, page ? 'review' : 'voice', 600)) reject(429);
      if (page) {
        const asset = assets[url.pathname];
        if (!asset) return send(404, { error: 'Not found.' });
        if (req.method === 'GET') {
          const file = readFileSync(new URL('./public/' + asset[0], import.meta.url));
          res.writeHead(200, {
            ...headers,
            'Content-Type': asset[1] + '; charset=utf-8',
            'X-Robots-Tag': 'noindex, nofollow',
          });
          return res.end(file);
        }
        if (req.method !== 'POST' || asset[0] !== 'approval.html' || h.origin !== config.origin) reject(403);
        return send(200, decide(store, config, await readJSON(req)));
      }
      if (req.method !== 'POST') reject(405);
      if (h.origin || h.cookie) reject(403);
      if (!h.authorization?.startsWith('Bearer ' + config.environment + '_')) reject(401);
      const auth = digest(h.authorization);
      const credential = config.credentials.find((c) =>
        timingSafeEqual(Buffer.from(c.authorizationSha256 ?? digest('Bearer ' + c.token)), Buffer.from(auth))
      );
      if (!credential) reject(401);
      const agent = h['x-agent-id'],
        call = h['x-conversation-id'],
        turn = h['x-agent-turns'];
      if (
        !allowedID(agent) ||
        !allowedID(call) ||
        !credential.agents.includes(agent) ||
        (h['x-current-agent-id'] !== undefined && h['x-current-agent-id'] !== agent) ||
        !credential.operations.includes(endpoint.operation) ||
        !/^(0|[1-9]\d{0,5}|1000000)$/.test(turn || '') ||
        h['x-caller-id']?.length > 80 ||
        h['x-call-sid']?.length > 160
      )
        reject(403);
      const data = await readJSON(req);
      const venue = data?.venue;
      if (typeof venue !== 'string' || !['cafe', 'steakhouse'].includes(venue)) reject(400);
      if (!credential.venues.includes(venue)) reject(403);
      const key = (...args) => keyed(config.linkKey, ...args);
      const conversation = key(config.environment, auth, agent, call);
      scope = key(conversation, venue);
      // Even an invalid correction revokes the old yes. A commit with extra fields never executes.
      const revoke = () =>
        db
          .prepare(
            "UPDATE voice_actions SET state='expired',payload=NULL WHERE conversation=? AND state='prepared'"
          )
          .run(conversation);
      if (!endpoint.validate(data)) {
        if (endpoint.path.startsWith('prepare/')) revoke();
        reject(400);
      }
      let caller;
      try {
        caller = normalizePhone(h['x-caller-id']);
      } catch {
        /* withheld */
      }
      const body = transaction(db, () => {
        const now = new Date(clock());
        db.prepare('DELETE FROM voice_limits WHERE expires<=?').run(+now);
        db.prepare('DELETE FROM voice_slots WHERE expires<=?').run(+now);
        db.prepare(
          "UPDATE voice_actions SET state='expired',payload=NULL WHERE state='prepared' AND expires<=?"
        ).run(+now);
        const limits = [
          [key('machine', auth), 600],
          [key('call', conversation), 90],
        ];
        if (caller) limits.push([key('caller', caller), 120]);
        if (h['x-call-sid']) limits.push([key('sid', h['x-call-sid']), 100]);
        const sensitive =
          ['lookup/start', 'confirmation/resend', 'staff-requests'].includes(endpoint.path) ||
          endpoint.path.startsWith('prepare/');
        if (sensitive) {
          limits.push([key('sends', auth), 120], [key('sends', conversation), 16]);
          if (caller) limits.push([key('sends', caller), 20]);
        }
        if (!limits.every(([k, n]) => limit(db, k, n, +now)))
          return { result: 'rate_limited', retry: 'later' };
        if (!['commit', 'actions/status'].includes(endpoint.path)) {
          db.prepare(
            "UPDATE voice_actions SET state='expired',payload=NULL WHERE conversation=? AND scope<>? AND state='prepared'"
          ).run(conversation, scope);
          db.prepare(
            "UPDATE voice_access SET state='expired' WHERE conversation=? AND scope<>? AND state IN ('pending','approved','verified')"
          ).run(conversation, scope);
          db.prepare('DELETE FROM voice_slots WHERE scope=?').run(
            key(conversation, venue === 'cafe' ? 'steakhouse' : 'cafe')
          );
        }
        if (data.phone || data.callback_phone) {
          const prop = data.phone ? 'phone' : 'callback_phone';
          try {
            data[prop] = normalizePhone(data[prop]);
          } catch {
            data[prop] = '';
          }
          if (!isValidPhoneNumber(data[prop])) {
            if (endpoint.path.startsWith('prepare/')) revoke();
            return { result: 'clarification_required' };
          }
        }
        if (
          !config.writes &&
          (endpoint.path.startsWith('prepare/') ||
            ['staff-requests', 'confirmation/resend'].includes(endpoint.path))
        )
          return { result: 'staff_required' };
        return dispatch(
          {
            db,
            config,
            scope,
            conversation,
            now,
            venue,
            turn: Number(turn),
            key,
            credential,
            ops: store.operations,
            destination: (address) => limit(db, key('destination', address), 8, +now),
          },
          endpoint.path,
          data
        );
      });
      return reply(body.result === 'rate_limited' ? 429 : 200, { venue, ...body });
    } catch (error) {
      const http = error.http || 503;
      const result =
        http === 429
          ? 'rate_limited'
          : http === 503
            ? 'temporarily_unavailable'
            : [401, 403].includes(http)
              ? 'forbidden'
              : 'invalid_request';
      return reply(http, {
        result,
        retry: endpoint?.path === 'commit' ? 'status_only' : http === 429 ? 'later' : 'never',
      });
    }
  };
}
