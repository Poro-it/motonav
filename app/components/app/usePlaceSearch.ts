// Places for a search box: typed coordinates, the map's own towns, then addresses from Photon, asked by our server (/api/address).
import { useEffect, useState } from 'react';
import { t } from '@/lib/i18n';
import type { LonLat, Place } from './types';
import { parseLatLon } from './util';

export function usePlaceSearch(query: string, near: LonLat | null) {
  const [places, setPlaces] = useState<Place[]>([]);
  const nearKey = near ? `&lat=${near[1].toFixed(2)}&lon=${near[0].toFixed(2)}` : '';
  useEffect(() => {
    const q = query.trim();
    const typed = parseLatLon(q);
    if (typed) {
      setPlaces([{ name: `${typed[1].toFixed(5)}, ${typed[0].toFixed(5)}`, detail: t('Coordinates'), point: typed }]);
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
          detail: t('From the map'),
          point: [x.lon, x.lat],
        }));
        setPlaces(local);
      } catch {
        /* typing on; the next keystroke retries */
      }
      try {
        // addresses come through our own server: the outside search never sees the rider
        const res = await fetch(`/api/address?q=${encodeURIComponent(q)}${nearKey}`, {
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(6000)]),
        });
        const remote: Place[] = ((await res.json()) as { name: string; detail: string; lon: number; lat: number }[]).map((x) => ({
          name: x.name,
          detail: x.detail,
          point: [x.lon, x.lat],
        }));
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
