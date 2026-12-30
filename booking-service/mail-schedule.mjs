const hour=3600000;
const startTime=b=>Date.parse(b.date+'T'+b.time+':00+10:00');
const steakhouseReminders=[
  ['oneDay',24,'evening',2*hour],
  ['twoHours',2,'threeHours',10*60000]
];

function enqueue(db,id,kind,due,expires,revision,eventId='',previous=null) {
  return db.prepare(`INSERT INTO booking_mail(booking_id,kind,due,expires,next_try,revision,event_id,previous)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(id,kind,due,expires,due,revision,eventId,previous).changes;
}

function queueSteakhouse(db,id,visit,now,revision) {
  const delivered=db.prepare("SELECT 1 FROM booking_mail WHERE booking_id=? AND kind=? AND state='sent' AND revision=?");
  let added=0;
  for(const [kind,hours,legacy,window] of steakhouseReminders){
    const due=visit-hours*hour;
    if(due<+now || delivered.get(id,legacy,revision)) continue;
    added+=enqueue(db,id,kind,due,due+window,revision);
  }
  return added;
}

export function reconcileReminders(db,now) {
  const localDay=new Date(+now+10*hour).toISOString().slice(0,10);
  db.exec('BEGIN IMMEDIATE');
  try {
    // Keep delivery history, but retire the old steakhouse schedule before the worker starts.
    const retired=db.prepare(`UPDATE booking_mail SET state='skipped'
      WHERE state='waiting' AND booking_id IN (SELECT id FROM bookings WHERE venue='steakhouse')
      AND (kind IN ('threeDays','evening','threeHours')
        OR (kind IN ('oneDay','twoHours') AND EXISTS (
          SELECT 1 FROM booking_mail old WHERE old.booking_id=booking_mail.booking_id AND old.state='sent' AND old.revision=booking_mail.revision
          AND old.kind=CASE booking_mail.kind WHEN 'oneDay' THEN 'evening' ELSE 'threeHours' END)))`).run().changes;
    const rows=db.prepare(`SELECT b.id,b.venue,b.date,b.time,b.revision FROM bookings b
      WHERE b.status='confirmed' AND b.date>=? AND (b.venue='cafe' OR EXISTS
      (SELECT 1 FROM booking_mail c WHERE c.booking_id=b.id AND c.kind IN ('confirmed','change_receipt') AND c.revision=b.revision))`).all(localDay);
    let added=0;
    for(const b of rows) {
      const visit=startTime(b);
      if(b.venue==='steakhouse') added+=queueSteakhouse(db,b.id,visit,now,b.revision);
      else if(visit-3*hour>=+now) enqueue(db,b.id,'threeHours',visit-3*hour,visit-hour,b.revision);
    }
    db.exec('COMMIT');
    return {retired,added};
  } catch(error) {db.exec('ROLLBACK');throw error;}
}

export function queueBookingEmails(db,id,booking,now,venue,confirm=true) {
  const revision=booking.revision||1;
  const visit=startTime(booking);
  if(visit<=+now) return;
  if(confirm) enqueue(db,id,'confirmed',+now,visit,revision);
  if(venue==='steakhouse') return queueSteakhouse(db,id,visit,now,revision);
  if(venue!=='cafe') throw Error('Missing booking venue');
  const evening=Date.parse(booking.date+'T17:00:00+10:00')-24*hour;
  for(const [kind,due] of [['threeDays',visit-72*hour],['oneDay',visit-24*hour],['evening',evening],['threeHours',visit-3*hour]]) {
    if(due<+now+(kind==='threeHours'?0:2*hour)) continue;
    enqueue(db,id,kind,due,Math.min(visit,due+2*hour),revision);
  }
}

export function queueResend(db,b,eventId,now) {
  enqueue(db,b.id,'resend',+now,startTime(b),b.revision,eventId);
}

export function queueMutation(db,before,b,eventId,now,notify) {
  const changedSchedule=before.revision!==b.revision;
  // An in-flight SMTP handoff cannot be recalled. Keep its claim for late acknowledgements.
  db.prepare(`UPDATE booking_mail SET state=CASE state WHEN 'sending' THEN 'uncertain' ELSE 'skipped' END
    WHERE booking_id=? AND state IN ('waiting','sending') AND kind!='verification'
    AND (? OR kind IN ('confirmed','resend','change_receipt'))`).run(b.id,Number(changedSchedule));
  if(b.status==='cancelled') {
    if(notify) enqueue(db,b.id,'cancellation_receipt',+now,+now+24*hour,b.revision,eventId);
    return;
  }
  if(b.status!=='confirmed') return;
  if(before.status!=='confirmed') return queueBookingEmails(db,b.id,b,now,b.venue);
  const {date,time,guests,service,name}=before;
  enqueue(db,b.id,'change_receipt',+now,startTime(b),b.revision,eventId,
    JSON.stringify({date,time,guests,service,name,requestsChanged:before.notes!==b.notes}));
  if(changedSchedule) queueBookingEmails(db,b.id,b,now,b.venue,false);
}
