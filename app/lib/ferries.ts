// Car ferries with a timetable, and the boats a planned route takes.
// The data files come from routing/export_ferries.py; without them a route
// simply comes back without boat times.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

type LonLat = [number, number];
type Port = { name: string; lon: number; lat: number };
type Line = {
  name: string;
  operator: string;
  minutes: number;
  ports: [Port, Port];
  patterns: number[][];
  days: [Record<string, number>, Record<string, number>];
};

// One crossing on a route, with what the rider's screen needs to work out
// the clock times for any day and start time.
export type FerryLeg = {
  from: string;
  to: string;
  operator: string;
  // minutes on the boat
  minutes: number;
  // riding hours from the start to the port, boats and waiting not counted
  rideH: number;
  alongKm: number;
  // departures as minutes after midnight, by day (yyyymmdd), for the days ahead
  sailings: Record<string, number[]>;
  // the last day the timetable is known for
  until: string;
};

let lines: Line[] = [];
let loaded = '';

function all(): Line[] {
  const dir = join(process.cwd(), 'data');
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^ferries-.*\.json$/.test(f))
        .map((f) => join(dir, f))
    : [];
  const sig = files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('|');
  if (sig !== loaded) {
    lines = [];
    for (const f of files) {
      try {
        lines.push(...(JSON.parse(readFileSync(f, 'utf8')).lines as Line[]));
      } catch {
        /* a damaged file only costs the boat times */
      }
    }
    loaded = sig;
  }
  return lines;
}

const km = (a: LonLat, b: LonLat) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * 111.32, (b[1] - a[1]) * 110.57);
const NEAR_KM = 1.2;
const DAYS_AHEAD = 60;

const day = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

// The timetabled boats a route takes, in riding order. A crossing is a piece
// of the route that leaves one port of a line and reaches the other about
// straight over the water.
export function ferriesOn(route: { coords: LonLat[]; km: number; hours: number }): FerryLeg[] {
  const list = all();
  if (!list.length || route.coords.length < 2) return [];
  const c = route.coords;
  const along = [0];
  for (let i = 1; i < c.length; i++) along.push(along[i - 1] + km(c[i - 1], c[i]));

  type Found = { line: Line; dir: 0 | 1; from: number; to: number };
  const found: Found[] = [];
  for (const line of list) {
    const ports = line.ports.map((p) => [p.lon, p.lat] as LonLat);
    const water = km(ports[0], ports[1]);
    // the last route point near each port, while the route has not left it
    let at: { port: number; i: number } | null = null;
    for (let i = 0; i < c.length; i++) {
      const near = km(c[i], ports[0]) <= NEAR_KM ? 0 : km(c[i], ports[1]) <= NEAR_KM ? 1 : -1;
      if (near < 0) continue;
      if (at && at.port !== near && along[i] - along[at.i] <= water * 1.5 + 2 * NEAR_KM) {
        found.push({ line, dir: at.port as 0 | 1, from: at.i, to: i });
        // skip the rest of the arrival port
        while (i + 1 < c.length && km(c[i + 1], ports[near]) <= NEAR_KM) i++;
        at = { port: near, i };
        continue;
      }
      at = { port: near, i };
    }
  }
  if (!found.length) return [];
  found.sort((a, b) => a.from - b.from);

  // Riding time is spread evenly over the road km; the engine's own time for
  // the water is taken as the timetable's.
  const boatKm = found.reduce((sum, f) => sum + along[f.to] - along[f.from], 0);
  const boatH = found.reduce((sum, f) => sum + f.line.minutes / 60, 0);
  const roadKm = Math.max(1, along[along.length - 1] - boatKm);
  const roadH = Math.max(0.1, route.hours - boatH);
  const today = new Date();
  let before = 0; // boat km ridden before this crossing
  return found.map((f) => {
    const sailings: Record<string, number[]> = {};
    let until = '';
    for (let n = -1; n < DAYS_AHEAD; n++) {
      const d = day(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
      const p = f.line.days[f.dir][d];
      if (p != null) {
        sailings[d] = f.line.patterns[p];
        until = d;
      }
    }
    const leg: FerryLeg = {
      from: f.line.ports[f.dir].name,
      to: f.line.ports[1 - f.dir].name,
      operator: f.line.operator,
      minutes: f.line.minutes,
      rideH: Math.round(((along[f.from] - before) / roadKm) * roadH * 100) / 100,
      alongKm: Math.round(along[f.from] * 10) / 10,
      sailings,
      until,
    };
    before += along[f.to] - along[f.from];
    return leg;
  });
}
