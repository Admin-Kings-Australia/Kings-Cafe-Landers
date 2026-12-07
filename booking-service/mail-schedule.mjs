const hour=3600000;
function queueThreeHourReminder(db,id,visit,now) {
  const due=visit-3*hour;
  if(due<+now) return;
  db.prepare(`INSERT INTO booking_mail(booking_id,kind,due,expires,next_try) VALUES(?,'threeHours',?,?,?)
    ON CONFLICT(booking_id,kind) DO UPDATE SET state='waiting',due=excluded.due,expires=excluded.expires,
    next_try=excluded.next_try,attempts=0 WHERE booking_mail.state='skipped'`).run(id,due,due+2*hour,due);
}

export function backfillThreeHourReminders(db,now) {
  const localDay=new Date(+now+10*hour).toISOString().slice(0,10);
  db.exec('BEGIN IMMEDIATE');
  try {
    const rows=db.prepare(`SELECT b.id,b.date,b.time FROM bookings b WHERE b.status='confirmed' AND b.date>=?
      AND NOT EXISTS (SELECT 1 FROM booking_mail m WHERE m.booking_id=b.id AND m.kind='threeHours')`).all(localDay);
    for(const b of rows) queueThreeHourReminder(db,b.id,Date.parse(b.date+'T'+b.time+':00+10:00'),now);
    db.exec('COMMIT');
  } catch(error) {db.exec('ROLLBACK');throw error;}
}

export function queueBookingEmails(db,id,booking,now) {
  const visit=Date.parse(booking.date+'T'+booking.time+':00+10:00');
  queueThreeHourReminder(db,id,visit,now);
  const evening=Date.parse(booking.date+'T17:00:00+10:00')-24*hour;
  const scheduled=[['confirmed',+now],['threeDays',visit-72*hour],['oneDay',visit-24*hour],['evening',evening]];
  const insert=db.prepare(`INSERT INTO booking_mail(booking_id,kind,due,expires,next_try) VALUES(?,?,?,?,?)
    ON CONFLICT(booking_id,kind) DO UPDATE SET state='waiting',due=excluded.due,expires=excluded.expires,next_try=excluded.next_try,attempts=0 WHERE booking_mail.state='skipped'`);
  for(const [kind,due] of scheduled) {
    if(visit<=+now || (kind!=='confirmed' && due<+now+2*hour)) continue;
    insert.run(id,kind,due,kind==='confirmed'?visit:Math.min(visit,due+2*hour),due);
  }
}
