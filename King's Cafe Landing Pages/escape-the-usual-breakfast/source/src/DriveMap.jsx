import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Pause, Play} from 'lucide-react';
import {distanceLabel} from './drive-route';

const width=640, height=470;
const cafe=[-27.9539,153.4075448];
const maps=[
  {image:'drive-region',extent:[17043279.8797,-3278002.5964,17101747.5313,-3204918.0319]},
  {image:'gold-coast-locator',extent:[17069953.3572,-3250880.6473,17084981.4885,-3235852.5160]},
  {image:'drive-central',extent:[17074326.7310,-3250486.7994,17082055.2681,-3241159.2545]},
];
function mercator([lat,lon]) {
  return [6378137*lon*Math.PI/180,6378137*Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))];
}
function fitRoute(points) {
  const locations=points.map(mercator),destination=mercator(cafe);
  const xs=locations.map(p=>p[0]).concat(destination[0]), ys=locations.map(p=>p[1]).concat(destination[1]);
  const west=Math.min(...xs), east=Math.max(...xs), south=Math.min(...ys), north=Math.max(...ys);
  const scale=Math.min((width-156)/Math.max(east-west,500),(height-126)/Math.max(north-south,500));
  function xy([x,y]){return [width/2+(x-(west+east)/2)*scale,height/2-(y-(north+south)/2)*scale];}
  const line=locations.map(xy);
  const projectedMaps=maps.map(({image,extent:[left,bottom,right,top]})=>({
    image,x:xy([left,top])[0],y:xy([left,top])[1],width:(right-left)*scale,height:(top-bottom)*scale,
  }));
  const cover=projectedMaps.findLastIndex(m=>m.x<=0 && m.y<=0 && m.x+m.width>=width && m.y+m.height>=height);
  const layers=projectedMaps.slice(Math.max(cover,0)).filter(m=>m.x<width && m.y<height && m.x+m.width>0 && m.y+m.height>0);
  return {path:line.map(([x,y],i)=>(i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)).join(' '),from:line[0],end:line.at(-1),pin:xy(destination),layers};
}

export default function DriveMap({route}) {
  const svg=useRef(null);
  const [near,setNear]=useState(false);
  useEffect(()=>{
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){setNear(true);observer.disconnect();}
    },{rootMargin:'400px'});
    observer.observe(svg.current);return ()=>observer.disconnect();
  },[]);
  const [paused,setPaused]=useState(false),[reduced,setReduced]=useState(false);
  useEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const update=()=>setReduced(media.matches);
    update();media.addEventListener('change',update);
    return ()=>media.removeEventListener('change',update);
  },[]);
  const {path,from,end,pin,layers}=useMemo(()=>fitRoute(route.points),[route]);
  useEffect(()=>{
    const map=svg.current;
    map.setCurrentTime(0);
    setPaused(false);
  },[route]);
  useEffect(()=>{
    const map=svg.current;
    if(!near||paused||reduced) map.pauseAnimations(); else map.unpauseAnimations();
  },[near,paused,reduced,route]);
  const moving=route.points.length>1;
  return <div className="drive-map">
    <div className="drive-heading" aria-live="polite" aria-atomic="true"><div><span>Driving from</span><strong>{route.label}</strong></div>
      <b>{distanceLabel(route.points)}</b></div>
    <div className="drive-canvas">
      <svg ref={svg} viewBox={'0 0 '+width+' '+height} role="img" aria-label={'Driving route from '+route.label+' to KINGS Café on Frank Street'}>
        {near&&layers.map(layer=><image key={layer.image} href={'/images/'+layer.image+'.webp'} x={layer.x} y={layer.y} width={layer.width} height={layer.height} preserveAspectRatio="none"/>)}
        <path d={path} fill="none" stroke="#fffcf2" strokeWidth="10" strokeLinejoin="round" strokeLinecap="round"/>
        <path d={path} fill="none" stroke="#a24720" strokeWidth="5.5" strokeLinejoin="round" strokeLinecap="round"/>
        <line x1={end[0]} y1={end[1]} x2={pin[0]} y2={pin[1]} stroke="#5e5345" strokeWidth="2" strokeDasharray="3 3"/>
        <circle cx={from[0]} cy={from[1]} r="6" fill="#fff" stroke="#2c382f" strokeWidth="3"/>
        {moving&&<text x={from[0]} y={from[1]+24} className="drive-start">Start</text>}
        <g transform={'translate('+pin.join(' ')+')'}>
          <rect x="-57" y="-43" width="114" height="32" rx="7" fill="#243329"/>
          <path d="M-7 -12 L0 -3 L7 -12" fill="#243329"/>
          <text y="-21" textAnchor="middle" fill="white" fontSize="17" fontWeight="700">KINGS Café</text>
          <circle r="4" fill="#243329"/>
        </g>
        {moving&&!reduced&&<circle className="drive-marker" r="8" fill="#ffcb79" stroke="#523621" strokeWidth="3">
          <animateMotion key={path} path={path} dur="8s" calcMode="paced" repeatCount="indefinite"/>
        </circle>}
      </svg>
      {moving&&!reduced&&<button type="button" className="drive-motion" aria-label={paused?'Resume route animation':'Pause route animation'}
        onClick={()=>setPaused(!paused)}>{paused?<Play size={16}/>:<Pause size={16}/>}</button>}
    </div>
    <small className="drive-credits">Map © <a href="https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Basemaps/QldBase_Grey/MapServer">State of Queensland</a> · Roads © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · <a href="/routes/gold-coast-drives.gz" download>Road data (ODbL)</a></small>
  </div>;
}
