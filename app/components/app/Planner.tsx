// The planner's controls: ride type, start, length or destination, places to pass, the sliders,
// the bike and Iron Butt parts (given as slots), gravel and roads to avoid, and the account links (moved out of App.tsx).
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import type { SavedPlace } from '@/lib/favorites';
import { t } from '@/lib/i18n';
import { IRON_RIDES } from '@/lib/ironbutt';
import { ACTIVE, rebalance, TOTAL, type Weights } from '@/lib/model';
import type { Feedback, LonLat, Me, Mode, Naming, Place, Shun } from './types';
import { SHUN_LIST, SLIDERS, store } from './util';

export default function Planner({
  mode,
  setMode,
  iron,
  setIron,
  home,
  start,
  startIsGps,
  startIsDefault,
  startName,
  editStart,
  setEditStart,
  startQuery,
  setStartQuery,
  startPlaces,
  pickStart,
  startFrom,
  setHomeAt,
  rideHome,
  ironPanel,
  targetBy,
  setTargetBy,
  hours,
  setHours,
  km,
  setKm,
  end,
  query,
  setQuery,
  savedPlaces,
  setNaming,
  places,
  pickDestination,
  points,
  setPoints,
  pointQuery,
  setPointQuery,
  pointPlaces,
  addPoint,
  weights,
  setWeights,
  bikePanel,
  gravel,
  setGravel,
  rough,
  setRough,
  me,
  shun,
  setShunKey,
  setFeedback,
  signOut,
}: {
  mode: Mode;
  setMode: (m: Mode) => void;
  iron: string;
  setIron: (id: string) => void;
  home: SavedPlace | null;
  start: LonLat | null;
  startIsGps: boolean;
  startIsDefault: boolean;
  startName: string;
  editStart: boolean;
  setEditStart: (on: boolean) => void;
  startQuery: string;
  setStartQuery: (q: string) => void;
  startPlaces: Place[];
  pickStart: (p: Place) => void;
  startFrom: (where: 'location' | 'home') => void;
  setHomeAt: (p: Place) => void;
  rideHome: () => void;
  ironPanel: ReactNode;
  targetBy: 'hours' | 'km';
  setTargetBy: (by: 'hours' | 'km') => void;
  hours: number;
  setHours: (h: number) => void;
  km: number;
  setKm: (km: number) => void;
  end: Place | null;
  query: string;
  setQuery: (q: string) => void;
  savedPlaces: SavedPlace[];
  setNaming: (n: Naming | null) => void;
  places: Place[];
  pickDestination: (p: Place) => void;
  points: Place[];
  setPoints: (list: Place[]) => void;
  pointQuery: string;
  setPointQuery: (q: string) => void;
  pointPlaces: Place[];
  addPoint: (p: Place) => void;
  weights: Weights;
  setWeights: Dispatch<SetStateAction<Weights>>;
  bikePanel: ReactNode;
  gravel: boolean;
  setGravel: (on: boolean) => void;
  rough: boolean;
  setRough: (on: boolean) => void;
  me: Me | null;
  shun: Shun;
  setShunKey: (key: keyof Shun, on: boolean) => void;
  setFeedback: (f: Feedback | null) => void;
  signOut: () => void;
}) {
  // the start is home itself (the same saved point)
  const atHome = !!home && !!start && start[0] === home.point[0] && start[1] === home.point[1];
  return (
    <div className="controls">
      <div className="seg">
        <button
          className={mode === 'round' && !iron ? 'on' : ''} aria-pressed={mode === 'round' && !iron}
          onClick={() => {
            setIron('');
            setMode('round');
          }}
        >
          {t('Round trip')}
        </button>
        <button
          className={mode === 'ab' && !iron ? 'on' : ''} aria-pressed={mode === 'ab' && !iron}
          onClick={() => {
            setIron('');
            setMode('ab');
          }}
        >
          {t('A to B')}
        </button>
        <button className={iron ? 'on' : ''} aria-pressed={!!iron} onClick={() => setIron(iron || IRON_RIDES[0].id)}>
          Iron Butt
        </button>
      </div>

      <div className="from-row">
        <p className="from">
          {t('From:')}{' '}
          {!start
            ? t('not set')
            : atHome
              ? `${home!.name} (${t('home')})`
              : startIsGps
                ? t('your location')
                : startIsDefault
                  ? t('Tallinn (no location yet)')
                  : startName || t('point on map')}
        </p>
        <button className="link" onClick={() => setEditStart(!editStart)}>
          {editStart ? t('Close') : t('Change')}
        </button>
      </div>
      {home && !atHome && !(mode === 'ab' && end && end.point[0] === home.point[0] && end.point[1] === home.point[1]) && (
        <button className="secondary ride-home" onClick={rideHome}>
          {t('Ride home')}
        </button>
      )}

      {editStart && (
        <div className="search">
          <input
            type="search"
            autoFocus
            aria-label={t('Start: address, place or lat, lon')}
            placeholder={t('Start: address, place or lat, lon')}
            value={startQuery}
            onChange={(e) => setStartQuery(e.target.value)}
          />
          {startPlaces.length > 0 && (
            <ul>
              {startPlaces.map((p, i) => (
                <li key={i}>
                  <button onClick={() => pickStart(p)}>
                    <b>{p.name}</b>
                    <span>{p.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!startIsGps && (
            <button className="link block" onClick={() => startFrom('location')}>
              {t('Start from my location')}
            </button>
          )}
          {home && !atHome && (
            <button className="link block" onClick={() => startFrom('home')}>
              {t('Start from home')}
            </button>
          )}
          {start && !atHome && !startIsDefault && (
            <button className="link block" onClick={() => setHomeAt({ name: startName || (startIsGps ? t('Home') : t('Point on map')), detail: '', point: start })}>
              {home ? t('Make this start my home') : t('Set this start as home')}
            </button>
          )}
        </div>
      )}

      {ironPanel}
      {iron && mode === 'round' ? null : mode === 'round' ? (
        <div className="target">
          <div className="seg small">
            <button className={targetBy === 'hours' ? 'on' : ''} aria-pressed={targetBy === 'hours'} onClick={() => setTargetBy('hours')}>
              {t('Time')}
            </button>
            <button className={targetBy === 'km' ? 'on' : ''} aria-pressed={targetBy === 'km'} onClick={() => setTargetBy('km')}>
              {t('Distance')}
            </button>
          </div>
          {targetBy === 'hours' ? (
            <label className="slider">
              <span>
                {t('Ride time')} <b>{hours} h</b>
              </span>
              <input type="range" min={1} max={12} step={0.5} value={hours} onChange={(e) => setHours(+e.target.value)} />
            </label>
          ) : (
            <label className="slider">
              <span>
                {t('Distance')} <b>{km} km</b>
              </span>
              <input type="range" min={50} max={1000} step={10} value={km} onChange={(e) => setKm(+e.target.value)} />
            </label>
          )}
        </div>
      ) : (
        <div className="search">
          <input
            type="search"
            aria-label={t('Where to?')}
            placeholder={end ? t('To: {name}', { name: end.name }) : t('Where to?')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {end && !query && !savedPlaces.some((x) => x.point[0] === end.point[0] && x.point[1] === end.point[1]) && (
            <button
              className="link block"
              onClick={() =>
                setNaming({ kind: 'place', name: end.name === t('Point on map') ? '' : end.name, point: end.point, detail: end.detail })
              }
            >
              {t('Save this destination')}
            </button>
          )}
          {places.length > 0 && (
            <ul>
              {places.map((p, i) => (
                <li key={i}>
                  <button onClick={() => pickDestination(p)}>
                    <b>{p.name}</b>
                    <span>{p.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!iron && (
        <div className="search points">
          {points.length > 0 && (
            <ol>
              {points.map((p, i) => (
                <li key={`${p.point[0]},${p.point[1]}`}>
                  <span>{p.name}</span>
                  <button className="link" aria-label={t('Remove {name}', { name: p.name })} onClick={() => setPoints(points.filter((_, n) => n !== i))}>
                    {t('Remove')}
                  </button>
                </li>
              ))}
            </ol>
          )}
          <input
            type="search"
            aria-label={t('Add a place to pass through')}
            placeholder={points.length ? t('Add another place to pass') : t('Pass through a place (optional)')}
            value={pointQuery}
            onChange={(e) => setPointQuery(e.target.value)}
          />
          {pointPlaces.length > 0 && (
            <ul>
              {pointPlaces.map((p, i) => (
                <li key={i}>
                  <button onClick={() => addPoint(p)}>
                    <b>{p.name}</b>
                    <span>{p.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="weights">
        {SLIDERS.filter(({ key }) => ACTIVE.includes(key)).map(({ key, label }) => {
          const active = true;
          return (
            <label key={key} className={`slider ${active ? '' : 'off'}`}>
              <span>
                {t(label)} {active ? <b>{weights[key]}</b> : <em>{t('not built yet')}</em>}
              </span>
              <input
                type="range"
                min={0}
                max={TOTAL}
                step={10}
                disabled={!active}
                value={weights[key]}
                onChange={(e) => setWeights((w) => rebalance(w, key, +e.target.value))}
              />
            </label>
          );
        })}
        <p className="from">{t('The Sights slider comes with ranked places.')}</p>
      </div>

      {bikePanel}

      <label className="toggle">
        <input type="checkbox" checked={gravel} onChange={(e) => setGravel(e.target.checked)} />
        <span>{t('Gravel roads allowed')}</span>
      </label>
      {gravel && (
        <label className="toggle">
          <input
            type="checkbox"
            checked={rough}
            onChange={(e) => {
              setRough(e.target.checked);
              store('motonav.rough', { on: e.target.checked });
            }}
          />
          <span>{t('Rough forest tracks too (grade 4 and 5)')}</span>
        </label>
      )}
      {me?.admin && (
        <fieldset className="shun">
          <legend>{t('Avoid')}</legend>
          {SHUN_LIST.map(([key, label]) => (
            <label className="toggle" key={key}>
              <input type="checkbox" checked={shun[key]} onChange={(e) => setShunKey(key, e.target.checked)} />
              <span>{t(label)}</span>
            </label>
          ))}
          <p className="muted">{t('Avoided roads are still used where there is no other way.')}</p>
        </fieldset>
      )}

      <p className="account foot">
        <button className="link" onClick={() => setFeedback({ kind: 'bug', text: '', sent: '' })}>
          {t('Feedback')}
        </button>
        {me && (
          <a className="link" href="/app/account">
            {me.admin ? t('Admin') : t('Account')}
          </a>
        )}
        {me?.signedIn && (
          <button className="link" onClick={signOut} title={me.email}>
            {t('Sign out')}
          </button>
        )}
      </p>
    </div>
  );
}
