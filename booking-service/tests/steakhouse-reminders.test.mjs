import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {openStore} from '../store.mjs';
import {reconcileReminders} from '../mail-schedule.mjs';
import {mailBatch} from '../mail-worker.mjs';
import {renderBookingEmail} from '../booking-email.mjs';
import {sendSample} from '../send-steakhouse-sample.mjs';

const schedule=JSON.parse(readFileSync(new URL('../steakhouse-schedule.json',import.meta.url)));
const dinner={date:'2027-01-09',time:'18:30',name:'Olivia Martin',guests:4,email:'test@example.invalid',phone:'0491570006'};
const hour=3600000;
const visit=Date.parse('2027-01-09T18:30:00+10:00');
const from='no-reply@kingssteaksandseafood.com.au';
function fixture(t){
  const store=openStore(':memory:',{steakhouse:schedule});
  const {db}=store;
  t.after(()=>db.close());
  const create=hours=>store.create(dinner,randomUUID(),new Date(visit-hours*hour),'steakhouse').id;
  const waiting=id=>db.prepare("SELECT kind FROM booking_mail WHERE booking_id=? AND state='waiting' ORDER BY due,kind").all(id).map(r=>r.kind);
  return {db,store,create,waiting};
}

test('short notice and exact boundaries are evaluated in Brisbane time',t=>{
  const {create,waiting}=fixture(t);
  assert.deepEqual(waiting(create(24)),['confirmed','oneDay','twoHours']);
  assert.deepEqual(waiting(create(23.99)),['confirmed','twoHours']);
  assert.deepEqual(waiting(create(2)),['confirmed','twoHours']);
  assert.deepEqual(waiting(create(1.99)),['confirmed']);
});

test('repeated migration replaces only future unsent reminders and preserves retries and cancellations',t=>{
  const {db,create,waiting,store}=fixture(t);
  const active=create(90),cancelled=create(90),sent=create(90),retry=create(90);
  db.exec("DELETE FROM booking_mail WHERE kind='twoHours'");
  for(const id of [active,cancelled,sent,retry]){
    for(const [kind,h] of [['evening',25.5],['threeDays',72],['threeHours',3]]){
      const due=visit-h*hour;
      db.prepare('INSERT INTO booking_mail(booking_id,kind,due,next_try,expires) VALUES(?,?,?,?,?)').run(id,kind,due,due,due+2*hour);
    }
  }
  db.exec("UPDATE booking_mail SET state='sent' WHERE kind='confirmed'");
  db.prepare("UPDATE booking_mail SET state='sent' WHERE booking_id=? AND kind IN ('evening','threeHours')").run(sent);
  db.prepare("UPDATE booking_mail SET attempts=1,next_try=due+60000 WHERE booking_id=? AND kind='oneDay'").run(retry);
  store.update(cancelled,{version:1,status:'cancelled',staff_notes:''},'steakhouse');
  const when=new Date(visit-25*hour);
  reconcileReminders(db,when);
  assert.deepEqual(reconcileReminders(db,when),{retired:0,added:0});
  assert.deepEqual(waiting(active),['oneDay','twoHours']);
  assert.deepEqual(waiting(retry),['oneDay','twoHours']);
  assert.equal(db.prepare("SELECT next_try FROM booking_mail WHERE booking_id=? AND kind='oneDay'").get(retry).next_try,visit-24*hour+60000);
  assert.deepEqual(waiting(cancelled),[]);
  assert.deepEqual(waiting(sent),[]);
  assert.equal(db.prepare("SELECT count(*) n FROM booking_mail WHERE state='sent'").get().n,6);
});

test('cutover skips past deadlines and leaves the entire breakfast queue unchanged',t=>{
  const {db,create,waiting,store}=fixture(t);
  const id=create(90);
  store.create({...dinner,time:'08:30'},randomUUID(),new Date(visit-90*hour),'cafe');
  const cafeRows=()=>db.prepare('SELECT * FROM booking_mail WHERE booking_id!=? ORDER BY kind').all(id);
  const before=cafeRows();
  db.prepare("DELETE FROM booking_mail WHERE booking_id=? AND kind!='confirmed'").run(id);
  reconcileReminders(db,new Date(visit-23*hour));
  assert.deepEqual(waiting(id),['confirmed','twoHours']);
  assert.deepEqual(cafeRows(),before);
  assert.equal(before.length,5);
});

test('cancellation after the day reminder prevents any further delivery, including after restart',async t=>{
  const {db,create,store}=fixture(t);
  const id=create(80);
  const sent=[];
  const routes={steakhouse:{sender:from,smtp:{async sendMail(msg){sent.push(msg)}}}};
  const deliver=ms=>mailBatch(db,routes,()=>ms)();
  await deliver(visit-80*hour);await deliver(visit-24*hour-1);assert.equal(sent.length,1);
  await deliver(visit-24*hour);await deliver(visit-24*hour);assert.equal(sent.length,2);
  store.update(id,{version:1,status:'cancelled',staff_notes:''},'steakhouse');
  reconcileReminders(db,new Date(visit-23*hour));
  await deliver(visit-2*hour);
  assert.equal(sent.length,2);
});

test('the two-hour reminder sends only once and expires after ten minutes',async t=>{
  const {db,create}=fixture(t);
  const sent=[];
  const routes={steakhouse:{sender:from,smtp:{async sendMail(msg){sent.push(msg)}}}};
  const deliver=ms=>mailBatch(db,routes,()=>ms)();
  const a=create(5);await deliver(visit-5*hour);
  await deliver(visit-2*hour-1);assert.equal(sent.length,1);
  await deliver(visit-2*hour);await deliver(visit-2*hour);assert.equal(sent.length,2);
  assert.equal(sent[1].headers['Resend-Idempotency-Key'],'steakhouse/'+a+'/twoHours');
  create(4);await deliver(visit-4*hour);
  await deliver(visit-2*hour+600000);assert.equal(sent.length,3);
  assert.equal(db.prepare("SELECT count(*) n FROM booking_mail WHERE kind='twoHours' AND state='skipped'").get().n,1);
});

test('approved reminders personalise every sitting, keep requests private and have matching inline artwork',()=>{
  for(let m=780;m<=schedule.lastSitting;m+=schedule.interval){
    const time=Math.floor(m/60)+':'+String(m%60).padStart(2,'0'),service=m>=schedule.dinnerStart?'dinner':'lunch';
    const clock=(Math.floor(m/60)-12)+time.slice(2)+' pm';
    const booking={...dinner,name:'Olivia <M> & Co',venue:'steakhouse',service,time,notes:'Private preferences',staff_notes:'Staff only'};
    for(const kind of ['oneDay','twoHours']){
      const msg=renderBookingEmail(kind,booking,{noReply:true});
      const day=kind==='oneDay';
      const label=service==='lunch'?'Lunch':'Dinner';
      assert.equal(msg.subject,day?'Your table at KINGS tomorrow at '+clock:label+' at KINGS in 2 hours · '+clock);
      assert.ok(msg.html.includes(day?'See You Tomorrow':label+' at '+clock));
      assert.match(msg.html,/Olivia &lt;M&gt; &amp; Co/);
      assert.match(msg.html,/Saturday, 9 January 2027/);
      assert.doesNotMatch(msg.html+msg.text+msg.preheader,/Private preferences|Staff only|three hours|breakfast|—/i);
      assert.equal(msg.html.includes('Your Special Request'),day);
      assert.equal(msg.text.includes('Your Special Request'),day);
      assert.equal(msg.attachments.length,2);
      for(const a of msg.attachments) {
        assert.ok(a.filename.startsWith(day?'tomorrow-':service+'-'+time.replace(':','')+'-'));
        assert.ok(a.content.length>10000 && a.content.length<200000);
        assert.equal(a.content.readUInt16BE(0),0xffd8);
        assert.equal(msg.html.split('cid:'+a.cid).length,2);
      }
    }
  }
  const solo={...dinner,venue:'steakhouse',service:'dinner',guests:1,notes:'   '};
  const blank=renderBookingEmail('oneDay',solo);
  assert.match(blank.html,/1 person/);
  assert.doesNotMatch(blank.html+blank.text,/Special Request/);
  const unknown=renderBookingEmail('twoHours',{...solo,time:'18:45'});
  assert.match(unknown.html,/Dinner at 6:45 pm/);assert.equal(unknown.attachments.length,0);
});

test('sample helper sends only the explicit reminder using a synthetic reservation',async()=>{
 const mails=[];
 const connect=()=>({async sendMail(msg){mails.push(msg);return {accepted:[msg.to.address],rejected:[]}}});
 const send=kind=>sendSample('no-reply',dinner.email,{env:{STEAKHOUSE_RESEND_API_KEY:'fixture'},kind,connect});
 await assert.rejects(send('threeHours'));
 await send('oneDay');await send('twoHours');
 assert.deepEqual(mails.map(m=>m.subject),['[TEST] Your table at KINGS tomorrow at 6:30 pm','[TEST] Dinner at KINGS in 2 hours · 6:30 pm']);
});
