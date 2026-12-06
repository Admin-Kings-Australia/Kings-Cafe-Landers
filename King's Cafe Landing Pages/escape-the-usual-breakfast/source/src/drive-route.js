const locator='https://spatial-gis.information.qld.gov.au/arcgis/rest/services/Location/QldCompositeLocator/GeocodeServer/';
export const networkURL='/routes/gold-coast-drives.gz';
let networkPromise;

async function lookup(operation, parameters, signal) {
  const response=await fetch(locator+operation,{method:'POST',body:new URLSearchParams({
    f:'json',location:'153.4076,-27.954',...parameters
  }),signal,credentials:'omit',referrerPolicy:'no-referrer'});
  if(!response.ok) throw new Error('Address search is unavailable. Try again or open Google Maps.');
  const data=await response.json();
  if(data.error) throw new Error('Address search is unavailable. Try again or open Google Maps.');
  return data;
}

export async function suggestAddresses(query,signal) {
  const data=await lookup('suggest',{text:query,maxSuggestions:'6'},signal);
  return (data.suggestions||[]).filter(item=>!item.isCollection);
}

export async function findAddresses(query,signal,magicKey) {
  const data=await lookup('findAddressCandidates',{SingleLine:query,outSR:'4326',outFields:'Addr_type',maxLocations:'6',...(magicKey?{magicKey}:{})},signal);
  if(!Array.isArray(data.candidates)) throw new Error('Address search is unavailable. Try a nearby starting point.');
  const numbered=/^\d/.test(query);
  const matches=data.candidates.filter(({score,attributes})=>score>=85 &&
    (!numbered || ['PointAddress','StreetAddress','Subaddress'].includes(attributes.Addr_type)));
  const best=Math.max(...matches.map(entry=>entry.score));
  const threshold=best===100 ? 100 : best-3;
  return matches.filter((entry,i)=>entry.score>=threshold &&
    matches.findIndex(other=>other.address===entry.address && other.location.x===entry.location.x && other.location.y===entry.location.y)===i);
}

async function loadNetwork() {
  const response=await fetch(networkURL,{signal:AbortSignal.timeout(25000)});
  if(!response.ok || !response.body) throw new Error('The road map could not load. Please try again.');
  const data=await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return new Int32Array(data);
}

export async function drivingPath({x:lon,y:lat}) {
  networkPromise ??= loadNetwork().catch(error=>{networkPromise=undefined;throw error;});
  const rows=await networkPromise;
  const cosine=Math.cos(lat*Math.PI/180);
  // Rows are sorted by latitude. Search only the band within 250 m of the address.
  let low=0,high=rows.length/3;
  while(low<high){
    const mid=Math.floor((low+high)/2);
    if(rows[mid*3]<lat*100000-225) low=mid+1;
    else high=mid;
  }
  let nearest=-1,minimum=250**2;
  for(let i=low*3;i<rows.length && rows[i]<=lat*100000+225;i+=3){
    if(rows[i+2]<0) continue;
    const dy=(rows[i]/100000-lat)*111320, dx=(rows[i+1]/100000-lon)*111320*cosine;
    const distance=dx*dx+dy*dy;
    if(distance<minimum){minimum=distance;nearest=i;}
  }
  if(nearest<0) throw new Error('This address is outside the local driving map or too far from a mapped road. Open Google Maps below for directions.');
  const points=[];
  let index=nearest;
  while(points.length<rows.length/3){
    points.push([rows[index]/100000,rows[index+1]/100000]);
    const successor=rows[index+2];
    const next=(successor<0?~successor:successor)*3;
    if(index===next) return points;
    index=next;
  }
  throw new Error('The driving route could not be drawn. Try another starting point.');
}

export function distanceLabel(points) {
  let metres=0;
  for(let i=1;i<points.length;i++){
    const [lat,lon]=points[i], [prevLat,prevLon]=points[i-1];
    metres+=111320*Math.hypot(lat-prevLat,(lon-prevLon)*Math.cos((lat+prevLat)*Math.PI/360));
  }
  return metres<1000 ? Math.round(metres)+' m' : (metres/1000).toFixed(1)+' km';
}
