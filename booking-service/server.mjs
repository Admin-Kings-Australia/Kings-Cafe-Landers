import http from 'node:http';
import {voiceConfig,voiceHandler} from './voice-http.mjs';
import {staffPin} from './pin.mjs';
import {requireVenue} from './venues.mjs';
import {startMailer} from './mail-worker.mjs';
import {readFileSync,mkdirSync,existsSync,statSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {openStore,today} from './store.mjs';
const here=dirname(fileURLToPath(import.meta.url));
export function makeHandler({store,pin,origins=[],steakhouseOrigins=[],secure=true,trustProxy=false,voice=null}) {
  if(typeof pin!=='string'||!/^\d{4}$/.test(pin)) throw Error('Configure a four-digit staff PIN.');
  const salt=randomBytes(16), passwordHash=scryptSync(pin,salt,32), rates=new Map();
  const hash=value=>createHash('sha256').update(pin+'|'+value).digest('hex');
  const voiceRequest=voiceHandler(store,voice,trustProxy);
  const current=()=>new Date(store.clock());
  const allowed=new Set(origins);
  const guestOrigins=new Set(steakhouseOrigins);
  function limited(req,kind,limit) {
    const ip=trustProxy?String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',')[0].trim():req.socket.remoteAddress;
    const key=kind+ip, now=Date.now();
    for(const [k,v] of rates) if(v.until<now) rates.delete(k);
    const entry=rates.get(key)||{count:0,until:now+900000};entry.count++;rates.set(key,entry);
    return entry.count>limit;
  }
  return async function handler(req,res) {
    const origin=req.headers.origin;
    const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"};
    function send(status,value,extra={}) {res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8',...extra});res.end(JSON.stringify(value));}
    try {
      const url=new URL(req.url,'http://localhost');
      if(url.pathname.startsWith('/api/voice/') || url.pathname.startsWith('/reservation-approval'))
        return await voiceRequest(req,res,url,headers,send,limited);
      const steakBooking=url.pathname==='/api/venues/steakhouse/bookings';
      const steakAvailability=url.pathname==='/api/venues/steakhouse/availability';
      const publicSteakRoute=steakBooking || steakAvailability;
      if(origin && !allowed.has(origin) && !(publicSteakRoute && guestOrigins.has(origin))) return send(403,{error:'Origin not allowed.'});
      if(origin) Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'Content-Type, Idempotency-Key','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'});
      if(url.pathname==='/api/breakfast-traffic' && req.method==='OPTIONS') {
        return send(204,{}, {'X-Kings-Traffic':'1','Access-Control-Expose-Headers':'X-Kings-Traffic'});
      }
      if(req.method==='OPTIONS') return send(204,{});
      const session=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('kings_session='))?.slice(14)||'';
      const authenticated=!!store.db.prepare('SELECT 1 FROM sessions WHERE token=? AND expires>?').get(hash(session),Date.now());
      const readBody=async()=>{
        if(!req.headers['content-type']?.startsWith('application/json')) throw Error('JSON required.');
        let data='';for await(const chunk of req) {data+=chunk;if(Buffer.byteLength(data)>16384) throw Error('Request too large.');}
        return JSON.parse(data);
      };
      if(req.method==='POST' && url.pathname==='/api/breakfast-traffic') {
        if(!allowed.has(origin)) return send(403,{error:'Origin required.'});
        if(limited(req,'traffic',240)) return send(429,{error:'Please try later.'});
        const data=await readBody();
        if(!data || Object.keys(data).length!==1 || !['page_view','booking_open'].includes(data.event)) {
          return send(400,{error:'Unknown event.'});
        }
        store.countTraffic(data.event);
        return send(204,{});
      }
      if(req.method==='POST'&&url.pathname==='/api/session') {
        const body=await readBody();
        const now=Date.now();
        const gate=store.db.prepare('SELECT attempts,until FROM pin_attempts WHERE id=1').get();
        if(gate && gate.until>now && gate.attempts>=5) return send(429,{error:'Too many incorrect PINs. Try again in 15 minutes.'});
        if(typeof body?.pin!=='string'||!/^\d{4}$/.test(body.pin)||!timingSafeEqual(scryptSync(body.pin,salt,32),passwordHash)) {
          store.db.prepare(`INSERT INTO pin_attempts(id,attempts,until) VALUES(1,1,?)
            ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN until<=? THEN 1 ELSE attempts+1 END,until=excluded.until`).run(Date.now()+900000,Date.now());
          return send(401,{error:'Incorrect staff PIN.'});
        }
        store.db.exec('DELETE FROM pin_attempts');
        const token=randomBytes(32).toString('hex');
        store.db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
        store.db.prepare('INSERT INTO sessions VALUES(?,?)').run(hash(token),Date.now()+12*3600000);
        return send(200,{ok:true},{'Set-Cookie':`kings_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure?'; Secure':''}`});
      }
      if(req.method==='POST'&&url.pathname==='/api/logout') {
        store.db.prepare('DELETE FROM sessions WHERE token=?').run(hash(session));
        return send(200,{ok:true},{'Set-Cookie':`kings_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure?'; Secure':''}`});
      }
      if(req.method==='GET' && steakAvailability) {
        return send(200,store.availability(url.searchParams.get('date'),Number(url.searchParams.get('guests') ?? 2),current()));
      }
      if(req.method==='POST'&&(url.pathname==='/api/bookings' || steakBooking)) {
        if(limited(req,'book',30)) return send(429,{error:'Too many requests. Please call 0436 340 324.'});
        const saved=store.create(await readBody(),req.headers['idempotency-key'],current(),steakBooking?'steakhouse':'cafe');
        return send(saved.replayed?200:201,saved);
      }
      if(url.pathname.startsWith('/api/')) {
        if(!authenticated) return send(401,{error:'Please sign in.'});
        const venue=requireVenue(url.searchParams.get('venue') ?? 'cafe');
        if(req.method==='PATCH' && /^\/api\/callbacks\/[A-Z0-9_-]{10}$/.test(url.pathname)) {
          const body=await readBody();
          if(!url.searchParams.has('venue') || body?.state!=='resolved' || Object.keys(body).length!==1)
            return send(400,{error:'Invalid callback update.'});
          return store.resolve(url.pathname.split('/').pop(),venue)?send(200,{state:'resolved'}):send(404,{error:'Not found.'});
        }
        if(req.method==='GET' && url.pathname==='/api/bookings/received') {
          const params=url.searchParams;
          return send(200,store.received(params.get('from'),params.get('to'),Number(params.get('page') ?? 1),venue));
        }
        if(req.method==='GET' && url.pathname==='/api/bookings/calendar') {
          return send(200,{calendar:store.calendar(url.searchParams.get('date') || today(current()),venue)});
        }
        if(req.method==='GET'&&url.pathname==='/api/bookings') {
          const day=url.searchParams.get('date')||today(current());
          const daily={today:today(current()),bookings:store.list(day,venue),...store.overview(venue),traffic:venue==='cafe'?store.traffic(day):null};
          // Keep open staff tabs from the previous release working while they refresh.
          if(url.searchParams.get('view')!=='daily') Object.assign(daily,{recent:store.recent(venue),calendar:store.calendar(day,venue)});
          return send(200,daily);
        }
        if(req.method==='GET'&&/^\/api\/customers\/[\w-]+$/.test(url.pathname)) return send(200,{bookings:store.history(url.pathname.split('/').pop())});
        if(req.method==='PATCH'&&/^\/api\/bookings\/[\w-]+$/.test(url.pathname)) {
          const saved=store.update(url.pathname.split('/').pop(),await readBody(),venue,true);
          return send(saved?200:409,saved?{ok:true}:{error:'This booking changed on another device. Refresh and try again.'});
        }
        return send(404,{error:'Not found.'});
      }
      const files={'/bookings':'index.html','/bookings/':'index.html','/bookings/new':'index.html','/bookings/calendar':'index.html','/bookings/new/':'index.html','/bookings/calendar/':'index.html','/bookings/app.js':'app.js','/bookings/style.css':'style.css','/bookings/logo.png':'logo.png'};
      if(req.method==='GET'&&files[url.pathname]) {
        const file=files[url.pathname];const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',png:'image/png'};
        const data=readFileSync(resolve(here,'public',file));res.writeHead(200,{...headers,'Content-Type':types[file.split('.').pop()]});return res.end(data);
      }
      if(['GET','HEAD'].includes(req.method)) {
        const legacy='/escape-the-usual-breakfast';
        if(url.pathname===legacy || url.pathname.startsWith(legacy+'/')) {
          const asset=url.pathname.slice(legacy.length).replace(/^\/+/, '');
          const target=(asset ? '/'+asset : '/free-coffee/')+url.search;
          res.writeHead(301,{...headers,Location:target});return res.end();
        }
        const root=resolve(here,'landing');
        const page={'/':'index.html','/free-coffee/':'free-coffee/index.html','/privacy/':'privacy/index.html','/terms/':'terms/index.html'};
        if(['/privacy','/terms','/free-coffee'].includes(url.pathname)) {
          res.writeHead(301,{...headers,Location:url.pathname+'/'+url.search});return res.end();
        }
        const name=page[url.pathname] || url.pathname.slice(1);
        const file=resolve(root,name);
        const types={html:'text/html; charset=utf-8',js:'text/javascript',css:'text/css',jpg:'image/jpeg',png:'image/png',webp:'image/webp',svg:'image/svg+xml',pdf:'application/pdf',gz:'application/gzip',woff2:'font/woff2',xml:'application/xml',txt:'text/plain'};
        const type=types[name.split('.').pop()];
        const found=file.startsWith(root+'/') && type && existsSync(file) && statSync(file).isFile();
        const resource=found ? file : resolve(root,'404.html');
        if(!existsSync(resource)) return send(404,{error:'Not found.'});
        const publicHeaders={...headers,'Content-Type':found ? type : types.html};
        delete publicHeaders['Content-Security-Policy'];
        res.writeHead(found ? 200 : 404,publicHeaders);
        return res.end(req.method==='HEAD' ? undefined : readFileSync(resource));
      }
      send(404,{error:'Not found.'});
    } catch(error) {
      const internal=error.code?.startsWith('ERR_SQLITE')||error.code==='SQLITE_ERROR';
      send(internal?500:(error.status || 400),{error:internal?'Could not save. Please retry or call 0436 340 324.':error.message});
    }
  };
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const path=resolve(process.env.DATABASE_PATH||'./data/bookings.sqlite');mkdirSync(dirname(path),{recursive:true});
  const origins=['https://kingscafe.com.au',...(process.env.ALLOWED_ORIGINS||'http://localhost:4174').split(','),process.env.RENDER_EXTERNAL_URL||''].map(x=>x.trim()).filter(Boolean);
  const scheduleFile=process.env.STEAKHOUSE_SCHEDULE_FILE || resolve(here,'steakhouse-schedule.json');
  const steakhouse=process.env.STEAKHOUSE_SCHEDULE_FILE || existsSync(scheduleFile)
    ? JSON.parse(readFileSync(scheduleFile,'utf8')) : null;
  const steakhouseOrigins=['https://kingssteaksandseafood.com.au','https://www.kingssteaksandseafood.com.au',...(process.env.STEAKHOUSE_ORIGINS || '').split(',')].map(s=>s.trim()).filter(Boolean);
  const preview=process.env.IS_PULL_REQUEST==='true'||process.env.RENDER_SERVICE_TYPE==='preview';
  const environment=preview?'staging':process.env.BOOK_ENVIRONMENT||(process.env.NODE_ENV==='production'?'production':'staging');
  if(environment==='production' && process.env.NODE_ENV!=='production') throw Error('Production book unavailable');
  let voice;
  try { voice=voiceConfig(process.env,environment,dirname(path)); }
  catch { console.error('Private reservations disabled. Check access configuration.'); voice=null; }
  const cafe=JSON.parse(readFileSync(process.env.CAFE_SCHEDULE_FILE || resolve(here,'cafe-schedule.json'),'utf8'));
  const store=openStore(path,{steakhouse,cafe,environment});
  console.log('Reservation capacity ready',cafe.covers,cafe.durationMinutes,'voice access',voice?'configured':'off','voice mutations',voice?.writes?'enabled':'off');
  startMailer(store,voice);
  http.createServer(makeHandler({store,voice,pin:staffPin(dirname(path)),origins,steakhouseOrigins,secure:process.env.NODE_ENV==='production',trustProxy:process.env.TRUST_PROXY==='true'})).listen(Number(process.env.PORT||4174),process.env.HOST||'127.0.0.1',()=>console.log('KINGS bookings server ready on port '+(process.env.PORT||4174)));
}
