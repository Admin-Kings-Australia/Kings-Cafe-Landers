import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {openStore,today} from '../store.mjs';
import {addDays} from '../venues.mjs';
import {makeHandler} from '../server.mjs';
import {mailBatch,createMailRoutes} from '../mail-worker.mjs';
import {renderBookingEmail} from '../booking-email.mjs';

const schedule={weekdays:[0,1,2,3,4,5,6],closedDates:[],dinnerStart:960,lastSitting:1230,interval:30,maxGuests:8,covers:32,horizon:90};
const contact={name:'Preview Guest',email:'guest@example.invalid',phone:'0491570006',guests:2,
  attribution:{utm_campaign:'same-campaign',utm_source:'website'}};
const now=new Date('2027-01-02T14:01:00Z'); // 3 January, 00:01 Brisbane
const cafe={...contact,date:'2027-01-12',time:'08:00'};
const steak={...contact,date:'2027-01-13',time:'18:00'};
function fixture(t,settings=schedule) {
  const s=openStore(':memory:',{steakhouse:settings}); t.after(()=>s.db.close());return s;
}

test('one guest has two venues and independent service-date and received-date totals',t=>{
  const s=fixture(t);
  const key=randomUUID(), steakKey=randomUUID();
  const a=s.create(cafe,key,now), b=s.create(steak,steakKey,now,'steakhouse');
  assert.equal(s.create(steak,steakKey,new Date('2028-01-01'),'steakhouse').id,b.id);
  assert.throws(()=>s.create(steak,steakKey,now,'cafe'),/already used/);
  assert.throws(()=>s.create(cafe,key,now,'steakhouse'),/already used/);
  assert.throws(()=>s.create({...steak,venue:'cafe'},randomUUID(),now,'steakhouse'),/does not match/);
  for(const [venue,day,id] of [['cafe',cafe.date,a.id],['steakhouse',steak.date,b.id]]) {
    const rows=s.list(day,venue); assert.deepEqual(rows.map(r=>r.id),[id]);
    assert.deepEqual(s.calendar(day,venue).map(r=>[r.date,r.total]),[[day,1]]);
    assert.deepEqual(s.recent(venue).map(r=>r.id),[id]);
    const report=s.received('2027-01-03','2027-01-03',1,venue);
    assert.equal(report.total,1);assert.equal(report.rows[0].day_total,1);assert.equal(report.rows[0].id,id);
    assert.equal(s.received('2027-01-02','2027-01-02',1,venue).total,0);
    assert.equal(s.list('2027-01-03',venue).length,0);
  }
  assert.equal(s.list(steak.date,'cafe').length,0);
  const customer=s.list(cafe.date)[0].customer_id;
  assert.equal(s.list(steak.date,'steakhouse')[0].customer_id,customer);
  assert.deepEqual(s.history(customer).map(r=>r.venue),['steakhouse','cafe']);
  const tags=s.db.prepare('SELECT DISTINCT attribution FROM bookings').all();
  assert.equal(tags.length,1);assert.deepEqual(JSON.parse(tags[0].attribution),contact.attribution);
});

test('sittings enforce venue, party size, closed dates, weekdays and covers, including reactivation',t=>{
  const s=fixture(t,{...schedule,covers:2,maxGuests:2,weekdays:[3],closedDates:['2027-01-20']});
  assert.throws(()=>s.create(steak,randomUUID(),now),/breakfast/);
  for(const extra of [{time:'08:00'},{time:'21:00'},{date:'2027-01-14'},{date:'2027-01-20'},{guests:3}])
    assert.throws(()=>s.create({...steak,...extra},randomUUID(),now,'steakhouse'));
  const a=s.create(steak,randomUUID(),now,'steakhouse');
  const available=()=>s.availability(steak.date,2,now).slots.find(s=>s.time===steak.time).available;
  assert.equal(available(),false);
  assert.throws(()=>s.create(steak,randomUUID(),now,'steakhouse'),/unavailable/);
  const change={status:'cancelled',staff_notes:'Test',version:1};
  assert.equal(s.update(a.id,change,'cafe'),false);
  assert.equal(s.update(a.id,change,'steakhouse'),true);assert.equal(available(),true);
  s.create(steak,randomUUID(),now,'steakhouse');
  // The restored booking would exceed the sitting's capacity (or be in the past).
  assert.throws(()=>s.update(a.id,{...change,status:'confirmed',version:2},'steakhouse'));
  assert.equal(s.history(s.list(steak.date,'steakhouse')[0].customer_id).filter(i=>i.status==='confirmed').length,1);
  const disabled=fixture(t,null);
  assert.throws(()=>disabled.create(steak,randomUUID(),now,'steakhouse'),/closed/);
  assert.equal(disabled.create(cafe,randomUUID(),now).status,'confirmed');
});

test('worker sends venue-specific confirmations and eligible reminders; cancellation isolates the table',async t=>{
  const s=fixture(t);
  const a=s.create(cafe,randomUUID(),now), b=s.create(steak,randomUUID(),now,'steakhouse');
  const lunch=s.create({...steak,time:'13:30'},randomUUID(),now,'steakhouse');
  const messages=[];
  const routes=createMailRoutes({GOOGLE_MAIL_APP_PASSWORD:'fixture'},()=>({async sendMail(m){messages.push(m);}}));
  const deliver=clock=>mailBatch(s.db,routes,()=>+clock)();
  await deliver(now);
  assert.equal(messages.length,3);
  for(const [id,meal,brand] of [[a.id,'breakfast','KINGS Café'],[lunch.id,'lunch','KINGS Steaks & Seafood'],[b.id,'dinner','KINGS Steaks & Seafood']]){
    const mail=messages.find(m=>m.messageId.includes(id));
    assert.equal(mail.from.address,'info@kingsaustralia.com');assert.equal(mail.from.name,brand);
    if(meal==='breakfast') assert.ok(mail.subject.includes(meal));
    else assert.match(mail.subject,/^Table for 2 confirmed · Wednesday, 13 January at (1:30|6:00) pm$/);
    assert.ok(mail.text.includes(meal));assert.ok(mail.text.includes(brand));
    assert.ok(decodeURIComponent(mail.text.replaceAll('+',' ')).includes(brand));
    if(meal!=='breakfast') assert.doesNotMatch(mail.html,/KINGS Café|breakfast-preview|kingscafe\.com/i);
    const jobs=s.db.prepare('SELECT kind,due FROM booking_mail WHERE booking_id=? ORDER BY due').all(id);
    assert.equal(jobs.length,meal==='breakfast'?5:3);
    const visit=Date.parse((meal==='breakfast'?cafe.date:steak.date)+'T'+(meal==='breakfast'?cafe.time:meal==='lunch'?'13:30':steak.time)+':00+10:00');
    const timings=meal==='breakfast'?[['threeDays',72],['oneDay',24],['threeHours',3]]:[['oneDay',24],['twoHours',2]];
    for(const [kind,hours] of timings) assert.equal(jobs.find(j=>j.kind===kind).due,visit-hours*3600000);
    if(meal==='breakfast') assert.equal(jobs.find(j=>j.kind==='evening').due,Date.parse((meal==='breakfast'?'2027-01-11':'2027-01-12')+'T17:00:00+10:00'));
  }
  s.update(b.id,{status:'cancelled',staff_notes:'Preview',version:1},'steakhouse');
  const jobs=s.db.prepare("SELECT * FROM booking_mail WHERE state='waiting' ORDER BY due").all();
  assert.equal(jobs.length,6);
  for(const job of jobs) await deliver(job.due);
  assert.equal(messages.length,9);assert.equal(messages.filter(m=>m.messageId.includes(b.id)).length,1);
  assert.equal(messages.filter(m=>m.messageId.includes(lunch.id) && /lunch/i.test(m.text)).length,3);
  for(const kind of ['confirmed','oneDay','twoHours']){
    const m=renderBookingEmail(kind,{...steak,venue:'steakhouse',service:'dinner'});
    if(kind==='confirmed') assert.match(m.preheader,/dinner/i);
    else if(kind==='twoHours') assert.match(m.subject,/dinner/i);
    else assert.match(m.subject,/tomorrow/);
    assert.doesNotMatch(m.text,/café|breakfast/i);
    assert.match(decodeURIComponent(m.text.replaceAll('+',' ')),/destination=KINGS Steaks & Seafood, 10A Frank Street/);
  }
});

test('upgrade an actual legacy layout twice and replay a pre-migration café booking',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kings-preview-migration-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'test.sqlite'), db=new DatabaseSync(path);
  db.exec(`CREATE TABLE customers(id TEXT PRIMARY KEY,email TEXT,phone TEXT,UNIQUE(email,phone));
    CREATE TABLE bookings(id TEXT PRIMARY KEY,customer_id TEXT,name TEXT,date TEXT,time TEXT,guests INTEGER,notes TEXT,staff_notes TEXT,status TEXT,attribution TEXT,created_at TEXT,version INTEGER,request_key TEXT UNIQUE,payload_hash TEXT)`);
  const key=randomUUID(), hash=createHash('sha256').update(JSON.stringify(cafe)).digest('hex');
  db.prepare('INSERT INTO customers VALUES(?,?,?)').run('guest',cafe.email,'+61491570006');
  db.prepare('INSERT INTO bookings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('saved','guest',cafe.name,cafe.date,cafe.time,2,'','','confirmed','{}',now.toISOString(),1,key,hash);
  db.close();
  for(let i=0;i<2;i++){
    const s=openStore(path,{steakhouse:schedule});
    try {
      const backup=new DatabaseSync(join(dir,'backups','before-venues.sqlite'),{readOnly:true});
      try {
        assert.equal(backup.prepare('SELECT id FROM bookings').get().id,'saved');
        assert.ok(!backup.prepare('PRAGMA table_info(bookings)').all().some(col=>col.name==='venue'));
      } finally {backup.close();}
      assert.equal(s.create(cafe,key,now).id,'saved');assert.equal(s.list(cafe.date)[0].venue,'cafe');
      assert.equal(s.list(cafe.date,'steakhouse').length,0);
      assert.equal(s.db.prepare('SELECT service FROM bookings').get().service,'breakfast');
    } finally{s.db.close();}
  }
});

test('guest route accepts steakhouse bookings without a PIN and one staff session reads both books',async t=>{
  const s=fixture(t), staff='https://staff.example', guest='https://dinner.example';
  const handle=makeHandler({store:s,pin:'0987',origins:[staff],steakhouseOrigins:[guest]});
  async function request(path,method='GET',body,origin=guest,extra={}) {
    const req=Readable.from(body?[JSON.stringify(body)]:[]);
    Object.assign(req,{url:path,method,headers:{origin,'content-type':'application/json',...extra},socket:{remoteAddress:'127.0.0.1'}});
    const result={};
    await handle(req,{writeHead(code,headers){Object.assign(result,{code,headers});},end(value){result.body=value?JSON.parse(value):null;}});
    return result;
  }
  const day=addDays(today(),7), route='/api/venues/steakhouse', key={'idempotency-key':randomUUID()};
  const slots=await request(route+'/availability?date='+day+'&guests=2');
  assert.equal(slots.code,200);assert.equal(slots.headers['Access-Control-Allow-Origin'],guest);
  const data={...steak,date:day};
  assert.equal((await request(route+'/bookings','POST',data,guest,key)).code,201);
  assert.equal((await request(route+'/bookings','POST',data,guest,key)).code,200);
  assert.equal((await request('/api/bookings','POST',data,staff,key)).code,409);
  assert.equal((await request('/api/bookings','POST',{...cafe,date:day},staff,{'idempotency-key':randomUUID()})).code,201);
  assert.equal((await request('/api/session','POST',{pin:'0987'})).code,403);
  assert.equal((await request('/api/bookings','GET',null,staff)).code,401);
  const login=await request('/api/session','POST',{pin:'0987'},staff);
  const auth={cookie:login.headers['Set-Cookie'].split(';')[0]};
  for(const venue of ['cafe','steakhouse']){
    const daily=(await request('/api/bookings?date='+day+'&venue='+venue,'GET',null,staff,auth)).body;
    assert.deepEqual(daily.bookings.map(b=>b.venue),[venue]);
  }
  assert.equal((await request('/api/bookings?venue=unknown','GET',null,staff,auth)).code,400);
});

test('fourteen guests book online and larger groups can choose a preferred time to call about',t=>{
  const groupSchedule={...schedule,maxGuests:14,closedDates:['2027-01-14']};
  const s=fixture(t,groupSchedule);
  assert.equal(s.create({...steak,guests:14},randomUUID(),now,'steakhouse').status,'confirmed');
  for(const guests of [15,50,1000]) {
    const times=s.availability(steak.date,guests,now);
    assert.equal(times.slots.filter(slot=>slot.canEnquire).length,16);
    assert.equal(times.slots.some(slot=>slot.available),false);
    assert.equal(s.availability('2027-01-14',guests,now).slots.some(slot=>slot.canEnquire),false);
    assert.throws(()=>s.create({...steak,guests},randomUUID(),now,'steakhouse'),/call/i);
  }
  assert.equal(s.list(steak.date,'steakhouse').length,1);
});

test('the booth confirmation includes only this booking’s guest request and embeds both header sizes once', async t=>{
  const s=fixture(t);
  const key=randomUUID();
  const request={...steak,name:"Ana O'Neil & Co",notes:'Window <seat> & quiet\r\nBirthday dinner'};
  const b=s.create(request,key,now,'steakhouse');
  s.create(request,key,now,'steakhouse');
  s.db.prepare('UPDATE bookings SET staff_notes=? WHERE id=?').run('Staff only',b.id);
  const sent=[];
  const routes=createMailRoutes({GOOGLE_MAIL_APP_PASSWORD:'fixture'},()=>({sendMail:async m=>sent.push(m)}));
  const deliver=mailBatch(s.db,routes,()=>+now);
  await deliver(); await deliver();
  assert.equal(sent.length,1);
  const [mail]=sent;
  assert.equal(mail.replyTo,'info@kingsaustralia.com');
  assert.equal(mail.to.address,request.email);
  assert.equal(mail.subject,'Table for 2 confirmed · Wednesday, 13 January at 6:00 pm');
  assert.match(mail.html,/Hi Ana,/);
  assert.match(mail.html,/Ana O&#39;Neil &amp; Co/);
  assert.match(mail.html,/Wednesday, 13 January 2027/);
  assert.match(mail.html,/Window &lt;seat&gt; &amp; quiet<br>Birthday dinner/);
  assert.match(mail.text,/Window <seat> & quiet\nBirthday dinner/);
  assert.match(mail.text,/We’ve let our team know/);
  assert.match(mail.html,/tel:\+61436340324/);
  assert.doesNotMatch(mail.html+mail.text,/Staff only|Olivia Martin|<seat onclick|srcdoc|data:image/);
  assert.equal(mail.attachments.length,2);
  for(const file of mail.attachments) {
    assert.equal(file.contentDisposition,'inline');
    assert.equal(file.contentType,'image/jpeg');
    assert.equal(file.content.readUInt16BE(0),0xffd8);
    assert.equal(mail.html.split('cid:'+file.cid).length,2);
  }
});

test('solo lunch skips blank requests and non-reservation messages exclude booth artwork and notes',()=>{
  const guest={...steak,venue:'steakhouse',service:'lunch',time:'13:00',guests:1,notes:'   '};
  const solo=renderBookingEmail('confirmed',guest);
  assert.match(solo.subject,/Table for 1 confirmed .*1:00 pm/);
  for(const part of [solo.text,solo.html]) {
    assert.match(part,/1 person/);
    assert.match(part,/for lunch!/);
    assert.doesNotMatch(part,/Special Request|let our team know|dinner/);
  }
  for(const [kind,booking] of [['confirmed',cafe],['received',guest]]) {
    const mail=renderBookingEmail(kind,{...booking,notes:'Only on confirmation'});
    assert.equal(mail.attachments,undefined);
    assert.doesNotMatch(mail.text+mail.html,/Only on confirmation|cid:booth/);
  }
});

const steakSender='bookings@kingssteaksandseafood.com.au';
const dualMail={GOOGLE_MAIL_APP_PASSWORD:'cafe fixture',STEAKHOUSE_RESEND_API_KEY:'steak-fixture',STEAKHOUSE_MAIL_FROM:steakSender};

test('all three steakhouse jobs use the dedicated sender while breakfast stays on Google',async t=>{
  const s=fixture(t);
  const google=[],resend=[];
  const routes=createMailRoutes(dualMail,opts=>{
    assert.equal(opts.secure,true);
    assert.equal(opts.port,465);
    const cafe=opts.host==='smtp.gmail.com';
    if(!cafe) assert.equal(opts.host,'smtp.resend.com');
    assert.equal(opts.auth.user,cafe?'info@kingsaustralia.com':'resend');
    assert.equal(opts.auth.pass,cafe?'cafefixture':'steak-fixture');
    return {async sendMail(m){(cafe?google:resend).push(m);}};
  });
  s.create(cafe,randomUUID(),now);
  const id=s.create({...steak,notes:'Booth please'},randomUUID(),now,'steakhouse').id;
  for(const {due} of s.db.prepare('SELECT DISTINCT due FROM booking_mail ORDER BY due').all()) {
    await mailBatch(s.db,routes,()=>due)();
  }
  assert.equal(google.length,5);
  assert.equal(resend.length,3);
  for(const m of google) {
    assert.equal(m.from.address,'info@kingsaustralia.com');
    assert.equal(m.replyTo,m.from.address);
    assert.equal(m.headers,undefined);
    assert.doesNotMatch(m.text,/Booth please/);
  }
  assert.equal(new Set(resend.map(m=>m.headers['Resend-Idempotency-Key'])).size,3);
  for(const m of resend) {
    assert.equal(m.from.address,steakSender);
    assert.equal(m.replyTo,m.from.address);
    assert.equal(m.from.name,'KINGS Steaks & Seafood');
    assert.match(m.messageId,/@kingssteaksandseafood\.com\.au>$/);
    assert.equal(m.to.address,steak.email);
  }
  assert.equal(resend[0].headers['Resend-Idempotency-Key'],'steakhouse/'+id+'/confirmed');
  assert.match(resend[0].html,/Booth please/);
  assert.equal(resend[0].attachments.length,2);
});

test('staged keys leave current mail alone and an incomplete switch isolates only the affected venue',async t=>{
  const s=fixture(t);
  const sent=[];
  const connect=()=>({async sendMail(m){sent.push(m.from.address);}});
  const staged=createMailRoutes({...dualMail,STEAKHOUSE_MAIL_FROM:''},connect);
  assert.equal(staged.steakhouse,staged.cafe);
  assert.equal(createMailRoutes({...dualMail,STEAKHOUSE_MAIL_FROM:'wrong@example.com'},connect).steakhouse,null);
  s.create(steak,randomUUID(),now,'steakhouse');
  s.create(cafe,randomUUID(),now);
  const disabled=createMailRoutes({...dualMail,STEAKHOUSE_RESEND_API_KEY:''},connect);
  await mailBatch(s.db,disabled,()=>+now)();
  assert.deepEqual(sent,['info@kingsaustralia.com']);
  const solo=createMailRoutes({...dualMail,GOOGLE_MAIL_APP_PASSWORD:''},connect);
  await mailBatch(s.db,solo,()=>+now)();
  assert.deepEqual(sent,['info@kingsaustralia.com',steakSender]);
});

test('an ambiguous steakhouse SMTP error retries with the same key without falling back or sending twice',async t=>{
  const s=fixture(t);
  s.create(steak,randomUUID(),now,'steakhouse');
  let clock=+now;
  const keys=[];
  const routes=createMailRoutes(dualMail,options=>({async sendMail(m){
    assert.equal(options.host,'smtp.resend.com');
    keys.push(m.headers['Resend-Idempotency-Key']);
    if(keys.length===1) throw Object.assign(Error('temporary'),{responseCode:451});
  }}));
  const tick=mailBatch(s.db,routes,()=>clock);
  await tick();await tick();
  assert.equal(keys.length,1);
  clock+=61000;await tick();await tick();
  assert.equal(keys.length,2);
  assert.equal(keys[0],keys[1]);
  assert.equal(s.db.prepare("SELECT state FROM booking_mail WHERE kind='confirmed'").get().state,'sent');
});

test('no-reply confirmations and reminders include call instructions without changing cafe content',async t=>{
  const s=fixture(t);
  const sent=[];
  const from='no-reply@kingssteaksandseafood.com.au';
  const routes=createMailRoutes({...dualMail,STEAKHOUSE_MAIL_FROM:from},()=>({async sendMail(m){sent.push(m);}}));
  s.create(steak,randomUUID(),now,'steakhouse');
  s.create(cafe,randomUUID(),now);
  for(const {due} of s.db.prepare('SELECT DISTINCT due FROM booking_mail ORDER BY due').all()) {
    await mailBatch(s.db,routes,()=>due)();
  }
  assert.equal(sent.filter(m=>m.from.address===from).length,3);
  for(const m of sent){
    if(m.from.address===from) {
      assert.equal(m.replyTo,from);
      assert.match(m.html,/tel:\+61436340324/);
      assert.match(m.text,/0436 340 324/);
      assert.match(m.html,/Replies to this email are not monitored/);
      assert.match(m.text,/Replies to this email are not monitored/);
      assert.doesNotMatch(m.text+m.html,/kingsaustralia\.com|kingscafe\.com\.au/);
    } else {
      assert.doesNotMatch(m.html+m.text,/Replies to this email are not monitored/);
    }
  }
});

test('test command requires a private sending key and exactly one recipient and never uses Google',async()=>{
  const {sendSample}=await import('../send-steakhouse-sample.mjs');
  const messages=[];
  const connect=options=>({async sendMail(mail){
    assert.equal(options.host,'smtp.resend.com');
    messages.push(mail);
    return {accepted:[mail.to.address],rejected:[],messageId:mail.messageId};
  }});
  const env=dualMail;
  await assert.rejects(sendSample('no-reply','a@example.org,b@example.org',{env,connect}));
  await assert.rejects(sendSample('no-reply','a@example.org',{env:{GOOGLE_MAIL_APP_PASSWORD:'fixture'},connect}));
  await sendSample('no-reply','a@example.org',{env,connect});
  assert.equal(messages.length,1);
  assert.match(messages[0].subject,/^\[TEST\] Table for 4 confirmed/);
  assert.equal(messages[0].from.address,'no-reply@kingssteaksandseafood.com.au');
  assert.equal(messages[0].attachments.length,2);
});
