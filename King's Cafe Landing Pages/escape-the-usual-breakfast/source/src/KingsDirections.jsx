import React, {useEffect, useRef, useState} from 'react';
import {ArrowUpRight, MapPin, Navigation} from 'lucide-react';
import {ADDRESS, navigationLink} from './kings-map';
import {drivingPath,findAddresses,suggestAddresses} from './drive-route';
import DriveMap from './DriveMap';
import nearby from './data/nearby-drives.json';
import './kings-directions.css';

export default function KingsDirections() {
  const [route,setRoute]=useState(nearby[0]),[origin,setOrigin]=useState('');
  const [choices,setChoices]=useState([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [typed,setTyped]=useState(''),[suggestions,setSuggestions]=useState([]);
  const searchBox=useRef(null);
  useEffect(()=>{
    if(typed.trim().length<3) return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      try {
        const items=await suggestAddresses(typed.trim(),controller.signal);
        if(!controller.signal.aborted) setSuggestions(items);
      } catch { /* Manual submission remains available. */ }
    },300);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[typed]);
  const request=useRef(null),mapPanel=useRef(null);
  useEffect(()=>()=>request.current?.abort(),[]);

  function cancel() {
    request.current?.abort();
    request.current=null;
    setSuggestions([]);setTyped('');setChoices([]);setBusy(false);setError('');
  }
  function display(next) {
    setRoute(next);
    if(matchMedia('(max-width:750px)').matches) mapPanel.current?.scrollIntoView({block:'nearest'});
  }
  function chooseTown(town) {
    cancel();setOrigin(town.label);display(town);
  }
  async function search(event,choice) {
    event?.preventDefault();
    const query=choice?.text||origin.trim();
    cancel();
    if(!query){setError('Enter a street address and suburb, or choose a nearby start.');return;}
    const preset=nearby.find(item=>[item.town,item.label].some(value=>value.toLowerCase()===query.toLowerCase()));
    if(preset){chooseTown(preset);return;}
    const active=new AbortController();
    request.current=active;setBusy(true);
    const timeout=setTimeout(()=>active.abort('timeout'),20000);
    try {
      const matches=choice?.location?[choice]:await findAddresses(query,active.signal,choice?.magicKey);
      if(request.current!==active) return;
      if(!matches.length) throw new Error('We couldn’t match that address. Include the street number, street name and suburb.');
      if(matches.length>1){setChoices(matches);return;}
      const {address,location}=matches[0];
      setOrigin(address);
      const points=await drivingPath(location);
      if(request.current===active && !active.signal.aborted) display({label:address,points});
    } catch(err) {
      if(request.current===active && !active.signal.aborted) setError(err instanceof TypeError?'The map service could not connect. Try a nearby starting point.':err.message);
    } finally {
      clearTimeout(timeout);
      if(request.current===active){
        if(active.signal.reason==='timeout') setError('The route took too long to load. Please retry or choose a nearby start.');
        setBusy(false);
      }
    }
  }
  return <section className="k-directions e-section" id="directions" aria-labelledby="directions-heading">
    <div className="k-directions-heading"><div><span className="e-kicker">Find us in Labrador</span>
      <h2 id="directions-heading">Get directions to KINGS Café</h2></div></div>
    <div className="k-directions-layout"><div className="k-route-panel">
      <div className="k-route-destination"><MapPin/><div><strong>KINGS Café</strong><span>{ADDRESS}</span></div></div>
      <h3>Plan your drive</h3><p>See the road from your Gold Coast address to our door.</p>
      <form onSubmit={search}>
        <label htmlFor="drive-origin">Your starting address</label>
        <input id="drive-origin" value={origin} maxLength={250} required autoComplete="off" placeholder="Start typing your street address" aria-describedby="address-help" ref={searchBox}
          onKeyDown={e=>{if(e.key==='Escape'){setTyped('');setSuggestions([]);}if(e.key==='ArrowDown'&&suggestions.length){e.preventDefault();document.querySelector('.address-options button')?.focus();}}}
          onChange={e=>{cancel();setOrigin(e.target.value);setTyped(e.target.value);}}/>
        {suggestions.length>0&&<div className="address-options drive-choices" aria-label="Matching addresses" onKeyDown={e=>{
          const items=Array.from(e.currentTarget.querySelectorAll('button')),index=items.indexOf(e.target);
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();items[(index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();}
          if(e.key==='Escape'){setTyped('');setSuggestions([]);searchBox.current.focus();}
        }}>{suggestions.map(item=><button key={item.magicKey||item.text} type="button" onClick={()=>{setOrigin(item.text);search(null,item);}}>{item.text}</button>)}</div>}
        <button type="submit" disabled={busy} className="k-route-submit">{busy?'Finding your route…':'Show my route'} <Navigation size={17}/></button>
      </form>
      {choices.length>0&&<div className="drive-choices"><strong>Choose your starting point</strong>{choices.map((c,i)=><button key={i} onClick={()=>search(null,c)}>{c.address}</button>)}</div>}
      {error&&<p className="k-route-error" role="alert">{error}</p>}
      <div className="k-quick-starts"><span>Nearby starting points</span>{nearby.map(town=><button type="button" key={town.town}
        aria-pressed={route.label===town.label} onClick={()=>chooseTown(town)}>{town.town}</button>)}</div>
      <p id="address-help" className="k-route-privacy">Queensland’s address service suggests matches as you type. Your browser draws the route. KINGS doesn’t save your starting address.</p>
      <a className="k-external-directions" href={navigationLink(origin.trim()||route.label)} target="_blank" rel="noreferrer">Navigate in Google Maps <ArrowUpRight size={15}/></a>
    </div><div className="drive-panel" ref={mapPanel}><DriveMap route={route}/></div></div>
  </section>;
}
