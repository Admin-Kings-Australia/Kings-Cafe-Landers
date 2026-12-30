import { randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, openSync, closeSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function reference(db) {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let value;
  do {
    value = 'K' + Array.from({ length: 7 }, () => chars[randomInt(chars.length)]).join('');
  } while (db.prepare('SELECT 1 FROM bookings WHERE reference=?').get(value));
  return value;
}

// Inspect the label before WAL, migration, reconciliation or other writes.
// Existing unlabelled books belong to the legacy production service.
export function guardBook(path, environment) {
  if (!['production', 'staging', 'test'].includes(environment)) throw Error('Invalid book environment');
  if (path === ':memory:' || !existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((t) => t.name);
    const label = tables.includes('book_environment')
      ? db.prepare('SELECT environment FROM book_environment').get()?.environment
      : tables.length
        ? 'production'
        : environment;
    if (label !== environment) throw Error('Book environment mismatch');
  } finally {
    db.close();
  }
}

export function backupBook(db, file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, 'wx', 0o600));
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const backup = new DatabaseSync(file, { readOnly: true });
    try {
      if (
        backup.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        backup.prepare('PRAGMA foreign_key_check').get()
      )
        throw Error('Backup integrity failure');
    } finally {
      backup.close();
    }
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}

export function migrateReservations(db, path, environment) {
  const upgraded = db
    .prepare('PRAGMA table_info(bookings)')
    .all()
    .some((c) => c.name === 'reference');
  if (!upgraded && path !== ':memory:' && db.prepare('SELECT 1 FROM bookings LIMIT 1').get()) {
    backupBook(db, join(dirname(path), 'backups', 'before-voice-' + Date.now() + '.sqlite'));
    console.log('Pre-migration booking backup verified');
  }
  transaction(db, () => {
    db.exec(
      `CREATE TABLE IF NOT EXISTS book_environment(singleton INTEGER PRIMARY KEY CHECK(singleton=1),environment TEXT NOT NULL);`
    );
    db.prepare('INSERT OR IGNORE INTO book_environment VALUES(1,?)').run(environment);
    if (db.prepare('SELECT environment FROM book_environment').get().environment !== environment)
      throw Error('Book environment mismatch');
    if (upgraded) return;
    db.exec(`
      ALTER TABLE bookings ADD COLUMN reference TEXT;
      CREATE UNIQUE INDEX public_reference ON bookings(reference);
      ALTER TABLE bookings ADD COLUMN source TEXT NOT NULL DEFAULT 'Website' CHECK(source IN ('Phone','Website','Staff'));
      ALTER TABLE bookings ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE booking_events(
        id TEXT PRIMARY KEY, booking_id TEXT NOT NULL REFERENCES bookings, at INTEGER NOT NULL,
        action TEXT NOT NULL, source TEXT NOT NULL, previous TEXT, current TEXT NOT NULL, version INTEGER NOT NULL,
        UNIQUE(booking_id,version));
      CREATE TABLE callbacks(
        ticket TEXT PRIMARY KEY, scope TEXT NOT NULL, venue TEXT NOT NULL, reason TEXT NOT NULL,
        phone TEXT NOT NULL, date TEXT,time TEXT,guests INTEGER,booking_id TEXT REFERENCES bookings,
        created INTEGER NOT NULL, resolved INTEGER, fingerprint TEXT NOT NULL);
      CREATE INDEX callback_queue ON callbacks(venue,resolved,created);
      CREATE INDEX callback_retry ON callbacks(fingerprint,created);
      CREATE TABLE voice_slots(
        id TEXT PRIMARY KEY,scope TEXT NOT NULL, date TEXT NOT NULL,time TEXT NOT NULL, guests INTEGER NOT NULL,
        booking_id TEXT REFERENCES bookings, version INTEGER, expires INTEGER NOT NULL);
      CREATE INDEX slot_expiry ON voice_slots(expires);
      CREATE TABLE voice_access(
        id TEXT PRIMARY KEY,scope TEXT NOT NULL, conversation TEXT NOT NULL, venue TEXT NOT NULL,
        purpose TEXT NOT NULL, fingerprint TEXT NOT NULL, booking_id TEXT REFERENCES bookings, owner TEXT,
        handle TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'pending',expires INTEGER NOT NULL, resend TEXT);
      CREATE INDEX lookup_call ON voice_access(conversation,expires);
      CREATE TABLE voice_actions(
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, conversation TEXT NOT NULL, venue TEXT NOT NULL,
        action TEXT NOT NULL, turn INTEGER NOT NULL, expires INTEGER NOT NULL, payload TEXT,
        access_id TEXT REFERENCES voice_access, booking_id TEXT REFERENCES bookings, version INTEGER,
        fingerprint TEXT NOT NULL, approved INTEGER, state TEXT NOT NULL, failure TEXT);
      CREATE INDEX actions_expiry ON voice_actions(state,expires);
      CREATE INDEX actions_call ON voice_actions(conversation,state);
      CREATE TABLE voice_receipts(
        action_id TEXT PRIMARY KEY REFERENCES voice_actions, booking_id TEXT NOT NULL REFERENCES bookings,
        saved TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE approvals(
        id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, target TEXT NOT NULL, category TEXT NOT NULL,
        venue TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER, UNIQUE(target,category));
      CREATE TABLE voice_limits(key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX limit_expiry ON voice_limits(expires);
      CREATE TABLE voice_audit(trace TEXT PRIMARY KEY, at INTEGER NOT NULL, scope TEXT, operation TEXT NOT NULL,
        result TEXT NOT NULL, http INTEGER NOT NULL);
      ALTER TABLE booking_mail RENAME TO original_mail;
      CREATE TABLE booking_mail(
        booking_id TEXT REFERENCES bookings, kind TEXT NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL,
        next_try INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'waiting',
        revision INTEGER NOT NULL DEFAULT 1, event_id TEXT NOT NULL DEFAULT '', previous TEXT,
        approval_id TEXT UNIQUE REFERENCES approvals, claim TEXT, accepted_at INTEGER,
        UNIQUE(booking_id,kind,revision,event_id), CHECK(booking_id IS NOT NULL OR approval_id IS NOT NULL));
      INSERT INTO booking_mail(booking_id,kind,due,expires,next_try,attempts,state)
        SELECT booking_id,kind,due,expires,next_try,attempts,state FROM original_mail;
      DROP TABLE original_mail;
      CREATE INDEX mail_ready ON booking_mail(state,next_try);`);
    for (const { id } of db.prepare('SELECT id FROM bookings').all()) {
      db.prepare('UPDATE bookings SET reference=? WHERE id=?').run(reference(db), id);
    }
  });
}
