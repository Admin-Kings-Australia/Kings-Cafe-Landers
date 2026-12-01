// The booking service stores daily totals only. Older service versions ignore metrics.
let availability;
export async function countTraffic(bookingEndpoint, event) {
  if (!bookingEndpoint || navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;
  if (!['page_view','booking_open'].includes(event)) return;
  const url = new URL('/api/breakfast-traffic', new URL(bookingEndpoint, location.origin));
  const privacy = {credentials:'omit', referrerPolicy:'no-referrer'};
  try {
    availability ??= fetch(url, {...privacy, method:'OPTIONS'})
      .then(response => response.ok && response.headers.get('X-Kings-Traffic')==='1');
    if (await availability) {
      await fetch(url, {...privacy, method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({event}), keepalive:true});
    }
  } catch { /* Booking and navigation remain available if counting is offline. */ }
}
