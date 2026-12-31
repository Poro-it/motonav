// The Saved sheet: account links, rides kept on the phone, GPX import, recorded rides,
// saved routes and saved places (moved out of App.tsx).
import { useEffect, useState, type RefObject } from 'react';
import { HOME_ID, type SavedPlace } from '@/lib/favorites';
import type { GpxTrack } from '@/lib/gpx';
import { t } from '@/lib/i18n';
import type { OfflineSummary } from '@/lib/offline';
import type { RecSummary } from '@/lib/rideLog';
import type { LonLat, Me, Place, RouteSummary } from './types';
import { clock, fmtTime, store, TRACK_PART_KM } from './util';

// Deleting from the Saved list takes a second tap within five seconds: one stray tap loses nothing.
export function useTwice() {
  const [sureDel, setSureDel] = useState('');
  useEffect(() => {
    if (!sureDel) return;
    const id = setTimeout(() => setSureDel(''), 5000);
    return () => clearTimeout(id);
  }, [sureDel]);
  const twice = (key: string, go: () => void) => () => {
    if (sureDel !== key) return setSureDel(key);
    setSureDel('');
    go();
  };
  return { sureDel, twice };
}

export default function SavedSheet({
  sheetRef,
  setShowSaved,
  savedError,
  signedOut,
  signIn,
  me,
  signOut,
  downloadData,
  offlineList,
  openOffline,
  dropOffline,
  sureDel,
  twice,
  importGpx,
  trackNote,
  asDrawn,
  setAsDrawn,
  tracks,
  followTrack,
  recordings,
  newKm,
  openRecording,
  gpxOfRecording,
  deleteRecording,
  countRecording,
  savedRoutes,
  openRoute,
  gpxOfSaved,
  deleteRoute,
  savedPlaces,
  pickDestination,
  startAt,
  deletePlace,
}: {
  sheetRef: RefObject<HTMLDivElement | null>;
  setShowSaved: (open: boolean) => void;
  savedError: string;
  signedOut: boolean;
  signIn: () => void;
  me: Me | null;
  signOut: () => void;
  downloadData: () => void;
  offlineList: OfflineSummary[];
  openOffline: (id: string) => void;
  dropOffline: (id: string) => Promise<void>;
  sureDel: string;
  twice: (key: string, go: () => void) => () => void;
  importGpx: (file: File | undefined) => Promise<void>;
  trackNote: string;
  asDrawn: boolean;
  setAsDrawn: (on: boolean) => void;
  tracks: GpxTrack[];
  followTrack: (track: GpxTrack, fromKm: number) => void;
  recordings: RecSummary[];
  newKm: Record<string, number> | null; // road not ridden before, per recorded ride (on the account)
  openRecording: (id: string) => void;
  gpxOfRecording: (id: string) => void;
  deleteRecording: (id: string) => Promise<void>;
  countRecording: (id: string, counted: boolean) => Promise<void>;
  savedRoutes: RouteSummary[];
  openRoute: (summary: RouteSummary) => void;
  gpxOfSaved: (summary: RouteSummary) => void;
  deleteRoute: (id: string) => Promise<void>;
  savedPlaces: SavedPlace[];
  pickDestination: (p: Place) => void;
  startAt: (p: LonLat) => void;
  deletePlace: (id: string) => Promise<void>;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t('Saved')} ref={sheetRef}>
      <header>
        <h2>{t('Saved')}</h2>
        <button className="link" onClick={() => setShowSaved(false)}>
          {t('Close')}
        </button>
      </header>
      <div className="overlay-body">
        {savedError && (
          <p className="note warn" role="alert">
            {savedError}{' '}
            {signedOut && (
              <button className="link" onClick={signIn}>
                {t('Sign in again')}
              </button>
            )}
          </p>
        )}
        {me?.signedIn && (
          <p className="account">
            <span>{t('Signed in as {who}', { who: me.email || me.name })}</span>
            <a className="link" href="/app/account">
              {me.admin ? t('Admin') : t('Account')}
            </a>
            <button className="link" onClick={signOut}>
              {t('Sign out')}
            </button>
          </p>
        )}
        <p className="account">
          <button className="link" onClick={downloadData}>
            {t('Download my data')}
          </button>
          <a className="link" href="/privacy">
            {t('Privacy')}
          </a>
          <a className="link" href="/terms">
            {t('Terms')}
          </a>
        </p>
        {offlineList.length > 0 && (
          <>
            <h3>{t('On this phone (works without a network)')}</h3>
            <ul className="saved-list">
              {offlineList.map((r) => (
                <li key={r.id}>
                  <button className="row" onClick={() => openOffline(r.id)}>
                    <b>{r.name}</b>
                    <span>
                      {Math.round(r.km)} km · {fmtTime(r.hours)} · {r.mapMb ? `${t('map')} ${r.mapMb < 10 ? r.mapMb.toFixed(1) : Math.round(r.mapMb)} MB` : t('no map')}
                    </span>
                  </button>
                  <button className="del" onClick={twice(`off:${r.id}`, () => void dropOffline(r.id))} aria-label={t('Remove {name} from this phone', { name: r.name })}>
                    {sureDel === `off:${r.id}` ? t('Tap again to remove') : t('Remove')}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <h3>{t('From a GPX file')}</h3>
        <label className="gpx-import">
          <input
            type="file"
            accept=".gpx,application/gpx+xml,application/xml,text/xml"
            onChange={(e) => {
              void importGpx(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <span>{t('Open a GPX file')}</span>
        </label>
        {trackNote && (
          <p className="muted" role="status">
            {trackNote}
          </p>
        )}
        <label className="toggle">
          <input
            type="checkbox"
            checked={asDrawn}
            onChange={(e) => {
              setAsDrawn(e.target.checked);
              store('motonav.asDrawn', { on: e.target.checked });
            }}
          />
          <span>{t('Ride the track as drawn, not by road')}</span>
        </label>
        {tracks.length > 0 && (
          <ul className="saved-list">
            {tracks.map((tr, n) => (
              <li key={n}>
                <button className="row" onClick={() => followTrack(tr, 0)}>
                  <b>{tr.name}</b>
                  <span>
                    {Math.round(tr.km)} km{tr.km > TRACK_PART_KM ? `, ${t('followed {km} km at a time', { km: TRACK_PART_KM })}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <h3>{t('Recorded rides')}</h3>
        {recordings.length === 0 && <p className="muted">{t('No recorded rides. Switch on Record the ride before you set off.')}</p>}
        <ul className="saved-list">
          {recordings.map((r) => (
            <li key={r.id}>
              <button className="row" onClick={() => openRecording(r.id)}>
                <b>{r.name}</b>
                <span>
                  {r.planned
                    ? `${r.km.toFixed(1)} km · ${new Date(r.startedAt).toLocaleDateString()}`
                    : `${r.km.toFixed(1)} km · ${t('{time} moving', { time: clock(r.movingS) })} · ${t('top {kmh} km/h', { kmh: r.maxKmh })} · ${new Date(r.startedAt).toLocaleDateString()}`}
                  {newKm && newKm[r.id] != null ? ` · ${t('{km} km new road', { km: Math.round(newKm[r.id]) })}` : ''}
                  {r.test ? ` · ${t('test, this phone only')}` : r.sent ? '' : ` · ${t('on this phone, not sent yet')}`}
                  {r.planned ? ` · ${t('planned, from GPX')}` : ''}
                </span>
              </button>
              {r.planned && (
                <label className="toggle counted" title={t('Untick if this ride did not happen: its roads leave your ridden roads.')}>
                  <input type="checkbox" checked={r.counted !== false} onChange={(e) => void countRecording(r.id, e.target.checked)} />
                  <span>{t('Counts as ridden')}</span>
                </label>
              )}
              <button className="del start" onClick={() => gpxOfRecording(r.id)}>
                GPX
              </button>
              <button className="del" onClick={twice(`rec:${r.id}`, () => void deleteRecording(r.id))} aria-label={t('Delete the ride of {date}', { date: new Date(r.startedAt).toLocaleDateString() })}>
                {sureDel === `rec:${r.id}` ? t('Tap again to delete') : t('Delete')}
              </button>
            </li>
          ))}
        </ul>
        <h3>{t('Routes')}</h3>
        {savedRoutes.length === 0 && <p className="muted">{t("No saved routes. Use Save next to a route's distance.")}</p>}
        <ul className="saved-list">
          {savedRoutes.map((r) => (
            <li key={r.id}>
              <button className="row" onClick={() => openRoute(r)}>
                <b>{r.name}</b>
                <span>
                  {Math.round(r.km)} km · {fmtTime(r.hours)} · {r.mode === 'round' ? t('round trip') : t('A to B')} ·{' '}
                  {new Date(r.savedAt).toLocaleDateString()}
                </span>
              </button>
              <button className="del start" onClick={() => gpxOfSaved(r)}>
                GPX
              </button>
              <button className="del" onClick={twice(`route:${r.id}`, () => void deleteRoute(r.id))} aria-label={t('Delete {name}', { name: r.name })}>
                {sureDel === `route:${r.id}` ? t('Tap again to delete') : t('Delete')}
              </button>
            </li>
          ))}
        </ul>

        <h3>{t('Places')}</h3>
        {savedPlaces.length === 0 && <p className="muted">{t('No saved places. Tap the map and choose Save place.')}</p>}
        <ul className="saved-list">
          {[...savedPlaces].sort((x, y) => +(y.id === HOME_ID) - +(x.id === HOME_ID)).map((x) => (
            <li key={x.id}>
              <button
                className="row"
                onClick={() => {
                  pickDestination(x);
                  setShowSaved(false);
                }}
              >
                <b>{x.id === HOME_ID ? `${t('Home')}: ${x.name}` : x.name}</b>
                <span>{x.detail || t('Ride to here')}</span>
              </button>
              <button
                className="del start"
                onClick={() => {
                  startAt(x.point);
                  setShowSaved(false);
                }}
              >
                {t('Start here')}
              </button>
              <button className="del" onClick={twice(`place:${x.id}`, () => void deletePlace(x.id))} aria-label={t('Delete {name}', { name: x.name })}>
                {sureDel === `place:${x.id}` ? t('Tap again to delete') : t('Delete')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
