// The next turn drawn on the map while riding (useRide.ts):
// - an arrow lying on the road through the junction, in along the road the rider is on and out
//   along the road to take. The map turns with the bike, so the arrow points the way to lean;
// - a round badge with the banner's arrow beside the junction;
// - the next speed limit sign ahead, where the limit changes.
// Redrawn only when the turn or the limit ahead changes, not at every position.
import * as maplibregl from 'maplibre-gl';
import { bearing, pointAt, type LonLat } from '@/lib/nav';

// The banner's arrow angles, by GraphHopper sign (RideScreen.tsx draws the same).
export const TURN_ANGLE: Record<number, number> = { [-98]: 180, [-8]: 180, 8: 180, [-7]: -30, 7: 30, [-3]: -135, [-2]: -90, [-1]: -45, 1: 45, 2: 90, 3: 135 };

// long enough to read at the zoom of a fast road: shorter, it shrinks to a few pixels
const BEFORE_KM = 0.06; // the arrow starts this far before the junction
const AFTER_KM = 0.045; // and ends this far after it
const SHOW_LIMIT_KM = 2; // a limit change further ahead than this is not drawn yet

function turnSvg(sign: number, exit?: number) {
  if (sign === 6)
    return `<svg viewBox="0 0 48 48" width="30" height="30" fill="none" stroke="currentColor" stroke-width="4" aria-hidden="true"><circle cx="24" cy="24" r="15"/><text x="24" y="31" text-anchor="middle" font-size="19" font-weight="700" fill="currentColor" stroke="none">${exit ?? ''}</text></svg>`;
  return `<svg viewBox="0 0 48 48" width="30" height="30" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="rotate(${TURN_ANGLE[sign] ?? 0} 24 24)"><path d="M24 41V9M11 22L24 9l13 13"/></g></svg>`;
}

// The route between two distances along it, ends included.
function cut(coords: LonLat[], along: number[], fromKm: number, toKm: number): LonLat[] {
  const out: LonLat[] = [pointAt(coords, along, fromKm).point];
  for (let i = 0; i < coords.length; i++) if (along[i] > fromKm && along[i] < toKm) out.push(coords[i]);
  out.push(pointAt(coords, along, toKm).point);
  return out;
}

const SRC = 'turn-arrow';
const HEAD = 'turn-arrow-head';
// A filled arrowhead, drawn once into the map's images: white with a dark edge, like the arrow's line.
function addHead(m: maplibregl.Map) {
  if (m.hasImage(HEAD)) return;
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (!g) return;
  g.beginPath();
  g.moveTo(size / 2, 4);
  g.lineTo(size - 6, size - 8);
  g.lineTo(6, size - 8);
  g.closePath();
  g.lineJoin = 'round';
  g.lineWidth = 6;
  g.strokeStyle = '#0b1220';
  g.stroke();
  g.fillStyle = '#ffffff';
  g.fill();
  m.addImage(HEAD, g.getImageData(0, 0, size, size), { pixelRatio: 2 });
}
function ensure(m: maplibregl.Map) {
  if (m.getSource(SRC)) return;
  addHead(m);
  m.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // as wide as the route line and a little more, so it reads as lying on the same road
  const width = (k: number) => ['interpolate', ['exponential', 2], ['zoom'], 12, 6 * k, 15, 12 * k, 17, 17 * k, 22, 100 * k] as unknown as number;
  m.addLayer({ id: 'turn-arrow-casing', type: 'line', source: SRC, filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0b1220', 'line-width': width(1.35) } });
  m.addLayer({ id: 'turn-arrow', type: 'line', source: SRC, filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': width(1) } });
  m.addLayer({
    id: 'turn-arrow-head',
    type: 'symbol',
    source: SRC,
    filter: ['==', ['geometry-type'], 'Point'],
    layout: {
      'icon-image': HEAD,
      'icon-size': ['interpolate', ['exponential', 2], ['zoom'], 12, 0.6, 15, 1.1, 17, 1.6, 22, 9],
      'icon-rotate': ['get', 'b'],
      'icon-rotation-alignment': 'map',
      'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
}

export function createTurnMarks() {
  let key = '';
  let badge: maplibregl.Marker | null = null;
  let sign: maplibregl.Marker | null = null;
  const clear = (m: maplibregl.Map | null) => {
    key = '';
    badge?.remove();
    sign?.remove();
    badge = sign = null;
    (m?.getSource(SRC) as maplibregl.GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: [] });
  };
  return {
    clear,
    // turn: the next turn as a step index along the route, or null; limit: the next change ahead
    show(
      m: maplibregl.Map,
      coords: LonLat[],
      along: number[],
      turn: { n: number; at: number; sign: number; exit?: number } | null,
      limitAhead: { km: number; kmh: number } | null,
    ) {
      // a new plan (a way back after leaving the route) has new points: its length is part of the key
      const k = `${coords.length}|${turn ? `${turn.n}:${turn.at}:${turn.sign}` : '-'}|${limitAhead ? `${limitAhead.km.toFixed(3)}:${limitAhead.kmh}` : '-'}`;
      if (k === key) return;
      key = k;
      ensure(m);
      type Feature = { type: 'Feature'; properties: { b?: number }; geometry: { type: 'LineString'; coordinates: LonLat[] } | { type: 'Point'; coordinates: LonLat } };
      const features: Feature[] = [];
      badge?.remove();
      badge = null;
      // arriving is the flag of the destination, not a turn: no arrow
      if (turn && turn.sign !== 4) {
        const atKm = along[Math.min(turn.at, along.length - 1)];
        const line = cut(coords, along, Math.max(0, atKm - BEFORE_KM), Math.min(along[along.length - 1], atKm + AFTER_KM));
        if (line.length >= 2) {
          const end = line[line.length - 1];
          features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });
          features.push({ type: 'Feature', properties: { b: bearing(line[line.length - 2], end) }, geometry: { type: 'Point', coordinates: end } });
        }
        const el = document.createElement('div');
        el.className = 'turn-badge';
        el.innerHTML = turnSvg(turn.sign, turn.exit);
        badge = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -14] }).setLngLat(coords[Math.min(turn.at, coords.length - 1)]).addTo(m);
      }
      (m.getSource(SRC) as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features } as Parameters<maplibregl.GeoJSONSource['setData']>[0]);
      sign?.remove();
      sign = null;
      if (limitAhead) {
        const el = document.createElement('div');
        el.className = 'limit-sign';
        el.textContent = String(limitAhead.kmh);
        el.setAttribute('aria-hidden', 'true');
        sign = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(pointAt(coords, along, limitAhead.km).point).addTo(m);
      }
    },
  };
}

// The first place ahead (within SHOW_LIMIT_KM) where the signed limit changes from the one here.
export function nextLimit(limits: [number, number, number][] | undefined, km: number, here: number | null) {
  if (!limits?.length) return null;
  for (const [from, , kmh] of limits) {
    if (from <= km) continue;
    if (from - km > SHOW_LIMIT_KM) return null;
    if (kmh !== here) return { km: from, kmh };
  }
  return null;
}
