// The card of a stop tapped on the map or picked from the ride's hint (moved out of App.tsx).
import { t } from '@/lib/i18n';
import type { RideView } from '../useRide';
import { kindLabel } from './kinds';
import { usePlacePhotos } from './TapMenu';
import type { Added, Naming, Place, Poi, Route } from './types';
import { kmText } from './util';

export default function PoiCard({
  poi,
  riding,
  rideView,
  route,
  added,
  isAdded,
  applyStops,
  setPoi,
  setNaming,
  pickDestination,
}: {
  poi: Poi;
  riding: boolean;
  rideView: RideView | null;
  route: Route | null;
  added: Added[];
  isAdded: (x: { lon: number; lat: number }) => boolean;
  applyStops: (list: Added[]) => Promise<void>;
  setPoi: (p: Poi | null) => void;
  setNaming: (n: Naming | null) => void;
  pickDestination: (p: Place) => void;
}) {
  // pictures of the place while planning (sights, cafes...; a fuel station's photos would be of the street);
  // none while riding, where the card must stay small
  const show = !riding && poi.kind !== 'fuel';
  const photos = usePlacePhotos(show ? poi.lon : null, show ? poi.lat : null, poi.local ?? poi.name ?? '');
  return (
    <div className={`poi-card ${riding ? 'riding' : ''}`}>
      {photos.length > 0 && (
        <ul className="poi-photos" aria-label={t('Photos of the place')}>
          {photos.map((p) => (
            <li key={p.page}>
              <figure>
                <img src={p.src} alt={p.title} width={p.w} height={p.h} loading="lazy" />
                <figcaption>
                  <a href={p.page} target="_blank" rel="noreferrer">
                    {p.by ? `${p.by}, ` : ''}
                    {p.lic}, Wikimedia Commons
                  </a>
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      )}
      <b>{poi.name || kindLabel(poi.kind) || t('A stop')}</b>
      {/* the name on the signs there, when the card shows a translation */}
      {poi.local && <span className="poi-local">{poi.local}</span>}
      <span>
        {poi.name ? `${kindLabel(poi.kind) ?? ''} · ` : ''}
        {poi.open24 ? `${t('open 24 h')} · ` : ''}
        {rideView
          ? poi.alongKm - rideView.alongKm > 0.05
            ? t('{dist} ahead', { dist: kmText(poi.alongKm - rideView.alongKm) })
            : t('behind you')
          : t('km {km} of the route', { km: Math.round(poi.alongKm) })}
        {poi.offKm >= 0.1 ? ` · ${t('{dist} off the route', { dist: poi.offKm < 1 ? `${Math.round(poi.offKm * 1000)} m` : `${poi.offKm.toFixed(1)} km` })}` : ''}
      </span>
      <div>
        {!riding && route && (
          <button
            className="add-stop"
            onClick={() => {
              const stop = { name: poi.name || kindLabel(poi.kind) || t('A stop'), kind: poi.kind, lon: poi.lon, lat: poi.lat };
              void applyStops(isAdded(poi) ? added.filter((s) => s.lon !== poi.lon || s.lat !== poi.lat) : [...added, stop]);
              setPoi(null);
            }}
          >
            {isAdded(poi) ? t('Remove from route') : t('Add to route')}
          </button>
        )}
        <button
          className={!riding && route ? 'ghost' : ''}
          onClick={() => {
            setNaming({ kind: 'place', name: poi.name || kindLabel(poi.kind) || '', point: [poi.lon, poi.lat], detail: kindLabel(poi.kind) });
            setPoi(null);
          }}
        >
          {t('Save place')}
        </button>
        {!riding && (
          <button
            className="ghost"
            onClick={() => {
              pickDestination({ name: poi.name || kindLabel(poi.kind) || t('A stop'), detail: kindLabel(poi.kind) ?? '', point: [poi.lon, poi.lat] });
              setPoi(null);
            }}
          >
            {t('Ride to here')}
          </button>
        )}
        <button className="ghost" onClick={() => setPoi(null)}>
          {t('Close')}
        </button>
      </div>
    </div>
  );
}
