const hour=3600000;
const startTime=b=>Date.parse(b.date+'T'+b.time+':00+10:00');
const steakhouseReminders=[
  ['oneDay',24,'evening',2*hour],
  ['twoHours',2,'threeHours',10*60000]
];

// Staff can reinstate a cancelled table. Restarts never re-arm skipped or sent mail.
function enqueue(db,id,kind,due,expires,reinstate=false) {
  return db.prepare(`INSERT INTO booking_mail(booking_id,kind,due,expires,next_try) VALUES(?,?,?,?,?)
    ON CONFLICT(booking_id,kind) DO UPDATE SET state='waiting',due=excluded.due,expires=excluded.expires,
    next_try=excluded.next_try,attempts=0 WHERE booking_mail.state='skipped' AND ?`)
    .run(id,kind,due,expires,due,Number(reinstate)).changes;
}

function queueSteakhouse(db,id,visit,now,reinstate) {
  const delivered=db.prepare("SELECT 1 FROM booking_mail WHERE booking_id=? AND kind=? AND state='sent'");
  let added=0;
  for(const [kind,hours,legacy,window] of steakhouseReminders){
    const due=visit-hours*hour;
    if(due<+now || delivered.get(id,legacy)) continue;
    added+=enqueue(db,id,kind,due,due+window,reinstate);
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
          SELECT 1 FROM booking_mail old WHERE old.booking_id=booking_mail.booking_id AND old.state='sent'
          AND old.kind=CASE booking_mail.kind WHEN 'oneDay' THEN 'evening' ELSE 'threeHours' END)))`).run().changes;
    const rows=db.prepare(`SELECT b.id,b.venue,b.date,b.time FROM bookings b
      WHERE b.status='confirmed' AND b.date>=? AND (b.venue='cafe' OR EXISTS
      (SELECT 1 FROM booking_mail c WHERE c.booking_id=b.id AND c.kind='confirmed' AND c.state IN ('waiting','sent')))`).all(localDay);
    let added=0;
    for(const b of rows) {
      const visit=startTime(b);
      if(b.venue==='steakhouse') added+=queueSteakhouse(db,b.id,visit,now,false);
      else if(visit-3*hour>=+now) enqueue(db,b.id,'threeHours',visit-3*hour,visit-hour);
    }
    db.exec('COMMIT');
    return {retired,added};
  } catch(error) {db.exec('ROLLBACK');throw error;}
}

export function queueBookingEmails(db,id,booking,now,venue) {
  const visit=startTime(booking);
  if(visit<=+now) return;
  enqueue(db,id,'confirmed',+now,visit,true);
  if(venue==='steakhouse') return queueSteakhouse(db,id,visit,now,true);
  if(venue!=='cafe') throw Error('Missing booking venue');
  const evening=Date.parse(booking.date+'T17:00:00+10:00')-24*hour;
  for(const [kind,due] of [['threeDays',visit-72*hour],['oneDay',visit-24*hour],['evening',evening],['threeHours',visit-3*hour]]) {
    if(due<+now+(kind==='threeHours'?0:2*hour)) continue;
    enqueue(db,id,kind,due,Math.min(visit,due+2*hour),true);
  }
}
