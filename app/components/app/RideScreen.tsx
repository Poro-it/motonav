// What is on screen while riding: the turn banner, the bends strip, the nearby stop, the zoom
// and view buttons, and the bottom bar with the ride stats, fuel, Iron Butt and the ride buttons (moved out of App.tsx).
import type { Dispatch, SetStateAction } from 'react';
import { t } from '@/lib/i18n';
import { shownDistance } from '@/lib/nav';
import { rainWord } from '@/lib/rain';
import { GROUPS, kindLabel } from './kinds';
import { TURN_ANGLE } from './turnMarks';
import type { Poi, Route } from './types';
import type { IronNow, Ride } from './useIronRide';
import { hhmm, kmText, lateText, RECEIPT_LABEL, store } from './util';

// Arrow for the next turn, turned to match it; roundabouts show the exit number. The same angles
// draw the badge on the map (turnMarks.ts).
function TurnIcon({ sign, exit, size = 56 }: { sign: number; exit?: number; size?: number }) {
  if (sign === 6)
    return (
      <svg viewBox="0 0 48 48" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="4" aria-hidden>
        <circle cx="24" cy="24" r="15" />
        <text x="24" y="31" textAnchor="middle" fontSize="19" fontWeight="700" fill="currentColor" stroke="none">
          {exit ?? ''}
        </text>
      </svg>
    );
  if (sign === 4)
    return (
      <svg viewBox="0 0 48 48" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" aria-hidden>
        <path d="M12 42V8M12 10h24l-6 8 6 8H12" />
      </svg>
    );
  return (
    <svg viewBox="0 0 48 48" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g transform={`rotate(${TURN_ANGLE[sign] ?? 0} 24 24)`}>
        <path d="M24 41V9M11 22L24 9l13 13" />
      </g>
    </svg>
  );
}

export type RainAhead = { km: number; min: number; mm: number; at: number };

export default function RideScreen({
  ride,
  route,
  poi,
  setPoi,
  admin,
  curvesOn,
  setCurvesOn,
  ironNow,
  ironStoppedMin,
  ahead,
  logging,
  setLogging,
  logStop,
  ironLogCount,
  pausedMin,
  stopAsk,
  setStopAsk,
  saveForLater,
  endRide,
}: {
  ride: Ride;
  route: Route | null;
  poi: Poi | null;
  setPoi: (p: Poi | null) => void;
  admin: boolean;
  curvesOn: boolean;
  setCurvesOn: (on: boolean) => void;
  ironNow: IronNow | null;
  ironStoppedMin: number;
  ahead: RainAhead | null;
  logging: string | null;
  setLogging: (v: string | null) => void;
  logStop: (odometer: string) => void;
  ironLogCount: number;
  pausedMin: number;
  stopAsk: boolean;
  setStopAsk: Dispatch<SetStateAction<boolean>>;
  saveForLater: () => void;
  endRide: () => void;
}) {
  if (!ride.view) return null;
  return (
    <>
      <div
        className={`turn ${ride.view.offRoute ? 'off' : ride.view.phase === 'riding' && ride.view.turn ? ['', '', 'soon', 'now'][ride.view.turn.stage] : ''}`}
        data-said={ride.view.said}
      >
        {ride.view.phase === 'arrived' ? (
          <>
            <TurnIcon sign={4} />
            <div>
              <b>{t('You have arrived')}</b>
            </div>
          </>
        ) : ride.view.phase === 'rerouting' ? (
          <div>
            <b>{t('Recalculating…')}</b>
            <span>{t('Finding the way back to your route')}</span>
          </div>
        ) : ride.view.offRoute ? (
          <div>
            <b>{t('Off the route')}</b>
            <span>{ride.view.note || t('Checking where you are heading')}</span>
          </div>
        ) : ride.view.turn ? (
          <>
            <TurnIcon sign={ride.view.turn.sign} exit={ride.view.turn.exit} />
            <div>
              <b>{shownDistance(ride.view.turn.distM)}</b>
              <span>
                {ride.view.turn.title}
                {ride.view.turn.road ? ` · ${ride.view.turn.road}` : ''}
              </span>
            </div>
            {ride.view.turn.then && (
              <span className="then">
                {t('then')}
                <TurnIcon sign={ride.view.turn.then.sign} exit={ride.view.turn.then.exit} size={24} />
                {ride.view.turn.then.m} m
              </span>
            )}
          </>
        ) : (
          <div>
            <b>{t('Follow the route')}</b>
            <span>{ride.view.note || (route?.steps?.length ? '' : t('This saved route has no turn list: follow the line'))}</span>
          </div>
        )}
      </div>

      {ride.view.bends.length > 0 && ride.view.phase === 'riding' && !ride.view.offRoute && (
        <ol className="bends" aria-label={t('Bends ahead')}>
          {ride.view.bends.map((b) => (
            <li key={b.key} className={b.grade}>
              <svg viewBox="0 0 24 24" aria-hidden width="22" height="22" style={b.dir === 'right' ? { transform: 'scaleX(-1)' } : undefined}>
                <path d={b.grade === 'hairpin' ? 'M16 21V9a5 5 0 0 0-10 0v6M3 12l3 3 3-3' : 'M14 21v-7c0-4-3-6-8-6M9 5 6 8l3 3'} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <b>{t(b.grade === 'hairpin' ? 'Hairpin' : b.grade === 'slow' ? 'Slow' : b.grade === 'medium' ? 'Medium' : 'Fast')}</b>
              {b.shape && <span>{t(b.shape)}</span>}
              <span>{b.m < 1000 ? `${Math.round(b.m / 10) * 10} m` : `${(b.m / 1000).toFixed(1)} km`}</span>
            </li>
          ))}
        </ol>
      )}

      {/* What is coming up beside the road. At the top, under the turn: in the
          rider's view that part of the screen is sky. */}
      {ride.view.nearby && ride.view.phase !== 'arrived' && !poi && (
        <button className="nearby ride-hint" onClick={() => setPoi(ride.view!.nearby!.stop as Poi)}>
          <i style={{ background: GROUPS.find((g) => g.kinds.includes(ride.view!.nearby!.stop.kind))?.color ?? '#fff' }} />
          <span>
            {t('{what} in {dist}', { what: kindLabel(ride.view.nearby.stop.kind) ?? t('A stop'), dist: kmText(ride.view.nearby.km) })}
            {ride.view.nearby.stop.name ? `: ${ride.view.nearby.stop.name}` : ''}
            {ride.view.nearby.stop.offKm >= 0.1 ? ` (${t('{m} m off', { m: Math.round(ride.view.nearby.stop.offKm * 1000) })})` : ''}
          </span>
        </button>
      )}

      <div className="ride-zoom">
        <button onClick={() => ride.zoomBy(1)} aria-label={t('Zoom in')}>
          +
        </button>
        <button onClick={() => ride.zoomBy(-1)} aria-label={t('Zoom out')}>
          −
        </button>
        <button
          className="camera"
          onClick={ride.nextCamera}
          aria-label={t('Map view: {kind}. Tap to change', { kind: ride.camera === 'rider' ? t('rider view') : ride.camera === 'flat' ? t('flat') : t('tilted') })}
        >
          {ride.camera === 'rider' ? 'FPV' : ride.camera === 'flat' ? '2D' : '3D'}
        </button>
        {/* the needle points north; the ride turns it at every frame (useRide.ts) */}
        <button
          className={`compass ${ride.northUp ? 'on' : ''}`}
          onClick={ride.toggleNorthUp}
          aria-pressed={ride.northUp}
          aria-label={ride.northUp ? t('North is up. Tap to turn the map with the bike') : t('The map turns with the bike. Tap for north up')}
        >
          <svg className="needle" viewBox="0 0 24 24" width="30" height="30" aria-hidden>
            <path d="M12 2l4.5 10h-9z" fill="var(--alert)" />
            <path d="M12 22l-4.5-10h9z" fill="currentColor" />
          </svg>
        </button>
        {admin && (
          <button
            className={`curves-btn ${curvesOn ? 'on' : ''}`}
            aria-pressed={curvesOn}
            aria-label={curvesOn ? t('Curve notes are on. Tap to turn off') : t('Curve notes are off. Tap to turn on')}
            onClick={() => {
              setCurvesOn(!curvesOn);
              store('motonav.curves', { on: !curvesOn });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden width="26" height="26">
              <path d="M6 21c0-5 12-4 12-9S9 8 9 3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>

      {!ride.following && ride.view.phase !== 'arrived' && (
        <button className="recenter" onClick={ride.recenter}>
          {t('Re-centre')}
        </button>
      )}

      <section className="ridebar">
        {ride.view.phase !== 'arrived' && (
          <div className="ride-stats">
            <span>
              <b>{ride.view.remainingKm >= 10 ? Math.round(ride.view.remainingKm) : ride.view.remainingKm.toFixed(1)}</b> {t('km left')}
            </span>
            <span>
              <b>{ride.view.arriveAt || '–'}</b> {t('arrival')}
            </span>
            <span className={ride.view.limit != null && ride.view.speedKmh > ride.view.limit + 5 ? 'over' : ''}>
              <b>{ride.view.speedKmh}</b> km/h
              {ride.view.limit != null && (
                <i className="limit" aria-label={t('Speed limit {kmh} km/h', { kmh: ride.view.limit })}>
                  {ride.view.limit}
                </i>
              )}
            </span>
          </div>
        )}
        {ride.view.fuel && ride.view.phase !== 'arrived' && (
          <div className="nearby fuel-next">
            <i style={{ background: '#ffd23f' }} />
            <span>
              {t('Fuel in {dist}: {name}', { dist: ride.view.fuel.km >= 10 ? `${Math.round(ride.view.fuel.km)} km` : kmText(ride.view.fuel.km), name: ride.view.fuel.name })}
              {ride.view.fuel.last ? ` · ${t('last one in range')}` : ''}
            </span>
            {!ride.view.fuel.last && (
              <button className="skip" onClick={ride.skipFuel} aria-label={t('Skip this fuel stop, use the next station')}>
                {t('Skip')}
              </button>
            )}
          </div>
        )}
        {ironNow && (
          <div className={`nearby iron-next ${ironStoppedMin >= 12 || ironNow.lateMin >= 10 ? 'late' : ''}`}>
            <i style={{ background: ironStoppedMin >= 12 || ironNow.lateMin >= 10 ? '#ff6b6b' : '#39c6a5' }} />
            <span>
              {ironStoppedMin >= 12
                ? `${t('Stopped {min} min: time to ride', { min: ironStoppedMin })} · `
                : ''}
              {t('{stop} receipt in {dist}', { stop: t(RECEIPT_LABEL[ironNow.next.type]), dist: ironNow.toKm >= 10 ? `${Math.round(ironNow.toKm)} km` : kmText(ironNow.toKm) })} · {t('scheduled')}{' '}
              {ironNow.due}
              {ride.testRide ? (
                ` · ${t('test ride, clock not checked')}`
              ) : (
                <>
                  {' '}
                  · {t('estimated')} {ironNow.eta} ·{' '}
                  <b>
                    {ironNow.lateMin >= 5
                      ? t('you are {time} late', { time: lateText(ironNow.lateMin) })
                      : ironNow.lateMin <= -5
                        ? t('{time} ahead', { time: lateText(-ironNow.lateMin) })
                        : t('on time')}
                  </b>
                </>
              )}{' '}
              · {t('finish by')} {ironNow.deadline}
            </span>
          </div>
        )}
        {route?.fuel?.warning && ride.view.phase !== 'arrived' && <p className="note warn">{route.fuel.warning}</p>}
        {ahead && ride.view.phase !== 'arrived' && (
          <p className="note warn">
            {ahead.km < 5 ? t('{rain} likely here', { rain: t(rainWord(ahead.mm)) }) : t('{rain} likely in about {km} km', { rain: t(rainWord(ahead.mm)), km: Math.round(ahead.km / 5) * 5 })} ({t('forecast of {time}', { time: hhmm(new Date(ahead.at)) })}, MET Norway)
          </p>
        )}
        {route?.ironbutt && logging != null && (
          <div className="log-form">
            <input
              type="number"
              inputMode="numeric"
              aria-label={t('Odometer, km')}
              placeholder={t('Odometer, km')}
              value={logging}
              autoFocus
              onChange={(e) => setLogging(e.target.value)}
            />
            <button className="secondary" onClick={() => logStop(logging)}>
              {t('Save entry')}
            </button>
            <button className="link" onClick={() => setLogging(null)}>
              {t('Cancel')}
            </button>
          </div>
        )}
        {ride.pausedAt > 0 && ride.view.phase !== 'arrived' && (
          <div className="paused">
            <p>
              <b>{t('Paused {min} min.', { min: pausedMin })}</b> {t('Nothing is tracked.')}
              {ironNow ? ` ${t('The Iron Butt clock keeps running.')}` : ''}
            </p>
            <div className="actions">
              <button className="secondary" onClick={() => ride.resume(false)}>
                {t('Resume')}
              </button>
              <button className="primary" onClick={() => ride.resume(true)}>
                {t('Resume, tank full')}
              </button>
            </div>
          </div>
        )}
        <div className="actions">
          {!ride.pausedAt && ride.view.phase !== 'arrived' && (
            <button className="secondary" onClick={ride.pause}>
              {t('Pause')}
            </button>
          )}
          {route?.ironbutt && logging == null && (
            <button className="secondary" onClick={() => setLogging('')}>
              {t('Log stop')} ({ironLogCount})
            </button>
          )}
          <button className="secondary" onClick={ride.toggleMute}>
            {ride.muted ? t('Voice off') : t('Voice on')}
          </button>
          {ride.testRide && ride.view.phase !== 'arrived' && (
            <button className="secondary" onClick={ride.nextSimSpeed} title={t('Test ride speed')}>
              {t('Test')} {ride.simSpeed}×
            </button>
          )}
          <button className="primary stop-ride" onClick={() => (ride.view?.phase === 'arrived' ? ride.stop() : setStopAsk(true))}>
            {ride.view.phase === 'arrived' ? t('Done') : t('Stop')}
          </button>
        </div>
        {stopAsk && ride.view.phase !== 'arrived' && (
          <div className="paused">
            <p>
              <b>{t('Stop here?')}</b> {t('Saved for later, the ride continues from where you are when you come back.')}
            </p>
            <div className="actions">
              <button className="primary" onClick={saveForLater}>
                {t('Save for later')}
              </button>
              <button className="secondary" onClick={endRide}>
                {t('End ride')}
              </button>
              {/* through the history: the question has its own Back entry (App.tsx), and Back closes it cleanly */}
              <button className="secondary" onClick={() => history.back()}>
                {t('Keep riding')}
              </button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
