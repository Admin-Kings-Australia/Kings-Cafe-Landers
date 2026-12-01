export const ADDRESS = '10A Frank Street, Labrador QLD 4215';
export const DESTINATION = 'KINGS Café, ' + ADDRESS;
export const EMBED = 'https://maps.google.com/maps?' + new URLSearchParams({q:DESTINATION,z:'13',output:'embed'});
export function navigationLink(origin) {
  const params=new URLSearchParams({api:'1',destination:DESTINATION,travelmode:'driving'});
  if(origin) params.set('origin',origin);
  return 'https://www.google.com/maps/dir/?'+params;
}
