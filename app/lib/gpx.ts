// GPX export for other navigation apps and GPS units.

type LonLat = [number, number];

const esc = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

const kmBetween = (a: LonLat, b: LonLat) => {
  const x = (b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180) * 111.32;
  const y = (b[1] - a[1]) * 110.57;
  return Math.hypot(x, y);
};

// Up to `max` points along the route, start and end included. They start
// evenly spread by distance, then each moves within its own stretch to the
// straightest spot nearby: a point in a junction or a roundabout makes the
// receiving app snap it to the wrong arm and ask for a U-turn.
export function spread(coords: LonLat[], max: number): LonLat[] {
  return spreadIndex(coords, max).map((k) => coords[k]);
}

// The same, as positions in `coords`.
export function spreadIndex(coords: LonLat[], max: number): number[] {
  if (coords.length <= max) return coords.map((_, k) => k);
  const last = coords.length - 1;
  const along = [0];
  for (let i = 1; i <= last; i++) along.push(along[i - 1] + kmBetween(coords[i - 1], coords[i]));
  const total = along[last];

  // turned[i]: degrees of heading change summed over vertices 1..i
  const heading = (a: LonLat, b: LonLat) =>
    Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * (180 / Math.PI);
  const turned = [0];
  for (let i = 1; i <= last; i++) {
    let d = 0;
    if (i < last && along[i] > along[i - 1] && along[i + 1] > along[i]) {
      d = Math.abs(heading(coords[i], coords[i + 1]) - heading(coords[i - 1], coords[i]));
      if (d > 180) d = 360 - d;
    }
    turned.push(turned[i - 1] + d);
  }
  // heading change within 150 m either side of vertex i
  const bendiness = (i: number) => {
    let a = i;
    let b = i;
    while (a > 0 && along[i] - along[a - 1] <= 0.15) a--;
    while (b < last && along[b + 1] - along[i] <= 0.15) b++;
    return turned[b] - turned[Math.max(0, a - 1)];
  };

  const gap = total / (max - 1);
  const picks = [0];
  let i = 0;
  for (let n = 1; n < max - 1; n++) {
    const target = gap * n;
    while (i < last && along[i] < target - gap * 0.3) i++;
    let best = -1;
    let bestScore = Infinity;
    for (let j = i; j < last && along[j] <= target + gap * 0.3; j++) {
      // a small pull toward the even spot, so straight roads keep even spacing
      const score = bendiness(j) + (Math.abs(along[j] - target) / gap) * 5;
      if (score < bestScore) {
        bestScore = score;
        best = j;
      }
    }
    if (best > picks[picks.length - 1]) picks.push(best);
  }
  picks.push(last);
  return picks;
}

// The file carries the route twice, and each app takes the form it supports:
//  - a track with every point, followed exactly as drawn;
//  - a route of at most 50 points, for apps that only import routes and
//    calculate the road between the points themselves. BMW Motorrad
//    Connected is one: it imports 50 waypoints at most, each a must-visit.
//
// Stops (fuel, sights the rider added) go in twice as well: as named points
// of the route, at the spot where the line reaches them, and as separate
// waypoints at their real position.
export type GpxStop = { name: string; lon: number; lat: number; alongKm: number };
export function toGpx(name: string, coords: LonLat[], stops: GpxStop[] = []): string {
  const at = ([lon, lat]: LonLat) => `lat="${lat.toFixed(5)}" lon="${lon.toFixed(5)}"`;
  const along = [0];
  for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + kmBetween(coords[i - 1], coords[i]));
  const named = stops.slice(0, 20).map((s) => {
    let k = 0;
    while (k < coords.length - 1 && along[k] < s.alongKm) k++;
    return { k, name: s.name };
  });
  // Shaping points that would sit right beside a stop are dropped: the stop does their job.
  const gap = along[along.length - 1] / 50;
  const shape = spreadIndex(coords, 50 - named.length)
    .filter((k) => k === 0 || k === coords.length - 1 || !named.some((n) => Math.abs(along[n.k] - along[k]) < gap * 0.4))
    .map((k) => ({ k, name: '' }));
  let n = 0;
  const rte = [...shape, ...named]
    .sort((a, b) => a.k - b.k)
    .map((x) => `<rtept ${at(coords[x.k])}><name>${x.name ? esc(x.name) : ++n}</name></rtept>`)
    .join('\n');
  const wpt = stops.map((s) => `<wpt ${at([s.lon, s.lat])}><name>${esc(s.name)}</name></wpt>\n`).join('');
  const trk = coords.map((c) => `<trkpt ${at(c)}/>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="MotoNav" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${esc(name)}</name><time>${new Date().toISOString()}</time></metadata>
${wpt}<rte><name>${esc(name)}</name>
${rte}
</rte>
<trk><name>${esc(name)}</name><trkseg>
${trk}
</trkseg></trk>
</gpx>
`;
}

// On a phone this opens the share sheet, so the file can go straight to
// another app; elsewhere it downloads.
export async function exportGpx(name: string, coords: LonLat[], stops: GpxStop[] = []) {
  const safe = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'route';
  const file = new File([toGpx(name, coords, stops)], `${safe}.gpx`, { type: 'application/gpx+xml' });
  if (/Android|iPhone|iPad/i.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return; // rider closed the share sheet
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// --- reading a GPX file (browser) ---
export type GpxTrack = { name: string; km: number; coords: LonLat[] };

// Every track and route in the file, each as one line. A track's segments are
// joined in order. Lines under 1 km (stray points) are left out.
export function parseGpx(text: string, fileName: string): GpxTrack[] {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const line = (pts: Iterable<Element>) => {
    const coords: LonLat[] = [];
    for (const p of pts) {
      const lon = Number(p.getAttribute('lon'));
      const lat = Number(p.getAttribute('lat'));
      if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) coords.push([lon, lat]);
    }
    return coords;
  };
  const out: GpxTrack[] = [];
  const add = (el: Element, pts: string, n: number) => {
    const coords = line(el.querySelectorAll(pts));
    let km = 0;
    for (let i = 1; i < coords.length; i++) km += kmBetween(coords[i - 1], coords[i]);
    if (km < 1) return;
    const name = (el.querySelector(':scope > name')?.textContent ?? '').trim().slice(0, 80) || `${fileName.replace(/\.gpx$/i, '')} ${n}`;
    out.push({ name, km, coords });
  };
  doc.querySelectorAll('trk').forEach((el, n) => add(el, 'trkpt', n + 1));
  doc.querySelectorAll('rte').forEach((el, n) => add(el, 'rtept', n + 1));
  return out;
}

// Trans Euro Trail asked for this (their mail of 2026-12-08): copies of their
// tracks that riders recorded or re-made, and old files, send traffic where
// the trail can no longer take it. A file that names the trail is opened only
// when it carries the copyright note their current downloads have:
//   <metadata><copyright author="Trans Euro Trail CIC">
// Not every official file has that note yet (Finland's of 2026-11 does not):
// those are known by their track names, "TET_FIN-01_20261107", country, part
// and the day the file was made. The day sets no limit: some official files
// have stood unchanged for years (their mail of 2026-12-09).
// Returns what to tell the rider, or '' when the file is fine.
const OFFICIAL_TRACK = /^TET_[A-Z]{1,3}-\d{1,3}[A-Z]?_\d{8}$/;
const currentOfficial = (name: string) => OFFICIAL_TRACK.test(name.trim());
const TRAIL_NAME = /(^|[^a-z])tet([^a-z]|$)|trans[\s_-]*euro[\s_-]*trail/i;
export function gpxRefused(text: string, fileName: string): string {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) return '';
  const names = [fileName, ...[...doc.querySelectorAll('metadata > name, trk > name, rte > name')].map((el) => el.textContent ?? '')];
  if (!names.some((n) => TRAIL_NAME.test(n))) return '';
  const owner = doc.querySelector('metadata > copyright')?.getAttribute('author') ?? '';
  if (/^trans euro trail cic$/i.test(owner.trim())) return '';
  const tracks = [...doc.querySelectorAll('trk > name, rte > name')].map((el) => el.textContent ?? '').filter((n) => TRAIL_NAME.test(n));
  if (tracks.length && tracks.every(currentOfficial) && !TRAIL_NAME.test(fileName) && !TRAIL_NAME.test(doc.querySelector('metadata > name')?.textContent ?? '')) return '';
  return 'This file names the Trans Euro Trail® but is not a current official download, so it is not opened here: old and copied tracks send riders where the trail no longer goes. Get the latest GPX at transeurotrail.org and open that one.';
}

// The names of the file's waypoints: all a file without a line has to say
// (a trail's "closed until spring" notice, for one).
export function gpxWaypointNames(text: string): string[] {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const names = [...doc.querySelectorAll('wpt > name')].map((el) => (el.textContent ?? '').trim().slice(0, 120)).filter(Boolean);
  return [...new Set(names)].slice(0, 3);
}

// The part of a line between two distances along it.
export function sliceKm(coords: LonLat[], fromKm: number, toKm: number): LonLat[] {
  const out: LonLat[] = [];
  let at = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i) at += kmBetween(coords[i - 1], coords[i]);
    if (at >= fromKm && at <= toKm) out.push(coords[i]);
    if (at > toKm) break;
  }
  return out;
}
