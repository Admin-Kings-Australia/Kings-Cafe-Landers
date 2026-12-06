import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(jobs.map(x=>x.kind),['confirmed','threeDays','oneDay','evening']);
  assert.equal(new Date(jobs[3].due).toISOString(),'2027-01-09T07:00:00.000Z');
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
  for(const kind of ['confirmed','threeDays','oneDay','evening']){
   const {html,text}=renderBookingEmail(kind,guest);
   assert.equal((html.match(/<h1/g)||[]).length,1);
   assert.ok(html.includes('Get Directions') && text.includes('4 guests'));
  }
 } finally {store.db.close();}
});
