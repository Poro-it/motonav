// The notes under the route in the planner panel: the map download, the plan's message, the next part of a track,
// roads, height, added stops, fuel, road reports, the walk at the end, the weather box and the boats (moved out of App.tsx).
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { GpxTrack } from '@/lib/gpx';
import { t } from '@/lib/i18n';
import type { MapProgress } from '@/lib/offline';
import { MUD_MM, rainWord, type Forecast, type rainView, type Samples, type softGround } from '@/lib/rain';
import HeightProfile from '../HeightProfile';
import { kindLabel } from './kinds';
import type { Added, Me, Route } from './types';
import { BOARD_MIN, boatTimes, dayKey, hhmm, lateText, TRACK_PART_KM } from './util';

export default function RouteNotes({
  download,
  downloadStop,
  route,
  message,
  signedOut,
  signIn,
  following,
  busy,
  followTrack,
  longPlan,
  me,
  added,
  applyStops,
  rain,
  soft,
  weather,
  riding,
  leaveAt,
  setLeaveAt,
  wxOpen,
  setWxOpen,
}: {
  download: MapProgress | null;
  downloadStop: RefObject<AbortController | null>;
  route: Route | null;
  message: string;
  signedOut: boolean;
  signIn: () => void;
  following: { track: GpxTrack; fromKm: number } | null;
  busy: boolean;
  followTrack: (track: GpxTrack, fromKm: number) => void;
  longPlan: number;
  me: Me | null;
  added: Added[];
  applyStops: (list: Added[]) => Promise<void>;
  rain: ReturnType<typeof rainView> | null;
  soft: ReturnType<typeof softGround> | null;
  weather: { s: Samples; f: Forecast } | null;
  riding: boolean;
  leaveAt: string;
  setLeaveAt: (v: string) => void;
  wxOpen: boolean;
  setWxOpen: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <>
      {download && (
        <p className="note">
          {t('Downloading the map for this route:')} {download.total ? `${Math.round((download.done / download.total) * 100)} %` : t('starting')} ·{' '}
          {download.mb.toFixed(download.mb < 10 ? 1 : 0)} MB{' '}
          <button className="link" onClick={() => downloadStop.current?.abort()}>
            {t('Stop')}
          </button>
        </p>
      )}
      {route && message && (
        <p className="note">
          {message}{' '}
          {signedOut && (
            <button className="link" onClick={signIn}>
              {t('Sign in again')}
            </button>
          )}
        </p>
      )}
      {following && !busy && following.fromKm + TRACK_PART_KM < following.track.km && (
        <p className="note">
          <button className="link" onClick={() => followTrack(following.track, following.fromKm + TRACK_PART_KM)}>
            {t('Next part of the track')}
          </button>
        </p>
      )}
      {route?.roads && route.roads.length > 0 && (
        <p className="note roads">
          {route.scenery != null ? `${t('Scenery')} ${route.scenery.toFixed(1)}/10 · ` : ''}{t('Roads:')} {route.roads.slice(0, 8).map((r) => r.ref).join(' · ')}
        </p>
      )}
      {route && !busy && !longPlan && me?.admin && <HeightProfile coords={route.coords} />}
      {added.length > 0 && (
        <div className="stops">
          {added.map((s) => (
            <button key={`${s.lon},${s.lat}`} onClick={() => void applyStops(added.filter((x) => x !== s))} title={t('Remove from route')}>
              {s.name} <b aria-hidden>×</b>
            </button>
          ))}
        </div>
      )}
      {route?.fuel && (
        <p className={`note roads ${route.fuel.warning ? 'warn' : ''}`}>
          {route.fuel.warning ??
            (route.fuel.stops.length
              ? `${t('Fuel:')} ${route.fuel.stops.map((x) => `km ${Math.round(x.alongKm)} ${x.name || 'station'}${x.open24 ? ' (24 h)' : ''}`).join(' · ')}`
              : t('Fuel: none needed, inside your {km} km', { km: route.fuel.planKm }))}
        </p>
      )}
      {route?.events?.length || route?.wentRound ? (
        <p className={`note roads ${route.events?.some((e) => e.kind === 'closed' || e.kind === 'accident' || e.kind === 'jam') ? 'warn' : ''}`}>
          {route.wentRound ? `${t('Led round {n} closed road(s).', { n: route.wentRound })} ` : ''}
          {route.events?.length
            ? `${t('On the route:')} ${route.events
                .slice(0, 8)
                .map((e) => `km ${Math.round(e.alongKm)} ${kindLabel(`ev-${e.kind}`)}${e.title ? ` (${e.title.slice(0, 50)})` : ''}`)
                .join(' · ')}${route.events.length > 8 ? ` · ${t('and {n} more', { n: route.events.length - 8 })}` : ''}`
            : ''}
        </p>
      ) : null}
      {route?.walkM ? (
        <p className="note roads">
          {t('The road ends {dist} from the place. The rest is on foot.', { dist: route.walkM >= 1000 ? `${(route.walkM / 1000).toFixed(1)} km` : `${route.walkM} m` })}
        </p>
      ) : null}
      {route && rain?.known && !riding
        ? (() => {
            const typed = leaveAt ? new Date(leaveAt) : new Date();
            const leave = Number.isNaN(typed.getTime()) ? new Date() : typed;
            const at = (min: number) => hhmm(new Date(leave.getTime() + min * 60000));
            const laterAt = rain.later ? new Date(leave.getTime() + rain.later.hours * 3600000) : null;
            const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${hhmm(d)}`;
            const warns = (rain.stretches.length ? 1 : 0) + (soft ? 1 : 0) + (rain.gust ? 1 : 0) + (rain.cold ? 1 : 0);
            return (
              <div className="weather">
                <button className="wx-toggle" aria-expanded={wxOpen} aria-controls="wx-body" onClick={() => setWxOpen((o) => !o)}>
                  {warns > 0 && <span className="wx-dot" aria-hidden />}
                  <span>{warns > 0 ? (warns === 1 ? t('Weather: 1 warning') : t('Weather: {n} warnings', { n: warns })) : t('Weather: nothing to warn about')}</span>
                  <span className="wx-chev" aria-hidden />
                </button>
                {wxOpen && (
                <div className="wx-body" id="wx-body">
                {!route.ferries?.length && (
                  <label className="iron-start">
                    {t('Weather, leaving at')}
                    <input type="datetime-local" value={leaveAt} onChange={(e) => setLeaveAt(e.target.value)} aria-label={t('When the ride leaves')} />
                  </label>
                )}
                {rain.stretches.length === 0 ? (
                  <p className="note">{t('No rain in the forecast for this ride.')}</p>
                ) : (
                  <p className="note warn">
                    {rain.stretches.slice(0, 3).map((x, n) => (
                      <span key={n}>
                        {n ? '; ' : ''}
                        {t('{rain} likely from km {from} to {to}, about {time}', { rain: n ? t(rainWord(x.mm)).toLowerCase() : t(rainWord(x.mm)), from: Math.round(x.fromKm), to: Math.round(x.toKm), time: at(x.atMin) })}
                      </span>
                    ))}
                    {rain.stretches.length > 3 ? `; ${t('and {n} more wet stretches', { n: rain.stretches.length - 3 })}` : ''}. {t('In all about {km} km in rain.', { km: Math.round(rain.wetKm) })}
                  </p>
                )}
                {rain.later && laterAt && (
                  <p className="note">
                    {rain.later.wetKm ? t('Leaving {h} h later, the forecast is about {km} km in rain.', { h: rain.later.hours, km: Math.round(rain.later.wetKm) }) : t('Leaving {h} h later, the forecast is dry.', { h: rain.later.hours })}{' '}
                    <button className="link" onClick={() => setLeaveAt(local(laterAt))}>
                      {t('Leave at {time}', { time: hhmm(laterAt) })}
                    </button>
                  </p>
                )}
                {soft && (
                  <p className="note warn">
                    {soft.frozen
                      ? t('About {mm} mm of rain or snow fell in the last 7 days on {km} km of unpaved road (km {from} to {to}), and it is freezing there now. Expect ice, frozen ruts or snow.', { mm: Math.round(soft.mm), km: Math.round(soft.km), from: Math.round(soft.fromKm), to: Math.round(soft.toKm) })
                      : `${t('About {mm} mm of rain fell in the last 7 days on {km} km of unpaved road (km {from} to {to}).', { mm: Math.round(soft.mm), km: Math.round(soft.km), from: Math.round(soft.fromKm), to: Math.round(soft.toKm) })} ${soft.mm >= MUD_MM ? t('Expect mud and soft ground.') : t('The ground may be soft.')}`}
                  </p>
                )}
                {rain.gust && (
                  <p className="note warn">
                    {t('Strong gusts: up to {ms} m/s around km {km}.', { ms: Math.round(rain.gust.ms), km: Math.round(rain.gust.km) })}
                  </p>
                )}
                {rain.cold && (
                  <p className="note warn">
                    {t('Cold: {c} °C around km {km}.', { c: Math.round(rain.cold.c), km: Math.round(rain.cold.km) })} {rain.cold.c <= 1 ? t('Ice is possible.') : ''}
                  </p>
                )}
                <p className="note">
                  {t('Forecast:')}{' '}
                  <a className="link" href="https://www.met.no/en" target="_blank" rel="noreferrer">
                    MET Norway
                  </a>
                  . {t('Showers move: likely, not certain.')}
                  {weather?.f.past7 ? (
                    <>
                      {' '}
                      {t('Rain of the last 7 days:')}{' '}
                      <a className="link" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
                        Open-Meteo
                      </a>
                      , {t('from the German weather model (DWD).')}
                    </>
                  ) : null}
                </p>
                </div>
                )}
              </div>
            );
          })()
        : null}
      {route?.ferries?.length ? (
        (() => {
          const leave = leaveAt ? new Date(leaveAt) : new Date();
          const boats = boatTimes(route.ferries, Number.isNaN(leave.getTime()) ? new Date() : leave);
          const home = new Date((Number.isNaN(leave.getTime()) ? Date.now() : leave.getTime()) + (route.hours * 60 + boats.waitMin) * 60000);
          return (
            <div className="boats">
              <label className="iron-start">
                {t('Boats, leaving at')}
                <input type="datetime-local" value={leaveAt} onChange={(e) => setLeaveAt(e.target.value)} aria-label={t('When the ride leaves')} />
              </label>
              <ol className="receipts">
                {boats.legs.map((b, n) => (
                  <li key={n}>
                    <b>
                      {b.f.from} – {b.f.to}
                    </b>{' '}
                    {b.known
                      ? t('at the port {arrive}, boat {sails} ({wait} wait), ashore {lands}', { arrive: hhmm(b.arrive), sails: hhmm(b.sails), wait: lateText(b.wait), lands: hhmm(b.lands) })
                      : t('at the port {arrive}, no timetable for that day yet; the crossing takes {min} min', { arrive: hhmm(b.arrive), min: b.f.minutes })}
                  </li>
                ))}
              </ol>
              <p className="from">
                {dayKey(home) !== dayKey(leave)
                  ? t('With the waiting ({wait}) the ride ends about {time} the next day.', { wait: lateText(boats.waitMin), time: hhmm(home) })
                  : t('With the waiting ({wait}) the ride ends about {time}.', { wait: lateText(boats.waitMin), time: hhmm(home) })}{' '}
                {t('Be at the port {min} min before; in summer book the boat ahead.', { min: BOARD_MIN })}
              </p>
            </div>
          );
        })()
      ) : null}
    </>
  );
}
