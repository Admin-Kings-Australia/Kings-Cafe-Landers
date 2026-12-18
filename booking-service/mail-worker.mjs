import nodemailer from 'nodemailer';
import {venues} from './venues.mjs';
import {renderBookingEmail} from './booking-email.mjs';
const sender='info@kingsaustralia.com';

export function createBookingTransport() {
  if (!process.env.GOOGLE_MAIL_APP_PASSWORD) throw Error('Booking email is not configured.');
  return nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,
    auth:{user:sender,pass:process.env.GOOGLE_MAIL_APP_PASSWORD.replace(/\s/g,'')},connectionTimeout:15000,socketTimeout:25000});
}

export function bookingMessage(job) {
  const {html,text,subject,attachments}=renderBookingEmail(job.kind,job);
  return {
    from:{name:venues[job.venue].name,address:sender},replyTo:sender,
    to:{address:job.email,name:job.name},subject,text,html,
    ...(attachments ? {attachments} : {}),
    messageId:'<'+job.booking_id+'.'+job.kind+'@kingsaustralia.com>'
  };
}

export function startMailer({db}) {
  if(!process.env.GOOGLE_MAIL_APP_PASSWORD) {
    if(process.env.NODE_ENV==='production') console.error('Booking email disabled: missing mail configuration.');
    return;
  }
  const tick=mailBatch(db,createBookingTransport());
  void tick();setInterval(tick,15000).unref();
}

export function mailBatch(db,smtp,clock=Date.now) {
  let running=false;
  return async()=>{
    if(running) return;
    running=true;
    try {
      for(let n=0;n<20;n++) {
        const now=clock();
        db.prepare("UPDATE booking_mail SET state='skipped' WHERE state='waiting' AND expires<=?").run(now);
        const job=db.prepare(`SELECT m.*,b.venue,b.service,b.name,b.date,b.time,b.guests,b.notes,c.email FROM booking_mail m JOIN bookings b ON b.id=m.booking_id JOIN customers c ON b.customer_id=c.id
          WHERE m.state='waiting' AND m.next_try<=? AND b.status='confirmed' AND (m.kind='confirmed' OR NOT EXISTS
            (SELECT 1 FROM booking_mail receipt WHERE receipt.booking_id=m.booking_id AND receipt.kind='confirmed' AND receipt.state!='sent'))
          ORDER BY m.due LIMIT 1`).get(now);
        if(!job) break;
        const claim=db.prepare("UPDATE booking_mail SET next_try=?,attempts=attempts+1 WHERE booking_id=? AND kind=? AND state='waiting' AND next_try=?").run(now+120000,job.booking_id,job.kind,job.next_try);
        if(!claim.changes) continue;
        try {
          await smtp.sendMail(bookingMessage(job));
          db.prepare("UPDATE booking_mail SET state='sent' WHERE booking_id=? AND kind=?").run(job.booking_id,job.kind);
        } catch(error) {
          const permanent=error.responseCode>=550 && error.responseCode<=554;
          db.prepare("UPDATE booking_mail SET state=?,next_try=? WHERE booking_id=? AND kind=? AND state='waiting'").run(permanent?'failed':'waiting',now+Math.min(60,2**Math.min(job.attempts,6))*60000,job.booking_id,job.kind);
          console.error('Booking mail deferred',job.kind,error.code||'delivery');
        }
      }
    } catch {console.error('Booking mail queue unavailable');} finally {running=false;}
  };
}
