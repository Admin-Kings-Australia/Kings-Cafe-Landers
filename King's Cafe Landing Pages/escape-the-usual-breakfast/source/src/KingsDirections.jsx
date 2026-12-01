import React, {useState} from 'react';
import {ArrowUpRight, MapPin} from 'lucide-react';
import {ADDRESS, DESTINATION, EMBED, navigationLink} from './kings-map';
import './kings-directions.css';

export default function KingsDirections() {
  const [showMap,setShowMap]=useState(false);
  return <section className="k-directions e-section" id="directions" aria-labelledby="directions-heading">
    <div className="k-directions-heading"><div><span className="e-kicker">Find us in Labrador</span>
      <h2 id="directions-heading">Get directions to KINGS Café</h2></div><p>Find us on Frank Street in Labrador, on the Gold Coast.</p></div>
    <div className="k-directions-layout"><div className="k-route-panel">
      <div className="k-route-destination"><MapPin/><div><strong>KINGS Café</strong><span>{ADDRESS}</span></div></div>
      <h3>Plan your drive</h3><p>Choose a starting point or let Google Maps use your current location.</p>
      <form action="https://www.google.com/maps/dir/" method="get">
        <input type="hidden" name="api" value="1"/><input type="hidden" name="destination" value={DESTINATION}/>
        <input type="hidden" name="travelmode" value="driving"/>
        <label>Your starting point (optional)<input name="origin" maxLength={250} placeholder="Street address or suburb"/></label>
        <button className="k-route-submit">Get directions in Google Maps <ArrowUpRight size={17}/></button>
      </form>
      <div className="k-quick-starts"><span>Directions from nearby</span>{['Surfers Paradise','Southport','Main Beach'].map(town=><a key={town} className="k-external-directions" href={navigationLink(town+' QLD')}>{town}</a>)}</div>
    </div><div className="k-map-column"><div className="k-map-frame">
      {showMap ? <iframe src={EMBED} title="KINGS Café location in Labrador" referrerPolicy="no-referrer" allowFullScreen/> :
      <div className="k-map-choice"><MapPin size={32}/><strong>KINGS Café · Labrador</strong><span>Loading the map shares your connection with Google, which may use cookies.</span>
      <button type="button" className="k-route-submit" onClick={()=>setShowMap(true)}>Load Google map</button></div>}
    </div>{showMap && <button className="k-route-submit" onClick={()=>setShowMap(false)}>Close Google map</button>}</div></div>
  </section>;
}
