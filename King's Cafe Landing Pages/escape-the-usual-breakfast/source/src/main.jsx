import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowRight, ArrowUpRight, Check, MapPin, X} from 'lucide-react';
import './style.css';
import Escape, {EscapeFAQ, EscapeFooter} from './Escape';
import {countTraffic} from './traffic';
import {sendBooking} from './booking-client';
import {navigationLink} from './kings-map';

const showOffer = /^\/free-coffee\/?$/.test(location.pathname);
const campaignName = showOffer ? 'escape-the-usual-breakfast' : 'homepage';
const bookingEndpoint = import.meta.env.VITE_RESERVATION_ENDPOINT ||
  (location.hostname === 'admin-kings-australia.github.io' ? 'https://kings-cafe-bookings.onrender.com/api/bookings' : '');
const landingTitle = document.title;
const landingDescription = document.querySelector('meta[name="description"]').content;
const emptyBooking = {name:'', phone:'', email:'', date:'', time:'', guests:'2', notes:''};
const slots = ['07:00','07:30','08:00','08:30','09:00','09:30','10:00','10:30','11:00','11:30'];
const localDate = date => new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Brisbane',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
const futureSlot = (date,time) => Date.parse(date+'T'+time+':00+10:00') > Date.now();
const onReceiptPage = () => history.state?.kingsReceived === true && new URLSearchParams(location.search).get('booking') === 'thank-you';
const privacy = '/privacy/';

function App() {
  const [open,setOpen] = useState(false), [step,setStep] = useState(1), [done,setDone] = useState(onReceiptPage);
  const [data,setData] = useState(emptyBooking), [error,setError] = useState(''), [sending,setSending] = useState(false);
  const receiptConfirmed=history.state?.bookingStatus==='confirmed';
  const dialog = useRef(null), attempt = useRef(null), busy = useRef(false), firstContact = useRef(null);
  const minDate = localDate(new Date()), maxDate = localDate(new Date(Date.now()+366*86400000));
  useEffect(() => {
    if (location.hash === '#book' && !onReceiptPage()) setOpen(true);
    if (!onReceiptPage()) countTraffic(bookingEndpoint,'page_view');
    const sync = () => setDone(onReceiptPage());
    window.addEventListener('popstate',sync);
    return () => window.removeEventListener('popstate',sync);
  }, []);
  useEffect(() => {
    document.title = done ? (receiptConfirmed?'Breakfast booking confirmed | KINGS Café':'Booking received | KINGS Café') : landingTitle;
    document.querySelector('meta[name="description"]').content = done ? (receiptConfirmed?'Your breakfast table at KINGS Café is confirmed.':'Your booking request has been received.') : landingDescription;
  }, [done,receiptConfirmed]);
  useEffect(() => {
    if(open) { dialog.current.showModal(); document.body.style.overflow='hidden'; }
    else { dialog.current.close(); document.body.style.overflow=''; }
    return () => { document.body.style.overflow=''; };
  }, [open]);
  useEffect(() => { if(open && step===2) firstContact.current?.focus(); }, [open,step]);
  function book() { countTraffic(bookingEndpoint,'booking_open'); setStep(1); setError(''); setOpen(true); }
  function change(event) {
    const {name,value} = event.target;
    setData(current => ({...current,[name]:value,...(name==='date' ? {time:''} : {})}));
    setError('');
  }
  async function submit(event) {
    event.preventDefault();
    if(busy.current) return;
    if(!futureSlot(data.date,data.time) || data.date > maxDate) {
      setStep(1); setError('Choose an available future breakfast time within the next year.'); return;
    }
    if(step===1) { setStep(2); setError(''); return; }
    if(!data.name.trim()) { setError('Enter your name so the team knows who to ask for.'); firstContact.current.focus(); return; }
    if(!bookingEndpoint) { setError('Online requests are unavailable here. Call 0436 340 324 to book.'); return; }
    const payload = {...data,name:data.name.trim(),email:data.email.trim(),attribution:{campaign:campaignName,landing_path:location.pathname}};
    const fingerprint = JSON.stringify(payload);
    if(attempt.current?.fingerprint!==fingerprint) attempt.current = {fingerprint,key:crypto.randomUUID()};
    busy.current=true; setSending(true); setError('');
    try {
      const receipt=await sendBooking(bookingEndpoint,payload,attempt.current.key);
      attempt.current=null;
      const url=new URL(location.href); url.searchParams.set('booking','thank-you'); url.hash='';
      history.pushState({kingsReceived:true,bookingStatus:receipt.status},'',url);
      setOpen(false); setDone(true); setData(emptyBooking); window.scrollTo(0,0);
    } catch(err) { setError(err.message || 'Please try again or call 0436 340 324.'); }
    finally { busy.current=false; setSending(false); }
  }
  return <div className="escape-shell"><main>{done ? <>
    <section className="thank-you section"><div className="check-circle"><Check/></div><h1>{receiptConfirmed?'Your breakfast table is confirmed':'Your booking request has been received'}</h1>
      <p>We look forward to seeing you in Labrador. To change your booking, call 0436 340 324.</p><div className="directions"><MapPin/><h2>Find KINGS in Labrador</h2><p>10A Frank Street, Labrador QLD 4215</p><a className="cta" href={navigationLink()}>Get directions <ArrowUpRight size={18}/></a></div>
    </section><div className="escape-page"><EscapeFAQ showOffer={showOffer} book={book}/><EscapeFooter/></div></> : <Escape showOffer={showOffer} book={book} bookingOpen={open}/>}</main>
    <dialog ref={dialog} aria-labelledby="booking-title" onCancel={e=>{if(busy.current)e.preventDefault();else setOpen(false);}} onClick={e=>{if(e.target===dialog.current && !busy.current)setOpen(false);}}>
      <button className="close" aria-label="Close booking" disabled={sending} onClick={()=>setOpen(false)}><X/></button>
      {open && <><div className="modal-image"><img src="/images/lebanese-sm.webp" alt="Lebanese breakfast at KINGS"/><span>Your Next Kings Morning <em>Starts Here</em></span></div>
      <div className="modal-body"><span className="eyebrow">Your breakfast table · Step {step} of 2</span><h2 id="booking-title">{step===1?'Choose your breakfast date':'Your contact details'}</h2>
      <p>{step===1?'Choose your preferred date, time and number of guests. All times are Queensland local time.':'Enter your details to confirm your breakfast table.'}</p>
      <div className="progress" aria-hidden="true"><i/><i className={step===2?'active':''}/></div>
      <form onSubmit={submit}><fieldset disabled={sending}>
      {step===1 ? <><div className="field-row"><label>Preferred date<input name="date" type="date" required min={minDate} max={maxDate} value={data.date} onChange={change}/></label>
      <label>Guests<input type="number" name="guests" required min="1" step="1" inputMode="numeric" value={data.guests} onChange={change}/></label></div>
      <label>Preferred time<select name="time" required value={data.time} onChange={change}><option value="">Select a time</option>{slots.map(time=><option key={time} disabled={!!data.date && !futureSlot(data.date,time)}>{time}</option>)}</select></label>
      <label>Seating requests <small>(optional)</small><textarea name="notes" maxLength={1000} value={data.notes} onChange={change} placeholder="For example, a high chair"/></label></> :
      <><label>Full name<input ref={firstContact} name="name" autoComplete="name" required maxLength={100} value={data.name} onChange={change}/></label>
      <label>Phone number<input name="phone" type="tel" autoComplete="tel" required maxLength={30} value={data.phone} onChange={change} aria-describedby="phone-help"
        onInput={e=>{const value=e.target.value.replace(/[ ()-]/g,'');e.target.setCustomValidity(/^(?:0[23478]\d{8}|\+[1-9]\d{7,14})$/.test(value)?'':'Enter an Australian phone number or include the international country code.');}}/></label>
      <small id="phone-help">Australian number or international number with country code.</small>
      <label>Email address<input type="email" name="email" autoComplete="email" required maxLength={254} pattern={String.raw`[^\s@]+@[^\s@]+\.[^\s@]+`} value={data.email} onChange={change}/></label>
      <p className="fine">We use these details to manage your request. <a href={privacy} target="_blank" rel="noreferrer">Privacy policy</a> · <a href="/terms/" target="_blank" rel="noreferrer">Booking terms</a></p></>}
      {error && <p role="alert" className="error">{error} <a href="tel:+61436340324">Call the café</a></p>}
      <button className="cta full">{sending?'Booking your table…':step===1?'Continue to your details':'Confirm my breakfast table'} <ArrowRight size={18}/></button>
      {step===2 && <button className="back" type="button" onClick={()=>{setStep(1);setError('');}}>Back</button>}</fieldset></form></div></>}
    </dialog></div>;
}
createRoot(document.getElementById('root')).render(<App/>);
