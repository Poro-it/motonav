// The top of the planner panel: distance and time or what is going on, the route's links,
// the line read out to screen readers, and what to do when planning failed (moved out of App.tsx).
import { t } from '@/lib/i18n';
import type { MapProgress } from '@/lib/offline';
import type { Mode, Route } from './types';
import { fmtTime } from './util';

export default function PanelSummary({
  route,
  longPlan,
  message,
  busy,
  mode,
  cancelPlan,
  saveRoute,
  gpxRoute,
  download,
  keepOffline,
  planFailed,
  signIn,
  retry,
  offlineCount,
  openSaved,
  choices,
  pickChoice,
  preview,
}: {
  route: Route | null;
  longPlan: number;
  message: string;
  busy: boolean;
  mode: Mode;
  cancelPlan: () => void;
  saveRoute: (route: Route) => void;
  gpxRoute: (route: Route) => void;
  download: MapProgress | null;
  keepOffline: () => void;
  planFailed: '' | 'retry' | 'offline' | 'signin';
  signIn: () => void;
  retry: () => void;
  offlineCount: number;
  openSaved: () => void;
  choices: Route[]; // loops to pick from, the shown one among them
  pickChoice: (n: number) => void;
  preview: () => void; // fly along the route in 3D
}) {
  const at = route ? choices.findIndex((c) => c.coords === route.coords) : -1;
  return (
    <>
        {at >= 0 && !busy && (
          <div className="choices" role="group" aria-label={t('Loops to pick from')}>
            {choices.map((c, n) => (
              <button key={n} className={n === at ? 'on' : ''} aria-pressed={n === at} onClick={() => pickChoice(n)}>
                <b>{n + 1}</b>
                <span>
                  {Math.round(c.km)} km
                  <small>{fmtTime(c.hours)}</small>
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="summary">
          {route && !longPlan ? (
            <>
              <strong>{Math.round(route.km)} km</strong>
              <strong>{fmtTime(route.hours)}</strong>
              {route.repeatedKm >= 1 && <span className="muted">{t('{km} km repeated', { km: Math.round(route.repeatedKm) })}</span>}
            </>
          ) : (
            <span className="muted msg">
              {longPlan
                ? t('This is a long one: still planning, {time}. Time for a coffee.', { time: `${Math.floor(longPlan / 60)}:${String(longPlan % 60).padStart(2, '0')}` })
                : message || (busy ? t('Calculating…') : mode === 'ab' ? t('Search or tap the map for a destination') : t('Finding your location…'))}
            </span>
          )}
          {busy && <span className="spinner" aria-label={t('Calculating')} />}
          {longPlan > 0 && (
            <button
              className="link"
              onClick={cancelPlan}
            >
              {t('Cancel')}
            </button>
          )}
          {route && !busy && (
            <button
              className="link save-route"
              onClick={() => saveRoute(route)}
            >
              {t('Save')}
            </button>
          )}
          {route && !busy && (
            <button
              className="link"
              onClick={() => gpxRoute(route)}
            >
              GPX
            </button>
          )}
          {route && !busy && (
            <button className="link" onClick={preview} aria-label={t('Preview the route in 3D')} title={t('Fly along the route in 3D, to see the passes and valleys before the ride')}>
              3D
            </button>
          )}
          {route && !busy && !download && (
            <button className="link" onClick={keepOffline} title={t('Keep this route and its map on the phone, to ride without a network')}>
              {t('Offline')}
            </button>
          )}
        </div>
        {/* read out to screen readers: the plan's result or what went wrong (not the ticking long-plan clock) */}
        <p className="sr-only" role="status">
          {busy ? (longPlan ? t('This is a long one: still planning.') : t('Calculating…')) : route && !longPlan ? `${message ? `${message} ` : ''}${t('Route ready: {km} km, {time}.', { km: Math.round(route.km), time: fmtTime(route.hours) })}` : message}
        </p>
        {!route && !busy && planFailed && (
          <p className="plan-again">
            {planFailed === 'signin' ? (
              <button className="link" onClick={signIn}>
                {t('Sign in again')}
              </button>
            ) : (
              <button className="link" onClick={retry}>
                {t('Try again')}
              </button>
            )}
            {planFailed === 'offline' && offlineCount > 0 && (
              <button className="link" onClick={openSaved}>
                {t('Open a ride kept on this phone')}
              </button>
            )}
          </p>
        )}
    </>
  );
}
