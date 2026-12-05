'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ACTIVE, rebalance, TOTAL, type Weights } from '@/lib/model';
import { loadPlaces, loadRoutes, newId, trimCoords, type SavedPlace, type SavedRoute } from '@/lib/favorites';
import { exportGpx, gpxWaypointNames, parseGpx, sliceKm, type GpxStop, type GpxTrack } from '@/lib/gpx';
import { measure, pointAt, shownDistance, snap, viaThrough, type Step } from '@/lib/nav';
import { IRON_RIDES, type IronPlan } from '@/lib/ironbutt';
import { canKeepMaps, downloadMap, dropRide, keepRide, offlineRide, offlineRides, type MapProgress, type OfflineSummary } from '@/lib/offline';
import { useRide } from './useRide';
import { forgetRide, keepLine, keepProgress, keptRide, type RideState } from '@/lib/rideState';
import { countEvent } from './Beacon';

type LonLat = [number, number];
type Route = {
  coords: LonLat[];
  km: number;
  hours: number;
  repeatedKm: number;
  bbox: number[];
  roads?: { ref: string; km: number }[];
  scenery?: number | null; // average scenery score 0..10
  steps?: Step[];
  stops?: (Added & { alongKm: number })[];
  pois?: Poi[];
  fuel?: { stops: (Poi & { sinceLastKm: number })[]; warning: string | null; planKm: number };
  ironbutt?: IronPlan;
  ferries?: FerryLeg[]; // boats with a timetable on the way
  walkM?: number; // the road ends this far from the destination: the rest is on foot
  followedPct?: number; // made from an imported track: how much of it the roads follow
  exact?: boolean; // the imported track itself, as drawn, not put on roads
  imported?: boolean; // a saved route that came from an imported file
};
// One line of the Iron Butt ride log: what the certificate application asks for at each stop.
type LogEntry = { at: string; zone: string; place: string; lat: number; lon: number; routeKm: number; odometer: number | null; ride: string };
const TRACK_PART_KM = 600; // as much of an imported track as is followed in one go (the server's limit)
const RECEIPT_LABEL = { start: 'Start', fuel: 'Fuel', turn: 'Turn point', finish: 'Finish' };
const IRON_SHAPES = [
  ['best', 'Quickest'],
  ['east', 'Round trip, east first'],
  ['west', 'Round trip, west first'],
  ['back', 'Out and back'],
];
// A timetabled boat on a route (lib/ferries.ts).
type FerryLeg = { from: string; to: string; operator: string; minutes: number; rideH: number; alongKm: number; sailings: Record<string, number[]>; until: string };
// Minutes to be at the port before the boat leaves.
const BOARD_MIN = 10;
const dayKey = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
// The boats of a ride that leaves at `leave`: when the rider reaches each
// port, which boat that makes, and when it lands. `known` false: no timetable
// for that day, so the boat is taken as leaving on arrival.
function boatTimes(ferries: FerryLeg[], leave: Date) {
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
const clockAt = (start: string, hours: number) => {
  const [h, m] = (/^\d\d:\d\d$/.test(start) ? start : '06:00').split(':').map(Number);
  const total = Math.round(h * 60 + m + hours * 60);
  const day = Math.floor(total / 1440);
  return `${String(Math.floor((total % 1440) / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}${day ? ` +${day}` : ''}`;
};
const lateText = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);
const hm = (h: number) => `${Math.floor(Math.abs(h))} h ${String(Math.round((Math.abs(h) % 1) * 60)).padStart(2, '0')} min`;
// A stop the rider put into the route.
type Added = { name: string; kind: string; lon: number; lat: number };
type RouteSummary = { id: string; name: string; savedAt: string; mode: 'round' | 'ab'; km: number; hours: number };
type Poi = { kind: string; name: string; lon: number; lat: number; alongKm: number; offKm: number; open24?: boolean };
type Bike = {
  id: string;
  name: string;
  rangeKm: number;
  fastRangeKm: number | null; // range at about 140 km/h, when it is clearly shorter
  reservePct: number;
  gravel: boolean;
  cursor: 'adventure' | 'cruiser' | 'tourer' | 'sport' | 'naked' | 'arrow'; // what marks you on the map while riding
};

// What the rider can switch on along the route, and which data kinds each covers.
const GROUPS: { key: string; label: string; color: string; kinds: string[] }[] = [
  { key: 'fuel', label: 'Fuel', color: '#ffd23f', kinds: ['fuel'] },
  { key: 'fire', label: 'Fireplaces', color: '#e5383b', kinds: ['fire', 'laavu', 'hut'] },
  { key: 'sights', label: 'Sights', color: '#2fbf71', kinds: ['view', 'tower', 'waterfall', 'sight', 'castle', 'ruin', 'museum', 'mill', 'nature', 'monument'] },
  { key: 'cafe', label: 'Eat', color: '#b28dff', kinds: ['cafe', 'food'] },
  { key: 'maker', label: 'Wine, beer, cider', color: '#ff7eb6', kinds: ['maker'] },
  { key: 'camera', label: 'Cameras', color: '#ffffff', kinds: ['camera'] },
];
const KIND_LABEL: Record<string, string> = {
  fuel: 'Fuel station',
  fire: 'Fireplace',
  laavu: 'Lean-to shelter',
  hut: 'Wilderness hut',
  view: 'Viewpoint',
  tower: 'Tower or lighthouse',
  waterfall: 'Waterfall',
  sight: 'Sight',
  castle: 'Castle or manor',
  ruin: 'Ruins',
  museum: 'Museum',
  mill: 'Mill',
  nature: 'Natural sight',
  monument: 'Monument',
  cafe: 'Café',
  food: 'Restaurant or pub',
  maker: 'Maker: wine, cider, beer, spirits or farm shop',
  camera: 'Speed camera',
};
const groupOf = (kind: string) => GROUPS.find((g) => g.kinds.includes(kind))?.key ?? '';

// Sami's bike is the default: 600 km is the low end of what a tank gives, and
// the reserve keeps the plan well short of empty.
type MapKind = 'map' | 'height' | 'sat';
const MAP_KINDS: MapKind[] = ['map', 'height', 'sat'];
const MAP_KIND_LABEL = { map: 'map', height: 'map with heights', sat: 'aerial photos' };
const DEFAULT_BIKE: Bike = { id: 'gsa', name: 'BMW R 1250 GS Adventure', rangeKm: 600, fastRangeKm: null, reservePct: 20, gravel: false, cursor: 'adventure' };
// Fuel chains a rider can prefer (bonus card). Matched against station names.
const FUEL_BRANDS = ['Circle K', 'Neste', 'Alexela', 'Olerex', 'Terminal', 'Jetoil', 'Hepa', 'Krooning', 'ABC', 'St1', 'Teboil', 'SEO', 'Shell', 'Gulf'];
const FAT_BOY: Bike = { id: 'fatboy', name: 'Harley-Davidson Fat Boy', rangeKm: 300, fastRangeKm: 250, reservePct: 20, gravel: false, cursor: 'cruiser' };
const CURSORS: Bike['cursor'][] = ['adventure', 'tourer', 'cruiser', 'sport', 'naked', 'arrow'];
const CURSOR_LABEL = { adventure: '3D adventure bike', tourer: '3D touring bike', cruiser: '3D cruiser', sport: '3D sports bike', naked: '3D naked bike', arrow: 'Arrow' };
const tidyBike = (b: Partial<Bike>, i: number): Bike => ({
  ...DEFAULT_BIKE,
  ...b,
  id: typeof b.id === 'string' && b.id ? b.id : `bike${i}`,
  fastRangeKm: b.fastRangeKm ? +b.fastRangeKm : null,
  cursor: CURSORS.includes(b.cursor as Bike['cursor']) ? (b.cursor as Bike['cursor']) : 'adventure',
});
// The garage. The first time, it is the bike saved before there was a list, plus the Fat Boy.
function storedBikes(): Bike[] {
  try {
    const list = JSON.parse(localStorage.getItem('motonav.bikes') ?? 'null');
    if (Array.isArray(list) && list.length) return list.slice(0, 12).map(tidyBike);
    const old = JSON.parse(localStorage.getItem('motonav.bike') ?? 'null');
    return [tidyBike({ ...(old ?? {}), id: 'gsa' }, 0), FAT_BOY];
  } catch {
    return [DEFAULT_BIKE, FAT_BOY];
  }
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v == null ? fallback : Array.isArray(fallback) ? v : { ...fallback, ...v };
  } catch {
    return fallback;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private window: kept for this visit only */
  }
}
type Place = { name: string; detail: string; point: LonLat };

const SLIDERS: { key: keyof Weights; label: string }[] = [
  { key: 'fast', label: 'Fast' },
  { key: 'curvy', label: 'Curvy' },
  { key: 'scenery', label: 'Scenery' },
  { key: 'sights', label: 'Sights' },
];
const FALLBACK_START: LonLat = [24.7536, 59.437]; // Tallinn, until the phone gives a position

// What goes into the GPX as named stops: planned fuel, and stops the rider added.
function gpxStops(route: Route): GpxStop[] {
  const fuel = (route.fuel?.stops ?? []).map((f) => ({ name: `Fuel: ${f.name || 'station'}`, lon: f.lon, lat: f.lat, alongKm: f.alongKm }));
  const own = (route.stops ?? [])
    .filter((s) => !fuel.some((f) => f.lon === s.lon && f.lat === s.lat))
    .map((s) => ({ name: s.name || KIND_LABEL[s.kind] || 'Stop', lon: s.lon, lat: s.lat, alongKm: s.alongKm }));
  return [...fuel, ...own].sort((a, b) => a.alongKm - b.alongKm);
}
const kmText = (km: number) => (km < 1 ? `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m` : `${km.toFixed(1)} km`);
const fmtTime = (h: number) => `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min`;

// A test start point that replaces the device location, kept between visits.
// Needed on a desktop, where the browser guesses location from the internet
// provider and can be a country off.
const TEST_START_KEY = 'motonav.testStart';
function readTestStart(): Place | null {
  try {
    const p = JSON.parse(localStorage.getItem(TEST_START_KEY) ?? 'null');
    return p && Array.isArray(p.point) && p.point.length === 2 ? p : null;
  } catch {
    return null;
  }
}
function saveTestStart(p: Place | null) {
  try {
    if (p) localStorage.setItem(TEST_START_KEY, JSON.stringify(p));
    else localStorage.removeItem(TEST_START_KEY);
  } catch {
    /* private window: works for this visit only */
  }
}

// "59.437, 24.754" typed as latitude, longitude
function parseLatLon(text: string): LonLat | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = +m[1];
  const lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

// Arrow for the next turn, turned to match it; roundabouts show the exit number.
const TURN_ANGLE: Record<number, number> = { [-98]: 180, [-8]: 180, 8: 180, [-7]: -30, 7: 30, [-3]: -135, [-2]: -90, [-1]: -45, 1: 45, 2: 90, 3: 135 };
function TurnIcon({ sign, exit }: { sign: number; exit?: number }) {
  if (sign === 6)
    return (
      <svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="4" aria-hidden>
        <circle cx="24" cy="24" r="15" />
        <text x="24" y="31" textAnchor="middle" fontSize="19" fontWeight="700" fill="currentColor" stroke="none">
          {exit ?? ''}
        </text>
      </svg>
    );
  if (sign === 4)
    return (
      <svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" aria-hidden>
        <path d="M12 42V8M12 10h24l-6 8 6 8H12" />
      </svg>
    );
  return (
    <svg viewBox="0 0 48 48" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g transform={`rotate(${TURN_ANGLE[sign] ?? 0} 24 24)`}>
        <path d="M24 41V9M11 22L24 9l13 13" />
      </g>
    </svg>
  );
}

// Icons for the stop toggles on the right edge.
const GROUP_ICON: Record<string, React.ReactNode> = {
  fuel: <path d="M5 21V5a2 2 0 012-2h6a2 2 0 012 2v16M4 21h12M7.5 7h5v4h-5zM15 10h2a2 2 0 012 2v5a1.5 1.5 0 003 0V8l-3-3" />,
  fire: <path d="M12 3c1 4 5 5.5 5 10a5 5 0 01-10 0c0-2 1-3 2-4 .5 2 1.5 2.5 2 2.5C11 9 10 6 12 3z" />,
  sights: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  cafe: <path d="M4 9h13v5a5 5 0 01-5 5H9a5 5 0 01-5-5zM17 10h1.5a2.5 2.5 0 010 5H17M8 3v3M12 3v3" />,
  maker: <path d="M7 3h10l-.8 6.2a4.2 4.2 0 01-8.4 0zM12 13.5V20M8 21h8" />,
  camera: (
    <>
      <path d="M3 8h4l2-3h6l2 3h4v11H3z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
};

function usePlaceSearch(query: string, near: LonLat | null) {
  const [places, setPlaces] = useState<Place[]>([]);
  const nearKey = near ? `&lat=${near[1].toFixed(2)}&lon=${near[0].toFixed(2)}` : '';
  useEffect(() => {
    const q = query.trim();
    const typed = parseLatLon(q);
    if (typed) {
      setPlaces([{ name: `${typed[1].toFixed(5)}, ${typed[0].toFixed(5)}`, detail: 'Coordinates', point: typed }]);
      return;
    }
    if (q.length < 3) {
      setPlaces([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      // Towns and villages from our own map data come first and need no
      // outside service; addresses and other places follow when that answers.
      let local: Place[] = [];
      try {
        const res = await fetch(`/api/places?q=${encodeURIComponent(q)}${nearKey}`, { signal: ctrl.signal });
        local = ((await res.json()) as { name: string; lat: number; lon: number }[]).map((x) => ({
          name: x.name,
          detail: 'From the map',
          point: [x.lon, x.lat],
        }));
        setPlaces(local);
      } catch {
        /* typing on; the next keystroke retries */
      }
      try {
        const res = await fetch(`https://photon.komoot.io/api/?limit=5&q=${encodeURIComponent(q)}${nearKey}`, {
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(5000)]),
        });
        const data = await res.json();
        const remote: Place[] = (data.features ?? []).map((f: any) => {
          const pr = f.properties;
          const street = [pr.street, pr.housenumber].filter(Boolean).join(' ');
          return {
            name: pr.name ?? (street || q),
            detail: [pr.name ? street : '', pr.city, pr.county, pr.country].filter(Boolean).join(', '),
            point: f.geometry.coordinates,
          };
        });
        if (!ctrl.signal.aborted) setPlaces([...local, ...remote].slice(0, 7));
      } catch {
        /* the outside search is down or slow: the map's own places stay */
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, nearKey]);
  return places;
}

export default function App() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const startMarker = useRef<maplibregl.Marker | null>(null);
  const endMarker = useRef<maplibregl.Marker | null>(null);
  const requestNo = useRef(0);

  const [mode, setMode] = useState<'round' | 'ab'>('round');
  // An Iron Butt ride ('' = off): planned out and back on fast roads.
  const [iron, setIron] = useState('');
  // Start and finish at a fuel station (for the receipts), or from the door.
  const [ironStation, setIronStation] = useState<boolean>(() => readStored('motonav.ironStation', { on: true }).on);
  // Planned start, as the time input gives it ("HH:MM"); the stop times follow from it.
  const [ironStart, setIronStart] = useState<string>(() => readStored('motonav.ironStart', { at: '06:00' }).at);
  // When the ride leaves, for the boat times ("" = now), as datetime-local gives it.
  const [leaveAt, setLeaveAt] = useState('');
  const [ironShape, setIronShape] = useState<string>(() => readStored('motonav.ironShape', { is: 'best' }).is);
  const [ironLog, setIronLog] = useState<LogEntry[]>(() => readStored<LogEntry[]>('motonav.ironLog', []));
  const [logging, setLogging] = useState<string | null>(null); // odometer being typed for a log entry
  const [start, setStart] = useState<LonLat | null>(null);
  const [startIsGps, setStartIsGps] = useState(false);
  const [startIsDefault, setStartIsDefault] = useState(false);
  const panelEl = useRef<HTMLElement>(null);
  const [end, setEnd] = useState<Place | null>(null);
  const [weights, setWeights] = useState<Weights>({ fast: 300, curvy: 700, scenery: 0, sights: 0 });
  const [bikes, setBikes] = useState<Bike[]>(storedBikes);
  const [brands, setBrands] = useState<string[]>(() => readStored<string[]>('motonav.fuelBrands', []).filter((b) => typeof b === 'string'));
  const [bikeId, setBikeId] = useState<string>(() => readStored('motonav.bikeId', { id: '' }).id);
  const bike = bikes.find((b) => b.id === bikeId) ?? bikes[0];
  const [editBike, setEditBike] = useState<Bike | null>(null);
  const [gravel, setGravel] = useState(() => {
    const list = storedBikes();
    return (list.find((b) => b.id === readStored('motonav.bikeId', { id: '' }).id) ?? list[0]).gravel;
  });
  // Rough forest tracks (grade 4 and 5) as well as gravel roads: off until the rider asks.
  const [rough, setRough] = useState<boolean>(() => readStored('motonav.rough', { on: false }).on === true);
  const [show, setShow] = useState<string[]>(() => readStored('motonav.show', ['fuel', 'fire', 'sights', 'camera']));
  const [poi, setPoi] = useState<Poi | null>(null);
  // Roads coloured by scenery score: for judging and tuning the scoring.
  const [sceneryLayer, setSceneryLayer] = useState<boolean>(() => readStored('motonav.sceneryLayer', { on: false }).on);
  const [sceneryHint, setSceneryHint] = useState('');
  const [targetBy, setTargetBy] = useState<'hours' | 'km'>('hours');
  const [hours, setHours] = useState(4);
  const [km, setKm] = useState(350);
  const [seed, setSeed] = useState(0);
  const [route, setRoute] = useState<Route | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  // A plan that takes long: seconds waited so far (0 when none), the job the
  // server runs it as, and how to give up on it.
  const [longPlan, setLongPlan] = useState(0);
  const planJob = useRef('');
  const planStop = useRef(() => {});
  const [tapped, setTapped] = useState<LonLat | null>(null);
  const [query, setQuery] = useState('');
  const places = usePlaceSearch(query, start);
  // Route points: places the ride must pass, in this order.
  const [points, setPoints] = useState<Place[]>([]);
  const [pointQuery, setPointQuery] = useState('');
  const pointPlaces = usePlaceSearch(pointQuery, start);
  const addPoint = (p: Place) => {
    setPoints((list) => (list.length >= 10 || list.some((x) => x.point[0] === p.point[0] && x.point[1] === p.point[1]) ? list : [...list, p]));
    setPointQuery('');
  };
  const [testStart, setTestStart] = useState<Place | null>(readTestStart);
  const testStartRef = useRef(testStart);
  const [editStart, setEditStart] = useState(false);
  const [startQuery, setStartQuery] = useState('');
  const startPlaces = usePlaceSearch(editStart ? startQuery : '', start);
  const [open, setOpen] = useState(true);
  const [mapReady, setMapReady] = useState(false);
  // The panel's height, for the map buttons that must stay clear of it.
  useEffect(() => {
    const el = panelEl.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--panel-h', `${el.offsetHeight}px`);
    set();
    const watch = new ResizeObserver(set);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // While riding: how much room the map buttons have between the turn banner
  // and the bottom panel, which grows and shrinks with its lines.
  useEffect(() => {
    const set = () => {
      const bar = document.querySelector('.ridebar') as HTMLElement | null;
      document.documentElement.style.setProperty('--ridebar-h', `${bar?.offsetHeight ?? 0}px`);
    };
    set();
    const watch = new MutationObserver(set);
    watch.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', set);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', set);
    };
  }, []);
  const [savedRoutes, setSavedRoutes] = useState<RouteSummary[]>([]);
  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  // Rides kept on this phone for riding without a network, and the map
  // download in progress for a new one.
  const [offlineList, setOfflineList] = useState<OfflineSummary[]>([]);
  const [download, setDownload] = useState<MapProgress | null>(null);
  const downloadStop = useRef<AbortController | null>(null);
  useEffect(() => {
    void offlineRides().then(setOfflineList);
    // The service worker keeps the app and the map on the phone. Not in
    // development: it would serve yesterday's code.
    if (process.env.NODE_ENV !== 'production' || !navigator.serviceWorker) return;
    void navigator.serviceWorker
      .register('/sw.js')
      // the 3D bike is loaded only when a ride starts: fetch it now, so it is kept too
      .then(() => import('@/lib/bikeLayer').catch(() => null))
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // files this page loaded before the worker was there
        const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(location.origin) && !u.includes('/api/'));
        reg.active?.postMessage({ type: 'keep', urls });
      })
      .catch(() => {
        /* no worker here: the app works, but only with a network */
      });
  }, []);
  const [naming, setNaming] = useState<{ kind: 'route' | 'place'; name: string; point?: LonLat; detail?: string } | null>(null);
  // Choices of the saved route on screen. While they are unchanged the saved
  // line stays; any change calculates a fresh route.
  const pinnedKey = useRef('');

  // Stops the rider added. They are routed into `baseRoute`, the route as it
  // was planned without them, so removing one gives that route back.
  const [added, setAdded] = useState<Added[]>([]);
  const baseRoute = useRef<Route | null>(null);

  // --- the ride ---
  const settingsRef = useRef({ weights, gravel, rough, bike, brands });
  settingsRef.current = { weights, gravel, rough, bike, brands };
  const ride = useRide({
    map,
    route,
    setRoute: (r: Route) => {
      baseRoute.current = r;
      setRoute(r);
    },
    // With a test location set there is no real position to follow, so the
    // ride is played along the route instead.
    simulated: !!testStart,
    kinds: GROUPS.filter((g) => show.includes(g.key)).flatMap((g) => g.kinds),
    settings: () => {
      const s = settingsRef.current;
      return { weights: s.weights, gravel: s.gravel, rough: s.gravel && s.rough, bike: { rangeKm: s.bike.rangeKm, fastRangeKm: s.bike.fastRangeKm, reservePct: s.bike.reservePct, cursor: s.bike.cursor, brands: s.brands } };
    },
  });
  const riding = !!ride.view;

  // --- Iron Butt on the road: the clock, the next receipt stop, and alarms ---
  // The clock starts with the ride and restarts when the start receipt is
  // logged. It is kept, so reloading the page mid-ride does not lose it.
  const [ironClock, setIronClock] = useState(0);
  const ironAlarm = useRef({ stoppedSince: 0, lateSaid: 0, goSaid: 0 });
  useEffect(() => {
    const plan = route?.ironbutt;
    if (!riding || !plan) return;
    const kept = readStored('motonav.ironClock', { at: 0, id: '' });
    const fresh = kept.id === plan.id && Date.now() - kept.at < plan.limitH * 3.6e6;
    const at = fresh ? kept.at : Date.now();
    if (!fresh) store('motonav.ironClock', { at, id: plan.id });
    setIronClock(at);
    ironAlarm.current = { stoppedSince: 0, lateSaid: 0, goSaid: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riding, route?.ironbutt?.id]);
  // Where the ride stands against its plan, worked out again at every position.
  const ironNow = (() => {
    const plan = route?.ironbutt;
    const v = ride.view;
    if (!plan || !v || !ironClock || v.phase === 'arrived') return null;
    const next = plan.receipts.find((r) => r.alongKm > v.alongKm + 0.3) ?? plan.receipts[plan.receipts.length - 1];
    const toKm = Math.max(0, next.alongKm - v.alongKm);
    const elapsedH = (Date.now() - ironClock) / 3.6e6;
    // arrival at the planned pace (the speed limits), from where the rider is now
    const etaH = elapsedH + toKm / (plan.countedKm / plan.rideH);
    const lateMin = Math.round((etaH - next.atH) * 60);
    // clock time, with "tomorrow" when it is past midnight from now
    const hhmm = (h: number) => {
      const d = new Date(ironClock + h * 3.6e6);
      const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return d.toDateString() === new Date().toDateString() ? t : `${t} ${d.getTime() > Date.now() ? 'tomorrow' : 'yesterday'}`;
    };
    const atStop = plan.receipts.some((r) => Math.abs(r.alongKm - v.alongKm) < 1);
    return { next, toKm, lateMin, due: hhmm(next.atH), eta: hhmm(etaH), deadline: hhmm(plan.limitH), leftH: plan.limitH - elapsedH, atStop };
  })();
  // While the ride is paused no positions come in: a slow tick keeps the
  // pause time on screen and the Iron Butt stop alarm alive.
  const [pauseTick, setPauseTick] = useState(0);
  useEffect(() => {
    if (!ride.pausedAt) return;
    const t = setInterval(() => setPauseTick((n) => n + 1), 10000);
    return () => clearInterval(t);
  }, [ride.pausedAt]);
  const pausedMin = ride.pausedAt ? Math.floor((Date.now() - ride.pausedAt) / 60000) : 0;
  // Alarms: behind schedule (again every 15 minutes), and standing at a stop
  // longer than the 12 minutes the plan allows (again every 5 minutes).
  // A test ride runs at many times real speed, so the clock means nothing there.
  useEffect(() => {
    const v = ride.view;
    if (!ironNow || !v || ride.testRide) return;
    const a = ironAlarm.current;
    const now = Date.now();
    if (ride.pausedAt) a.stoppedSince ||= ride.pausedAt;
    else if (v.speedKmh < 3) a.stoppedSince ||= now;
    else a.stoppedSince = 0;
    const stoppedMin = a.stoppedSince ? (now - a.stoppedSince) / 60000 : 0;
    if (stoppedMin >= 12 && now - a.goSaid > 5 * 60000) {
      a.goSaid = now;
      ride.say(`You have been stopped for ${Math.round(stoppedMin)} minutes. Time to ride.`, true);
    } else if (!a.stoppedSince && ironNow.lateMin >= 10 && now - a.lateSaid > 15 * 60000) {
      a.lateSaid = now;
      ride.say(`You are late. ${lateText(ironNow.lateMin).replace('min', 'minutes').replace(' h ', ' hours ')} behind schedule for the next stop.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride.view, pauseTick]);
  const ironStoppedMin = ironAlarm.current.stoppedSince && !ride.testRide ? Math.floor((Date.now() - ironAlarm.current.stoppedSince) / 60000) : 0;
  const ridingRef = useRef(false);
  ridingRef.current = riding;
  // While riding, a stop's card closes by itself: no hand needed.
  useEffect(() => {
    if (!riding || !poi) return;
    const t = setTimeout(() => setPoi(null), 12000);
    return () => clearTimeout(t);
  }, [riding, poi]);

  // --- current location ---
  const locate = useCallback(() => {
    const test = testStartRef.current;
    if (test) {
      setStart(test.point);
      setStartIsGps(false);
      setStartIsDefault(false);
      setMessage('');
      map.current?.flyTo({ center: test.point, zoom: Math.max(map.current.getZoom(), 10) });
      return;
    }
    if (!navigator.geolocation) {
      setMessage('This browser gives no location. Tap the map to set the start.');
      setStart((s) => {
          if (!s) setStartIsDefault(true);
          return s ?? FALLBACK_START;
        });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const p: LonLat = [pos.coords.longitude, pos.coords.latitude];
        setStart(p);
        setStartIsGps(true);
        setStartIsDefault(false);
        setMessage('');
        map.current?.flyTo({ center: p, zoom: Math.max(map.current.getZoom(), 10) });
      },
      () => {
        setMessage('Location is off or blocked. Tap the map to set the start.');
        setStart((s) => {
          if (!s) setStartIsDefault(true);
          return s ?? FALLBACK_START;
        });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, []);

  // --- map ---
  useEffect(() => {
    maplibregl.setWorkerUrl('/maplibre/maplibre-gl-worker.mjs');
    const m = new maplibregl.Map({
      container: mapEl.current!,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: FALLBACK_START,
      zoom: 7,
      maxPitch: 85, // the rider view looks along the road, far past the usual 60
      attributionControl: { compact: true },
    });
    map.current = m;
    m.on('load', () => {
      // The base style draws islands, hamlets and villages at 9 to 12 px and
      // stops growing them at zoom 11 or 12: too small on a phone on the bike.
      const grow: Record<string, maplibregl.ExpressionSpecification> = {
        label_other: ['interpolate', ['linear'], ['zoom'], 8, 12, 12, 14, 16, 17],
        label_village: ['interpolate', ['linear'], ['zoom'], 7, 12, 11, 14, 16, 18],
        label_town: ['interpolate', ['linear'], ['zoom'], 7, 13, 11, 16, 16, 20],
        water_name_point_label: ['interpolate', ['linear'], ['zoom'], 0, 11, 8, 14, 14, 17],
      };
      for (const [id, size] of Object.entries(grow)) {
        if (!m.getLayer(id)) continue;
        m.setLayoutProperty(id, 'text-size', size);
        m.setPaintProperty(id, 'text-halo-width', 1.6);
      }
      // Sky above the horizon, and haze over the far distance, for the low ride views.
      m.setSky({
        'sky-color': '#8ec5f0',
        'horizon-color': '#e6eef5',
        'fog-color': '#e6eef5',
        'sky-horizon-blend': 0.6,
        'horizon-fog-blend': 0.7,
        'fog-ground-blend': 0.6,
        'atmosphere-blend': 0,
      });
      // Under the route: roads coloured by scenery score, pale = plain, dark green = scenic.
      m.addSource('scenery', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'scenery',
        type: 'line',
        source: 'scenery',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['interpolate', ['linear'], ['get', 's'], 0, '#b3aa98', 2.5, '#c3cc7a', 5, '#6cc070', 7.5, '#1f8a44', 10, '#00441b'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 11, 3.5, 14, 6],
        },
      });
      // An imported track, drawn under the route made from it: where the
      // roads could not follow, the rider still sees where the track goes.
      m.addSource('track', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'track',
        type: 'line',
        source: 'track',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#b28dff', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 14, 4, 18, 8], 'line-dasharray': [1, 1.5] },
      });
      m.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        // wider close up, so the line still reads as the road to follow at street level
        paint: { 'line-color': '#0b1220', 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 8, 22, 60], 'line-opacity': 0.55 },
      });
      m.addLayer({
        id: 'route',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ff6a1a', 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 17, 5, 22, 46] },
      });
      const empty = { type: 'FeatureCollection' as const, features: [] };
      m.addSource('pois', { type: 'geojson', data: empty });
      m.addLayer({
        id: 'pois',
        type: 'circle',
        source: 'pois',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 3.5, 11, 6, 14, 9],
          'circle-color': ['get', 'color'],
          'circle-stroke-color': ['case', ['==', ['get', 'kind'], 'camera'], '#e5383b', '#10151f'],
          'circle-stroke-width': ['case', ['==', ['get', 'kind'], 'camera'], 2.5, 1.5],
        },
      });
      // Speed cameras get a sign on a post. A dot lying on the road cannot be
      // seen from rider level; the sign stands upright in every view.
      const sign = document.createElement('canvas');
      sign.width = 72;
      sign.height = 104;
      const g = sign.getContext('2d');
      if (g) {
        g.fillStyle = '#10151f';
        g.fillRect(33, 66, 6, 36); // post
        g.beginPath();
        g.roundRect(4, 4, 64, 64, 12);
        g.fillStyle = '#ffffff';
        g.fill();
        g.lineWidth = 7;
        g.strokeStyle = '#e5383b';
        g.stroke();
        g.fillStyle = '#10151f'; // the camera: body, viewfinder, lens
        g.beginPath();
        g.roundRect(16, 26, 40, 28, 5);
        g.fill();
        g.fillRect(27, 19, 18, 9);
        g.beginPath();
        g.arc(36, 40, 9, 0, Math.PI * 2);
        g.fillStyle = '#ffffff';
        g.fill();
        g.beginPath();
        g.arc(36, 40, 5, 0, Math.PI * 2);
        g.fillStyle = '#e5383b';
        g.fill();
        m.addImage('camera-sign', g.getImageData(0, 0, 72, 104), { pixelRatio: 2 });
        m.addLayer({
          id: 'cameras',
          type: 'symbol',
          source: 'pois',
          filter: ['==', ['get', 'kind'], 'camera'],
          minzoom: 9,
          layout: {
            'icon-image': 'camera-sign',
            'icon-anchor': 'bottom',
            'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.5, 14, 0.9, 18, 1.5],
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-pitch-alignment': 'viewport',
            'icon-rotation-alignment': 'viewport',
          },
        });
      }
      // Planned fuel stops stand out from the other stations.
      m.addSource('fuelstops', { type: 'geojson', data: empty });
      m.addLayer({
        id: 'fuelstops',
        type: 'circle',
        source: 'fuelstops',
        paint: { 'circle-radius': 11, 'circle-color': '#ffd23f', 'circle-stroke-color': '#10151f', 'circle-stroke-width': 3 },
      });
      setMapReady(true);
    });
    m.on('click', (e) => {
      // A tap on a stop opens that stop; anywhere else offers start/destination.
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 12, e.point.y - 12],
        [e.point.x + 12, e.point.y + 12],
      ];
      const layers = ['fuelstops', 'cameras', 'pois'].filter((id) => m.getLayer(id));
      const hit = layers.length ? m.queryRenderedFeatures(box, { layers })[0] : undefined;
      if (hit) {
        setTapped(null);
        setPoi(JSON.parse(hit.properties.poi));
      } else if (ridingRef.current) {
        // While riding only a tap on a stop does something: gloves brush the screen.
        setPoi(null);
      } else {
        setPoi(null);
        setTapped([e.lngLat.lng, e.lngLat.lat]);
      }
    });
    locate();
    return () => m.remove();
  }, [locate]);

  // --- markers ---
  useEffect(() => {
    if (!map.current || !start) return;
    if (!startMarker.current) {
      const el = document.createElement('div');
      el.className = 'marker marker-start';
      startMarker.current = new maplibregl.Marker({ element: el }).setLngLat(start).addTo(map.current);
    } else startMarker.current.setLngLat(start);
  }, [start]);

  useEffect(() => {
    if (!map.current) return;
    const show = mode === 'ab' && end;
    if (!show) {
      endMarker.current?.remove();
      endMarker.current = null;
      return;
    }
    if (!endMarker.current) {
      const el = document.createElement('div');
      el.className = 'marker marker-end';
      endMarker.current = new maplibregl.Marker({ element: el }).setLngLat(end.point).addTo(map.current);
    } else endMarker.current.setLngLat(end.point);
  }, [end, mode]);

  // --- route calculation, on every change ---
  useEffect(() => {
    if (!start) return;
    // (a saved route has no route points, so its key stays as it was written)
    if (!points.length && JSON.stringify([mode, start, end?.point ?? null, weights, gravel, targetBy, hours, km, seed, iron, ironStation, ironShape]) === pinnedKey.current)
      return;
    if (mode === 'ab' && !end) {
      setRoute(null);
      return;
    }
    const no = ++requestNo.current;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setBusy(true);
      try {
        let res = await fetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            wait: true, // a long plan answers "still planning" and is asked for again
            mode,
            start,
            end: end?.point,
            weights,
            gravel,
            rough: gravel && rough,
            target: targetBy === 'hours' ? { hours } : { km },
            seed,
            bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands },
            ...(iron ? { ironbutt: iron, ironStation, ironShape } : {}),
            ...(!iron && points.length ? { through: points.map((p) => ({ name: p.name, lon: p.point[0], lat: p.point[1] })) } : {}),
          }),
        });
        let data = await res.json();
        // A long one: the server plans on, and is asked every few seconds.
        // The wait survives a locked screen; asking the same ride again after
        // a reload joins the plan already under way.
        if (res.status === 202 && data.job) {
          const job = data.job as string;
          const since = Date.now();
          planJob.current = job;
          setLongPlan(8); // the server waited this long before saying so
          while (res.status === 202) {
            await new Promise((r) => setTimeout(r, 3000));
            if (ctrl.signal.aborted) return;
            setLongPlan(8 + Math.round((Date.now() - since) / 1000));
            try {
              res = await fetch(`/api/route?job=${job}`, { signal: ctrl.signal });
              data = await res.json();
            } catch (e) {
              if ((e as Error).name === 'AbortError') return;
              // no connection for a moment: the plan goes on, keep asking
            }
          }
          planJob.current = '';
        }
        if (no !== requestNo.current) return;
        if (!res.ok) {
          setRoute(null);
          setMessage(data.error ?? 'Could not calculate a route');
        } else {
          baseRoute.current = data;
          setAdded([]);
          setRoute(data);
          // A loop through chosen places is as long as they make it.
          const want = targetBy === 'hours' ? hours : km;
          const got = targetBy === 'hours' ? data.hours : data.km;
          const text = (v: number) => (targetBy === 'hours' ? fmtTime(v) : `${Math.round(v)} km`);
          setMessage(
            mode === 'round' && !iron && points.length && Math.abs(got - want) / want > 0.2
              ? `Through ${points.length === 1 ? points[0].name : 'these places'} the ride is ${text(got)}, not ${text(want)}.`
              : '',
          );
        }
      } catch (e) {
        if ((e as Error).name !== 'AbortError' && no === requestNo.current) {
          setRoute(null);
          setMessage('Could not reach the route server');
        }
      } finally {
        if (no === requestNo.current) {
          setBusy(false);
          setLongPlan(0);
        }
      }
    }, 300);
    planStop.current = () => {
      ctrl.abort();
      if (planJob.current) void fetch(`/api/route?job=${planJob.current}`, { method: 'DELETE' }).catch(() => {});
      planJob.current = '';
      setLongPlan(0);
    };
    return () => {
      clearTimeout(timer);
      planStop.current();
    };
  }, [mode, start, end, points, weights, gravel, rough, targetBy, hours, km, seed, bike.rangeKm, bike.fastRangeKm, bike.reservePct, brands, iron, ironStation, ironShape]);

  // --- draw the route ---
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const src = m.getSource('route') as maplibregl.GeoJSONSource;
    src.setData(
      route
        ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.coords } }
        : { type: 'FeatureCollection', features: [] },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, mapReady]);

  // --- show the whole route in the part of the map the panel leaves free ---
  // On a new route, when a ride ends, and when the panel is opened or
  // minimised: the route moves to the middle of what can be seen.
  useEffect(() => {
    const m = map.current;
    // While riding the map follows the rider; a reroute must not zoom out.
    if (!m || !mapReady || !route || ridingRef.current) return;
    // after the panel has taken its new size
    const t = setTimeout(() => {
      const [minLon, minLat, maxLon, maxLat] = route.bbox;
      const box = m.getContainer().getBoundingClientRect();
      const top = panelEl.current?.getBoundingClientRect().top ?? box.bottom;
      const covered = Math.min(Math.max(0, box.bottom - top), box.height - 220);
      m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); // a ride leaves its own behind
      m.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: { top: 60, left: 40, right: 70, bottom: covered + 30 }, bearing: 0, pitch: 0, duration: 600 },
      );
    }, 80);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route?.coords, mapReady, riding, open]);

  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const kinds = new Set(GROUPS.filter((g) => show.includes(g.key)).flatMap((g) => g.kinds));
    const feature = (x: Poi) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [x.lon, x.lat] },
      properties: { kind: x.kind, color: GROUPS.find((g) => g.kinds.includes(x.kind))?.color ?? '#fff', poi: JSON.stringify(x) },
    });
    (m.getSource('pois') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (route?.pois ?? []).filter((x) => kinds.has(x.kind)).map(feature),
    });
    (m.getSource('fuelstops') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: (route?.fuel?.stops ?? []).map(feature),
    });
  }, [route, show, mapReady]);

  // Route through the given stops, keeping the planned route's shape.
  const applyStops = async (list: Added[]) => {
    const base = baseRoute.current;
    if (!base || !start) return;
    requestNo.current++; // drop any calculation still in flight
    if (!list.length) {
      setAdded([]);
      setRoute(base);
      setMessage('');
      return;
    }
    const along = measure(base.coords);
    // the route points stay stops of the route, beside what is added now
    const fixed: Added[] = iron ? [] : points.map((p) => ({ name: p.name, kind: 'place', lon: p.point[0], lat: p.point[1] }));
    const pass = [...fixed, ...list]
      .map((s) => {
        const hit = snap(base.coords, along, [s.lon, s.lat], 0, Infinity);
        return { s, point: [s.lon, s.lat] as LonLat, km: hit?.alongKm ?? 0, offKm: (hit?.offM ?? 0) / 1000 };
      })
      .sort((a, b) => a.km - b.km);
    const no = requestNo.current;
    setBusy(true);
    try {
      const res = await fetch('/api/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          start,
          end: end?.point,
          weights,
          gravel,
          rough: gravel && rough,
          bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands },
          via: viaThrough(base.coords, pass, 28),
          stops: pass.map((x) => x.s),
        }),
      });
      const data = await res.json();
      if (no !== requestNo.current) return;
      if (!res.ok) setMessage(data.error ?? 'Could not route through that stop');
      else {
        setAdded(pass.map((x) => x.s).filter((x) => x.kind !== 'place'));
        setRoute(data);
        setMessage('');
      }
    } catch {
      if (no === requestNo.current) setMessage('Could not reach the route server');
    } finally {
      if (no === requestNo.current) setBusy(false);
    }
  };
  const isAdded = (x: { lon: number; lat: number }) => added.some((s) => s.lon === x.lon && s.lat === x.lat);

  // Scenery layer: the scored roads for the part of the map on screen.
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const src = m.getSource('scenery') as maplibregl.GeoJSONSource;
    const empty = { type: 'FeatureCollection' as const, features: [] };
    if (!sceneryLayer) {
      src.setData(empty);
      setSceneryHint('');
      return;
    }
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        ctrl?.abort();
        if (m.getZoom() < 6) {
          src.setData(empty);
          setSceneryHint('Zoom in to see scenery colours');
          return;
        }
        ctrl = new AbortController();
        const b = m.getBounds();
        try {
          const res = await fetch(
            `/api/scenery?bbox=${b.getWest().toFixed(4)},${b.getSouth().toFixed(4)},${b.getEast().toFixed(4)},${b.getNorth().toFixed(4)}&zoom=${m.getZoom().toFixed(1)}`,
            { signal: ctrl.signal },
          );
          const data = await res.json();
          if (!res.ok) return;
          src.setData(data);
          setSceneryHint(data.zoomIn ? 'Zoom in to see all roads' : data.features.length ? '' : 'No scored roads here yet');
        } catch {
          /* map moved on, or the server is restarting: the next move retries */
        }
      }, 250);
    };
    load();
    m.on('moveend', load);
    return () => {
      m.off('moveend', load);
      if (timer) clearTimeout(timer);
      ctrl?.abort();
    };
  }, [sceneryLayer, mapReady]);

  const toggleShow = (key: string) => {
    const next = show.includes(key) ? show.filter((k) => k !== key) : [...show, key];
    setShow(next);
    store('motonav.show', next);
  };

  // --- Iron Butt ride log ---
  const saveLog = (list: LogEntry[]) => {
    setIronLog(list);
    store('motonav.ironLog', list);
  };
  // One entry: now, here, with the odometer the rider typed. The place is
  // the planned receipt stop when within 3 km of one.
  const logStop = (odometer: string) => {
    const plan = route?.ironbutt;
    if (!route || !plan) return;
    const km = ride.view?.alongKm ?? 0;
    const at = pointAt(route.coords, measure(route.coords), km).point;
    const stop = plan.receipts.find((r) => Math.abs(r.alongKm - km) < 3);
    const now = new Date();
    saveLog([
      ...ironLog,
      {
        at: now.toISOString(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone || `UTC${-now.getTimezoneOffset() / 60}`,
        place: stop ? `${RECEIPT_LABEL[stop.type]}: ${stop.name}` : `Route km ${Math.round(km)}`,
        lat: +at[1].toFixed(5),
        lon: +at[0].toFixed(5),
        routeKm: Math.round(km),
        odometer: +odometer > 0 ? Math.round(+odometer) : null,
        ride: plan.name,
      },
    ]);
    // the start receipt is what starts the official clock
    if (stop?.type === 'start') {
      store('motonav.ironClock', { at: now.getTime(), id: plan.id });
      setIronClock(now.getTime());
    }
    setLogging(null);
  };
  const exportLog = () => {
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [
      ['Ride', 'Date', 'Time', 'Time zone', 'Place', 'Latitude', 'Longitude', 'Route km', 'Odometer km'],
      ...ironLog.map((e) => {
        const d = new Date(e.at);
        return [e.ride, d.toLocaleDateString('en-CA'), d.toLocaleTimeString('en-GB'), e.zone, e.place, e.lat, e.lon, e.routeKm, e.odometer ?? ''];
      }),
    ];
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'iron-butt-ride-log.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveBike = () => {
    if (!editBike) return;
    const fast = Math.round(editBike.fastRangeKm ?? 0);
    const b: Bike = {
      id: editBike.id,
      name: editBike.name.trim().slice(0, 60) || 'My bike',
      rangeKm: Math.min(2000, Math.max(50, Math.round(editBike.rangeKm) || DEFAULT_BIKE.rangeKm)),
      reservePct: Math.min(60, Math.max(0, Math.round(editBike.reservePct) || 0)),
      gravel: editBike.gravel,
      cursor: editBike.cursor,
      fastRangeKm: null,
    };
    if (fast >= 50 && fast < b.rangeKm) b.fastRangeKm = fast;
    const list = bikes.some((x) => x.id === b.id) ? bikes.map((x) => (x.id === b.id ? b : x)) : [...bikes, b];
    setBikes(list);
    store('motonav.bikes', list);
    pickBike(b);
    setEditBike(null);
  };
  const pickBike = (b: Bike) => {
    setBikeId(b.id);
    store('motonav.bikeId', { id: b.id });
    setGravel(b.gravel);
  };
  const removeBike = (id: string) => {
    const list = bikes.filter((x) => x.id !== id);
    if (!list.length) return;
    setBikes(list);
    store('motonav.bikes', list);
    pickBike(list[0]);
    setEditBike(null);
  };

  const applyTestStart = (p: Place | null) => {
    testStartRef.current = p;
    setTestStart(p);
    saveTestStart(p);
    setEditStart(false);
    setStartQuery('');
    locate();
  };

  // --- the rider's account ---
  // An answer of 401 means the session ran out: off to sign in again. No
  // answer at all means no network, and the ride on the phone still works.
  const [me, setMe] = useState<{ email: string; name: string; signedIn: boolean; admin?: boolean; satFi?: boolean } | null>(null);
  // --- aerial photos instead of the drawn map ---
  // Estonia's come straight from the Land Board's open tiles; Finland's pass
  // through our server, which holds the Land Survey's key (only when it has one).
  // The photos go under the map's borders and names, so those stay readable.
  // What the map is drawn from: the plain map, the same with the land's
  // shape shaded in, or aerial photos. One side button steps through them.
  const [mapKind, setMapKind] = useState<MapKind>(() => {
    const kind = readStored('motonav.mapKind', { kind: '' }).kind;
    if (MAP_KINDS.includes(kind as MapKind)) return kind as MapKind;
    return readStored('motonav.sat', { on: false }).on === true ? 'sat' : 'map'; // the switch this button replaced
  });
  const sat = mapKind === 'sat';
  const satFi = me?.satFi === true;
  const nextMapKind = () => {
    const kind = MAP_KINDS[(MAP_KINDS.indexOf(mapKind) + 1) % MAP_KINDS.length];
    setMapKind(kind);
    store('motonav.mapKind', { kind });
    if (!riding) setMessage(kind === 'sat' ? `Aerial photos (${satFi ? 'Finland and Estonia' : 'Estonia only for now'})` : kind === 'height' ? 'Map with the shape of the land' : 'Map');
  };
  // The shape of the land, shaded, under the roads.
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const on = mapKind === 'height';
    if (on && !m.getSource('height')) {
      m.addSource('height', {
        type: 'raster-dem',
        tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
        encoding: 'terrarium',
        tileSize: 256,
        maxzoom: 13,
        attribution: 'Height data: Mapzen Terrain Tiles, EU-DEM and others',
      });
      // Colour by height above the sea: flat land stays one colour, so the
      // shading's noise on it does not read as hills. Lakes and sea draw over it.
      m.addLayer(
        {
          id: 'height-tint',
          type: 'color-relief',
          source: 'height',
          paint: {
            'color-relief-opacity': 0.55,
            'color-relief-color': ['interpolate', ['linear'], ['elevation'], -1, 'rgba(207,227,196,0)', 1, '#cfe3c4', 40, '#dde8bd', 80, '#efe6b0', 130, '#e9cf94', 200, '#d9ad78', 300, '#c08a62', 500, '#a27458', 900, '#8d7f7a', 1300, '#f4f4f4'],
          },
        },
        m.getLayer('water') ? 'water' : m.getLayer('boundary_3') ? 'boundary_3' : 'scenery',
      );
      m.addLayer(
        { id: 'height', type: 'hillshade', source: 'height', paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#3d4b3f', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#5a6b5c' } },
        m.getLayer('tunnel_motorway_link_casing') ? 'tunnel_motorway_link_casing' : m.getLayer('boundary_3') ? 'boundary_3' : 'scenery',
      );
    } else if (!on && m.getSource('height')) {
      m.removeLayer('height');
      m.removeLayer('height-tint');
      m.removeSource('height');
    }
  }, [mapKind, mapReady]);
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    const under = m.getLayer('boundary_3') ? 'boundary_3' : 'scenery';
    const photos: [string, maplibregl.RasterSourceSpecification, boolean][] = [
      [
        'sat-fi',
        { type: 'raster', tiles: [`${location.origin}/api/sat/fi/{z}/{x}/{y}`], tileSize: 256, maxzoom: 16, bounds: [19, 59.4, 31.7, 70.2], attribution: 'Aerial photos: National Land Survey of Finland' },
        satFi,
      ],
      [
        'sat-ee',
        { type: 'raster', tiles: ['https://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/{z}/{x}/{y}.jpg'], scheme: 'tms', tileSize: 256, maxzoom: 18, bounds: [21.5, 57.45, 28.3, 59.75], attribution: 'Aerial photos: Republic of Estonia Land and Spatial Development Board' },
        true,
      ],
    ];
    for (const [id, source, have] of photos) {
      const on = sat && have;
      if (on && !m.getSource(id)) {
        m.addSource(id, source);
        m.addLayer({ id, type: 'raster', source: id }, under);
      } else if (!on && m.getSource(id)) {
        m.removeLayer(id);
        m.removeSource(id);
      }
    }
  }, [sat, satFi, mapReady]);
  const signIn = () => {
    location.href = '/api/auth/login?next=/app';
  };
  useEffect(() => {
    fetch('/api/me')
      .then(async (res) => {
        if (res.status === 401) signIn();
        else if (res.ok) setMe(await res.json());
      })
      .catch(() => {});
  }, []);
  const signOut = async () => {
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST' });
      location.href = (await res.json()).url ?? '/';
    } catch {
      setMessage('Could not sign out: no connection');
    }
  };

  // --- a copy of the rider's data: what the server holds, plus what this phone keeps ---
  const downloadData = async () => {
    try {
      const res = await fetch('/api/me/export');
      if (res.status === 401) return signIn();
      if (!res.ok) return setMessage((await res.json().catch(() => ({}))).error ?? 'Could not collect your data');
      const data = await res.json();
      const device: Record<string, unknown> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k?.startsWith('motonav.')) continue;
        const raw = localStorage.getItem(k) ?? '';
        try {
          device[k] = JSON.parse(raw);
        } catch {
          device[k] = raw;
        }
      }
      data.onThisDevice = { about: 'Kept only in this browser, never sent to the server: your bikes, settings and Iron Butt log.', ...device };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
      a.download = `motonav-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch {
      setMessage('Could not collect your data: no connection');
    }
  };

  // --- feedback: a bug or a wish, sent to the people who run MotoNav ---
  const [feedback, setFeedback] = useState<{ kind: 'bug' | 'feature'; text: string; sent: string } | null>(null);
  const sendFeedback = async () => {
    if (!feedback) return;
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: feedback.kind, text: feedback.text, page: ridingRef.current ? 'riding' : iron ? 'planning, Iron Butt' : `planning, ${mode === 'ab' ? 'A to B' : 'round trip'}` }),
      });
      if (res.status === 401) return signIn();
      const data = await res.json();
      setFeedback(res.ok ? { kind: feedback.kind, text: '', sent: 'Thank you. It has been sent.' } : { ...feedback, sent: data.error ?? 'Could not send that' });
    } catch {
      setFeedback({ ...feedback, sent: 'No connection. Your text is still here: send it when you have signal.' });
    }
  };

  // --- favourites live on the server, shared by phone, PC and the MCP ---
  const applyFavorites = (data: any) => {
    if (Array.isArray(data?.routes)) setSavedRoutes(data.routes);
    if (Array.isArray(data?.places)) setSavedPlaces(data.places);
  };
  const favRequest = async (url: string, init?: RequestInit) => {
    try {
      const res = await fetch(url, init);
      const data = await res.json();
      if (res.status === 401) {
        signIn(); // the session ran out
        return null;
      }
      if (!res.ok) {
        setMessage(data.error ?? 'Could not reach your saved list');
        return null;
      }
      return data;
    } catch {
      setMessage('Could not reach your saved list');
      return null;
    }
  };
  const postFavorite = (type: 'route' | 'place', item: unknown) =>
    favRequest('/api/favorites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, item }) });

  useEffect(() => {
    (async () => {
      // Favourites saved in this browser before they moved to the server are
      // uploaded once, then removed here.
      const oldPlaces = loadPlaces();
      const oldRoutes = loadRoutes();
      let ok = true;
      for (const x of oldPlaces.reverse()) ok = !!(await postFavorite('place', x)) && ok;
      for (const r of oldRoutes.reverse()) ok = !!(await postFavorite('route', r)) && ok;
      if (ok && (oldPlaces.length || oldRoutes.length)) {
        try {
          localStorage.removeItem('motonav.places');
          localStorage.removeItem('motonav.routes');
        } catch {
          /* nothing to clean in a private window */
        }
      }
      applyFavorites(await favRequest('/api/favorites'));
    })();
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openSaved = async () => {
    setShowSaved(true);
    applyFavorites(await favRequest('/api/favorites')); // routes saved elsewhere show up
  };

  const confirmNaming = async () => {
    if (!naming) return;
    const name = naming.name.trim().slice(0, 60) || 'Unnamed';
    setNaming(null);
    if (naming.kind === 'place' && naming.point) {
      applyFavorites(await postFavorite('place', { id: newId(), name, detail: naming.detail ?? '', point: naming.point }));
    } else if (naming.kind === 'route' && route && start) {
      const item: SavedRoute = {
        id: newId(),
        name,
        savedAt: new Date().toISOString(),
        mode,
        start,
        end: mode === 'ab' ? end : null,
        weights,
        gravel,
        targetBy,
        hours,
        km,
        seed,
        route: {
          coords: trimCoords(route.coords),
          km: route.km,
          hours: route.hours,
          repeatedKm: route.repeatedKm,
          bbox: route.bbox,
          roads: route.roads,
          steps: route.steps,
          ...(route.ironbutt ? { ironbutt: route.ironbutt } : {}),
          ...(route.exact ? { exact: true } : {}),
          ...(route.imported || route.followedPct != null ? { imported: true } : {}),
        },
      };
      applyFavorites(await postFavorite('route', item));
    }
  };

  // Keep the route on screen on this phone, with the map along it.
  const keepOffline = async () => {
    if (!route || !start || download) return;
    const stop = new AbortController();
    downloadStop.current = stop;
    setDownload({ done: 0, total: 0, mb: 0 });
    let mapMb = 0;
    try {
      void navigator.storage?.persist?.(); // ask the phone not to clear it when space runs low
      if (canKeepMaps()) mapMb = await downloadMap(route.coords, setDownload, stop.signal);
    } catch {
      if (stop.signal.aborted) {
        setDownload(null);
        return;
      }
      // the map failed (no network now?): the route is still worth keeping
    }
    try {
      await keepRide({
        id: newId(),
        name: `${mode === 'ab' ? `To ${end?.name ?? 'destination'}` : `${Math.round(route.km)} km ${iron ? 'Iron Butt' : 'loop'}`} · ${new Date().toLocaleDateString()}`,
        savedAt: new Date().toISOString(),
        km: route.km,
        hours: route.hours,
        mapMb,
        route,
        choices: { mode, start, end: mode === 'ab' ? end : null, weights, gravel, targetBy, hours, km, seed, iron },
      });
      setOfflineList(await offlineRides());
      setMessage(
        mapMb
          ? `Kept on this phone: the route and ${mapMb < 10 ? mapMb.toFixed(1) : Math.round(mapMb)} MB of map. Open it from Saved.`
          : 'The route is kept on this phone, but not the map: that needs the installed app.',
      );
    } catch {
      setMessage('This phone would not store the route');
    }
    setDownload(null);
  };
  // Puts a kept route on screen with the choices it was planned from.
  const showKept = (c: any, r: Route) => {
    const savedIron = typeof c.iron === 'string' ? c.iron : '';
    pinnedKey.current = JSON.stringify([c.mode, c.start, c.end?.point ?? null, c.weights, c.gravel, c.targetBy, c.hours, c.km, c.seed, savedIron, ironStation, ironShape]);
    setIron(savedIron);
    requestNo.current++; // drop any calculation still in flight
    setBusy(false);
    setMode(c.mode);
    setStart(c.start);
    setStartIsGps(false);
    setStartIsDefault(false);
    setEnd(c.end);
    setPoints([]);
    setWeights(c.weights);
    setGravel(c.gravel);
    setTargetBy(c.targetBy);
    setHours(c.hours);
    setKm(c.km);
    setSeed(c.seed);
    baseRoute.current = r;
    setAdded([]);
    setRoute(r);
  };
  const openOffline = async (id: string) => {
    const kept = await offlineRide(id).catch(() => undefined);
    if (!kept) return;
    showKept(kept.choices, kept.route as Route);
    setMessage(`On this phone: ${kept.name}`);
    setShowSaved(false);
  };

  // --- a ride stopped for later ---
  // The ride keeps itself while it is ridden: the line when it changes, the
  // progress every few seconds. Stopped for the night, closed or crashed, it
  // is offered again when the app opens.
  const [keptRideState, setKeptRideState] = useState<RideState | null>(null);
  const [stopAsk, setStopAsk] = useState(false);
  const resuming = useRef<RideState | null>(null);
  const lineSent = useRef<{ route: Route | null; at: number }>({ route: null, at: 0 });
  useEffect(() => {
    void keptRide().then(setKeptRideState);
  }, []);
  const rideLine = (r: Route) => ({
    name: mode === 'ab' ? `To ${end?.name ?? 'destination'}` : `${Math.round(r.km)} km ${iron ? 'Iron Butt' : 'loop'}`,
    km: r.km,
    route: r,
    choices: { mode, start, end: mode === 'ab' ? end : null, weights, gravel, targetBy, hours, km, seed, iron },
  });
  const rideProgress = () => ({ savedAt: new Date().toISOString(), ...ride.progress() });
  const ridingOn = riding && ride.view?.phase !== 'arrived';
  useEffect(() => {
    if (!ridingOn || !route) return;
    // a test ride stays on this phone; a real one also goes to the account,
    // the line at most every five minutes (a reroute makes a new one)
    const real = !ride.testRide;
    const save = (account: boolean) => {
      const r = baseRoute.current ?? route;
      if (lineSent.current.route !== r) {
        const send = account && real;
        void keepLine(rideLine(r), rideProgress(), send);
        if (send) lineSent.current = { route: r, at: Date.now() };
        else if (lineSent.current.route) lineSent.current.route = null;
      } else void keepProgress(rideProgress(), account && real);
    };
    lineSent.current = { route: null, at: 0 };
    save(true);
    const every = setInterval(() => save(Date.now() - lineSent.current.at > 300000), 15000);
    const hidden = () => document.visibilityState === 'hidden' && save(false);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', hidden);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ridingOn, route?.coords]);
  // Arrived: there is nothing left to continue.
  useEffect(() => {
    if (ride.view?.phase !== 'arrived') return;
    void forgetRide();
    setKeptRideState(null);
  }, [ride.view?.phase]);
  const saveForLater = async () => {
    const r = baseRoute.current ?? route;
    if (r) {
      const state = { ...rideLine(r), ...rideProgress() };
      await keepLine(state, state, !ride.testRide);
      setKeptRideState(state);
      setMessage('Ride saved. Continue it any time from here.');
    }
    setStopAsk(false);
    ride.stop();
  };
  const endRide = () => {
    void forgetRide();
    setKeptRideState(null);
    setStopAsk(false);
    ride.stop();
  };
  const continueRide = () => {
    const k = keptRideState;
    if (!k) return;
    resuming.current = k;
    showKept(k.choices, k.route as Route);
    setKeptRideState(null);
    setMessage('');
  };
  // The kept line is on screen: ride on from where it stopped. From there the
  // ride finds the rider itself, and plans a new way when they are elsewhere.
  useEffect(() => {
    const k = resuming.current;
    if (!k || route !== k.route) return;
    resuming.current = null;
    ride.start(k.test, { alongKm: k.alongKm, usedKm: k.usedKm });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);
  const dropOffline = async (id: string) => {
    await dropRide(id).catch(() => {});
    setOfflineList(await offlineRides());
  };

  // --- imported GPX tracks ---
  // The file's tracks are listed in Saved; picking one makes a route that
  // follows it, 600 km at a time (TRACK_PART_KM), with "Next part" for the rest.
  const [tracks, setTracks] = useState<GpxTrack[]>([]);
  const [trackNote, setTrackNote] = useState('');
  const [following, setFollowing] = useState<{ track: GpxTrack; fromKm: number } | null>(null);
  // Ride the file's line as drawn, not the roads nearest to it.
  const [asDrawn, setAsDrawn] = useState<boolean>(() => readStored('motonav.asDrawn', { on: false }).on === true);
  // An imported track can leave the tarmac: said when the bike in use is not set for gravel.
  const unsuited = () => (bike.gravel ? '' : ` Check the surface first: ${bike.name} is not set as a gravel bike, and an imported track can run on gravel and rough ground.`);
  const importGpx = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 40e6) return setMessage('That file is too large (over 40 MB)');
    const text = await file.text();
    const found = parseGpx(text, file.name);
    setTracks(found);
    // Said in the Saved panel itself: the message line is hidden behind it.
    const said = found.length ? [] : gpxWaypointNames(text);
    setTrackNote(found.length ? '' : `${file.name} has no track to follow.${said.length ? ` It only says: ${said.join('; ')}` : ''}`);
  };
  const followTrack = async (track: GpxTrack, fromKm: number) => {
    const part = sliceKm(track.coords, fromKm, fromKm + TRACK_PART_KM);
    if (part.length < 2) return;
    // a point every 30 m or so is plenty to hold the line
    const step = Math.max(1, Math.ceil(part.length / 20000));
    const line = part.filter((_, n) => n % step === 0 || n === part.length - 1);
    requestNo.current++;
    const no = requestNo.current;
    setShowSaved(false);
    setBusy(true);
    setMessage(`Following ${track.name}…`);
    try {
      const res = await fetch('/api/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track: line, exact: asDrawn, rough: gravel && rough, bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands } }),
      });
      const data = await res.json();
      if (no !== requestNo.current) return;
      if (res.status === 401) return signIn();
      if (!res.ok) {
        setMessage(data.error ?? 'Could not follow that track');
        return;
      }
      const endPlace = { name: track.name, detail: 'End of the imported track', point: line[line.length - 1] };
      pinnedKey.current = JSON.stringify([
        'ab', line[0], endPlace.point, weights, gravel, targetBy, hours, km, seed, '', ironStation, ironShape,
      ]);
      setIron('');
      setMode('ab');
      setStart(line[0]);
      setStartIsGps(false);
      setStartIsDefault(false);
      setEnd(endPlace);
      setPoints([]);
      baseRoute.current = data;
      setAdded([]);
      setRoute(data);
      setFollowing({ track, fromKm });
      const toKm = Math.min(track.km, fromKm + TRACK_PART_KM);
      setMessage(
        `${track.name}${track.km > TRACK_PART_KM ? `, km ${Math.round(fromKm)} to ${Math.round(toKm)} of ${Math.round(track.km)}` : ''}: ${
          data.exact
            ? 'the track as drawn. No turns are called, and the time is counted at 40 km/h.'
            : `the roads follow ${data.followedPct ?? 100} % of the track. The dashed line is the track itself.`
        }${unsuited()}`,
      );
    } catch {
      if (no === requestNo.current) setMessage('Could not reach the route server');
    } finally {
      if (no === requestNo.current) setBusy(false);
    }
  };
  // the dashed line of the track being followed
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    (m.getSource('track') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: following
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: sliceKm(following.track.coords, following.fromKm, following.fromKm + TRACK_PART_KM) } }]
        : [],
    });
  }, [following, mapReady]);
  // any other route on screen: the track line goes
  useEffect(() => {
    if (following && route && route.followedPct == null) setFollowing(null);
  }, [route, following]);

  const openRoute = async (summary: RouteSummary) => {
    const r: SavedRoute | null = await favRequest(`/api/favorites?route=${summary.id}`);
    if (!r) return;
    // an Iron Butt ride comes back with its plan; nothing is recalculated
    const savedIron = r.route.ironbutt?.id ?? '';
    pinnedKey.current = JSON.stringify([r.mode, r.start, r.end?.point ?? null, r.weights, r.gravel, r.targetBy, r.hours, r.km, r.seed, savedIron, ironStation, ironShape]);
    setIron(savedIron);
    requestNo.current++; // drop any calculation still in flight
    setBusy(false);
    setMode(r.mode);
    setStart(r.start);
    setStartIsGps(false);
    setStartIsDefault(false);
    setEnd(r.end);
    setPoints([]);
    setWeights(r.weights);
    setGravel(r.gravel);
    setTargetBy(r.targetBy);
    setHours(r.hours);
    setKm(r.km);
    setSeed(r.seed);
    baseRoute.current = r.route;
    setAdded([]);
    setRoute(r.route);
    setMessage(`Saved route: ${r.name}${r.route.exact ? ', the track as drawn' : ''}.${r.route.imported ? unsuited() : ''}`);
    setShowSaved(false);
  };

  const gpxOfSaved = async (summary: RouteSummary) => {
    const r: SavedRoute | null = await favRequest(`/api/favorites?route=${summary.id}`);
    if (r) exportGpx(r.name, r.route.coords);
  };
  const deleteRoute = async (id: string) => applyFavorites(await favRequest(`/api/favorites?type=route&id=${id}`, { method: 'DELETE' }));
  const deletePlace = async (id: string) => applyFavorites(await favRequest(`/api/favorites?type=place&id=${id}`, { method: 'DELETE' }));

  const pickDestination = (p: Place) => {
    setEnd(p);
    setMode('ab');
    setQuery('');
  };

  return (
    <div className="shell">
      <div ref={mapEl} className="map" />

      <div className={`side-toggles ${riding ? 'riding' : ''}`} aria-label="Show along the route">
        <button
          className={mapKind === 'map' ? '' : 'on'}
          onClick={nextMapKind}
          aria-label={`Map view: ${MAP_KIND_LABEL[mapKind]}. Tap for the next one.`}
          title={`Map view: ${MAP_KIND_LABEL[mapKind]}`}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M12 3l9 5-9 5-9-5z" />
            <path d="M3 12l9 5 9-5" />
            <path d="M3 16l9 5 9-5" />
          </svg>
        </button>
        {GROUPS.map((g) => (
          <button
            key={g.key}
            className={show.includes(g.key) ? 'on' : ''}
            style={{ color: show.includes(g.key) ? g.color : undefined }}
            onClick={() => toggleShow(g.key)}
            aria-pressed={show.includes(g.key)}
            aria-label={g.label}
            title={g.label}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
              {GROUP_ICON[g.key]}
            </svg>
          </button>
        ))}
        <button
          className={`scenery-toggle ${sceneryLayer ? 'on' : ''}`}
          style={{ color: sceneryLayer ? '#39c6a5' : undefined }}
          onClick={() => {
            store('motonav.sceneryLayer', { on: !sceneryLayer });
            setSceneryLayer(!sceneryLayer);
          }}
          aria-pressed={sceneryLayer}
          aria-label="Colour roads by scenery"
          title="Colour roads by scenery"
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
            <path d="M2 19l6.5-10 4 6 3-4.5L22 19z" />
            <circle cx="17" cy="6" r="2" />
          </svg>
        </button>
      </div>

      {sceneryLayer && !riding && (
        <div className="scenery-legend">
          <span>Scenery</span>
          <i />
          <span>{sceneryHint || 'plain → scenic'}</span>
        </div>
      )}

      {ride.view && (
        <>
          <div
            className={`turn ${ride.view.offRoute ? 'off' : ride.view.phase === 'riding' && ride.view.turn ? ['', '', 'soon', 'now'][ride.view.turn.stage] : ''}`}
            data-said={ride.view.said}
          >
            {ride.view.phase === 'arrived' ? (
              <>
                <TurnIcon sign={4} />
                <div>
                  <b>You have arrived</b>
                </div>
              </>
            ) : ride.view.phase === 'rerouting' ? (
              <div>
                <b>Recalculating…</b>
                <span>Finding the way back to your route</span>
              </div>
            ) : ride.view.offRoute ? (
              <div>
                <b>Off the route</b>
                <span>{ride.view.note || 'Checking where you are heading'}</span>
              </div>
            ) : ride.view.turn ? (
              <>
                <TurnIcon sign={ride.view.turn.sign} exit={ride.view.turn.exit} />
                <div>
                  <b>{shownDistance(ride.view.turn.distM)}</b>
                  <span>
                    {ride.view.turn.title}
                    {ride.view.turn.road ? ` · ${ride.view.turn.road}` : ''}
                  </span>
                </div>
              </>
            ) : (
              <div>
                <b>Follow the route</b>
                <span>{ride.view.note || (route?.steps?.length ? '' : 'This saved route has no turn list: follow the line')}</span>
              </div>
            )}
          </div>

          {/* What is coming up beside the road. At the top, under the turn: in the
              rider's view that part of the screen is sky. */}
          {ride.view.nearby && ride.view.phase !== 'arrived' && !poi && (
            <button className="nearby ride-hint" onClick={() => setPoi(ride.view!.nearby!.stop as Poi)}>
              <i style={{ background: GROUPS.find((g) => g.kinds.includes(ride.view!.nearby!.stop.kind))?.color ?? '#fff' }} />
              <span>
                {KIND_LABEL[ride.view.nearby.stop.kind] ?? 'Stop'} in {kmText(ride.view.nearby.km)}
                {ride.view.nearby.stop.name ? `: ${ride.view.nearby.stop.name}` : ''}
                {ride.view.nearby.stop.offKm >= 0.1 ? ` (${Math.round(ride.view.nearby.stop.offKm * 1000)} m off)` : ''}
              </span>
            </button>
          )}

          <div className="ride-zoom">
            <button onClick={() => ride.zoomBy(1)} aria-label="Zoom in">
              +
            </button>
            <button onClick={() => ride.zoomBy(-1)} aria-label="Zoom out">
              −
            </button>
            <button
              className="camera"
              onClick={ride.nextCamera}
              aria-label={`Map view: ${ride.camera === 'rider' ? 'rider' : ride.camera === 'flat' ? 'flat' : 'tilted'}. Tap to change`}
            >
              {ride.camera === 'rider' ? 'FPV' : ride.camera === 'flat' ? '2D' : '3D'}
            </button>
          </div>

          {!ride.following && ride.view.phase !== 'arrived' && (
            <button className="recenter" onClick={ride.recenter}>
              Re-centre
            </button>
          )}

          <section className="ridebar">
            {ride.view.phase !== 'arrived' && (
              <div className="ride-stats">
                <span>
                  <b>{ride.view.remainingKm >= 10 ? Math.round(ride.view.remainingKm) : ride.view.remainingKm.toFixed(1)}</b> km left
                </span>
                <span>
                  <b>{ride.view.arriveAt || '–'}</b> arrival
                </span>
                <span>
                  <b>{ride.view.speedKmh}</b> km/h
                </span>
              </div>
            )}
            {ride.view.fuel && ride.view.phase !== 'arrived' && (
              <div className="nearby fuel-next">
                <i style={{ background: '#ffd23f' }} />
                <span>
                  Fuel in {ride.view.fuel.km >= 10 ? `${Math.round(ride.view.fuel.km)} km` : kmText(ride.view.fuel.km)}: {ride.view.fuel.name}
                  {ride.view.fuel.last ? ' · last one in range' : ''}
                </span>
                {!ride.view.fuel.last && (
                  <button className="skip" onClick={ride.skipFuel} aria-label="Skip this fuel stop, use the next station">
                    ×
                  </button>
                )}
              </div>
            )}
            {ironNow && (
              <div className={`nearby iron-next ${ironStoppedMin >= 12 || ironNow.lateMin >= 10 ? 'late' : ''}`}>
                <i style={{ background: ironStoppedMin >= 12 || ironNow.lateMin >= 10 ? '#ff6b6b' : '#39c6a5' }} />
                <span>
                  {ironStoppedMin >= 12
                    ? `Stopped ${ironStoppedMin} min: time to ride · `
                    : ''}
                  {RECEIPT_LABEL[ironNow.next.type]} receipt in {ironNow.toKm >= 10 ? `${Math.round(ironNow.toKm)} km` : kmText(ironNow.toKm)} · scheduled{' '}
                  {ironNow.due}
                  {ride.testRide ? (
                    ' · test ride, clock not checked'
                  ) : (
                    <>
                      {' '}
                      · estimated {ironNow.eta} ·{' '}
                      <b>
                        {ironNow.lateMin >= 5
                          ? `you are ${lateText(ironNow.lateMin)} late`
                          : ironNow.lateMin <= -5
                            ? `${lateText(-ironNow.lateMin)} ahead`
                            : 'on time'}
                      </b>
                    </>
                  )}{' '}
                  · finish by {ironNow.deadline}
                </span>
              </div>
            )}
            {route?.fuel?.warning && ride.view.phase !== 'arrived' && <p className="note warn">{route.fuel.warning}</p>}
            {route?.ironbutt && logging != null && (
              <div className="log-form">
                <input
                  type="number"
                  inputMode="numeric"
                  placeholder="Odometer, km"
                  value={logging}
                  autoFocus
                  onChange={(e) => setLogging(e.target.value)}
                />
                <button className="secondary" onClick={() => logStop(logging)}>
                  Save entry
                </button>
                <button className="link" onClick={() => setLogging(null)}>
                  Cancel
                </button>
              </div>
            )}
            {ride.pausedAt > 0 && ride.view.phase !== 'arrived' && (
              <div className="paused">
                <p>
                  <b>Paused {pausedMin} min.</b> Nothing is tracked.
                  {ironNow ? ' The Iron Butt clock keeps running.' : ''}
                </p>
                <div className="actions">
                  <button className="secondary" onClick={() => ride.resume(false)}>
                    Resume
                  </button>
                  <button className="primary" onClick={() => ride.resume(true)}>
                    Resume, tank full
                  </button>
                </div>
              </div>
            )}
            <div className="actions">
              {!ride.pausedAt && ride.view.phase !== 'arrived' && (
                <button className="secondary" onClick={ride.pause}>
                  Pause
                </button>
              )}
              {route?.ironbutt && logging == null && (
                <button className="secondary" onClick={() => setLogging('')}>
                  Log stop ({ironLog.length})
                </button>
              )}
              <button className="secondary" onClick={ride.toggleMute}>
                {ride.muted ? 'Voice off' : 'Voice on'}
              </button>
              {ride.testRide && ride.view.phase !== 'arrived' && (
                <button className="secondary" onClick={ride.nextSimSpeed} title="Test ride speed">
                  Test {ride.simSpeed}×
                </button>
              )}
              <button className="primary stop-ride" onClick={() => (ride.view?.phase === 'arrived' ? ride.stop() : setStopAsk(true))}>
                {ride.view.phase === 'arrived' ? 'Done' : 'Stop'}
              </button>
            </div>
            {stopAsk && ride.view.phase !== 'arrived' && (
              <div className="paused">
                <p>
                  <b>Stop here?</b> Saved for later, the ride continues from where you are when you come back.
                </p>
                <div className="actions">
                  <button className="primary" onClick={saveForLater}>
                    Save for later
                  </button>
                  <button className="secondary" onClick={endRide}>
                    End ride
                  </button>
                  <button className="secondary" onClick={() => setStopAsk(false)}>
                    Keep riding
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {!riding && (
      <button className="locate" onClick={locate} aria-label="Use my location" title="Use my location">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
        </svg>
      </button>

      )}

      {!riding && (
      <button className="locate saved-btn" onClick={openSaved} aria-label="Saved routes and places" title="Saved">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z" />
        </svg>
      </button>

      )}

      {poi && (
        <div className={`poi-card ${riding ? 'riding' : ''}`}>
          <b>{poi.name || KIND_LABEL[poi.kind] || 'Stop'}</b>
          <span>
            {poi.name ? `${KIND_LABEL[poi.kind] ?? ''} · ` : ''}
            {poi.open24 ? 'open 24 h · ' : ''}
            {ride.view
              ? poi.alongKm - ride.view.alongKm > 0.05
                ? `${kmText(poi.alongKm - ride.view.alongKm)} ahead`
                : 'behind you'
              : `km ${Math.round(poi.alongKm)} of the route`}
            {poi.offKm >= 0.1 ? ` · ${poi.offKm < 1 ? `${Math.round(poi.offKm * 1000)} m` : `${poi.offKm.toFixed(1)} km`} off ${riding ? 'the route' : 'it'}` : ''}
          </span>
          <div>
            {!riding && route && (
              <button
                className="add-stop"
                onClick={() => {
                  const stop = { name: poi.name || KIND_LABEL[poi.kind] || 'Stop', kind: poi.kind, lon: poi.lon, lat: poi.lat };
                  void applyStops(isAdded(poi) ? added.filter((s) => s.lon !== poi.lon || s.lat !== poi.lat) : [...added, stop]);
                  setPoi(null);
                }}
              >
                {isAdded(poi) ? 'Remove from route' : 'Add to route'}
              </button>
            )}
            <button
              className={!riding && route ? 'ghost' : ''}
              onClick={() => {
                setNaming({ kind: 'place', name: poi.name || KIND_LABEL[poi.kind] || '', point: [poi.lon, poi.lat], detail: KIND_LABEL[poi.kind] });
                setPoi(null);
              }}
            >
              Save place
            </button>
            {!riding && (
              <button
                className="ghost"
                onClick={() => {
                  pickDestination({ name: poi.name || KIND_LABEL[poi.kind] || 'Stop', detail: KIND_LABEL[poi.kind] ?? '', point: [poi.lon, poi.lat] });
                  setPoi(null);
                }}
              >
                Ride to here
              </button>
            )}
            <button className="ghost" onClick={() => setPoi(null)}>
              Close
            </button>
          </div>
        </div>
      )}

      {tapped && !riding && (
        <div className="tap-menu">
          <button
            onClick={() => {
              setStart(tapped);
              setStartIsGps(false);
              setStartIsDefault(false);
              setTapped(null);
            }}
          >
            Start here
          </button>
          <button
            onClick={() => {
              pickDestination({ name: 'Point on map', detail: '', point: tapped });
              setTapped(null);
            }}
          >
            Ride to here
          </button>
          {!iron && (
            <button
              onClick={() => {
                addPoint({ name: 'Point on map', detail: '', point: tapped });
                setTapped(null);
              }}
            >
              Pass through here
            </button>
          )}
          <button
            className="ghost"
            onClick={() => {
              setNaming({ kind: 'place', name: '', point: tapped });
              setTapped(null);
            }}
          >
            Save place
          </button>
          <button className="ghost" onClick={() => setTapped(null)}>
            Cancel
          </button>
        </div>
      )}

      <section ref={panelEl} className={`panel ${open ? '' : 'closed'}`} hidden={riding}>
        <button className="grip" onClick={() => setOpen(!open)} aria-label={open ? 'Hide options' : 'Show options'}>
          <span />
        </button>

        <div className="summary">
          {route && !longPlan ? (
            <>
              <strong>{Math.round(route.km)} km</strong>
              <strong>{fmtTime(route.hours)}</strong>
              {route.repeatedKm >= 1 && <span className="muted">{Math.round(route.repeatedKm)} km repeated</span>}
            </>
          ) : (
            <span className="muted">
              {longPlan
                ? `This is a long one: still planning, ${Math.floor(longPlan / 60)}:${String(longPlan % 60).padStart(2, '0')}. Time for a coffee.`
                : message || (busy ? 'Calculating…' : mode === 'ab' ? 'Search or tap the map for a destination' : 'Finding your location…')}
            </span>
          )}
          {busy && <span className="spinner" aria-label="Calculating" />}
          {longPlan > 0 && (
            <button
              className="link"
              onClick={() => {
                requestNo.current++;
                planStop.current();
                setBusy(false);
                setMessage('Planning cancelled. Change the ride to plan again.');
              }}
            >
              Cancel
            </button>
          )}
          {route && !busy && (
            <button
              className="link save-route"
              onClick={() =>
                setNaming({
                  kind: 'route',
                  name: mode === 'ab' ? `To ${end?.name ?? 'destination'}` : `${Math.round(route.km)} km loop`,
                })
              }
            >
              Save
            </button>
          )}
          {route && !busy && (
            <button
              className="link"
              onClick={() =>
                exportGpx(
                  mode === 'ab' ? `To ${end?.name ?? 'destination'}` : `${Math.round(route.km)} km loop`,
                  route.coords,
                  gpxStops(route),
                )
              }
            >
              GPX
            </button>
          )}
          {route && !busy && !download && (
            <button className="link" onClick={keepOffline} title="Keep this route and its map on the phone, to ride without a network">
              Offline
            </button>
          )}
        </div>
        {download && (
          <p className="note">
            Downloading the map for this route: {download.total ? `${Math.round((download.done / download.total) * 100)} %` : 'starting'} ·{' '}
            {download.mb.toFixed(download.mb < 10 ? 1 : 0)} MB{' '}
            <button className="link" onClick={() => downloadStop.current?.abort()}>
              Stop
            </button>
          </p>
        )}
        {route && message && <p className="note">{message}</p>}
        {following && !busy && following.fromKm + TRACK_PART_KM < following.track.km && (
          <p className="note">
            <button className="link" onClick={() => followTrack(following.track, following.fromKm + TRACK_PART_KM)}>
              Next part of the track
            </button>
          </p>
        )}
        {route?.roads && route.roads.length > 0 && (
          <p className="note roads">
            {route.scenery != null ? `Scenery ${route.scenery.toFixed(1)}/10 · ` : ''}Roads: {route.roads.slice(0, 8).map((r) => r.ref).join(' · ')}
          </p>
        )}
        {added.length > 0 && (
          <div className="stops">
            {added.map((s) => (
              <button key={`${s.lon},${s.lat}`} onClick={() => void applyStops(added.filter((x) => x !== s))} title="Remove from route">
                {s.name} <b aria-hidden>×</b>
              </button>
            ))}
          </div>
        )}
        {route?.fuel && (
          <p className={`note roads ${route.fuel.warning ? 'warn' : ''}`}>
            {route.fuel.warning ??
              (route.fuel.stops.length
                ? `Fuel: ${route.fuel.stops.map((x) => `km ${Math.round(x.alongKm)} ${x.name || 'station'}${x.open24 ? ' (24 h)' : ''}`).join(' · ')}`
                : `Fuel: none needed, inside your ${route.fuel.planKm} km`)}
          </p>
        )}
        {route?.walkM ? (
          <p className="note roads">
            The road ends {route.walkM >= 1000 ? `${(route.walkM / 1000).toFixed(1)} km` : `${route.walkM} m`} from the place. The rest is on foot.
          </p>
        ) : null}
        {route?.ferries?.length ? (
          (() => {
            const leave = leaveAt ? new Date(leaveAt) : new Date();
            const boats = boatTimes(route.ferries, Number.isNaN(leave.getTime()) ? new Date() : leave);
            const home = new Date((Number.isNaN(leave.getTime()) ? Date.now() : leave.getTime()) + (route.hours * 60 + boats.waitMin) * 60000);
            return (
              <div className="boats">
                <label className="iron-start">
                  Boats, leaving at
                  <input type="datetime-local" value={leaveAt} onChange={(e) => setLeaveAt(e.target.value)} aria-label="When the ride leaves" />
                </label>
                <ol className="receipts">
                  {boats.legs.map((b, n) => (
                    <li key={n}>
                      <b>
                        {b.f.from} to {b.f.to}
                      </b>{' '}
                      {b.known
                        ? `at the port ${hhmm(b.arrive)}, boat ${hhmm(b.sails)} (${lateText(b.wait)} wait), ashore ${hhmm(b.lands)}`
                        : `at the port ${hhmm(b.arrive)}, no timetable for that day yet; the crossing takes ${b.f.minutes} min`}
                    </li>
                  ))}
                </ol>
                <p className="from">
                  With the waiting ({lateText(boats.waitMin)}) the ride ends about {hhmm(home)}
                  {dayKey(home) !== dayKey(leave) ? ' the next day' : ''}. Be at the port {BOARD_MIN} min before; in summer book the boat ahead.
                </p>
              </div>
            );
          })()
        ) : null}

        {open && (
          <div className="controls">
            <div className="seg">
              <button
                className={mode === 'round' && !iron ? 'on' : ''}
                onClick={() => {
                  setIron('');
                  setMode('round');
                }}
              >
                Round trip
              </button>
              <button
                className={mode === 'ab' && !iron ? 'on' : ''}
                onClick={() => {
                  setIron('');
                  setMode('ab');
                }}
              >
                A to B
              </button>
              <button className={iron ? 'on' : ''} onClick={() => setIron(iron || IRON_RIDES[0].id)}>
                Iron Butt
              </button>
            </div>

            <div className="from-row">
              <p className="from">
                From:{' '}
                {testStart && start === testStart.point
                  ? `${testStart.name} (test location)`
                  : !start
                    ? 'not set'
                    : startIsGps
                      ? 'your location'
                      : startIsDefault
                        ? 'Tallinn (no location yet)'
                        : 'point on map'}
              </p>
              <button className="link" onClick={() => setEditStart(!editStart)}>
                {editStart ? 'Close' : 'Change'}
              </button>
            </div>

            {editStart && (
              <div className="search">
                <input
                  type="search"
                  autoFocus
                  placeholder="Test location: address, place or lat, lon"
                  value={startQuery}
                  onChange={(e) => setStartQuery(e.target.value)}
                />
                {startPlaces.length > 0 && (
                  <ul>
                    {startPlaces.map((p, i) => (
                      <li key={i}>
                        <button onClick={() => applyTestStart(p)}>
                          <b>{p.name}</b>
                          <span>{p.detail}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {testStart && (
                  <button className="link block" onClick={() => applyTestStart(null)}>
                    Use my real location again
                  </button>
                )}
              </div>
            )}

            {iron ? (
              <div className="iron">
                <div className="seg small">
                  <button className={mode === 'round' ? 'on' : ''} onClick={() => setMode('round')}>
                    Out and home
                  </button>
                  <button className={mode === 'ab' ? 'on' : ''} onClick={() => setMode('ab')}>
                    One way, A to B
                  </button>
                </div>
                {mode === 'round' && (
                  <div className="bike-list">
                    {IRON_SHAPES.map(([key, label]) => (
                      <button
                        key={key}
                        className={ironShape === key ? 'on' : ''}
                        onClick={() => {
                          setIronShape(key);
                          store('motonav.ironShape', { is: key });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                <div className="bike-list">
                  {IRON_RIDES.map((r) => (
                    <button key={r.id} className={iron === r.id ? 'on' : ''} onClick={() => setIron(r.id)}>
                      {r.name} · {r.hours} h
                    </button>
                  ))}
                </div>
                <p className="from">
                  {mode === 'ab' ? 'One way on the fastest roads toward the place you search for below. The ride ends at the fuel station where the distance is reached; that station is the destination.' : 'One big loop, or out on the fastest roads and back by other roads, planned about 5 % over the distance (1,680 to 1,710 km for the 1,610 km ride). A loop turns at fuel stations and needs a receipt at each.'} All times are at the speed limits: no speeding is needed or
                  counted on. The sliders are not used.
                </p>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={ironStation}
                    onChange={(e) => {
                      setIronStation(e.target.checked);
                      store('motonav.ironStation', { on: e.target.checked });
                    }}
                  />
                  <span>Start and finish at a fuel station (for the receipts)</span>
                </label>
                <label className="iron-start">
                  Start time
                  <input
                    type="time"
                    value={ironStart}
                    onChange={(e) => {
                      setIronStart(e.target.value);
                      store('motonav.ironStart', { at: e.target.value });
                    }}
                  />
                </label>
                {route?.ironbutt && (
                  <>
                    <p className="from">
                      {route.ironbutt.countedKm} km between the start and finish receipts ({route.ironbutt.needKm} km needed)
                    </p>
                    <p className={`iron-time ${route.ironbutt.spareH < 0 ? 'bad' : ''}`}>
                      Riding {hm(route.ironbutt.rideH)} + stops {hm(route.ironbutt.stopH)} ·{' '}
                      <b>{route.ironbutt.spareH >= 0 ? `${hm(route.ironbutt.spareH)} to spare` : `${hm(route.ironbutt.spareH)} over`}</b> of {route.ironbutt.limitH} h
                    </p>
                    {route.ironbutt.warnings.map((w) => (
                      <p key={w} className="note warn">
                        {w}
                      </p>
                    ))}
                    <ol className="receipts">
                      {route.ironbutt.receipts.map((r, n) => (
                        <li key={n}>
                          <b>
                            {clockAt(ironStart, r.atH)} {RECEIPT_LABEL[r.type]}
                          </b>{' '}
                          km {Math.round(r.alongKm)} · {r.name}
                        </li>
                      ))}
                    </ol>
                    <p className="from">
                      Must finish before {clockAt(ironStart, route.ironbutt.limitH)}. At every stop: a receipt, a photo of it in front of the odometer,
                      and a line in the ride log. The finish can be any station: what counts is the time on the receipt.
                    </p>
                  </>
                )}
                <div className="from-row">
                  <p className="from">Ride log: {ironLog.length} {ironLog.length === 1 ? 'entry' : 'entries'}</p>
                  {ironLog.length > 0 && (
                    <>
                      <button className="link" onClick={exportLog}>
                        Export
                      </button>
                      <button
                        className="link"
                        onClick={() => {
                          if (confirm('Delete the whole ride log?')) saveLog([]);
                        }}
                      >
                        Clear
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : null}
            {iron && mode === 'round' ? null : mode === 'round' ? (
              <div className="target">
                <div className="seg small">
                  <button className={targetBy === 'hours' ? 'on' : ''} onClick={() => setTargetBy('hours')}>
                    Time
                  </button>
                  <button className={targetBy === 'km' ? 'on' : ''} onClick={() => setTargetBy('km')}>
                    Distance
                  </button>
                </div>
                {targetBy === 'hours' ? (
                  <label className="slider">
                    <span>
                      Ride time <b>{hours} h</b>
                    </span>
                    <input type="range" min={1} max={12} step={0.5} value={hours} onChange={(e) => setHours(+e.target.value)} />
                  </label>
                ) : (
                  <label className="slider">
                    <span>
                      Distance <b>{km} km</b>
                    </span>
                    <input type="range" min={50} max={1000} step={10} value={km} onChange={(e) => setKm(+e.target.value)} />
                  </label>
                )}
              </div>
            ) : (
              <div className="search">
                <input
                  type="search"
                  placeholder={end ? `To: ${end.name}` : 'Where to?'}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {end && !query && !savedPlaces.some((x) => x.point[0] === end.point[0] && x.point[1] === end.point[1]) && (
                  <button
                    className="link block"
                    onClick={() =>
                      setNaming({ kind: 'place', name: end.name === 'Point on map' ? '' : end.name, point: end.point, detail: end.detail })
                    }
                  >
                    Save this destination
                  </button>
                )}
                {places.length > 0 && (
                  <ul>
                    {places.map((p, i) => (
                      <li key={i}>
                        <button onClick={() => pickDestination(p)}>
                          <b>{p.name}</b>
                          <span>{p.detail}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {!iron && (
              <div className="search points">
                {points.length > 0 && (
                  <ol>
                    {points.map((p, i) => (
                      <li key={`${p.point[0]},${p.point[1]}`}>
                        <span>{p.name}</span>
                        <button className="link" aria-label={`Remove ${p.name}`} onClick={() => setPoints(points.filter((_, n) => n !== i))}>
                          Remove
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                <input
                  type="search"
                  aria-label="Add a place to pass through"
                  placeholder={points.length ? 'Add another place to pass' : 'Pass through a place (optional)'}
                  value={pointQuery}
                  onChange={(e) => setPointQuery(e.target.value)}
                />
                {pointPlaces.length > 0 && (
                  <ul>
                    {pointPlaces.map((p, i) => (
                      <li key={i}>
                        <button onClick={() => addPoint(p)}>
                          <b>{p.name}</b>
                          <span>{p.detail}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="weights">
              {SLIDERS.filter(({ key }) => ACTIVE.includes(key)).map(({ key, label }) => {
                const active = true;
                return (
                  <label key={key} className={`slider ${active ? '' : 'off'}`}>
                    <span>
                      {label} {active ? <b>{weights[key]}</b> : <em>not built yet</em>}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={TOTAL}
                      step={10}
                      disabled={!active}
                      value={weights[key]}
                      onChange={(e) => setWeights((w) => rebalance(w, key, +e.target.value))}
                    />
                  </label>
                );
              })}
              <p className="from">The Sights slider comes with ranked places.</p>
            </div>

            <div className="from-row">
              <p className="from">
                {bike.name} · fuel by {route?.fuel?.planKm ?? Math.round(bike.rangeKm * (1 - bike.reservePct / 100))} km
              </p>
              <button className="link" onClick={() => setEditBike(editBike ? null : bike)}>
                {editBike ? 'Close' : 'Bike'}
              </button>
            </div>
            {editBike && (
              <div className="bike-form">
                <div className="bike-list">
                  {bikes.map((b) => (
                    <button
                      key={b.id}
                      className={b.id === editBike.id ? 'on' : ''}
                      onClick={() => {
                        pickBike(b);
                        setEditBike(b);
                      }}
                    >
                      {b.name}
                    </button>
                  ))}
                  {bikes.length < 12 && (
                    <button
                      className={bikes.some((b) => b.id === editBike.id) ? '' : 'on'}
                      onClick={() => setEditBike({ ...DEFAULT_BIKE, id: `bike${Date.now()}`, name: '', rangeKm: 300 })}
                    >
                      + Add bike
                    </button>
                  )}
                </div>
                <label>
                  Bike
                  <input value={editBike.name} maxLength={60} onChange={(e) => setEditBike({ ...editBike, name: e.target.value })} />
                </label>
                <label>
                  Range on a full tank, km
                  <input
                    type="number"
                    inputMode="numeric"
                    value={editBike.rangeKm || ''}
                    onChange={(e) => setEditBike({ ...editBike, rangeKm: +e.target.value })}
                  />
                </label>
                <label>
                  Range when riding fast (about 140 km/h), km: leave empty if the same
                  <input
                    type="number"
                    inputMode="numeric"
                    value={editBike.fastRangeKm || ''}
                    onChange={(e) => setEditBike({ ...editBike, fastRangeKm: +e.target.value || null })}
                  />
                </label>
                <label>
                  Keep in reserve, %
                  <input
                    type="number"
                    inputMode="numeric"
                    value={editBike.reservePct}
                    onChange={(e) => setEditBike({ ...editBike, reservePct: +e.target.value })}
                  />
                </label>
                <label className="toggle">
                  <input type="checkbox" checked={editBike.gravel} onChange={(e) => setEditBike({ ...editBike, gravel: e.target.checked })} />
                  <span>This bike rides gravel</span>
                </label>
                <label>
                  Shown on the map as
                  <select value={editBike.cursor} onChange={(e) => setEditBike({ ...editBike, cursor: e.target.value as Bike['cursor'] })}>
                    {CURSORS.map((c) => (
                      <option key={c} value={c}>
                        {CURSOR_LABEL[c]}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="secondary save-bike" onClick={saveBike}>
                  Save bike
                </button>
                <div className="brands">
                  <p>Preferred fuel stations (your bonus card): chosen for fuel stops when one is in reach</p>
                  <div className="bike-list">
                    {FUEL_BRANDS.map((name) => {
                      const key = name.toLowerCase();
                      const on = brands.includes(key);
                      return (
                        <button
                          key={key}
                          className={on ? 'on' : ''}
                          aria-pressed={on}
                          onClick={() => {
                            const list = on ? brands.filter((b) => b !== key) : [...brands, key];
                            setBrands(list);
                            store('motonav.fuelBrands', list);
                          }}
                        >
                          {name}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {bikes.length > 1 && bikes.some((b) => b.id === editBike.id) && (
                  <button className="link remove-bike" onClick={() => removeBike(editBike.id)}>
                    Remove this bike
                  </button>
                )}
              </div>
            )}

            <label className="toggle">
              <input type="checkbox" checked={gravel} onChange={(e) => setGravel(e.target.checked)} />
              <span>Gravel roads allowed</span>
            </label>
            {gravel && (
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={rough}
                  onChange={(e) => {
                    setRough(e.target.checked);
                    store('motonav.rough', { on: e.target.checked });
                  }}
                />
                <span>Rough forest tracks too (grade 4 and 5)</span>
              </label>
            )}

            <p className="account foot">
              <button className="link" onClick={() => setFeedback({ kind: 'bug', text: '', sent: '' })}>
                Feedback
              </button>
              {me?.admin && (
                <a className="link" href="/app/admin">
                  Riders
                </a>
              )}
              {me?.signedIn && (
                <button className="link" onClick={signOut} title={me.email}>
                  Sign out
                </button>
              )}
            </p>
          </div>
        )}

        {keptRideState && !riding && (
          <div className="kept-ride">
            <p className="note">
              <b>Unfinished ride{keptRideState.test ? ' (test)' : ''}: {keptRideState.name}.</b> {Math.max(0, Math.round(keptRideState.km - keptRideState.alongKm))} km left, stopped{' '}
              {new Date(keptRideState.savedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.
            </p>
            <div className="actions">
              <button className="primary" onClick={continueRide}>
                Continue ride
              </button>
              <button
                className="secondary"
                onClick={() => {
                  void forgetRide();
                  setKeptRideState(null);
                }}
              >
                Discard
              </button>
            </div>
          </div>
        )}
        <div className="actions">
          {mode === 'round' && (
            <button className="secondary" disabled={busy || !start} onClick={() => setSeed((s) => s + 1)}>
              Another loop
            </button>
          )}
          <button className="secondary test-ride" disabled={!route || busy} onClick={() => {
              countEvent('test-ride');
              ride.start(true);
            }}
            title="Play the ride along the route, without GPS"
          >
            Test ride
          </button>
          <button
            className="primary ride-btn"
            disabled={!route || busy}
            onClick={() => {
              countEvent('ride');
              ride.start();
            }}
          >
            Ride
          </button>
        </div>
      </section>

      {feedback && (
        <div className="overlay">
          <header>
            <h2>Feedback</h2>
            <button className="link" onClick={() => setFeedback(null)}>
              Close
            </button>
          </header>
          <div className="overlay-body">
            <div className="seg">
              <button className={feedback.kind === 'bug' ? 'on' : ''} onClick={() => setFeedback({ ...feedback, kind: 'bug' })}>
                Something is wrong
              </button>
              <button className={feedback.kind === 'feature' ? 'on' : ''} onClick={() => setFeedback({ ...feedback, kind: 'feature' })}>
                I wish it could
              </button>
            </div>
            <textarea
              className="feedback-text"
              rows={7}
              maxLength={4000}
              autoFocus
              placeholder={feedback.kind === 'bug' ? 'What happened, and where were you in the app?' : 'What should MotoNav do?'}
              value={feedback.text}
              onChange={(e) => setFeedback({ ...feedback, text: e.target.value, sent: '' })}
            />
            {feedback.sent && <p className="note">{feedback.sent}</p>}
            <div className="actions">
              <button className="primary" disabled={feedback.text.trim().length < 3} onClick={sendFeedback}>
                Send
              </button>
            </div>
          </div>
        </div>
      )}

      {showSaved && (
        <div className="overlay">
          <header>
            <h2>Saved</h2>
            <button className="link" onClick={() => setShowSaved(false)}>
              Close
            </button>
          </header>
          <div className="overlay-body">
            {me?.signedIn && (
              <p className="account">
                <span>Signed in as {me.email || me.name}</span>
                {me.admin && (
                  <a className="link" href="/app/admin">
                    Riders
                  </a>
                )}
                <button className="link" onClick={signOut}>
                  Sign out
                </button>
              </p>
            )}
            <p className="account">
              <button className="link" onClick={downloadData}>
                Download my data
              </button>
              <a className="link" href="/privacy">
                Privacy
              </a>
              <a className="link" href="/terms">
                Terms
              </a>
            </p>
            {offlineList.length > 0 && (
              <>
                <h3>On this phone (works without a network)</h3>
                <ul className="saved-list">
                  {offlineList.map((r) => (
                    <li key={r.id}>
                      <button className="row" onClick={() => openOffline(r.id)}>
                        <b>{r.name}</b>
                        <span>
                          {Math.round(r.km)} km · {fmtTime(r.hours)} · {r.mapMb ? `map ${r.mapMb < 10 ? r.mapMb.toFixed(1) : Math.round(r.mapMb)} MB` : 'no map'}
                        </span>
                      </button>
                      <button className="del" onClick={() => dropOffline(r.id)} aria-label={`Remove ${r.name} from this phone`}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h3>From a GPX file</h3>
            <label className="gpx-import">
              <input
                type="file"
                accept=".gpx,application/gpx+xml,application/xml,text/xml"
                onChange={(e) => {
                  void importGpx(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <span>Open a GPX file</span>
            </label>
            {trackNote && (
              <p className="muted" role="status">
                {trackNote}
              </p>
            )}
            <label className="toggle">
              <input
                type="checkbox"
                checked={asDrawn}
                onChange={(e) => {
                  setAsDrawn(e.target.checked);
                  store('motonav.asDrawn', { on: e.target.checked });
                }}
              />
              <span>Ride the track as drawn, not by road</span>
            </label>
            {tracks.length > 0 && (
              <ul className="saved-list">
                {tracks.map((t, n) => (
                  <li key={n}>
                    <button className="row" onClick={() => followTrack(t, 0)}>
                      <b>{t.name}</b>
                      <span>
                        {Math.round(t.km)} km{t.km > TRACK_PART_KM ? `, followed ${TRACK_PART_KM} km at a time` : ''}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <h3>Routes</h3>
            {savedRoutes.length === 0 && <p className="muted">No saved routes. Use Save next to a route's distance.</p>}
            <ul className="saved-list">
              {savedRoutes.map((r) => (
                <li key={r.id}>
                  <button className="row" onClick={() => openRoute(r)}>
                    <b>{r.name}</b>
                    <span>
                      {Math.round(r.km)} km · {fmtTime(r.hours)} · {r.mode === 'round' ? 'round trip' : 'A to B'} ·{' '}
                      {new Date(r.savedAt).toLocaleDateString()}
                    </span>
                  </button>
                  <button className="del start" onClick={() => gpxOfSaved(r)}>
                    GPX
                  </button>
                  <button className="del" onClick={() => deleteRoute(r.id)} aria-label={`Delete ${r.name}`}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>

            <h3>Places</h3>
            {savedPlaces.length === 0 && <p className="muted">No saved places. Tap the map and choose Save place.</p>}
            <ul className="saved-list">
              {savedPlaces.map((x) => (
                <li key={x.id}>
                  <button
                    className="row"
                    onClick={() => {
                      pickDestination(x);
                      setShowSaved(false);
                    }}
                  >
                    <b>{x.name}</b>
                    <span>{x.detail || 'Ride to here'}</span>
                  </button>
                  <button
                    className="del start"
                    onClick={() => {
                      setStart(x.point);
                      setStartIsGps(false);
                      setStartIsDefault(false);
                      setShowSaved(false);
                    }}
                  >
                    Start here
                  </button>
                  <button className="del" onClick={() => deletePlace(x.id)} aria-label={`Delete ${x.name}`}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {naming && (
        <div className="dialog-back" onClick={() => setNaming(null)}>
          <form
            className="dialog"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              confirmNaming();
            }}
          >
            <label>
              {naming.kind === 'route' ? 'Name this route' : 'Name this place'}
              <input
                autoFocus
                maxLength={60}
                value={naming.name}
                onChange={(e) => setNaming({ ...naming, name: e.target.value })}
              />
            </label>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => setNaming(null)}>
                Cancel
              </button>
              <button type="submit" className="primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
