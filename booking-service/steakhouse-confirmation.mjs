import {readFileSync,existsSync} from 'node:fs';

const display = "Playfair,Georgia,'Times New Roman',serif";
const body = "Karla,'Helvetica Neue',Arial,sans-serif";
const small = 'font:700 11.5px/16px '+body+';letter-spacing:1.6px;text-transform:uppercase;color:#80502f';

// Each email embeds only the two sizes it needs. The booking details also appear as text.
function booth(art,size) {
  const filename = art.split('/').at(-1)+'-'+size+'.jpg';
  return {
    filename, cid: filename + '@kingssteaksandseafood.com.au',
    contentType: 'image/jpeg', contentDisposition: 'inline',
    content: readFileSync(new URL('./email-assets/'+art+'-'+size+'.jpg', import.meta.url))
  };
}

export function steakhouseEmail({kind, booking, venue, greeting, day, shortDay, time, esc, telephone, phoneLink, noReply}) {
  const {guests, service} = booking;
  const name = booking.name.trim().replace(/\s+/g, ' ');
  const notes = (booking.notes || '').trim().replace(/\r\n?/g, '\n');
  const party = guests + (guests === 1 ? ' person' : ' people');
  const label = service==='dinner'?'Dinner':'Lunch';
  const messages={
    confirmed:{
      subject:`Table for ${guests} confirmed · ${shortDay} at ${time}`,
      preheader:`Your ${service} reservation is under ${name} at 10A Frank Street, Labrador.`,
      heading:'Your Table Is Confirmed', art:'booth',
      before:'We’ve reserved your table under ', after:`. We’re looking forward to seeing you for ${service}!`,
      help:'Need to change or cancel?'
    },
    oneDay:{
      subject:`Your table at KINGS tomorrow at ${time}`,
      preheader:`A table for ${guests} under ${name}. Call us if your plans change.`,
      heading:'See You Tomorrow', art:'reminders/tomorrow',
      before:`We’re looking forward to seeing you for ${service} tomorrow. Your table is booked under `, after:'.',
      help:'Need to change or cancel your booking?'
    },
    twoHours:{
      subject:`${label} at KINGS in 2 hours · ${time}`,
      preheader:'Find us at 10A Frank Street, Labrador. Tap for directions or call if you’re running late.',
      heading:`${label} at ${time}`, art:'reminders/'+service+'-'+booking.time.replace(':',''),
      before:'We’ll see you in two hours. When you arrive, ask for the table under ', after:'.',
      help:'Running late or need to cancel?'
    }
  };
  const {subject,preheader,heading,art,before,after,help}=messages[kind];
  const confirmed=kind==='confirmed';
  const includeNote=notes && kind!=='twoHours';
  const acknowledgement=confirmed?'We’ve let our team know. We’ll do our best to make it happen.'
    :'We’ve shared your request with the team. We’ll do our best to make it happen.';
  // A future change to seating times must never show a different time or prevent delivery.
  const hasArt=['desktop','mobile'].every(size=>existsSync(new URL('./email-assets/'+art+'-'+size+'.jpg',import.meta.url)));
  const wide = hasArt && booth(art,'desktop');
  const narrow = hasArt && booth(art,'mobile');
  const text = [
    venue.name + ' | ' + heading,
    greeting,
    before+name+after,
    `Date: ${day}\nTime (AEST): ${time}\nGuests: ${party}`,
    ...(includeNote ? ['Your Special Request\n'+(confirmed?'“'+notes+'”\n':'')+acknowledgement] : []),
    `${venue.name}\n${venue.address}\nGet Directions: ${venue.directions}`,
    `${help} Call us on ${telephone}.` +
      (noReply ? '\nReplies to this email are not monitored.' : '')
  ].join('\n\n');
  const html = `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(subject)}</title>
<style>
@font-face{font-family:Playfair;src:url("https://kingssteaksandseafood.com.au/assets/playfair-display-latin-wght-normal.woff2") format("woff2");font-style:normal;font-weight:400 900}
@font-face{font-family:Playfair;src:url("https://kingssteaksandseafood.com.au/assets/playfair-display-latin-wght-italic.woff2") format("woff2");font-style:italic;font-weight:400 900}
@font-face{font-family:Karla;src:url("https://kingssteaksandseafood.com.au/assets/karla.woff2") format("woff2");font-style:normal;font-weight:200 800}
body{margin:0;padding:0;-webkit-text-size-adjust:100%;background:#fffaf3}
table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
a:focus-visible{outline:2px solid currentColor;outline-offset:4px}
@media screen and (max-width:540px) {
  .pad{padding-left:25px!important;padding-right:25px!important}
  .booth-wide{display:none!important;max-height:0!important;overflow:hidden!important}
  .booth-narrow{display:block!important;max-height:none!important;overflow:visible!important}
  .hello{padding-top:24px!important}
  .details .field{display:block!important;width:100%!important;box-sizing:border-box!important;padding:0!important;border:0!important}
  .details .field .label{display:inline-block!important;width:31%!important;vertical-align:middle!important}
  .details .field .value{display:inline-block!important;width:69%!important;vertical-align:middle!important;padding:5px 0!important;font-size:18px!important;line-height:24px!important}
  .details{padding:13px 0!important}
  .note{padding:21px 0 22px!important}
  .place{display:block!important;width:100%!important}
  .directions{display:block!important;width:100%!important;padding:19px 0 0!important}
  .directions table{width:100%!important}
  .directions a{display:block!important}
  .location{padding:22px 0 26px!important}
  .help{display:block!important}
}
@media screen and (max-width:355px) {
  .pad{padding-left:18px!important;padding-right:18px!important}
  .details .field .value{font-size:16px!important}
}
</style></head>
<body>
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}</div>
<!--[if mso]><table role="presentation" width="640" align="center"><tr><td><![endif]-->
<table align="center" width="100%" cellpadding="0" cellspacing="0" role="presentation" bgcolor="#fffcf7" style="background:#fffcf7;color:#242420;font:17px/25px ${body};max-width:640px;margin:0 auto;table-layout:fixed;overflow-wrap:anywhere;word-wrap:break-word">
<tr><td bgcolor="#171815" style="background:#171815;color:#fffaf3">
  ${hasArt ? `<img class="booth-wide" width="640" style="display:block;width:100%;max-width:640px;height:auto;border:0;color:#fffaf3" alt="${esc(venue.name)}. ${esc(heading)}" src="cid:${wide.cid}">
  <!--[if !mso]><!-->
  <div class="booth-narrow" style="display:none;max-height:0;overflow:hidden;mso-hide:all">
    <img width="390" style="display:block;width:100%;height:auto;border:0;color:#fffaf3" alt="${esc(venue.name)}. ${esc(heading)}" src="cid:${narrow.cid}">
  </div>
  <!--<![endif]-->` : `<h1 style="padding:22px 35px;font:400 38px/45px ${display}">${esc(venue.name)}<br>${esc(heading)}</h1>`}
</td></tr>
<tr><td class="pad hello" style="padding:29px 40px 23px">
  <p style="margin:0 0 7px;font:700 18px/25px ${body};color:#22231f">${esc(greeting)}</p>
  <p style="margin:0;font:400 17px/25px ${body};color:#393832">${esc(before)}<strong style="font-weight:700;color:#23231f;display:inline-block;max-width:100%">${esc(name)}</strong>${esc(after)}</p>
</td></tr>
<tr><td class="pad" style="padding:0 40px"><table width="100%" role="presentation" cellpadding="0" cellspacing="0" style="table-layout:fixed">
<tr><td class="details" style="border-top:1px solid #d6ccbc;border-bottom:1px solid #d6ccbc;padding:21px 0 23px">
  <table width="100%" role="presentation" cellpadding="0" cellspacing="0">
  <tr>
    <td class="field" width="49%" valign="top" style="width:49%;padding:0 12px 0 0">
      <div class="label" style="${small}">Date</div><div class="value" style="font:500 19px/26px ${display};letter-spacing:-.45px;padding-top:5px">${day}</div>
    </td>
    <td class="field" width="29%" valign="top" style="width:29%;padding:0 12px 0 22px;border-left:1px solid #d6ccbc">
      <div class="label" style="${small}">Time (AEST)</div><div class="value" style="font:500 19px/26px ${display};letter-spacing:-.45px;padding-top:5px">${time}</div>
    </td>
    <td class="field" width="22%" valign="top" style="width:22%;padding:0 0 0 22px;border-left:1px solid #d6ccbc">
      <div class="label" style="${small}">Guests</div><div class="value" style="font:500 19px/26px ${display};letter-spacing:-.45px;padding-top:5px">${party}</div>
    </td>
  </tr>
  </table>
</td></tr>
${includeNote ? `<tr><td class="note" style="padding:${confirmed?'24px 0 25px':'20px 0 21px'};border-bottom:1px solid #d6ccbc">
  <div style="${small}">Your Special Request</div>
  ${confirmed ? `<p style="margin:9px 0 10px;color:#2b2a24;font:italic 400 21px/29px ${display};letter-spacing:-.3px;overflow-wrap:anywhere">“${esc(notes).replaceAll('\n', '<br>')}”</p>` : ''}
  <p style="margin:${confirmed?0:'6px 0 0'};color:#44423b;font:400 16px/23px ${body}">${acknowledgement}</p>
</td></tr>` : ''}
<tr><td class="location" style="padding:25px 0 29px">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
  <tr><td class="place" valign="middle">
    <p style="margin:0 0 3px;color:#24241f;font:700 17px/24px ${body}">${esc(venue.name)}</p>
    <p style="margin:0;color:#49473f;font:400 16px/23px ${body}">${esc(venue.address)}</p>
  </td>
  <td class="directions" valign="middle" align="right" style="padding-left:12px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td align="center" bgcolor="#eb752d" style="border-radius:5px;mso-padding-alt:14px 24px">
        <a target="_blank" href="${esc(venue.directions)}" style="display:inline-block;padding:14px 24px;color:#201a14;text-decoration:none;white-space:nowrap;font:700 16px/21px ${body}">Get Directions</a>
      </td>
    </tr></table>
  </td></tr></table>
</td></tr>
</table></td></tr>
<tr><td class="pad" bgcolor="#191a17" align="center" style="padding:20px 30px;background:#191a17;color:#faf4ea;font:400 15px/24px ${body}">
  ${help} <span class="help">Call us on <a href="${phoneLink}" style="color:#eb752d;font-weight:700;text-decoration:underline;text-underline-offset:3px;white-space:nowrap">${telephone}</a>.</span>
  ${noReply ? '<div style="margin-top:4px;font-size:14px;line-height:20px;color:#e4dcd0">Replies to this email are not monitored.</div>' : ''}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</body></html>`;
  return {subject, preheader, text, html, attachments: hasArt ? [wide, narrow] : []};
}
