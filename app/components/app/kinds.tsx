// The kinds of stops along a route: the toggle groups, their colours and icons, and their names (moved out of App.tsx).
import type { ReactNode } from 'react';
import type { GpxStop } from '@/lib/gpx';
import { t } from '@/lib/i18n';
import type { Route } from './types';

// What the rider can switch on along the route, and which data kinds each covers.
export const GROUPS: { key: string; label: string; color: string; kinds: string[] }[] = [
  { key: 'fuel', label: 'Fuel stations', color: '#ffd23f', kinds: ['fuel'] },
  { key: 'fire', label: 'Fireplaces', color: '#e5383b', kinds: ['fire', 'laavu', 'hut'] },
  { key: 'sights', label: 'Sights', color: '#2fbf71', kinds: ['view', 'tower', 'waterfall', 'sight', 'castle', 'ruin', 'museum', 'mill', 'nature', 'monument'] },
  { key: 'cafe', label: 'Eat', color: '#b28dff', kinds: ['cafe', 'food'] },
  { key: 'maker', label: 'Wine, beer, cider', color: '#ff7eb6', kinds: ['maker'] },
  { key: 'camera', label: 'Cameras', color: '#ffffff', kinds: ['camera'] },
];
const KIND_LABEL: Record<string, string> = {
  'ev-works': 'Road works',
  'ev-closed': 'Road closed',
  'ev-accident': 'Accident',
  'ev-hazard': 'Hazard on the road',
  'ev-jam': 'Queue or slow traffic',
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
export const groupOf = (kind: string) => GROUPS.find((g) => g.kinds.includes(kind))?.key ?? '';
// The name of a kind of stop in the rider's language (nothing for a kind not listed).
export const kindLabel = (kind: string): string => KIND_LABEL[kind] && t(KIND_LABEL[kind]);

// Icons for the stop toggles on the right edge.
export const GROUP_ICON: Record<string, ReactNode> = {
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

// What goes into the GPX as named stops: planned fuel, and stops the rider added.
export function gpxStops(route: Route): GpxStop[] {
  const fuel = (route.fuel?.stops ?? []).map((f) => ({ name: t('Fuel: {name}', { name: f.name || t('station') }), lon: f.lon, lat: f.lat, alongKm: f.alongKm }));
  const own = (route.stops ?? [])
    .filter((s) => !fuel.some((f) => f.lon === s.lon && f.lat === s.lat))
    .map((s) => ({ name: s.name || kindLabel(s.kind) || t('A stop'), lon: s.lon, lat: s.lat, alongKm: s.alongKm }));
  return [...fuel, ...own].sort((a, b) => a.alongKm - b.alongKm);
}

// Sights carry their own names in other languages (Wikidata, lib/pois.ts): shown in the
// rider's language, with the name on the spot kept as `local` for the card and the signs.
// Safe to run again, as when the language changes: it always starts from the local name.
export function localizeRoute(r: Route | null, lang: string): Route | null {
  if (!r?.pois?.some((p) => p.names)) return r;
  return {
    ...r,
    pois: r.pois.map((p) => {
      if (!p.names) return p;
      const local = p.local ?? p.name;
      const here = p.names[lang];
      return here && here !== local ? { ...p, name: here, local } : { ...p, name: local, local: undefined };
    }),
  };
}
