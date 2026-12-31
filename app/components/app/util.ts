// Constants, formatters and the small localStorage helpers of the planner screen (moved out of App.tsx).
import type { Weights } from '@/lib/model';
import type { FerryLeg, LonLat, MapKind, Place, Shun } from './types';

export const SHUN_DEFAULT: Shun = { toll: false, ferries: false, motorways: false, main: false, closures: true, ridden: false };
export const SHUN_LIST: [keyof Shun, string][] = [
  ['closures', 'Current closures'],
  ['toll', 'Toll roads'],
  ['ferries', 'Ferries'],
  ['motorways', 'Motorways'],
  ['main', 'Main roads'],
  ['ridden', 'Roads I have ridden (loops)'],
];
export const TRACK_PART_KM = 600; // as much of an imported track as is followed in one go (the server's limit)
export const RECEIPT_LABEL = { start: 'Start', fuel: 'Fuel', turn: 'Turn point', finish: 'Finish' };
export const IRON_SHAPES = [
  ['best', 'Quickest'],
  ['east', 'Round trip, east first'],
  ['west', 'Round trip, west first'],
  ['back', 'Out and back'],
];
// Minutes to be at the port before the boat leaves.
export const BOARD_MIN = 10;
export const dayKey = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
// The boats of a ride that leaves at `leave`: when the rider reaches each
// port, which boat that makes, and when it lands. `known` false: no timetable
// for that day, so the boat is taken as leaving on arrival.
export function boatTimes(ferries: FerryLeg[], leave: Date) {
  let extraMin = 0; // waiting and sailing so far
  let waitMin = 0;
  const legs = ferries.map((f) => {
    const arrive = new Date(leave.getTime() + (f.rideH * 60 + extraMin) * 60000);
    let sail: Date | null = null;
    for (let n = 0; n < 2 && !sail; n++) {
      const d = new Date(arrive.getFullYear(), arrive.getMonth(), arrive.getDate() + n);
      for (const m of f.sailings[dayKey(d)] ?? []) {
        const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m);
        if (at.getTime() >= arrive.getTime() + BOARD_MIN * 60000) {
          sail = at;
          break;
        }
      }
    }
    const known = !!sail && dayKey(arrive) <= f.until;
    const sails = known ? sail! : arrive;
    const wait = Math.round((sails.getTime() - arrive.getTime()) / 60000);
    waitMin += wait;
    extraMin += wait + f.minutes;
    return { f, arrive, sails, lands: new Date(sails.getTime() + f.minutes * 60000), wait, known };
  });
  return { legs, waitMin };
}
// Clock time `hours` after a start given as "HH:MM"; "+1" marks the next day.
export const clockAt = (start: string, hours: number) => {
  const [h, m] = (/^\d\d:\d\d$/.test(start) ? start : '06:00').split(':').map(Number);
  const total = Math.round(h * 60 + m + hours * 60);
  const day = Math.floor(total / 1440);
  return `${String(Math.floor((total % 1440) / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}${day ? ` +${day}` : ''}`;
};
export const lateText = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);
export const hm = (h: number) => `${Math.floor(Math.abs(h))} h ${String(Math.round((Math.abs(h) % 1) * 60)).padStart(2, '0')} min`;

export const MAP_KINDS: MapKind[] = ['map', 'sat'];
export const HEIGHT_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const MAP_KIND_LABEL = { map: 'map', sat: 'aerial photos' };

export function readStored<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v == null ? fallback : Array.isArray(fallback) ? v : { ...fallback, ...v };
  } catch {
    return fallback;
  }
}
export function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private window: kept for this visit only */
  }
}

export const SLIDERS: { key: keyof Weights; label: string }[] = [
  { key: 'fast', label: 'Fast' },
  { key: 'curvy', label: 'Curvy' },
  { key: 'scenery', label: 'Scenery' },
  { key: 'sights', label: 'Sights' },
];
export const FALLBACK_START: LonLat = [24.7536, 59.437]; // Tallinn, until the phone gives a position

export const kmText = (km: number) => (km < 1 ? `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m` : `${km.toFixed(1)} km`);
export const FEEDBACK_DRAFT = 'motonav.feedbackDraft'; // sessionStorage: feedback text kept over a sign-in
export const fmtTime = (h: number) => `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min`;
// h:mm of a number of seconds
export const clock = (sec: number) => `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
// Colours of the speed bands of a recorded ride (lib/rideLog.ts SPEED_BANDS).
export const SPEED_COLORS = ['#4aa3ff', '#3ddc97', '#ffd23f', '#ff8a3d', '#ff4d4d'];

// A phone or tablet: its location comes from GPS. A computer's browser only guesses it
// from the internet provider, a country off at times, so there home comes first.
export const onPhone = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

// The old test start point, kept in this browser before home was a saved place:
// read once to make it the rider's home (useFavorites.ts), then removed.
const TEST_START_KEY = 'motonav.testStart';
export function readTestStart(): Place | null {
  try {
    const p = JSON.parse(localStorage.getItem(TEST_START_KEY) ?? 'null');
    return p && Array.isArray(p.point) && p.point.length === 2 ? p : null;
  } catch {
    return null;
  }
}
export function saveTestStart(p: Place | null) {
  try {
    if (p) localStorage.setItem(TEST_START_KEY, JSON.stringify(p));
    else localStorage.removeItem(TEST_START_KEY);
  } catch {
    /* private window: works for this visit only */
  }
}

// "59.437, 24.754" typed as latitude, longitude
export function parseLatLon(text: string): LonLat | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = +m[1];
  const lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}
