const $=id=>document.getElementById(id);
const labels={pending:'Awaiting confirmation',confirmed:'Confirmed',arrived:'Arrived',cancelled:'Cancelled',no_show:'No-show'};
const brisbaneToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Brisbane',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let bookings=[],followToday=true,loggedIn=false,sequence=0;
const path=location.pathname.replace(/\/$/,'');
const view=path==='/bookings/new'?'new':path==='/bookings/calendar'?'calendar':'daily';
const params=new URLSearchParams(location.search);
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
function dailyLink(day){return '/bookings?date='+encodeURIComponent(day);}
$(view+'-view').hidden=false;
$('report-sync').hidden=view==='daily';
if(view!=='daily') document.title=(view==='new'?'New bookings':'Booking calendar')+' · KINGS Café';
const menu=$('staff-menu');
menu.querySelector('a[href="'+path+'"]')?.setAttribute('aria-current','page');
$('open-menu').onclick=()=>menu.showModal();
$('close-menu').onclick=()=>menu.close();
menu.addEventListener('click',e=>{if(e.target!==menu)return;const r=menu.getBoundingClientRect();if(e.clientX<r.left||e.clientY>r.bottom)menu.close();});
function message(text){$('message').textContent=text;}
function signIn(){loggedIn=false;sequence++;bookings=[];$('received-list').replaceChildren();$('received-total').textContent='—';menu.close();$('calendar').replaceChildren();$('list').replaceChildren();$('detail-content').replaceChildren();$('details').close();$('workspace').hidden=true;$('open-menu').hidden=true;$('login').hidden=false;}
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
  const shown=bookings.filter(b=>($('filter').value==='all'||b.status===$('filter').value)&&[b.name,b.email,b.phone].some(x=>x.toLowerCase().includes(search)));
  $('list').innerHTML=shown.length?shown.map(b=>`<article id="booking-${escape(b.id)}" class="booking ${b.status}"><time>${escape(b.time)}</time><div class="guest"><h3>${escape(b.name)}</h3><small>${b.booking_count} booking${b.booking_count===1?'':'s'} on record · ${b.visit_count} attended</small>${b.notes?`<p>${escape(b.notes)}</p>`:''}</div><div class="party"><strong>${b.guests}</strong><small>${b.guests===1?'guest':'guests'}</small></div><span class="badge">${labels[b.status]}</span><div class="actions"><a href="tel:${escape(b.phone)}" aria-label="Call ${escape(b.name)}">Call ↗</a><button data-id="${b.id}">Details</button></div></article>`).join(''):`<div class="empty"><h3>${bookings.length?'No matching bookings.':'A fresh page in the book.'}</h3><p>${bookings.length?'Try another search or status.':'No bookings for this date yet. New requests will appear here automatically.'}</p></div>`;
}
async function refresh(){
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
    const result=await api(url);
    if(current!==sequence)return;
    if(view==='daily'){
      $('traffic').textContent='Breakfast campaign on '+date+' · '+result.traffic.page_view+' page views · '+result.traffic.booking_open+' booking form opens';
      bookings=result.bookings;render();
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
  $('detail-content').innerHTML=`<h2 id="detail-title">${escape(b.name)}</h2><p>${escape(b.date)} · ${escape(b.time)} · ${b.guests} guests</p><div class="contact-links"><a href="tel:${escape(b.phone)}">Call ${escape(b.phone)}</a><a href="mailto:${escape(b.email)}">${escape(b.email)}</a></div><p class="eyebrow">GUEST’S NOTE</p><p class="guest-note">${escape(b.notes||'No special requests.')}</p><form class="edit-form" id="edit-form"><label>Booking status<select name="status">${Object.entries(labels).map(([key,label])=>`<option value="${key}" ${key===b.status?'selected':''}>${label}</option>`).join('')}</select></label><label>Staff notes<textarea name="staff_notes" maxlength="2000" placeholder="Called to confirm, high chair needed…">${escape(b.staff_notes)}</textarea></label><button class="primary">Save changes</button><p id="save-message" role="status"></p></form><h3>Booking history</h3><p class="footnote">Matched by both email and phone. Bookings are separate from attended visits.</p><div id="history">Loading history…</div>`;
  $('details').showModal();
  $('edit-form').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget;const button=form.querySelector('button');button.disabled=true;try{await api('/api/bookings/'+b.id,{method:'PATCH',body:JSON.stringify({status:form.status.value,staff_notes:form.staff_notes.value,version:b.version})});$('details').close();await refresh();}catch(error){if($('save-message'))$('save-message').textContent=error.message;}finally{button.disabled=false}};
  try{const result=await api('/api/customers/'+b.customer_id);if($('history'))$('history').innerHTML=result.bookings.map(h=>`<div class="history-row">${escape(h.date)} · ${escape(h.time)} · ${h.guests} guests<span>${labels[h.status]}</span></div>`).join('');}catch(error){if($('history'))$('history').textContent=error.message;}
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
    rows.push(`<a class="received-row" href="${dailyLink(b.date)}#booking-${encodeURIComponent(b.id)}"><time datetime="${escape(b.created_at)}">Received ${time}</time><div><strong>${escape(b.name)}</strong><small>Table for ${b.guests} · ${dayText(b.date)} · ${escape(b.time)}</small></div><span class="badge">${labels[b.status]}</span></a>`);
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
setInterval(tick,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick();});
refresh();
