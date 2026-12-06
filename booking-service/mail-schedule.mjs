const hour=3600000;
export function queueBookingEmails(db,id,booking,now) {
  const visit=Date.parse(booking.date+'T'+booking.time+':00+10:00');
  const evening=Date.parse(booking.date+'T17:00:00+10:00')-24*hour;
  const scheduled=[['confirmed',+now],['threeDays',visit-72*hour],['oneDay',visit-24*hour],['evening',evening]];
  const insert=db.prepare(`INSERT INTO booking_mail(booking_id,kind,due,expires,next_try) VALUES(?,?,?,?,?)
    ON CONFLICT(booking_id,kind) DO UPDATE SET state='waiting',due=excluded.due,expires=excluded.expires,next_try=excluded.next_try,attempts=0 WHERE booking_mail.state='skipped'`);
  for(const [kind,due] of scheduled) {
    if(visit<=+now || (kind!=='confirmed' && due<+now+2*hour)) continue;
    insert.run(id,kind,due,kind==='confirmed'?visit:Math.min(visit,due+2*hour),due);
  }
}
