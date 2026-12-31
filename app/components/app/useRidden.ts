// The rider's own ridden roads on the map, coloured by how many rides passed
// each road, and the new road per recorded ride (server: /api/rides/ridden, lib/ridden.ts).
import { useEffect, useState, type RefObject } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { readStored, store } from './util';

export type RiddenTotals = { rides: number; km: number; uniqueKm: number; newKm: Record<string, number>; maxN: number };

// 1 ride, 2–3, 4–9, 10 or more
export const RIDDEN_BANDS: { from: number; label: string; color: string }[] = [
  { from: 1, label: '1×', color: '#4aa3ff' },
  { from: 2, label: '2–3×', color: '#a77bff' },
  { from: 4, label: '4–9×', color: '#ff8a3d' },
  { from: 10, label: '10×+', color: '#ff3d6e' },
];

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

// `known`: the server knows who this is (signed in, or the one local rider without sign-in).
export function useRidden({ map, mapReady, recordings, known: signedIn }: { map: RefObject<maplibregl.Map | null>; mapReady: boolean; recordings: unknown[]; known: boolean }) {
  const [riddenOn, setOn] = useState<boolean>(() => readStored('motonav.ridden', { on: false }).on === true);
  const [ridden, setRidden] = useState<RiddenTotals | null>(null);
  const setRiddenOn = (on: boolean) => {
    store('motonav.ridden', { on });
    setOn(on);
  };

  // totals and new road per ride (small): whenever the list of rides changes
  const sentCount = recordings.length;
  useEffect(() => {
    if (!signedIn) return;
    const ctrl = new AbortController();
    fetch('/api/rides/ridden', { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setRidden(j))
      .catch(() => {});
    return () => ctrl.abort();
  }, [sentCount, signedIn]);

  // the lines, only while the layer is on
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady) return;
    if (!m.getSource('ridden')) {
      m.addSource('ridden', { type: 'geojson', data: EMPTY });
      const [b1, b2, b3, b4] = RIDDEN_BANDS;
      m.addLayer(
        {
          id: 'ridden',
          type: 'line',
          source: 'ridden',
          layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'n'] },
          paint: {
            'line-color': ['step', ['get', 'n'], b1.color, b2.from, b2.color, b3.from, b3.color, b4.from, b4.color],
            'line-width': ['interpolate', ['linear'], ['zoom'], 5, ['step', ['get', 'n'], 1.5, 4, 2.5], 12, ['step', ['get', 'n'], 3, 4, 5], 16, ['step', ['get', 'n'], 6, 4, 9]],
            'line-opacity': 0.85,
          },
        },
        m.getLayer('route-casing') ? 'route-casing' : undefined, // under the planned route
      );
    }
    const src = m.getSource('ridden') as maplibregl.GeoJSONSource;
    if (!riddenOn || !signedIn) {
      src.setData(EMPTY);
      return;
    }
    const ctrl = new AbortController();
    fetch('/api/rides/ridden?lines=1', { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) return;
        src.setData({ type: 'FeatureCollection', features: j.features });
        setRidden({ rides: j.rides, km: j.km, uniqueKm: j.uniqueKm, newKm: j.newKm, maxN: j.maxN });
      })
      .catch(() => {});
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riddenOn, mapReady, sentCount, signedIn]);

  return { riddenOn, setRiddenOn, ridden };
}
