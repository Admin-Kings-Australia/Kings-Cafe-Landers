import {ADDRESS, navigationLink} from "../King's Cafe Landing Pages/escape-the-usual-breakfast/source/src/kings-map.js";

export const venues = {
  cafe: {name: 'KINGS Café', address: ADDRESS, directions: navigationLink()},
  steakhouse: {
    name: 'KINGS Steaks & Seafood', address: '10A Frank Street, Labrador QLD 4215',
    directions: 'https://www.google.com/maps/dir/?' + new URLSearchParams({
      api: '1', destination: 'KINGS Steaks & Seafood, 10A Frank Street, Labrador QLD 4215', travelmode: 'driving'
    })
  }
};

export function requireVenue(value) {
  if (!Object.hasOwn(venues, value)) throw Error('Unknown booking venue.');
  return value;
}

const localDate = new Intl.DateTimeFormat('en-CA', {timeZone:'Australia/Brisbane',year:'numeric',month:'2-digit',day:'2-digit'});
export const today = (now = new Date()) => localDate.format(now);
export const addDays = (day, n) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0,10);
export function validDate(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}

export function checkSchedule(s) {
  if (!s) return null;
  const positive = key => Number.isSafeInteger(s[key]) && s[key] > 0;
  if (!['dinnerStart','lastSitting','interval','maxGuests','covers','horizon'].every(positive) ||
      s.dinnerStart < 780 || s.dinnerStart > s.lastSitting || s.lastSitting > 1260 ||
      s.maxGuests > s.covers || s.interval > 480 || s.horizon > 366 ||
      !Array.isArray(s.weekdays) || !s.weekdays.length || !s.weekdays.every(d=>Number.isInteger(d) && d>=0 && d<=6) ||
      !Array.isArray(s.closedDates) || !s.closedDates.every(validDate)) throw Error('Invalid steakhouse sitting schedule.');
  return s;
}

export class SittingError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

export function steakhouseSlots(db, schedule, date, guests, now) {
  if (!schedule) throw new SittingError('Online sittings are closed. Please call 0436 340 324.', 503);
  const start = today(now);
  if (!validDate(date) || date < start || date > addDays(start, schedule.horizon)) throw new SittingError('Choose an available future service date.', 422);
  if (!Number.isSafeInteger(guests) || guests < 1) throw new SittingError('Please call 0436 340 324 for this party size.', 422);
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  const open = schedule.weekdays.includes(day) && !schedule.closedDates.includes(date);
  const occupied = db.prepare(`SELECT time, SUM(guests) AS covers FROM bookings WHERE venue='steakhouse' AND date=?
    AND status IN ('pending','confirmed','arrived') GROUP BY time`).all(date);
  const covers = new Map(occupied.map(row=>[row.time,row.covers]));
  const slots = [];
  for (let minute=780; minute<=schedule.lastSitting; minute+=schedule.interval) {
    const time = String(Math.floor(minute/60)).padStart(2,'0') + ':' + String(minute%60).padStart(2,'0');
    const future = Date.parse(date+'T'+time+':00+10:00') > now.getTime();
    const canEnquire=open && future;
    const available=canEnquire && guests<=schedule.maxGuests && guests+(covers.get(time)||0)<=schedule.covers;
    slots.push({time,service:minute>=schedule.dinnerStart?'dinner':'lunch',canEnquire,available});
  }
  return slots;
}
