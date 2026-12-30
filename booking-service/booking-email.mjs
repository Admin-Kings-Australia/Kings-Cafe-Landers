import {venues,requireVenue} from './venues.mjs';
import {steakhouseEmail} from './steakhouse-confirmation.mjs';

const host = 'https://kingscafe.com.au';
const telephone = '0436 340 324';
const phoneLink = 'tel:+61436340324';
const directions = venues.cafe.directions;
const esc = value => String(value).replace(/[&<>"']/g, chr => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[chr]));

const messages = {
  received: {
    subject: 'We’ve received your KINGS Café booking request',
    preheader: 'Our Labrador team will check availability and get back to you.',
    title: 'Your Request Is In',
    intro: 'Thanks for choosing KINGS. Our Labrador team will check availability and get back to you. Your table is still awaiting confirmation.',
    detailHeading: 'Requested breakfast', action: 'Call the Café', href: phoneLink,
    help: 'Need an answer sooner? Give us a call.'
  },
  confirmed: {
    subject: 'Your breakfast table at KINGS Café is confirmed',
    preheader: 'Your table is reserved. Your booking details and directions are inside.',
    title: 'Your Table Is Confirmed',
    intro: 'Your breakfast booking is confirmed. We look forward to welcoming you to our café on Frank Street.',
    detailHeading: 'Your reservation', action: 'Get Directions', href: directions,
    help: 'Plans changed? Call us on 0436 340 324 so we can update your table.'
  },
  reminder: {
    subject: 'See you for breakfast tomorrow at KINGS Café',
    preheader: 'A reminder of your breakfast time and where to find us in Labrador.',
    title: 'Breakfast at KINGS Tomorrow',
    intro: 'A quick reminder from the team. Your breakfast table is reserved, and you’ll find us at 10A Frank Street in Labrador.',
    detailHeading: 'Tomorrow’s breakfast', action: 'Get Directions', href: directions,
    help: 'Running late or bringing someone extra? Call us on 0436 340 324.'
  }
};

function cafeMessage(kind) {
  const reminder = ['threeDays','oneDay','evening','threeHours'].includes(kind);
  const m = reminder ? {...messages.reminder} : messages[kind];
  if(kind==='threeDays') {
    m.title='Breakfast at KINGS in Three Days';
    m.subject='Your KINGS Café breakfast is in three days';
    m.preheader='Your breakfast reservation and directions to Labrador.';
    m.detailHeading='Your reservation';
  }
  if(kind==='threeHours') {
    m.title='See You This Morning';
    m.subject='Your breakfast at KINGS Café is this morning';
    m.preheader='Your table time and directions to KINGS Café in Labrador.';
    m.intro='We’re looking forward to seeing you this morning. Your table time and directions are below.';
    m.detailHeading='Today’s breakfast';
  }
  if(kind==='evening') {
    m.title='See You in the Morning';
    m.subject='Your table for tomorrow morning at KINGS Café';
  }
  if (!m || (!reminder && !Object.hasOwn(messages,kind))) throw Error('Unknown booking email type.');
  return m;
}

function steakhouseMessage(kind, service) {
  if (kind!=='received') throw Error('Unknown booking email type.');
  const title='We’ve received your '+service+' booking request';
  return {
    subject:title+' · '+venues.steakhouse.name, title,
    preheader:service[0].toUpperCase()+service.slice(1)+' at '+venues.steakhouse.name+' in Labrador.',
    intro:'Our Labrador team will check your requested sitting and get back to you.',
    detailHeading:'Requested sitting', action:'Call the Restaurant', href:phoneLink,
    help:'To change your table, call 0436 340 324.'
  };
}

export function renderBookingEmail(kind, booking, {noReply=false}={}) {
  if(['verification','change_receipt','cancellation_receipt'].includes(kind)) return transactional(kind,booking,noReply);
  const mail=original(kind==='resend'?'confirmed':kind,booking,{noReply});
  if(booking.reference) {
    const line='Booking reference '+booking.reference;
    mail.text+='\n\n'+line;
    mail.html=mail.html.replace('</body>','<p style="text-align:center;font:16px Arial,sans-serif">'+esc(line)+'</p></body>');
  }
  return mail;
}

function transactional(kind,b,noReply) {
  const venue=venues[requireVenue(b.venue)];
  const details=x=>x.date+' at '+x.time+' Brisbane time · '+x.service+' · '+x.guests+' guests · '+x.name;
  let title,lines;
  if(kind==='verification') {
    title='Private reservation approval';
    const goal={check:'check a booking',change:'change a booking',cancel:'cancel a booking',create:'make a booking',resend:'resend a confirmation'}[b.purpose];
    lines=['Someone on a call with KINGS asked to '+goal+'. Only continue if this is you.',
      'Review the details privately and choose Approve or Deny. Opening this link alone does nothing. Never share it with anyone, including the receptionist.'];
  } else if(kind==='change_receipt') {
    title='Your reservation has changed';
    const previous=JSON.parse(b.previous);
    lines=['Booking reference '+b.reference,'Previous booking — '+details(previous),'Confirmed booking — '+details(b)];
    if(previous.requestsChanged) lines.push(b.notes?'Your guest requests have been updated. Arrangements are subject to availability.':'Your guest requests have been cleared.');
  } else {
    title='Your reservation is cancelled';
    lines=['Booking reference '+b.reference,'Cancelled table — '+details(b)];
  }
  if(noReply) lines.push('Replies to this email are not monitored. Call '+telephone+' for help.');
  const subject=venue.name+' · '+title;
  const text=[subject,...lines,...(b.review?[b.review]:[]),venue.address].join('\n\n');
  const html='<!doctype html><html lang="en-AU"><body style="background:#f7f1e5;padding:24px">'+
    '<main style="max-width:540px;margin:auto;padding:25px;background:white;color:#352a22;font:16px/1.5 Arial;border-top:5px solid #9d4521"><strong>'+esc(venue.name)+'</strong>'+
    '<h1 style="font:32px Georgia">'+esc(title)+'</h1>'+lines.map(line=>'<p>'+esc(line)+'</p>').join('')+
    (b.review?'<p><a rel="noreferrer" style="color:#773719" href="'+esc(b.review)+'">Review privately</a></p>':'')+
    '<footer>'+esc(venue.address)+'</footer></main></body></html>';
  return {subject,text,html};
}

function original(kind, booking, {noReply=false}={}) {
  const venueId=requireVenue(booking.venue ?? 'cafe');
  const venue=venues[venueId];
  const isCafe=venueId==='cafe';
  if (!isCafe && !['lunch','dinner'].includes(booking.service)) throw Error('Unknown steakhouse service.');
  const date = new Date(booking.date + 'T' + booking.time + ':00+10:00');
  if (!Number.isFinite(date.getTime()) || !Number.isSafeInteger(booking.guests) || booking.guests < 1) {
    throw Error('Valid reservation details are required.');
  }
  const format = options => new Intl.DateTimeFormat('en-AU', {timeZone:'Australia/Brisbane', ...options}).format(date);
  const day = format({weekday:'long', day:'numeric', month:'long', year:'numeric'});
  const time = format({hour:'numeric', minute:'2-digit', hour12:true}).replace(/\s+/g, ' ');
  const party = booking.guests + (booking.guests === 1 ? ' guest' : ' guests');
  const first = String(booking.name || '').trim().split(/\s+/)[0];
  const greeting = first ? 'Hi ' + first + ',' : 'Hello,';
  if (venueId === 'steakhouse' && ['confirmed','oneDay','twoHours'].includes(kind)) {
    const shortDay = format({weekday:'long'}) + ', ' + format({day:'numeric', month:'long'});
    const fullDay = shortDay + ' ' + format({year:'numeric'});
    return steakhouseEmail({kind, booking, venue, greeting, day:fullDay, shortDay, time, esc, telephone, phoneLink, noReply});
  }
  const m=isCafe ? cafeMessage(kind) : steakhouseMessage(kind,booking.service);
  if(!isCafe && noReply) m.help='For changes or cancellations, call '+telephone+'. Replies to this email are not monitored.';
  const rows = [['Date',day],['Time',time + ' (Queensland)'],['Party',party],['Where',venue.address]];
  const details = rows.map(([label,value]) =>
    '<tr><th scope="row" style="width:24%;font:normal 14px/21px Arial,sans-serif;text-align:left;padding:9px 8px 9px 0;border-bottom:1px solid #d9d2c4;color:#514d45;vertical-align:top">' + label + '</th>' +
    '<td style="font:bold 15px/21px Arial,sans-serif;padding:9px 0;border-bottom:1px solid #d9d2c4;color:#302d28">' + esc(value) + '</td></tr>').join('\n');
  const photo = isCafe && kind === 'confirmed' ? '<tr><td><img src="' + host + '/breakfast-preview.jpg" width="568" alt="Breakfast dishes on the table at KINGS Café" style="display:block;width:100%;height:auto;border:0"></td></tr>' : '';
  const help = esc(m.help).replace(telephone, '<a style="color:#663d25" href="'+phoneLink+'">'+telephone+'</a>');
  const html = `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(m.subject)}</title>
<style>@media only screen and (max-width:500px){.outer{padding:8px!important}.pad{padding-left:20px!important;padding-right:20px!important}.headline{font-size:38px!important;line-height:41px!important}}</style></head>
<body style="margin:0;background:#eeeae2;color:#302d28;font-family:Arial,sans-serif">
<div style="display:none;overflow:hidden;max-height:0;opacity:0;mso-hide:all">${esc(m.preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eeeae2"><tr><td align="center" class="outer" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="568" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:568px;background:#fffdf7;border:1px solid #dcd3c1">
<tr><td class="pad" style="padding:19px 32px;border-top:5px solid #c25829;border-bottom:1px solid #ded7c9">
<div align="center">${isCafe ? '<img src="'+host+'/images/logo.png" width="112" alt="KINGS Café" style="display:block;border:0;margin:auto">' : '<strong>'+esc(venue.name)+'</strong>'}</div></td></tr>
<tr><td class="pad" align="center" style="text-align:center;padding:30px 32px 24px">
<h1 class="headline" style="font:normal 48px/50px Georgia,serif;letter-spacing:-1.5px;margin:0 0 20px;color:#302d28">${esc(m.title)}</h1>
<p style="margin:0 0 5px;font:16px/24px Arial,sans-serif">${esc(greeting)}</p><p style="margin:0;font:16px/24px Arial,sans-serif">${esc(m.intro)}</p></td></tr>
<tr><td class="pad" style="padding:0 32px 10px"><table width="100%" cellspacing="0" cellpadding="0" style="border-top:2px solid #594130"><caption style="padding:0 0 10px;color:#594130;font:italic 19px/26px Georgia,serif;text-align:left">${esc(m.detailHeading)}</caption>${details}</table></td></tr>
<tr><td class="pad" align="center" style="text-align:center;padding:12px 32px 26px">
<table align="center" role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto"><tr><td bgcolor="#813e22" style="border-radius:5px;mso-padding-alt:14px 24px"><a href="${esc(m.href)}" style="display:inline-block;padding:14px 24px;font:bold 15px/20px Arial,sans-serif;color:#ffffff;text-decoration:none">${esc(m.action)}</a></td></tr></table>
<p style="margin:16px 0 0;color:#514d45;font:14px/21px Arial,sans-serif">${help}</p></td></tr>
${photo}
<tr><td align="center" class="pad" style="padding:17px 32px;background:#383d30;color:#fffaf0;font:14px/21px Georgia,serif">${esc(venue.name)} &nbsp;·&nbsp; Labrador, Gold Coast<br>${isCafe ? '<a href="'+host+'/" style="color:#fffaf0">kingscafe.com.au</a>' : '<a href="'+phoneLink+'" style="color:#fffaf0">'+telephone+'</a>'}</td></tr>
</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = [greeting, m.intro, m.detailHeading, ...rows.map(([label,value]) => label + ' — ' + value), m.action + ' — ' + (kind === 'received' ? telephone : venue.directions), m.help, venue.name+' · Labrador, Gold Coast', isCafe?host:telephone].join('\n\n');
  return {subject:m.subject, preheader:m.preheader, html, text};
}
