import React, {useRef, useState} from 'react';
import {ArrowRight, ArrowUpRight, MapPin, Menu, Phone} from 'lucide-react';
import {moreReviews, reviewData} from './escape-data';
import './homepage.css';

const links = [['#breakfast','Breakfast menu'], ['#reviews','Guest reviews'], ['#directions','Find us']];
export function HomeNav({onCall}) {
  return <nav className="home-nav" aria-label="Main navigation">
    <a className="home-brand" href="/" aria-label="KINGS Café home">
      <img src="/images/logo.png" alt="KINGS Café" width="627" height="250"/>
    </a>
    <div className="home-nav-links">{links.map(([url,title])=><a key={url} href={url}>{title}</a>)}</div>
    <a className="home-phone" aria-label="Call KINGS Café on 0436 340 324" href="tel:+61436340324" onClick={onCall}><Phone size={16}/><span>0436 340 324</span></a>
    <details className="home-menu"><summary aria-label="Navigation menu"><Menu/></summary>
      <div>{links.map(([url,title])=><a key={url} href={url} onClick={e=>e.currentTarget.closest('details').open=false}>{title}</a>)}</div>
    </details>
  </nav>;
}

const slides = [
  {label:'Breakfast', image:'gallery-breakfast', alt:'Warm pita, eggs, sujuk and bowls of fatteh on a timber table'},
  {label:'Coffee', image:'gallery-coffee', alt:'Panda latte art beside a KINGS Café menu'},
  {label:'Guest review', image:'gallery-benny', alt:'Poached eggs and hollandaise on a toasted Benny Bagel'},
  {label:'Location', image:'gold-coast-locator', alt:'Map of the Gold Coast around Labrador'},
  {label:'Dining room', image:'gallery-venue', alt:'The KINGS dining room with booth seating, timber tables and greenery'},
];
const photoPath = name=>'/images/'+name+'.webp';
const wrap = index=>(index+slides.length)%slides.length;
const breakfastQuote = reviewData[0].quote.split('. ')[0]+'.';

function QuoteCard({review, quote=review.quote}) {
  return <div className="home-quote">
    <blockquote>“{quote}”</blockquote>
    <cite>{review.name} <a href={review.source} target="_blank" rel="noreferrer">Google review <ArrowUpRight size={12}/></a></cite>
  </div>;
}

function AreaMap() {
  return <div className="home-map">
    <img className="home-map-base" src={photoPath('gold-coast-locator')} alt="Labrador on the Gold Coast, north of Southport, Main Beach and Surfers Paradise"/>
    <div className="home-map-labels" aria-hidden="true">
      <span className="town labrador">Labrador</span><span className="town southport">Southport</span>
      <span className="town main-beach">Main Beach</span><span className="town surfers">Surfers Paradise</span>
      <span className="cafe-pin"><b>KINGS Café</b><MapPin size={26} fill="currentColor"/></span>
    </div>
    <a className="home-map-load" href="#directions">Plan my drive <ArrowUpRight size={15}/></a>
    <a className="map-credit" href="https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Basemaps/QldBase_Grey/MapServer" target="_blank" rel="noreferrer">Map © State of Queensland 2026</a>
  </div>;
}

export function HomeGallery() {
  const [index,setIndex]=useState(0);
  const touch=useRef(null);
  const slide=slides[index];
  const change=step=>setIndex(current=>wrap(current+step));
  function swipeStart(e) {
    if(e.touches.length===1) touch.current=[e.touches[0].clientX,e.touches[0].clientY];
  }
  function swipeEnd(e) {
    if(!touch.current) return;
    const dx=e.changedTouches[0].clientX-touch.current[0], dy=e.changedTouches[0].clientY-touch.current[1];
    touch.current=null;
    if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)*1.4) change(dx<0?1:-1);
  }
  return <section className="home-gallery" aria-label="Explore KINGS Café" aria-roledescription="carousel"
    onKeyDown={e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();change(e.key==='ArrowRight'?1:-1);}}}>

      <div className="home-frame" onTouchStart={swipeStart} onTouchEnd={swipeEnd} onTouchCancel={()=>touch.current=null}>
        {slide.label==='Location'?<AreaMap/>:<>
          <img className="home-slide-img" src={photoPath(slide.image)} alt={slide.alt} width="625" height="625" fetchPriority={index===0?'high':'auto'}/>
          {slide.label==='Guest review' && <QuoteCard review={reviewData[0]} quote={breakfastQuote}/>}
        </>}
        <button type="button" className="home-gallery-next" onClick={()=>change(1)} aria-label="Next photo">
          <ArrowRight size={22} aria-hidden="true"/>
        </button>
      </div>
      <span className="gallery-announcement" aria-live="polite" aria-atomic="true">{slide.label}, {index+1} of {slides.length}</span>
  </section>;
}

const guestStories=[
  {topic:'Breakfast',review:reviewData[1],image:'lebanese-sm',alt:'Sujuk, eggs, labneh, fresh vegetables and warm pita'},
  {topic:'Coffee',review:reviewData[2],image:'gallery-coffee',alt:slides[1].alt},
  {topic:'Atmosphere',review:moreReviews[2],image:'venue',alt:'Booths and tables inside KINGS Café'},
];
export function GuestStories() {
  const [selected,setSelected]=useState(0);
  const story=guestStories[selected];
  return <section className="home-stories e-section" id="reviews" aria-labelledby="guest-heading">
    <div className="home-stories-heading"><h2 id="guest-heading">See Why People Love KINGS Café</h2>
      <div role="group" aria-label="Choose a guest story">{guestStories.map(({topic},i)=><button key={topic}
        aria-pressed={i===selected} onClick={()=>setSelected(i)}>{topic}</button>)}</div>
    </div>
    <div className="home-story" aria-live="polite"><img src={photoPath(story.image)} alt={story.alt} loading="lazy"/>
      <QuoteCard review={story.review}/>
    </div>
  </section>;
}

export function CoffeeFeature() {
  return <section className="home-coffee e-section">
    <img src={photoPath('gallery-coffee')} alt="A panda face in the foam of a KINGS latte" loading="lazy" width="625" height="625"/>
    <div><h2>How do you take your coffee?</h2>
      <p>A hot latte alongside your eggs, or an iced coffee with your pancakes? Choose your usual milk and ask the barista about syrups when you order.</p>
      <a href="/breakfast-menu.pdf" target="_blank" rel="noreferrer">Explore the drinks menu <ArrowUpRight size={16}/></a>
    </div>
  </section>;
}
