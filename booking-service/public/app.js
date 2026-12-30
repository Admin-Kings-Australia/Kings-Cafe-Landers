const $=id=>document.getElementById(id);
const labels={pending:'Awaiting confirmation',confirmed:'Confirmed',arrived:'Arrived',cancelled:'Cancelled',no_show:'No-show'};
const brisbaneToday=(now=new Date())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Brisbane',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let bookings=[],followToday=true,loggedIn=false,sequence=0;
const path=location.pathname.replace(/\/$/,'');
const view=path==='/bookings/new'?'new':path==='/bookings/calendar'?'calendar':'daily';
const params=new URLSearchParams(location.search);
const venueNames={cafe:'Café',steakhouse:'Steakhouse'};
const brisbaneHour=new Intl.DateTimeFormat('en-GB',{timeZone:'Australia/Brisbane',hour:'2-digit',hourCycle:'h23'});
function currentShift(now=new Date()) {
  const service=Number(brisbaneHour.format(now))<13?'cafe':'steakhouse';
  return {service,key:brisbaneToday(now)+'/'+service};
}
let shift=currentShift();
let selectedVenue=Object.hasOwn(venueNames,params.get('venue')) &&
  (!params.has('shift') || params.get('shift')===shift.key) ? params.get('venue') : null;
let venue=selectedVenue || shift.service;
const dateValue=params.get('date');
$('date').value=dateValue || brisbaneToday();
if(!$('date').value) $('date').value=brisbaneToday();
followToday=$('date').value===brisbaneToday();
let calendarMonth=($('date').value).slice(0,7);
let receivedPage=1, customFrom=brisbaneToday(), customTo=customFrom;
const dateText=new Intl.DateTimeFormat('en-AU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const localClock=new Intl.DateTimeFormat('en-AU',{hour:'numeric',minute:'2-digit',timeZone:'Australia/Brisbane'});
function dayText(day){return dateText.format(new Date(day+'T12:00:00Z'));}
function offsetDay(day,n){
  const date=new Date(day+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()+n);
  return date.toISOString().slice(0,10);
}
function dailyLink(day){return '/bookings?date='+encodeURIComponent(day)+'&venue='+venue;}
$(view+'-view').hidden=false;
$('report-sync').hidden=view==='daily';

const menu=$('staff-menu');
menu.querySelector('a[href="'+path+'"]')?.setAttribute('aria-current','page');
function venueHeading() {
  for(const button of document.querySelectorAll('[data-venue]')) button.setAttribute('aria-pressed',String(button.dataset.venue===venue));
  $('service-name').textContent=venue==='cafe'?'Café · Breakfast':'Steakhouse · Lunch and dinner';
  document.title=(view==='new'?'New bookings':view==='calendar'?'Booking calendar':'Daily bookings')+' · '+venueNames[venue];
  for(const link of menu.querySelectorAll('nav a')) {
    const url=new URL(link.href);
    if(selectedVenue) { url.searchParams.set('venue',venue); url.searchParams.set('shift',shift.key); }
    else { url.searchParams.delete('venue'); url.searchParams.delete('shift'); }
    if($('date').value) url.searchParams.set('date',$('date').value);
    link.href=url.href;
  }
}
venueHeading();
function changeVenue(next, manual) {
  selectedVenue=manual ? next : null;
  venue=next;
  const url=new URL(location.href);
  if(manual) { url.searchParams.set('venue',venue); url.searchParams.set('shift',shift.key); }
  else { url.searchParams.delete('venue'); url.searchParams.delete('shift'); }
  url.searchParams.set('date',$('date').value); url.hash='';
  history.replaceState(null,'',url);
  $('details').close(); bookings=[]; receivedPage=1;
  for(const id of ['traffic','callbacks','exceptions','policy','calendar','received-list','range-caption','detail-content']) $(id).replaceChildren();
  for(const id of ['total','guests','pending','arrived','received-total']) $(id).textContent='—';
  $('list').textContent='Loading bookings…'; $('pages').hidden=true;
  venueHeading();
}
for(const button of document.querySelectorAll('[data-venue]')) button.onclick=()=>{
  shift=currentShift();
  changeVenue(button.dataset.venue,button.dataset.venue!==shift.service);
  refresh();
};
$('open-menu').onclick=()=>{venueHeading();menu.showModal();};
$('close-menu').onclick=()=>menu.close();
menu.addEventListener('click',e=>{if(e.target!==menu)return;const r=menu.getBoundingClientRect();if(e.clientX<r.left||e.clientY>r.bottom)menu.close();});
function message(text){$('message').textContent=text;}
function signIn(){for(const id of ['callbacks','exceptions','policy']) $(id).replaceChildren();loggedIn=false;sequence++;bookings=[];$('received-list').replaceChildren();$('received-total').textContent='—';menu.close();$('calendar').replaceChildren();$('list').replaceChildren();$('detail-content').replaceChildren();$('details').close();$('workspace').hidden=true;$('open-menu').hidden=true;$('login').hidden=false;}
async function api(path,options={}) {
  const r=await fetch(path,{...options,headers:{'Content-Type':'application/json',...options.headers}});
  const value=await r.json();
  if(r.status===401) signIn();
  if(!r.ok) throw Error(value.error||'Could not connect. Please retry.');
  return value;
}
function render(){
  const active=bookings.filter(b=>!['cancelled','no_show'].includes(b.status));
  $('total').textContent=active.length;$('guests').textContent=active.reduce((n,b)=>n+b.guests,0);
  $('pending').textContent=bookings.filter(b=>b.status==='pending').length;$('arrived').textContent=bookings.filter(b=>b.status==='arrived').length;
  $('day-label').textContent=new Intl.DateTimeFormat('en-AU',{weekday:'long',day:'numeric',month:'long',timeZone:'Australia/Brisbane'}).format(new Date($('date').value+'T12:00:00+10:00'));
  const search=$('search').value.toLowerCase();
  const shown=bookings.filter(b=>($('filter').value==='all'||b.status===$('filter').value)&&[b.name,b.email,b.phone,b.reference].some(x=>x.toLowerCase().includes(search)));
  $('list').innerHTML=shown.length?shown.map(b=>`<article id="booking-${escape(b.id)}" class="booking ${b.status}"><time>${escape(b.time)}</time><div class="guest"><h3>${escape(b.name)}</h3><small>${escape(b.reference)} · ${escape(b.source)} · ${venueNames[b.venue]} · ${b.booking_count} booking${b.booking_count===1?'':'s'} on record · ${b.visit_count} attended</small>${b.notes?`<p>${escape(b.notes)}</p>`:''}</div><div class="party"><strong>${b.guests}</strong><small>${b.guests===1?'guest':'guests'}</small></div><span class="badge">${labels[b.status]}</span><div class="actions"><a href="tel:${escape(b.phone)}" aria-label="Call ${escape(b.name)}">Call ↗</a><button data-id="${b.id}">Details</button></div></article>`).join(''):`<div class="empty"><h3>${bookings.length?'No matching bookings.':'A fresh page in the book.'}</h3><p>${bookings.length?'Try another search or status.':'No bookings for this date yet. New requests will appear here automatically.'}</p></div>`;
}
async function refresh(){
  const nextShift=currentShift();
  if (nextShift.key!==shift.key && !$('details').open) {
    shift=nextShift;
    changeVenue(shift.service,false);
  }
  const current=++sequence, date=$('date').value;
  if(!date)return;
  try{
    let url='/api/bookings?view=daily&date='+date;
    let range;
    if(view==='calendar') url='/api/bookings/calendar?date='+calendarMonth+'-01';
    if(view==='new'){
      range=receivedRange();
      const query=new URLSearchParams({page:receivedPage});
      if(range.from) query.set('from',range.from);
      if(range.to) query.set('to',range.to);
      url='/api/bookings/received?'+query;
    }
    const result=await api(url+'&venue='+venue);
    if(current!==sequence)return;
    if(view==='daily'){
      $('traffic').hidden=venue!=='cafe';
      $('traffic').textContent=result.traffic?'Breakfast campaign on '+date+' · '+result.traffic.page_view+' page views · '+result.traffic.booking_open+' booking form opens':'';
      bookings=result.bookings;render();renderOverview(result);
      if(!loggedIn && location.hash.startsWith('#booking-')) requestAnimationFrame(()=>$(location.hash.slice(1))?.scrollIntoView({block:'center'}));
    } else if(view==='calendar') renderCalendar(result.calendar);
    else renderReceived(result,range);
    loggedIn=true;$('login').hidden=true;$('workspace').hidden=false;$('open-menu').hidden=false;
    $(view==='daily'?'sync':'report-sync').textContent='Updated '+localClock.format(new Date())+' · refreshes every 30s';message('');
  }catch(error){if(current===sequence||!loggedIn){$(view==='daily'?'sync':'report-sync').textContent='Not connected · displayed bookings may be out of date';message(error.message);}}
}
$('login-form').onsubmit=async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button');button.disabled=true;try{await api('/api/session',{method:'POST',body:JSON.stringify({pin:e.currentTarget.pin.value})});$('login-form').reset();await refresh();}catch(error){message(error.message)}finally{button.disabled=false}};
$('logout').onclick=async()=>{try{await api('/api/logout',{method:'POST',body:'{}'});signIn();message('Signed out.')}catch(error){message(error.message)}};
$('refresh').onclick=refresh;
$('date').onchange=()=>{followToday=$('date').value===brisbaneToday();bookings=[];$('traffic').textContent='';$('list').textContent='Loading bookings…';for(const id of ['total','guests','pending','arrived'])$(id).textContent='—';refresh();};
for(const [id,delta] of [['previous',-1],['next',1]]) $(id).onclick=()=>{const date=new Date($('date').value+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+delta);$('date').value=date.toISOString().slice(0,10);$('date').onchange();};
$('today').onclick=()=>{$('date').value=brisbaneToday();$('date').onchange();};
$('search').oninput=render;$('filter').onchange=render;
$('close-details').onclick=()=>$('details').close();
$('list').onclick=async e=>{
  const id=e.target.closest('button[data-id]')?.dataset.id, b=bookings.find(x=>x.id===id);if(!b)return;
  $('detail-content').innerHTML=`<h2 id="detail-title">${escape(b.name)}</h2><p><strong>${venueNames[b.venue]}</strong> · ${escape(b.date)} · ${escape(b.time)} · ${b.guests} guests</p><div class="contact-links"><a href="tel:${escape(b.phone)}">Call ${escape(b.phone)}</a><a href="mailto:${escape(b.email)}">${escape(b.email)}</a></div><p class="eyebrow">GUEST’S NOTE</p><p class="guest-note">${escape(b.notes||'No special requests.')}</p><form class="edit-form" id="edit-form"><label>Booking status<select name="status">${Object.entries(labels).map(([key,label])=>`<option value="${key}" ${key===b.status?'selected':''}>${label}</option>`).join('')}</select></label><label>Staff notes<textarea name="staff_notes" maxlength="2000" placeholder="Called to confirm, high chair needed…">${escape(b.staff_notes)}</textarea></label><button class="primary">Save ${venueNames[b.venue]} changes</button><p id="save-message" role="status"></p></form>${changes(b)}<h3>Booking history</h3><p id="guest-venues"></p><p class="footnote">Matched by both email and phone. Bookings are separate from attended visits.</p><div id="history">Loading history…</div>`;
  $('details').showModal();
  $('edit-form').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget;const button=form.querySelector('button');button.disabled=true;try{await api('/api/bookings/'+b.id+'?venue='+b.venue,{method:'PATCH',body:JSON.stringify({status:form.status.value,staff_notes:form.staff_notes.value,version:b.version})});$('details').close();await refresh();}catch(error){if($('save-message'))$('save-message').textContent=error.message;}finally{button.disabled=false}};
  const historyList=$('history'), tags=$('guest-venues');
  try {
    const result=await api('/api/customers/'+b.customer_id);
    tags.textContent='Guest at '+[...new Set(result.bookings.map(h=>venueNames[h.venue]))].join(' and ');
    historyList.innerHTML=result.bookings.map(h=>`<div class="history-row">${venueNames[h.venue]} · ${escape(h.date)} · ${escape(h.time)} · ${h.guests} guests<span>${labels[h.status]}</span></div>`).join('');
  } catch(error) { historyList.textContent=error.message; }
};
function tick(){if(!loggedIn||document.hidden)return;if(followToday&&$('date').value!==brisbaneToday()){$('date').value=brisbaneToday();}refresh();}

function receivedRange() {
  const end=brisbaneToday();
  switch($('period').value){
    case 'today': return {from:end,to:end};
    case 'yesterday': {const day=offsetDay(end,-1); return {from:day,to:day};}
    case 'week': {
      const weekday=new Date(end+'T12:00:00Z').getUTCDay();
      const monday=offsetDay(end,-((weekday+6)%7));
      return {from:monday,to:offsetDay(monday,6)};
    }
    case 'custom': return {from:customFrom,to:customTo};
    case 'all': return {};
    default: return {from:offsetDay(end,-6),to:end};
  }
}
function renderReceived(result,range) {
  const today=brisbaneToday(), yesterday=offsetDay(today,-1);
  $('received-total').textContent=result.total;
  $('range-caption').textContent=!range.from?'All dates':range.from===range.to?dayText(range.from):dayText(range.from)+' – '+dayText(range.to);
  let previousDay='';
  const rows=[];
  for(const b of result.rows){
    if(previousDay!==b.received_day){
      previousDay=b.received_day;
      const label=previousDay===today?'Today · ':previousDay===yesterday?'Yesterday · ':'';
      rows.push('<div class="received-day"><h3>'+label+dayText(previousDay)+'</h3><strong>'+b.day_total+(b.day_total===1?' booking':' bookings')+'</strong></div>');
    }
    const time=localClock.format(new Date(b.created_at));
    rows.push(`<a class="received-row" href="${dailyLink(b.date)}#booking-${encodeURIComponent(b.id)}"><time datetime="${escape(b.created_at)}">Received ${time}</time><div><strong>${escape(b.name)}</strong><small>${escape(b.reference)} · ${escape(b.source)} · ${venueNames[b.venue]} · Table for ${b.guests} · ${dayText(b.date)} · ${escape(b.time)}</small></div><span class="badge">${labels[b.status]}</span></a>`);
  }
  $('received-list').innerHTML=rows.join('')||'<p class="empty">No bookings received in this period.</p>';
  receivedPage=result.page;
  $('pages').hidden=result.pages<=1;
  $('page-label').textContent='Page '+result.page+' of '+result.pages;
  $('page-prev').disabled=result.page===1;
  $('page-next').disabled=result.page===result.pages;
}
$('from').value=customFrom;$('to').value=customTo;
$('period').onchange=()=>{
  $('custom-range').hidden=$('period').value!=='custom';
  receivedPage=1;refresh();
};
$('from').oninput=()=>{$('to').min=$('from').value;};
$('received-filters').onsubmit=e=>{
  e.preventDefault();customFrom=$('from').value;customTo=$('to').value;
  receivedPage=1;refresh();
};
for(const [id,step] of [['page-prev',-1],['page-next',1]]) $(id).onclick=()=>{receivedPage+=step;refresh();};
function renderCalendar(rows) {
  const first=new Date(calendarMonth+'-01T12:00:00Z');
  $('month-title').textContent=first.toLocaleString('en-AU',{month:'long',year:'numeric',timeZone:'UTC'});
  const counts=new Map(rows.map(row=>[row.date,row.total]));
  const cells=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(name=>'<span>'+name+'</span>');
  cells.push('<i></i>'.repeat((first.getUTCDay()+6)%7));
  const current=brisbaneToday();
  while(first.toISOString().startsWith(calendarMonth)){
    const day=first.toISOString().slice(0,10),n=counts.get(day)||0;
    cells.push(`<a href="${dailyLink(day)}" aria-label="${dayText(day)}, ${n} bookings" ${day===current?'aria-current="date"':''}>${first.getUTCDate()}${n?'<small>'+n+'</small>':''}</a>`);
    first.setUTCDate(first.getUTCDate()+1);
  }
  $('calendar').innerHTML=cells.join('');
}
for(const [id,step] of [['month-prev',-1],['month-next',1]]) $(id).onclick=()=>{
  const day=new Date(calendarMonth+'-01T12:00:00Z');
  day.setUTCMonth(day.getUTCMonth()+step);calendarMonth=day.toISOString().slice(0,7);refresh();
};
// Wake at the Brisbane service boundary, even between the ordinary refreshes.
function scheduleShiftChange() {
  const now=new Date(), day=brisbaneToday(now);
  const next=Number(brisbaneHour.format(now))<13 ? day+'T13:00:00+10:00' : offsetDay(day,1)+'T00:00:00+10:00';
  setTimeout(()=>{tick();scheduleShiftChange();},Math.max(1,Date.parse(next)-now.getTime()));
}
$('details').addEventListener('close',()=>{if(loggedIn && currentShift().key!==shift.key) tick();});
scheduleShiftChange();
setInterval(tick,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick();});
refresh();

function stamp(ms){
  return new Date(ms).toLocaleString('en-AU',{timeZone:'Australia/Brisbane',dateStyle:'medium',timeStyle:'short'});
}
function changes(b){
  const sitting=raw=>{
    const x=JSON.parse(raw);
    return escape([x.date,x.time,x.service,x.guests+' guests',labels[x.status]].join(' · '));
  };
  return '<h3>Reservation changes</h3><p>'+escape(b.reference)+' · '+escape(b.source)+'</p>'+
    b.events.map(e=>'<p><strong>'+escape(e.source)+' · '+escape(e.action)+'</strong> · '+stamp(e.at)+'<br>'+
      (e.previous?sitting(e.previous)+' → ':'')+sitting(e.current)+'</p>').join('')+
    b.followup.map(t=>'<p>Callback '+escape(t.ticket)+' · '+(t.resolved?'Resolved':'Open')+'</p>').join('');
}
function renderOverview({tasks,exceptions,policy}) {
  $('queue-title').textContent='Staff follow-up · '+tasks.filter(t=>!t.resolved).length+' open · '+exceptions.length+' mail alerts';
  $('callbacks').innerHTML=tasks.map(t=>`<div class="followup"><div><strong>${escape(t.ticket)} · ${escape(t.reason.replaceAll('_',' '))}</strong>
    <br>${stamp(t.created)} · <a href="tel:${escape(t.phone)}">${escape(t.phone)}</a>
    <br>${escape([t.reference,t.date,t.time,t.guests && t.guests+' guests'].filter(Boolean).join(' · '))}</div>
    ${t.resolved?'Resolved '+stamp(t.resolved):'<button data-ticket="'+escape(t.ticket)+'">Mark resolved</button>'}</div>`).join('')||'<p>No callback requests.</p>';
  $('exceptions').innerHTML=exceptions.map(e=>'<p>Check provider · '+escape(e.reference||'Private review')+' · '+escape(e.kind)+' · '+escape(e.state)+' · '+stamp(e.due)+'</p>').join('');
  const time=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  $('policy').textContent=policy ? [
    (venue==='cafe'?'07:00':'13:00')+'–'+time(policy.lastSitting)+' every '+policy.interval+' minutes',
    policy.weekdays.map(i=>['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][i]).join(', '),
    policy.covers+(policy.durationMinutes?' guests at once · '+policy.durationMinutes+' minutes per booking'+(policy.sharedCapacity?' · shared across both venues':''):' covers per start'),policy.maxGuests+' per party',policy.horizon+' days ahead',
    (policy.leadMinutes||0)+' minutes lead time','Closed dates '+(policy.closedDates.join(', ')||'none'),
    'Blocked times '+(policy.blocks?.map(b=>b.date+' '+b.time).join(', ')||'none')
  ].join(' · ') : venue==='cafe'?'Breakfast 07:00–11:30. Phone capacity checks need staff until breakfast limits are approved.':'Sittings unavailable.';
}
$('callbacks').onclick=async event=>{
  const button=event.target.closest('[data-ticket]');
  if(!button)return;
  button.disabled=true;
  try {
    await api('/api/callbacks/'+button.dataset.ticket+'?venue='+venue,{method:'PATCH',body:JSON.stringify({state:'resolved'})});
    await refresh();
  } catch(error){message(error.message);button.disabled=false;}
};
