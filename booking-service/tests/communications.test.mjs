import test from 'node:test';
import assert from 'node:assert/strict';
import {backfillThreeHourReminders} from '../mail-schedule.mjs';
import {openStore} from '../store.mjs';
import {renderBookingEmail} from '../booking-email.mjs';
const guest={name:'Sam',phone:'0491570156',email:'sample@example.com',date:'2027-01-10',time:'09:30',guests:4};
test('new reservations confirm once, schedule Brisbane reminders, and cancel outstanding messages',()=>{
 const store=openStore(':memory:');
 try {
  const now=new Date('2027-01-01T22:00:00Z');
  const result=store.create(guest,'sample-booking-12345',now);
  assert.equal(result.status,'confirmed');
  assert.equal(store.create(guest,'sample-booking-12345',now).replayed,true);
  const jobs=store.db.prepare('SELECT kind,due FROM booking_mail ORDER BY due').all();
  assert.deepEqual(jobs.map(x=>x.kind),['confirmed','threeDays','oneDay','evening','threeHours']);
  assert.equal(new Date(jobs[3].due).toISOString(),'2027-01-09T07:00:00.000Z');
  assert.equal(new Date(jobs[4].due).toISOString(),'2027-01-09T20:30:00.000Z');
  assert.equal(store.calendar('2027-01-02')[0].total,1);
  assert.equal(store.recent()[0].id,result.id);
  store.update(result.id,{status:'cancelled',staff_notes:'Test',version:1});
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM booking_mail WHERE state='waiting'").get().n,0);
 } finally {store.db.close();}
});
test('same-day booking receives only confirmation; every active template renders without a duplicate headline',()=>{
 const store=openStore(':memory:');
 try {
  store.create(guest,'same-day-booking-12345',new Date('2027-01-10T08:45:00+10:00'));
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM booking_mail').get().n,1);
  for(const kind of ['confirmed','threeDays','oneDay','evening','threeHours']){
   const {html,text}=renderBookingEmail(kind,guest);
   assert.equal((html.match(/<h1/g)||[]).length,1);
   assert.ok(html.includes('Get Directions') && text.includes('4 guests'));
  }
 } finally {store.db.close();}
});
test('same-morning bookings schedule up to the exact three-hour cutoff; backfill is idempotent',()=>{
  const store=openStore(':memory:');
  try {
    const cutoff=new Date('2027-01-10T06:30:00+10:00');
    const eligible=store.create(guest,'eligible-booking-12345',cutoff);
    const late=store.create(guest,'short-notice-booking-12345',new Date(+cutoff+1));
    const cancelled=store.create(guest,'cancelled-booking-12345',cutoff);
    store.update(cancelled.id,{status:'cancelled',staff_notes:'',version:1});
    const ids=()=>store.db.prepare("SELECT booking_id FROM booking_mail WHERE kind='threeHours' AND state='waiting'").all().map(j=>j.booking_id);
    assert.deepEqual(ids(),[eligible.id]);
    store.db.prepare('DELETE FROM booking_mail WHERE booking_id=?').run(eligible.id); // Historical confirmed booking.
    backfillThreeHourReminders(store.db,new Date(+cutoff+1));
    assert.deepEqual(ids(),[]);
    // Restore the earlier clock and remove the short-notice fixture before it exists.
    store.db.prepare("UPDATE bookings SET status='cancelled' WHERE id=?").run(late.id);
    backfillThreeHourReminders(store.db,cutoff);
    backfillThreeHourReminders(store.db,cutoff);
    assert.deepEqual(ids(),[eligible.id]);
    const {subject,text}=renderBookingEmail('threeHours',guest);
    assert.match(subject,/this morning/);assert.match(text,/9:30 am/);assert.doesNotMatch(text,/tomorrow/i);
  } finally {store.db.close();}
});
