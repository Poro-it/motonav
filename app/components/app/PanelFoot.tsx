// The bottom of the planner panel: an unfinished ride to continue, the record switch, and the ride buttons (moved out of App.tsx).
import type { Dispatch, SetStateAction } from 'react';
import { t } from '@/lib/i18n';
import { forgetRide, type RideState } from '@/lib/rideState';
import { countEvent } from '../Beacon';
import type { Ride } from './useIronRide';
import type { Mode } from './types';
import { clock } from './util';

export function KeptRide({ keptRideState, setKeptRideState, continueRide }: { keptRideState: RideState; setKeptRideState: (k: RideState | null) => void; continueRide: () => void }) {
  return (
    <div className="kept-ride">
      <p className="note">
        <b>{keptRideState.test ? t('Unfinished ride (test): {name}.', { name: keptRideState.name }) : t('Unfinished ride: {name}.', { name: keptRideState.name })}</b>{' '}
        {t('{km} km left, stopped', { km: Math.max(0, Math.round(keptRideState.km - keptRideState.alongKm)) })}{' '}
        {new Date(keptRideState.savedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.
      </p>
      <div className="actions">
        <button className="primary" onClick={continueRide}>
          {t('Continue ride')}
        </button>
        <button
          className="secondary"
          onClick={() => {
            void forgetRide();
            setKeptRideState(null);
          }}
        >
          {t('Discard')}
        </button>
      </div>
    </div>
  );
}

export function RecordRow({
  recordOn,
  setRecordOn,
  freeRec,
  startFreeRec,
  stopFreeRec,
}: {
  recordOn: boolean;
  setRecordOn: Dispatch<SetStateAction<boolean>>;
  freeRec: { km: number; seconds: number } | null;
  startFreeRec: () => void;
  stopFreeRec: () => void;
}) {
  return (
    <div className="record-row">
      <label className="toggle">
        <input
          type="checkbox"
          checked={recordOn}
          onChange={(e) => {
            setRecordOn(e.target.checked);
            try {
              localStorage.setItem('motonav.record', e.target.checked ? '1' : '0');
            } catch {
              /* not remembered */
            }
          }}
        />
        <span>{t('Record the ride')}</span>
      </label>
      {freeRec ? (
        <button className="link" onClick={stopFreeRec}>
          {t('Recording {km} km, {time}: stop', { km: freeRec.km.toFixed(1), time: clock(freeRec.seconds) })}
        </button>
      ) : (
        <button className="link" onClick={startFreeRec}>
          {t('Record without a route')}
        </button>
      )}
    </div>
  );
}

export function PlanActions({ mode, busy, canStart, hasRoute, anotherLoop, ride }: { mode: Mode; busy: boolean; canStart: boolean; hasRoute: boolean; anotherLoop: () => void; ride: Ride }) {
  return (
    <div className="actions">
      {mode === 'round' && (
        <button className="secondary" disabled={busy || !canStart} onClick={() => {
          anotherLoop();
        }}>
          {t('Another loop')}
        </button>
      )}
      <button className="secondary test-ride" disabled={!hasRoute || busy} onClick={() => {
          countEvent('test-ride');
          ride.start(true);
        }}
        title={t('Play the ride along the route, without GPS')}
      >
        {t('Test ride')}
      </button>
      <button
        className="primary ride-btn"
        disabled={!hasRoute || busy}
        onClick={() => {
          countEvent('ride');
          ride.start();
        }}
      >
        {t('Ride')}
      </button>
    </div>
  );
}
