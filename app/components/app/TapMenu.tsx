// The menu for a tapped point on the map, with a photo of the spot when there is one (moved out of App.tsx).
import { useEffect, useState } from 'react';
import { t } from '@/lib/i18n';
import type { LonLat, Naming, Place } from './types';

export type TapPhoto = { title: string; src: string; w: number; h: number; by: string; lic: string; page: string };

// Photos of a spot (Wikimedia Commons, through our server). With a place's name
// (a sight, a cafe) the server puts photos that name it first.
export function usePlacePhotos(lon: number | null, lat: number | null, name = '') {
  const [photos, setPhotos] = useState<TapPhoto[]>([]);
  useEffect(() => {
    setPhotos([]);
    if (lon == null || lat == null) return;
    const ctrl = new AbortController();
    const q = new URLSearchParams({ lon: lon.toFixed(5), lat: lat.toFixed(5) });
    if (name) q.set('name', name);
    fetch(`/api/photo?${q}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => Array.isArray(list) && setPhotos(list))
      .catch(() => {});
    return () => ctrl.abort();
  }, [lon, lat, name]);
  return photos;
}

// The address of the tapped spot (Photon, through our server: /api/address/at). Null until it answers, or when there is none.
type AddressAt = { name: string; detail: string; near: boolean };
function useTapAddress(tapped: LonLat) {
  const [lon, lat] = tapped;
  const key = `${lon.toFixed(5)},${lat.toFixed(5)}`;
  // kept with the point it belongs to, so a new tap never shows the last spot's address
  const [found, setFound] = useState<{ key: string; a: AddressAt } | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/address/at?lon=${lon.toFixed(5)}&lat=${lat.toFixed(5)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => a && typeof a.name === 'string' && setFound({ key, a }))
      .catch(() => {});
    return () => ctrl.abort();
  }, [lon, lat, key]);
  return found?.key === key ? found.a : null;
}

// Photos of the tapped spot.
export function useTapPhotos(tapped: LonLat | null) {
  return usePlacePhotos(tapped ? tapped[0] : null, tapped ? tapped[1] : null);
}

export default function TapMenu({
  tapped,
  tappedPhotos,
  iron,
  startAt,
  setHomeAt,
  pickDestination,
  addPoint,
  setNaming,
  setTapped,
}: {
  tapped: LonLat;
  tappedPhotos: TapPhoto[];
  iron: string;
  startAt: (p: LonLat) => void;
  setHomeAt: (p: Place) => void;
  pickDestination: (p: Place) => void;
  addPoint: (p: Place) => void;
  setNaming: (n: Naming | null) => void;
  setTapped: (p: LonLat | null) => void;
}) {
  const address = useTapAddress(tapped);
  // the spot's address names it in the plan; only the nearest landmark, or none: "Point on map"
  const label = address && !address.near ? address.name : t('Point on map');
  const detail = address ? (address.near ? t('Near {name}', { name: [address.name, address.detail].filter(Boolean).join(', ') }) : address.detail) : '';
  return (
    <div className="tap-menu">
      {address && (
        <p className="tap-address" aria-live="polite">
          {address.near ? t('Near {name}', { name: address.name }) : address.name}
          {address.detail && <span>{address.detail}</span>}
        </p>
      )}
      {tappedPhotos[0] && (
        <figure className="tap-photo">
          <img src={tappedPhotos[0].src} alt={tappedPhotos[0].title} width={tappedPhotos[0].w} height={tappedPhotos[0].h} />
          <figcaption>
            <a href={tappedPhotos[0].page} target="_blank" rel="noreferrer">
              {tappedPhotos[0].by ? `${tappedPhotos[0].by}, ` : ''}
              {tappedPhotos[0].lic}, Wikimedia Commons
            </a>
          </figcaption>
        </figure>
      )}
      <button
        onClick={() => {
          startAt(tapped);
          setTapped(null);
        }}
      >
        {t('Start here')}
      </button>
      <button
        onClick={() => {
          pickDestination({ name: label, detail, point: tapped });
          setTapped(null);
        }}
      >
        {t('Ride to here')}
      </button>
      {!iron && (
        <button
          onClick={() => {
            addPoint({ name: label, detail, point: tapped });
            setTapped(null);
          }}
        >
          {t('Pass through here')}
        </button>
      )}
      <button
        className="ghost"
        onClick={() => {
          setNaming({ kind: 'place', name: address && !address.near ? address.name : '', point: tapped });
          setTapped(null);
        }}
      >
        {t('Save place')}
      </button>
      <button
        className="ghost"
        onClick={() => {
          setHomeAt({ name: address && !address.near ? address.name : t('Home'), detail, point: tapped });
          setTapped(null);
        }}
      >
        {t('Set as home')}
      </button>
      <button className="ghost" onClick={() => setTapped(null)}>
        {t('Cancel')}
      </button>
    </div>
  );
}
