import {
  ADDRESS,
  navigationLink,
} from "../King's Cafe Landing Pages/escape-the-usual-breakfast/source/src/kings-map.js";

export const venues = {
  cafe: { name: 'KINGS Café', address: ADDRESS, directions: navigationLink() },
  steakhouse: {
    name: 'KINGS Steaks & Seafood',
    address: '10A Frank Street, Labrador QLD 4215',
    directions:
      'https://www.google.com/maps/dir/?' +
      new URLSearchParams({
        api: '1',
        destination: 'KINGS Steaks & Seafood, 10A Frank Street, Labrador QLD 4215',
        travelmode: 'driving',
      }),
  },
};

export function requireVenue(value) {
  if (!Object.hasOwn(venues, value)) throw Error('Unknown booking venue.');
  return value;
}

const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Brisbane',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export const today = (now = new Date()) => localDate.format(now);
export const addDays = (day, n) =>
  new Date(Date.parse(day + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  );
}

export function checkSchedule(s) {
  if (!s) return null;
  if (
    !['dinnerStart', 'lastSitting', 'interval'].every((k) => Number.isSafeInteger(s[k]) && s[k] > 0) ||
    s.dinnerStart < 780 ||
    s.dinnerStart > s.lastSitting ||
    s.lastSitting > 1260 ||
    s.interval > 480
  )
    throw Error('Invalid steakhouse sitting schedule.');
  checkRestrictions(s);
  return s;
}

export class SittingError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

function checkRestrictions(s) {
  if (
    !['maxGuests', 'covers', 'horizon'].every((k) => Number.isSafeInteger(s[k]) && s[k] > 0) ||
    s.maxGuests > s.covers ||
    s.horizon > 366 ||
    !Array.isArray(s.weekdays) ||
    !s.weekdays.length ||
    !s.weekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ||
    !Array.isArray(s.closedDates) ||
    !s.closedDates.every(validDate)
  )
    throw Error('Invalid booking schedule.');
  // Approved two-hour sittings at these venues always end before midnight.
  if (
    (s.durationMinutes !== undefined && s.durationMinutes !== 120) ||
    (s.sharedCapacity !== undefined && (typeof s.sharedCapacity !== 'boolean' || !s.durationMinutes))
  )
    throw Error('Invalid capacity window.');
  if (
    !Number.isSafeInteger(s.leadMinutes ?? 0) ||
    (s.leadMinutes ?? 0) < 0 ||
    !Array.isArray(s.blocks ?? []) ||
    !(s.blocks ?? []).every((b) => validDate(b.date) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(b.time))
  )
    throw Error('Invalid booking blocks or lead time.');
}

export function cafeSchedule(s) {
  if (!s || ['covers', 'maxGuests', 'horizon', 'weekdays', 'closedDates'].some((k) => s[k] == null))
    return null;
  checkRestrictions(s);
  return { ...s, lastSitting: 690, interval: 30 };
}

export const steakhouseSlots = (db, schedule, date, guests, now) =>
  slotsFor(db, 'steakhouse', schedule, date, guests, now);

export function slotsFor(db, venue, schedule, date, guests, now, exclude = null) {
  requireVenue(venue);
  if (!schedule) throw new SittingError('Online sittings are closed. Please call 0436 340 324.', 503);
  const start = today(now);
  if (!validDate(date) || date < start || date > addDays(start, schedule.horizon))
    throw new SittingError('Choose an available future service date.', 422);
  if (!Number.isSafeInteger(guests) || guests < 1)
    throw new SittingError('Please call 0436 340 324 for this party size.', 422);
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  const open = schedule.weekdays.includes(day) && !schedule.closedDates.includes(date);
  const occupied = db
    .prepare(
      `SELECT time, SUM(guests) AS covers FROM bookings
    WHERE date=? AND (?=1 OR venue=?) AND (? IS NULL OR id<>?)
    AND status IN ('pending','confirmed','arrived') GROUP BY time`
    )
    .all(date, Number(!!schedule.sharedCapacity), venue, exclude, exclude);
  const peak = peakCovers(occupied, schedule.durationMinutes);
  const slots = [];
  for (
    let minute = venue === 'cafe' ? 420 : 780;
    minute <= schedule.lastSitting;
    minute += schedule.interval
  ) {
    const time =
      String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
    const diff = Date.parse(date + 'T' + time + ':00+10:00') - now.getTime();
    const future =
      diff > 0 &&
      diff >= (schedule.leadMinutes ?? 0) * 60000 &&
      !(schedule.blocks ?? []).some((b) => b.date === date && b.time === time);
    const canEnquire = open && future;
    const available = canEnquire && guests <= schedule.maxGuests && guests + peak(minute) <= schedule.covers;
    slots.push({
      time,
      service: venue === 'cafe' ? 'breakfast' : minute >= schedule.dinnerStart ? 'dinner' : 'lunch',
      canEnquire,
      available,
    });
  }
  return slots;
}

// An arrival at 13:00 occupies seats until, but not including, 15:00.
// Measure peak simultaneous covers. Parties intersecting opposite ends of
// a proposed sitting need not overlap each other.
export function peakCovers(rows, durationMinutes) {
  const starts = rows.map(({ time, covers }) => ({
    at: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)),
    covers,
  }));
  if (!durationMinutes) {
    const byTime = new Map(starts.map(({ at, covers }) => [at, covers]));
    return (minute) => byTime.get(minute) || 0;
  }
  const deltas = new Map();
  for (const { at, covers } of starts) {
    deltas.set(at, (deltas.get(at) || 0) + covers);
    deltas.set(at + durationMinutes, (deltas.get(at + durationMinutes) || 0) - covers);
  }
  const changes = [...deltas].sort(([a], [b]) => a - b);
  return (start) => {
    let load = 0,
      peak = 0;
    for (const [time, delta] of changes) {
      if (time >= start + durationMinutes) break;
      load += delta;
      peak = time <= start ? load : Math.max(peak, load);
    }
    return peak;
  };
}
