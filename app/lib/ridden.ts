// The rider's own ridden roads, from their recorded rides: how many times each
// road has been ridden, and how much of each ride was road never ridden before.
// Only ever about one rider, from their own recordings. No engine, no map data:
// two passes count as the same road when they run within about 30 m.

const STRIDE = 5; // as in rideLog: lon, lat, seconds, km/h, height
const CELL_M = 25; // grid cell; a pass covers its cell and the eight around it
const STEP_M = 10; // the line is walked in steps of this length
// Within one ride, a cell counts as already ridden once this much riding lies between (out and back).
// Short, so the way back of an out-and-back is not new road; hairpins closer than ~30 m may count as ridden.
const OWN_GAP_M = 150;

export type RideIn = { id: string; startedAt: string; pts: number[] };
export type RiddenFeature = { type: 'Feature'; properties: { n: number }; geometry: { type: 'LineString'; coordinates: [number, number][] } };
export type RiddenResult = {
  features: RiddenFeature[];
  rides: number;
  km: number; // all riding
  uniqueKm: number; // different road
  newKm: Record<string, number>; // per ride: road not ridden on an earlier ride (or earlier in the same ride)
  maxN: number;
};

const DLAT = CELL_M / 110570;
const rowOf = (lat: number) => Math.floor(lat / DLAT);
const dlonOf = (row: number) => CELL_M / (111320 * Math.max(0.05, Math.cos(((row + 0.5) * DLAT * Math.PI) / 180)));
const cellOf = (lon: number, lat: number) => {
  const r = rowOf(lat);
  return r * 1e7 + Math.floor(lon / dlonOf(r)) + 5e6; // one number per cell (fine to beyond ±80° and the whole lon range)
};
const around = (cell: number) => {
  const r = Math.floor(cell / 1e7);
  const c = cell - r * 1e7;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) out.push((r + dr) * 1e7 + c + dc);
  return out;
};
const metres = (a: [number, number], b: [number, number]) => {
  const k = Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180)) * 111320;
  return Math.hypot((b[0] - a[0]) * k, (b[1] - a[1]) * 110570);
};

type Sample = { p: [number, number]; cell: number; seg: number }; // seg: index of the recorded point it follows

// Points every STEP_M along the recorded line; vertices are kept so the drawn line keeps its shape.
function walk(pts: number[]): Sample[] {
  const out: Sample[] = [];
  const n = pts.length / STRIDE;
  for (let i = 0; i < n; i++) {
    const p: [number, number] = [pts[i * STRIDE], pts[i * STRIDE + 1]];
    out.push({ p, cell: cellOf(p[0], p[1]), seg: i });
    if (i === n - 1) break;
    const q: [number, number] = [pts[(i + 1) * STRIDE], pts[(i + 1) * STRIDE + 1]];
    const d = metres(p, q);
    // a jump over 2 km (lost GPS, a ferry) is not road: no samples across it
    if (d > 2000) continue;
    for (let s = STEP_M; s < d; s += STEP_M) {
      const f = s / d;
      const x: [number, number] = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
      out.push({ p: x, cell: cellOf(x[0], x[1]), seg: -1 });
    }
  }
  return out;
}

export function riddenRoads(rides: RideIn[]): RiddenResult {
  const order = [...rides].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const walks = order.map((r) => walk(r.pts));

  // 1. how many rides passed each cell (a ride covers its cells and their neighbours, once)
  const times = new Map<number, number>();
  for (const w of walks) {
    const mine = new Set<number>();
    for (const s of w) for (const c of around(s.cell)) mine.add(c);
    for (const c of mine) times.set(c, (times.get(c) ?? 0) + 1);
  }

  // 2. per ride, in the order ridden: new road, and the line to draw where no earlier ride drew it
  const seen = new Set<number>(); // cells (with neighbours) of every earlier ride
  const newKm: Record<string, number> = {};
  const features: RiddenFeature[] = [];
  let km = 0;
  let uniqueKm = 0;
  let maxN = 0;
  order.forEach((ride, k) => {
    const w = walks[k];
    const own = new Set<number>(); // this ride's cells, added once they are OWN_GAP_M behind
    const queue: { cell: number; at: number }[] = [];
    let along = 0;
    let fresh = 0;
    const cur: { piece: { n: number; line: [number, number][] } | null } = { piece: null };
    const close = () => {
      const p = cur.piece;
      if (p && p.line.length > 1) features.push({ type: 'Feature', properties: { n: p.n }, geometry: { type: 'LineString', coordinates: p.line } });
      cur.piece = null;
    };
    for (let i = 0; i < w.length; i++) {
      const s = w[i];
      const step = i ? metres(w[i - 1].p, s.p) : 0;
      const jump = step > 2000;
      if (!jump) along += step;
      while (queue.length && along - queue[0].at >= OWN_GAP_M) for (const c of around(queue.shift()!.cell)) own.add(c);
      queue.push({ cell: s.cell, at: along });
      if (jump) close();
      else if (i) {
        km += step;
        if (!seen.has(s.cell) && !own.has(s.cell)) fresh += step;
      }
      // drawing: only road no earlier ride has drawn; consecutive samples with one count form one line
      const drawn = seen.has(s.cell) || own.has(s.cell); // the way back of an out-and-back is drawn once
      const n = times.get(s.cell) ?? 1;
      if (drawn || jump) {
        close();
        continue;
      }
      if (n > maxN) maxN = n;
      if (!cur.piece || cur.piece.n !== n) {
        const before = cur.piece;
        const prev = before ? before.line[before.line.length - 1] : undefined;
        close();
        cur.piece = { n, line: prev ? [prev] : [] };
      }
      const piece = cur.piece;
      // keep the recorded points and the first/last sample of a piece; plain samples on a straight add nothing
      const next = w[i + 1];
      const keep = piece.line.length === 0 || s.seg >= 0 || !next || seen.has(next.cell) || (times.get(next.cell) ?? 1) !== n;
      if (keep) piece.line.push([+s.p[0].toFixed(5), +s.p[1].toFixed(5)]);
    }
    close();
    newKm[ride.id] = Math.round(fresh / 100) / 10;
    uniqueKm += fresh;
    for (const s of w) for (const c of around(s.cell)) seen.add(c);
  });

  return { features, rides: order.length, km: Math.round(km / 100) / 10, uniqueKm: Math.round(uniqueKm / 100) / 10, newKm, maxN };
}
