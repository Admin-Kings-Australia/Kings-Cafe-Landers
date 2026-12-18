import nodemailer from 'nodemailer';
import {venues} from './venues.mjs';
import {renderBookingEmail} from './booking-email.mjs';
const googleSender='info@kingsaustralia.com';
const steakDomain='kingssteaksandseafood.com.au';

export function createMailRoutes(env=process.env,connect=nodemailer.createTransport) {
  const transport=(host,user,pass)=>connect({
    host,port:465,secure:true,auth:{user,pass},connectionTimeout:15000,socketTimeout:25000,
    disableFileAccess:true,disableUrlAccess:true
  });
  const googlePassword=env.GOOGLE_MAIL_APP_PASSWORD?.replace(/\s/g,'');
  const cafe=googlePassword ? {sender:googleSender,smtp:transport('smtp.gmail.com',googleSender,googlePassword)} : null;
  // Stage the sending-only key before switching traffic. No sender change until the address is set.
  const from=env.STEAKHOUSE_MAIL_FROM?.trim().toLowerCase();
  if(!from) return {cafe,steakhouse:cafe};
  const key=env.STEAKHOUSE_RESEND_API_KEY?.trim();
  if(!key || !['bookings@'+steakDomain,'no-reply@'+steakDomain].includes(from)) {
    // A configuration error must not send steakhouse mail via the cafe account.
    return {cafe,steakhouse:null};
  }
  return {cafe,steakhouse:{sender:from,smtp:transport('smtp.resend.com','resend',key)}};
}

export function bookingMessage(job,sender=googleSender) {
  const viaResend=sender!==googleSender;
  if(viaResend && job.venue!=='steakhouse') throw Error('Invalid venue for steakhouse sender.');
  const {html,text,subject,attachments}=renderBookingEmail(job.kind,job,{noReply:sender==='no-reply@'+steakDomain});
  return {
    from:{name:venues[job.venue].name,address:sender},replyTo:sender,
    to:{address:job.email,name:job.name},subject,text,html,
    ...(attachments ? {attachments} : {}),
    ...(viaResend ? {headers:{'Resend-Idempotency-Key':'steakhouse/'+job.booking_id+'/'+job.kind}} : {}),
    messageId:'<'+job.booking_id+'.'+job.kind+'@'+sender.split('@')[1]+'>'
  };
}

export function startMailer({db}) {
  const routes=createMailRoutes();
  if(process.env.NODE_ENV==='production') {
    for(const [venue,route] of Object.entries(routes)) {
      if(!route) console.error('Booking email disabled: check mail configuration for',venue);
      else console.log('Booking email sender',venue,route.sender);
    }
  }
  if(!routes.cafe && !routes.steakhouse) return;
  const tick=mailBatch(db,routes);
  void tick();setInterval(tick,15000).unref();
}

export function mailBatch(db,routes,clock=Date.now) {
  let running=false;
  return async()=>{
    if(running) return;
    running=true;
    try {
      for(let n=0;n<20;n++) {
        const now=clock();
        db.prepare("UPDATE booking_mail SET state='skipped' WHERE state='waiting' AND expires<=?").run(now);
        const job=db.prepare(`SELECT m.*,b.venue,b.service,b.name,b.date,b.time,b.guests,b.notes,c.email FROM booking_mail m JOIN bookings b ON b.id=m.booking_id JOIN customers c ON b.customer_id=c.id
          WHERE m.state='waiting' AND m.next_try<=? AND b.status='confirmed'
          AND ((b.venue='cafe' AND ?) OR (b.venue='steakhouse' AND ? AND m.kind IN ('confirmed','oneDay','twoHours')))
          AND (m.kind='confirmed' OR NOT EXISTS
            (SELECT 1 FROM booking_mail receipt WHERE receipt.booking_id=m.booking_id AND receipt.kind='confirmed' AND receipt.state!='sent'))
          ORDER BY m.due LIMIT 1`).get(now,Number(!!routes.cafe),Number(!!routes.steakhouse));
        if(!job) break;
        const claim=db.prepare("UPDATE booking_mail SET next_try=?,attempts=attempts+1 WHERE booking_id=? AND kind=? AND state='waiting' AND next_try=?").run(now+120000,job.booking_id,job.kind,job.next_try);
        if(!claim.changes) continue;
        try {
          const {smtp,sender}=routes[job.venue];
          await smtp.sendMail(bookingMessage(job,sender));
          db.prepare("UPDATE booking_mail SET state='sent' WHERE booking_id=? AND kind=?").run(job.booking_id,job.kind);
        } catch(error) {
          const permanent=error.responseCode>=550 && error.responseCode<=554;
          db.prepare("UPDATE booking_mail SET state=?,next_try=? WHERE booking_id=? AND kind=? AND state='waiting'").run(permanent?'failed':'waiting',now+Math.min(60,2**Math.min(job.attempts,6))*60000,job.booking_id,job.kind);
          console.error('Booking mail',permanent?'failed':'deferred',job.venue,job.kind,error.code||'delivery',error.responseCode||'');
        }
      }
    } catch {console.error('Booking mail queue unavailable');} finally {running=false;}
  };
}
