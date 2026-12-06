import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {openStore,today,validate} from '../store.mjs';
import {makeHandler} from '../server.mjs';
const now=new Date('2026-11-15T20:00:00Z');
const booking=(extra={})=>({name:'Test Guest',email:'test@example.com',phone:'0412 345 678',date:'2026-11-16',time:'09:00',guests:'3',notes:'Birthday',attribution:{campaign:'escape-the-usual-breakfast',utm_source:'facebook'},...extra});
const key='12345678-test-booking';
const fixture=()=>openStore(':memory:');
test('Brisbane day rolls over at 14:00 UTC',()=>{assert.equal(today(new Date('2026-11-15T13:59:59Z')),'2026-11-15');assert.equal(today(new Date('2026-11-15T14:00:00Z')),'2026-11-16')});
test('larger groups can request a table with their full headcount',()=>{assert.equal(validate(booking({guests:'18'}),now).guests,18);});
test('validates real dates, slots, guests, contacts and past times',()=>{for(const extra of [{date:'2026-02-30'},{date:'2026-11-15'},{time:'12:00'},{guests:'0'},{guests:'1.5'},{email:'invalid'},{phone:'123'},{notes:'x'.repeat(1001)}])assert.throws(()=>validate(booking(extra),now));assert.throws(()=>validate(booking(),new Date('2026-11-15T23:01:00Z')));assert.equal(validate(booking(),now).phone,'+61412345678');});
test('one booking per retry; changed payload cannot reuse key',()=>{const s=fixture();try{const first=s.create(booking(),key,now);const retry=s.create(booking(),key,new Date('2026-11-18'));assert.equal(first.id,retry.id);assert.equal(retry.replayed,true);assert.equal(s.list('2026-11-16').length,1);assert.throws(()=>s.create(booking({guests:4}),key,now));}finally{s.db.close()}});
test('customer history, attendance and optimistic updates',()=>{const s=fixture();try{const first=s.create(booking(),key,now);s.create(booking({date:'2026-11-17'}),key+'2',now);const b=s.list('2026-11-16')[0];assert.equal(b.booking_count,2);assert.equal(b.visit_count,0);assert.equal(s.update(first.id,{status:'arrived',staff_notes:'Called',version:1}),true);assert.equal(s.update(first.id,{status:'cancelled',staff_notes:'Stale',version:1}),false);assert.equal(s.list('2026-11-16')[0].visit_count,1);assert.equal(s.history(b.customer_id).length,2);assert.throws(()=>s.update(first.id,{status:'invalid',staff_notes:'',version:2}));}finally{s.db.close()}});
test('does not merge people sharing only one contact detail; normalizes email',()=>{const s=fixture();try{s.create(booking(),key,now);s.create(booking({email:'TEST@EXAMPLE.COM'}),key+'2',now);s.create(booking({phone:'0499 111 222'}),key+'3',now);assert.equal(s.db.prepare('SELECT COUNT(*) n FROM customers').get().n,2)}finally{s.db.close()}});
test('database persists through restart including attribution',()=>{const dir=mkdtempSync(join(tmpdir(),'kings-test-'));let s;try{s=openStore(join(dir,'test.sqlite'));s.create(booking(),key,now);s.db.close();s=openStore(join(dir,'test.sqlite'));assert.equal(s.list('2026-11-16').length,1);assert.equal(JSON.parse(s.db.prepare('SELECT attribution FROM bookings').get().attribution).utm_source,'facebook');}finally{s?.db.close();rmSync(dir,{recursive:true,force:true})}});
async function request(handler,path,{method='GET',body,cookie,origin,headers={}}={}) {
  const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);Object.assign(req,{url:path,method,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{}),...(origin?{origin}:{}),...headers},socket:{remoteAddress:'127.0.0.1'}});
  let status,responseHeaders,output;
  await handler(req,{writeHead(code,h){status=code;responseHeaders=h},end(value){output=value}});
  return {status,headers:responseHeaders,body:output&&responseHeaders['Content-Type']?.includes('application/json')?JSON.parse(output):output};
}
const settings=s=>({store:s,pin:'0123',origins:['https://cafe.example'],secure:true});
test('staff API requires authentication; session cookie is protected; logout revokes',async()=>{const s=fixture();try{const h=makeHandler(settings(s));assert.equal((await request(h,'/api/bookings')).status,401);assert.equal((await request(h,'/api/customers/unknown')).status,401);const login=await request(h,'/api/session',{method:'POST',origin:'https://cafe.example',body:{pin:'0123'}});assert.equal(login.status,200);assert.match(login.headers['Set-Cookie'],/HttpOnly; SameSite=Strict/);assert.match(login.headers['Set-Cookie'],/Secure/);const cookie=login.headers['Set-Cookie'].split(';')[0];assert.equal((await request(h,'/api/bookings',{cookie})).status,200);assert.equal((await request(h,'/api/bookings?date=bad',{cookie})).status,400);await request(h,'/api/logout',{method:'POST',cookie});assert.equal((await request(h,'/api/bookings',{cookie})).status,401);}finally{s.db.close()}});
test('rejects unknown origins and rate limits failed login',async()=>{const s=fixture();try{const h=makeHandler(settings(s));assert.equal((await request(h,'/api/bookings',{method:'POST',origin:'https://evil.example',body:booking()})).status,403);for(let i=0;i<5;i++)assert.equal((await request(h,'/api/session',{method:'POST',body:{pin:'wrong'}})).status,401);assert.equal((await request(h,'/api/session',{method:'POST',body:{pin:'wrong'}})).status,429);}finally{s.db.close()}});
test('CORS permits booking key header; API returns saved ID without customer information',async()=>{const s=fixture();try{const h=makeHandler(settings(s));const preflight=await request(h,'/api/bookings',{method:'OPTIONS',origin:'https://cafe.example'});assert.equal(preflight.status,204);assert.match(preflight.headers['Access-Control-Allow-Headers'],/Idempotency-Key/);const date=today(new Date(Date.now()+86400000));const response=await request(h,'/api/bookings',{method:'POST',origin:'https://cafe.example',headers:{'idempotency-key':key},body:booking({date})});assert.equal(response.status,201);assert.equal(response.body.status,'confirmed');assert.equal(response.body.email,undefined);assert.equal(s.list(date).length,1);}finally{s.db.close()}});
test('static assets are allowlisted and have no-store security headers',async()=>{const s=fixture();try{const h=makeHandler(settings(s));const r=await request(h,'/bookings');assert.equal(r.status,200);assert.equal(r.headers['Cache-Control'],'no-store');assert.match(r.headers['Content-Security-Policy'],/frame-ancestors 'none'/);assert.equal((await request(h,'/data/bookings.sqlite')).status,404)}finally{s.db.close()}});

test('traffic stores only allowed daily counts and never accepts guest fields',async()=>{
  const store=fixture();
  try {
    const handler=makeHandler(settings(store));
    const url='/api/breakfast-traffic', origin='https://cafe.example';
    const post=body=>request(handler,url,{method:'POST',origin,body});
    assert.equal((await request(handler,url,{method:'OPTIONS',origin})).headers['X-Kings-Traffic'],'1');
    assert.equal((await post({event:'page_view'})).status,204);
    assert.equal((await post({event:'page_view',email:'test@example.com'})).status,400);
    assert.equal((await post({event:'unknown'})).status,400);
    assert.deepEqual(store.traffic(today()),{page_view:1,booking_open:0});
  } finally { store.db.close(); }
});
test('received report counts Brisbane creation dates across sittings and pages, including cancelled bookings',async()=>{
  const s=fixture();
  try {
    const input=booking({date:'2026-11-22'});
    s.create(input,key+'before',new Date('2026-11-15T13:59:59.999Z'));
    for(let i=0;i<52;i++) s.create(input,key+'each'+i,new Date('2026-11-15T14:00:00Z'));
    const last=s.create(input,key+'last',new Date('2026-11-16T13:59:59.999Z'));
    s.update(last.id,{status:'cancelled',version:1,staff_notes:''});
    s.create(input,key+'after',new Date('2026-11-16T14:00:00Z'));
    const report=s.received('2026-11-16','2026-11-16');
    assert.equal(report.total,53);assert.equal(report.pages,2);assert.equal(report.rows.length,50);
    assert.equal(report.rows[0].id,last.id);assert.equal(report.rows[0].day_total,53);
    assert.equal(report.rows[0].status,'cancelled');assert.equal(report.rows[0].received_day,'2026-11-16');
    const second=s.received('2026-11-16','2026-11-16',2);
    assert.equal(second.rows.length,3);assert.equal(new Set([...report.rows,...second.rows].map(b=>b.id)).size,53);
    assert.equal(s.received(null,null).total,55);
    assert.equal(s.list('2026-11-16').length,0);assert.equal(s.list('2026-11-22').length,55);
    assert.throws(()=>s.received('2026-11-23','2026-11-19'));
    for(const path of ['/api/bookings/calendar','/api/bookings/received']) assert.equal((await request(makeHandler(settings(s)),path)).status,401);
  } finally {s.db.close();}
});
