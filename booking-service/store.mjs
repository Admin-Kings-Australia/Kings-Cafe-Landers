import {backfillThreeHourReminders,queueBookingEmails} from './mail-schedule.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {timeZone:'Australia/Brisbane',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
export const statuses = ['pending','confirmed','arrived','cancelled','no_show'];
export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
export function validate(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid booking.');
  const text = (key, max, required = true) => {
    const value = input[key];
    if ((value == null || value === '') && !required) return '';
    if(typeof value !== 'string' || !value.trim() || value.length > max) throw Error(`Please check ${key}.`);
    return value.trim();
  };
  const name=text('name',100), email=text('email',254).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Please enter a valid email.');
  let phone=text('phone',30).replace(/[ ()-]/g,'');
  if(/^0[23748]\d{8}$/.test(phone)) phone='+61'+phone.slice(1);
  if(!/^\+[1-9]\d{7,14}$/.test(phone)) throw Error('Please include a valid phone number and country code.');
  const date=text('date',10), time=text('time',5);
  if(!validDate(date) || date < today(now) || date > today(new Date(now.getTime()+366*86400000))) throw Error('Choose a date within the next year.');
  if(!/^(07|08|09|10|11):(00|30)$/.test(time)) throw Error('Choose a breakfast time from 7:00 to 11:30.');
  if(new Date(`${date}T${time}:00+10:00`) <= now) throw Error('Please choose a future time.');
  const guests=Number(input.guests);
  if(!['string','number'].includes(typeof input.guests)||!Number.isSafeInteger(guests)||guests<1) throw Error('Enter the number of guests as a positive whole number.');
  const notes=text('notes',1000,false);
  const attribution={};
  for(const key of ['campaign','landing_path','utm_source','utm_medium','utm_campaign','utm_content','utm_term','gclid','gbraid','wbraid','fbclid']) {
    if(input.attribution?.[key] != null) {
      if(typeof input.attribution[key] !== 'string' || input.attribution[key].length>500) throw Error('Invalid campaign information.');
      attribution[key]=input.attribution[key];
    }
  }
  return {name,email,phone,date,time,guests,notes,attribution};
}
export function openStore(path) {
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY,email TEXT NOT NULL,phone TEXT NOT NULL,UNIQUE(email,phone));
    CREATE TABLE IF NOT EXISTS bookings(id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES customers(id),name TEXT NOT NULL,date TEXT NOT NULL,time TEXT NOT NULL,guests INTEGER NOT NULL,notes TEXT NOT NULL,staff_notes TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',attribution TEXT NOT NULL,created_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,request_key TEXT NOT NULL UNIQUE,payload_hash TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS booking_date ON bookings(date,time);
    CREATE INDEX IF NOT EXISTS booking_customer ON bookings(customer_id,date);
    CREATE TABLE IF NOT EXISTS breakfast_traffic(
      day TEXT NOT NULL, event TEXT NOT NULL, total INTEGER NOT NULL,
      PRIMARY KEY(day,event));
    CREATE TABLE IF NOT EXISTS pin_attempts(id INTEGER PRIMARY KEY,attempts INTEGER NOT NULL,until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS booking_mail(booking_id TEXT NOT NULL REFERENCES bookings(id),kind TEXT NOT NULL,due INTEGER NOT NULL,expires INTEGER NOT NULL,next_try INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'waiting',PRIMARY KEY(booking_id,kind));
    CREATE INDEX IF NOT EXISTS mail_ready ON booking_mail(state,next_try);
    CREATE INDEX IF NOT EXISTS booking_created ON bookings(created_at DESC);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,expires INTEGER NOT NULL);`);
  backfillThreeHourReminders(db,new Date());
  return {
    db,
    countTraffic(event) {
      db.prepare(`INSERT INTO breakfast_traffic(day,event,total) VALUES(?,?,1)
        ON CONFLICT(day,event) DO UPDATE SET total=total+1`).run(today(),event);
    },
    traffic(day) {
      const totals={page_view:0,booking_open:0};
      for(const row of db.prepare('SELECT event,total FROM breakfast_traffic WHERE day=?').all(day)) {
        totals[row.event]=row.total;
      }
      return totals;
    },
    create(input,key,now=new Date()) {
      if(typeof key!=='string'|| !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) throw Error('A valid request key is required.');
      // Check retries before time validation: a saved request remains retrievable after its slot passes.
      const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const previous=db.prepare('SELECT id,status,payload_hash FROM bookings WHERE request_key=?').get(key);
      if(previous) {
        if(previous.payload_hash!==hash) throw Error('This request key was already used. Start a new booking.');
        return {id:previous.id,status:previous.status,replayed:true};
      }
      const b=validate(input,now), id=randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT OR IGNORE INTO customers VALUES(?,?,?)').run(randomUUID(),b.email,b.phone);
        const customer=db.prepare('SELECT id FROM customers WHERE email=? AND phone=?').get(b.email,b.phone);
        db.prepare(`INSERT INTO bookings(id,customer_id,name,date,time,guests,notes,status,attribution,created_at,request_key,payload_hash) VALUES(?,?,?,?,?,?,?,'confirmed',?,?,?,?)`).run(id,customer.id,b.name,b.date,b.time,b.guests,b.notes,JSON.stringify(b.attribution),now.toISOString(),key,hash);
        queueBookingEmails(db,id,b,now);
        db.exec('COMMIT');return {id,status:'confirmed',replayed:false};
      } catch(error) {db.exec('ROLLBACK');throw error;}
    },
    list(date) {
      if(!validDate(date)) throw Error('Invalid date.');
      return db.prepare(`SELECT b.id,b.customer_id,b.name,c.email,c.phone,b.date,b.time,b.guests,b.notes,b.staff_notes,b.status,b.version,
        (SELECT COUNT(*) FROM bookings h WHERE h.customer_id=b.customer_id) booking_count,
        (SELECT COUNT(*) FROM bookings h WHERE h.customer_id=b.customer_id AND h.status='arrived') visit_count
        FROM bookings b JOIN customers c ON c.id=b.customer_id WHERE b.date=? ORDER BY b.time,b.created_at`).all(date);
    },
    recent() {
      return db.prepare('SELECT id,name,date,time,guests,status,created_at FROM bookings ORDER BY created_at DESC,rowid DESC LIMIT 30').all();
    },
    received(from, to, page = 1) {
      if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
        throw Error('Choose a valid received date range.');
      }
      if (!Number.isSafeInteger(page) || page < 1) throw Error('Invalid page.');
      const filters = [], args = [];
      if (from) {
        filters.push('created_at >= ?');
        args.push(new Date(from + 'T00:00:00+10:00').toISOString());
      }
      if (to) {
        filters.push('created_at < ?');
        args.push(new Date(Date.parse(to + 'T00:00:00+10:00') + 86400000).toISOString());
      }
      const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
      const total = db.prepare(`SELECT COUNT(*) AS count FROM bookings ${where}`).get(...args).count;
      const pageSize = 50;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const currentPage = Math.min(page, pages);
      const rows = db.prepare(`SELECT id,name,date,time,guests,status,created_at,
        date(created_at, '+10 hours') AS received_day,
        COUNT(*) OVER (PARTITION BY date(created_at, '+10 hours')) AS day_total
        FROM bookings ${where} ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?`)
        .all(...args, pageSize, (currentPage - 1) * pageSize);
      return {total, page: currentPage, pages, rows};
    },
    calendar(day) {
      if(!validDate(day)) throw Error('Invalid calendar date.');
      return db.prepare(`SELECT date,COUNT(*) total FROM bookings WHERE date>=? AND date<date(?, '+1 month') GROUP BY date ORDER BY date`).all(day.slice(0,7)+'-01',day.slice(0,7)+'-01');
    },
    history(id) {return db.prepare('SELECT id,name,date,time,guests,status,notes FROM bookings WHERE customer_id=? ORDER BY date DESC,time DESC').all(id);},
    update(id,{status,staff_notes,version}) {
      if(!statuses.includes(status)||typeof staff_notes!=='string'||staff_notes.length>2000||!Number.isInteger(version)) throw Error('Invalid update.');
      db.exec('BEGIN IMMEDIATE');
      try {
        const before=db.prepare('SELECT status,date,time FROM bookings WHERE id=?').get(id);
        const changed=db.prepare('UPDATE bookings SET status=?,staff_notes=?,version=version+1 WHERE id=? AND version=?').run(status,staff_notes.trim(),id,version).changes>0;
        if(changed && status!==before.status) {
          if(status==='confirmed') queueBookingEmails(db,id,before,new Date());
          else db.prepare("UPDATE booking_mail SET state='skipped' WHERE booking_id=? AND state='waiting'").run(id);
        }
        db.exec('COMMIT');return changed;
      } catch(error) {db.exec('ROLLBACK');throw error;}
    }
  };
}
