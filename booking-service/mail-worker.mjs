import {opaque,verificationJob} from './voice-approval.mjs';
import {transaction} from './migration.mjs';
import {rehearsalInbox} from './rehearsal-inbox.mjs';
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
  const identity=(job.booking_id||'approval')+'.'+job.kind+
    (job.revision>1?'.r'+job.revision:'')+(job.event_id?'.'+job.event_id:'');
  const viaResend=sender!==googleSender;
  if(viaResend && job.venue!=='steakhouse') throw Error('Invalid venue for steakhouse sender.');
  const {html,text,subject,attachments}=renderBookingEmail(job.kind,job,{noReply:sender==='no-reply@'+steakDomain});
  return {
    from:{name:venues[job.venue].name,address:sender},replyTo:sender,
    to:{address:job.email,name:job.name},subject,text,html,
    ...(attachments ? {attachments} : {}),
    ...(viaResend ? {headers:{'Resend-Idempotency-Key':'steakhouse/'+identity.replaceAll('.','/')}} : {}),
    messageId:'<'+identity+'@'+sender.split('@')[1]+'>'
  };
}

export function startMailer({db,environment},config) {
  if(process.env.MAIL_DISABLED==='true') return;
  if(environment!=='production') {
    if(environment==='staging' && config && process.env.VOICE_TEST_INBOX) {
      const tick=mailBatch(db,rehearsalInbox(process.env.VOICE_TEST_INBOX),Date.now,config);
      void tick();setInterval(tick,3000).unref();
    }
    return;
  }
  if(process.env.NODE_ENV!=='production') return;
  const routes=createMailRoutes();
  if(process.env.NODE_ENV==='production') {
    for(const [venue,route] of Object.entries(routes)) {
      if(!route) console.error('Booking email disabled: check mail configuration for',venue);
      else console.log('Booking email sender',venue,route.sender);
    }
  }
  if(!routes.cafe && !routes.steakhouse) return;
  const tick=mailBatch(db,routes,Date.now,config);
  void tick();setInterval(tick,15000).unref();
}

function claimNext(db,routes,config,now) {
  // A crashed sender may have handed the message to SMTP already.
  db.prepare("UPDATE booking_mail SET state='uncertain' WHERE state='sending' AND next_try<=?").run(now);
  db.prepare("UPDATE booking_mail SET state='skipped' WHERE state='waiting' AND expires<=?").run(now);
  const row=db.prepare(`SELECT m.rowid AS job,m.*,b.status,b.revision AS current_revision,b.service,b.name,
    b.date,b.time,b.guests,b.notes,b.reference,c.email,coalesce(a.venue,b.venue) AS venue
    FROM booking_mail m LEFT JOIN bookings b ON b.id=m.booking_id LEFT JOIN customers c ON c.id=b.customer_id
    LEFT JOIN approvals a ON a.id=m.approval_id WHERE m.state='waiting' AND m.next_try<=?
    AND ((coalesce(a.venue,b.venue)='cafe' AND ?) OR (coalesce(a.venue,b.venue)='steakhouse' AND ?))
    ORDER BY m.due,m.rowid LIMIT 1`).get(now,Number(!!routes.cafe),Number(!!routes.steakhouse));
  if(!row) return;
  const allowed=row.kind==='cancellation_receipt'?'cancelled':'confirmed';
  const job=row.kind==='verification'?verificationJob(db,config,row,now):
    row.status===allowed && row.revision===row.current_revision ? row : null;
  if(!job) {
    db.prepare("UPDATE booking_mail SET state='skipped' WHERE rowid=?").run(row.job);
    return false;
  }
  job.claim=opaque();
  db.prepare("UPDATE booking_mail SET state='sending',claim=?,attempts=attempts+1,next_try=? WHERE rowid=?")
    .run(job.claim,now+120000,job.job);
  return job;
}

export function mailBatch(db,routes,clock=Date.now,config=null) {
  let running=false;
  return async()=>{
    if(running) return;
    running=true;
    try {
      for(let n=0;n<20;n++) {
        const job=transaction(db,()=>claimNext(db,routes,config,clock()));
        if(job===undefined) break;
        if(!job) continue;
        const {smtp,sender}=routes[job.venue];
        const {claim}=job;
        try {
          const message=bookingMessage(job,sender);
          // Fence an intervening change, including a notes edit with the same schedule revision.
          const current=db.prepare(`SELECT 1 FROM booking_mail m LEFT JOIN bookings b ON b.id=m.booking_id
            WHERE m.rowid=? AND m.claim=? AND m.state='sending' AND m.expires>?
            AND (m.kind='verification' OR (b.revision=m.revision AND b.status=?))`)
            .get(job.job,claim,clock(),job.kind==='cancellation_receipt'?'cancelled':'confirmed');
          if(!current || (job.kind==='verification' && !verificationJob(db,config,job,clock()))) {
            db.prepare("UPDATE booking_mail SET state='skipped' WHERE rowid=? AND claim=? AND state='sending'").run(job.job,claim);
            continue;
          }
          const info=await smtp.sendMail(message);
          if(info?.rejected?.length || (info?.accepted && !info.accepted.length)) throw Object.assign(Error(),{responseCode:550});
          db.prepare(`UPDATE booking_mail SET state=CASE WHEN state='sending' THEN 'sent' ELSE 'accepted_obsolete' END,
            accepted_at=? WHERE rowid=? AND claim=? AND state IN ('sending','uncertain')`).run(clock(),job.job,claim);
        } catch(error) {
          const code=Number(error.responseCode);
          const transient=(code>=400 && code<500) || ['ECONNECTION','EDNS'].includes(error.code);
          const state=transient && job.attempts<4?'waiting':transient || code>=500?'failed':'uncertain';
          db.prepare("UPDATE booking_mail SET state=?,next_try=? WHERE rowid=? AND claim=? AND state='sending'")
            .run(state,clock()+2**job.attempts*60000,job.job,claim);
        }
      }
    } catch {console.error('Booking mail queue unavailable');} finally {running=false;}
  };
}
