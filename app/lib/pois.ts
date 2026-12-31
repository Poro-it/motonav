// Places along a route (fuel, fireplaces, viewpoints, cafes, cameras, sights)
// and the fuel plan for the rider's bike. The data files are produced by
// routing/export_pois.py; without them routes simply come back without stops.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

type LonLat = [number, number];
// lon, lat, kind, name, flag, rank (sights), in a big town, a sight's names in other languages (routing/sight_names.py)
type Row = [number, number, string, string, number, number?, number?, Record<string, string>?];
// Shown inside a big town too; everything else there is left out, so the
// places out on the road are the ones a rider finds.
const IN_TOWN_TOO = new Set(['fuel', 'camera', 'fire', 'laavu', 'hut']);

export type Poi = {
  kind: string;
  name: string;
  lon: number;
  lat: number;
  alongKm: number; // where on the route it is nearest
  offKm: number; // how far from the route
  open24?: boolean; // fuel only
  town?: boolean; // fuel only: inside a big town
  rank?: number; // sights: 1 local, 2 known, 3 famous
  names?: Record<string, string>; // sights: their own names in en/fi/et, where they differ (the app picks one)
};
export type FuelPlan = {
  stops: (Poi & { sinceLastKm: number })[];
  // Set when the bike cannot reach the next station inside its planning range.
  warning: string | null;
};

// How far off the route each kind is still worth showing.
const CORRIDOR: Record<string, number> = {
  camera: 0.05, // only cameras on the road itself
  fuel: 3,
  cafe: 1,
  food: 1,
  maker: 3,
  castle: 2,
  ruin: 2,
  museum: 2,
  mill: 2,
  nature: 2,
  monument: 1,
  fire: 2,
  laavu: 2,
  hut: 2,
  view: 2,
  tower: 2,
  waterfall: 2,
  sight: 2,
};
const MAX_CORRIDOR = 3;
const CELL = 0.05;

let grid: Map<string, Row[]> | null = null;
// fuel stations with the country of the file they came from
let fuel: { lon: number; lat: number; name: string; town: boolean; country: string }[] = [];
let loadedFiles = '';

// The data files on disk right now; a new or re-exported region is picked up
// without restarting the server.
function dataFiles() {
  const dir = join(process.cwd(), 'data');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^pois-.*\.json$/.test(f))
    .map((f) => join(dir, f));
}
const signature = (files: string[]) => files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('|');

function load(files: string[]) {
  const g = new Map<string, Row[]>();
  fuel = [];
  {
    for (const file of files) {
      const country = /pois-(.*)\.json$/.exec(file)?.[1] ?? '';
      try {
        for (const r of JSON.parse(readFileSync(file, 'utf8')) as Row[]) {
          if (r[2] === 'fuel') fuel.push({ lon: r[0], lat: r[1], name: r[3], town: r[6] === 1, country });
          const key = `${Math.floor(r[0] / CELL)},${Math.floor(r[1] / CELL)}`;
          let cell = g.get(key);
          if (!cell) g.set(key, (cell = []));
          cell.push(r);
        }
      } catch {
        /* a damaged file only costs the stops */
      }
    }
  }
  return g;
}

const km = (aLon: number, aLat: number, bLon: number, bLat: number) => {
  const x = (bLon - aLon) * Math.cos((aLat * Math.PI) / 180) * 111.32;
  const y = (bLat - aLat) * 110.57;
  return Math.hypot(x, y);
};

// Every fuel station in the loaded data: the places a long loop can turn at.
export function fuelStations(): { lon: number; lat: number; name: string; town: boolean; country: string }[] {
  const files = dataFiles();
  const sig = signature(files);
  if (!grid || sig !== loadedFiles) {
    grid = load(files);
    loadedFiles = sig;
  }
  return fuel;
}

export function poisAlong(coords: LonLat[]): Poi[] {
  const files = dataFiles();
  const sig = signature(files);
  if (!grid || sig !== loadedFiles) {
    grid = load(files);
    loadedFiles = sig;
  }
  if (!grid.size || coords.length < 2) return [];
  const best = new Map<Row, { alongKm: number; offKm: number }>();
  let along = 0;
  let lastChecked = -1;
  for (let i = 0; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    if (i) along += km(coords[i - 1][0], coords[i - 1][1], lon, lat);
    if (along - lastChecked < 0.03 && i < coords.length - 1) continue; // every 30 m is plenty
    lastChecked = along;
    const ry = Math.ceil(MAX_CORRIDOR / 5.5);
    const rx = Math.ceil(MAX_CORRIDOR / (5.5 * Math.cos((lat * Math.PI) / 180)));
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    for (let x = cx - rx; x <= cx + rx; x++) {
      for (let y = cy - ry; y <= cy + ry; y++) {
        for (const r of grid.get(`${x},${y}`) ?? []) {
          const d = km(lon, lat, r[0], r[1]);
          if (d > (CORRIDOR[r[2]] ?? 1)) continue;
          if (r[6] === 1 && !IN_TOWN_TOO.has(r[2])) continue;
          const b = best.get(r);
          if (!b || d < b.offKm) best.set(r, { alongKm: along, offKm: d });
        }
      }
    }
  }
  return [...best]
    .map(([r, b]) => ({
      kind: r[2],
      name: r[3],
      lon: r[0],
      lat: r[1],
      alongKm: Math.round(b.alongKm * 10) / 10,
      offKm: Math.round(b.offKm * 100) / 100,
      ...(r[2] === 'fuel' ? { open24: r[4] === 1, ...(r[6] === 1 ? { town: true } : {}) } : {}),
      ...(r[5] ? { rank: r[5] } : {}),
      ...(r[7] ? { names: r[7] } : {}),
    }))
    .sort((a, b) => a.alongKm - b.alongKm);
}

// Places of the given kinds within radiusKm of a point, nearest first.
export function poisNear(point: LonLat, radiusKm: number, kinds: string[], limit: number) {
  const files = dataFiles();
  const sig = signature(files);
  if (!grid || sig !== loadedFiles) {
    grid = load(files);
    loadedFiles = sig;
  }
  const want = new Set(kinds);
  const [lon, lat] = point;
  const ry = Math.ceil(radiusKm / 5.5);
  const rx = Math.ceil(radiusKm / (5.5 * Math.cos((lat * Math.PI) / 180)));
  const cx = Math.floor(lon / CELL);
  const cy = Math.floor(lat / CELL);
  const out: { kind: string; name: string; lon: number; lat: number; km: number; open24?: boolean }[] = [];
  for (let x = cx - rx; x <= cx + rx; x++) {
    for (let y = cy - ry; y <= cy + ry; y++) {
      for (const r of grid.get(`${x},${y}`) ?? []) {
        if (want.size && !want.has(r[2])) continue;
        const d = km(lon, lat, r[0], r[1]);
        if (d <= radiusKm)
          out.push({ kind: r[2], name: r[3], lon: r[0], lat: r[1], km: Math.round(d * 10) / 10, ...(r[2] === 'fuel' ? { open24: r[4] === 1 } : {}) });
      }
    }
  }
  return out.sort((a, b) => a.km - b.km).slice(0, limit);
}

// Fuel stops so the bike never goes further than `planKm` on one tank.
// `planKm` is already the rider's range minus the reserve; `fullKm` is the
// range to empty. The tank is full at the start, less the `usedKm` already
// ridden on it.
// `brands` are the rider's preferred chains (bonus card), lower case: one of
// those is chosen when there is any in the later 70 % of the tank's reach.
export function planFuel(
  pois: Poi[],
  totalKm: number,
  planKm: number,
  fullKm: number,
  usedKm = 0,
  fills: [number, number][] = [],
  brands: string[] = [],
): FuelPlan {
  const stations = pois.filter((p) => p.kind === 'fuel');
  const stops: FuelPlan['stops'] = [];
  let warning: string | null = null;
  let last = -usedKm;
  // Stations right at the roadside first; a detour only when there is none.
  const liked = (s: Poi) => brands.some((b) => s.name.toLowerCase().includes(b));
  const pick = (from: number, to: number, only: (s: Poi) => boolean = () => true) => {
    for (const reach of [0.3, 1, 3]) {
      const c = stations.filter((s) => s.alongKm > from && s.alongKm <= to && s.offKm <= reach && only(s));
      if (c.length) return c[c.length - 1]; // the furthest one: fewest stops
    }
    return null;
  };
  // A station the route is sent through (the rider added it, or an earlier
  // pass of this plan chose it) is where the tank gets filled.
  const isFill = (s: Poi) => fills.some((f) => Math.abs(f[0] - s.lon) < 1e-4 && Math.abs(f[1] - s.lat) < 1e-4);
  for (let guard = 0; guard < 50 && totalKm - last > planKm; guard++) {
    const s =
      stations.find((x) => x.alongKm > last + 1 && x.alongKm <= last + planKm && isFill(x)) ??
      (brands.length ? pick(last + planKm * 0.3, last + planKm, liked) : null) ??
      pick(last + planKm * 0.5, last + planKm) ??
      pick(last + 5, last + planKm);
    if (s) {
      stops.push({ ...s, sinceLastKm: Math.round(s.alongKm - last) });
      last = s.alongKm;
      continue;
    }
    // Nothing inside the planning range: is there one before the tank is dry?
    const late = stations.find((x) => x.alongKm > last + planKm && x.alongKm <= last + fullKm);
    const at = Math.max(0, Math.round(last));
    if (late) {
      warning = `Fuel is tight: ${Math.round(late.alongKm - last)} km between stations after km ${at}, into your reserve.`;
      stops.push({ ...late, sinceLastKm: Math.round(late.alongKm - last) });
      last = late.alongKm;
    } else {
      warning = `No fuel station on this route within range after km ${at}. Do not ride it without extra fuel.`;
      break;
    }
  }
  return { stops, warning };
}
