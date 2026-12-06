export const ADDRESS = '10A Frank Street, Labrador QLD 4215';
export const DESTINATION = 'KINGS Café, ' + ADDRESS;
export function navigationLink(origin) {
  const params=new URLSearchParams({api:'1',destination:DESTINATION,travelmode:'driving'});
  if(origin) params.set('origin',origin);
  return 'https://www.google.com/maps/dir/?'+params;
}
