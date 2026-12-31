// The Iron Butt part of the planner: the shape, the ride, the start time, the plan's receipts and the ride log (moved out of App.tsx).
import { t } from '@/lib/i18n';
import { IRON_RIDES } from '@/lib/ironbutt';
import type { LogEntry, Mode, Route } from './types';
import { clockAt, hm, IRON_SHAPES, RECEIPT_LABEL, store } from './util';

export default function IronPanel({
  mode,
  setMode,
  iron,
  setIron,
  ironShape,
  setIronShape,
  ironStation,
  setIronStation,
  ironStart,
  setIronStart,
  route,
  ironLog,
  exportLog,
  saveLog,
}: {
  mode: Mode;
  setMode: (m: Mode) => void;
  iron: string;
  setIron: (id: string) => void;
  ironShape: string;
  setIronShape: (shape: string) => void;
  ironStation: boolean;
  setIronStation: (on: boolean) => void;
  ironStart: string;
  setIronStart: (at: string) => void;
  route: Route | null;
  ironLog: LogEntry[];
  exportLog: () => void;
  saveLog: (list: LogEntry[]) => void;
}) {
  return (
    <div className="iron">
      <div className="seg small">
        <button className={mode === 'round' ? 'on' : ''} aria-pressed={mode === 'round'} onClick={() => setMode('round')}>
          {t('Out and home')}
        </button>
        <button className={mode === 'ab' ? 'on' : ''} aria-pressed={mode === 'ab'} onClick={() => setMode('ab')}>
          {t('One way, A to B')}
        </button>
      </div>
      {mode === 'round' && (
        <div className="bike-list">
          {IRON_SHAPES.map(([key, label]) => (
            <button
              key={key}
              className={ironShape === key ? 'on' : ''} aria-pressed={ironShape === key}
              onClick={() => {
                setIronShape(key);
                store('motonav.ironShape', { is: key });
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>
      )}
      <div className="bike-list">
        {IRON_RIDES.map((r) => (
          <button key={r.id} className={iron === r.id ? 'on' : ''} aria-pressed={iron === r.id} onClick={() => setIron(r.id)}>
            {r.name} · {r.hours} h
          </button>
        ))}
      </div>
      <p className="from">
        {mode === 'ab' ? t('One way on the fastest roads toward the place you search for below. The ride ends at the fuel station where the distance is reached; that station is the destination.') : t('One big loop, or out on the fastest roads and back by other roads, planned about 5 % over the distance (1,680 to 1,710 km for the 1,610 km ride). A loop turns at fuel stations and needs a receipt at each.')} {t('All times are at the speed limits: no speeding is needed or counted on. The sliders are not used.')}
      </p>
      <label className="toggle">
        <input
          type="checkbox"
          checked={ironStation}
          onChange={(e) => {
            setIronStation(e.target.checked);
            store('motonav.ironStation', { on: e.target.checked });
          }}
        />
        <span>{t('Start and finish at a fuel station (for the receipts)')}</span>
      </label>
      <label className="iron-start">
        {t('Start time')}
        <input
          type="time"
          value={ironStart}
          onChange={(e) => {
            setIronStart(e.target.value);
            store('motonav.ironStart', { at: e.target.value });
          }}
        />
      </label>
      {route?.ironbutt && (
        <>
          <p className="from">
            {t('{km} km between the start and finish receipts ({need} km needed)', { km: route.ironbutt.countedKm, need: route.ironbutt.needKm })}
          </p>
          <p className={`iron-time ${route.ironbutt.spareH < 0 ? 'bad' : ''}`}>
            {t('Riding')} {hm(route.ironbutt.rideH)} + {t('stops')} {hm(route.ironbutt.stopH)} ·{' '}
            <b>{route.ironbutt.spareH >= 0 ? t('{time} to spare', { time: hm(route.ironbutt.spareH) }) : t('{time} over', { time: hm(route.ironbutt.spareH) })}</b> / {route.ironbutt.limitH} h
          </p>
          {route.ironbutt.warnings.map((w) => (
            <p key={w} className="note warn">
              {w}
            </p>
          ))}
          <ol className="receipts">
            {route.ironbutt.receipts.map((r, n) => (
              <li key={n}>
                <b>
                  {clockAt(ironStart, r.atH)} {t(RECEIPT_LABEL[r.type])}
                </b>{' '}
                km {Math.round(r.alongKm)} · {r.name}
              </li>
            ))}
          </ol>
          <p className="from">
            {t('Must finish before {time}. At every stop: a receipt, a photo of it in front of the odometer, and a line in the ride log. The finish can be any station: what counts is the time on the receipt.', { time: clockAt(ironStart, route.ironbutt.limitH) })}
          </p>
        </>
      )}
      <div className="from-row">
        <p className="from">{ironLog.length === 1 ? t('Ride log: 1 entry') : t('Ride log: {n} entries', { n: ironLog.length })}</p>
        {ironLog.length > 0 && (
          <>
            <button className="link" onClick={exportLog}>
              {t('Export')}
            </button>
            <button
              className="link"
              onClick={() => {
                if (confirm(t('Delete the whole ride log?'))) saveLog([]);
              }}
            >
              {t('Clear')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
