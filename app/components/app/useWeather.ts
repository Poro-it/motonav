// The weather of a planned route, and of the road ahead while riding (moved out of App.tsx).
import { useEffect, useRef, useState } from 'react';
import { rainAhead, rainView, rainWord, samples, samplesAhead, softGround, type Forecast, type Samples } from '@/lib/rain';
import type { RainAhead } from './RideScreen';
import type { Route } from './types';
import type { Ride } from './useIronRide';

export function useWeather({ route, riding, leaveAt, ride }: { route: Route | null; riding: boolean; leaveAt: string; ride: Ride }) {
  // --- weather along the planned route (lib/rain.ts, /api/weather) ---
  // Asked again when the route or the leaving time changes; not while riding.
  const [weather, setWeather] = useState<{ s: Samples; f: Forecast } | null>(null);
  const [wxOpen, setWxOpen] = useState(false); // weather box: shut until asked, so Start stays in reach on a phone
  useEffect(() => {
    setWeather(null);
    if (!route || riding || route.coords.length < 2) return;
    const ctrl = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ask = async (again: boolean) => {
      try {
        const s = samples(route.coords, route.km, route.hours);
        const leave = leaveAt ? new Date(leaveAt) : new Date();
        const res = await fetch('/api/weather', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ points: s.points, leave: (Number.isNaN(leave.getTime()) ? new Date() : leave).toISOString(), past: !!route.unpaved?.length }),
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        const f = (await res.json()) as Forecast;
        setWeather({ s, f });
        // last week's rain was still being fetched: one more try in a minute
        if (f.pastPending && !again) retry = setTimeout(() => void ask(true), 60000);
      } catch {
        // no forecast (offline, service down): the plan simply shows none
      }
    };
    const wait = setTimeout(() => void ask(false), 700);
    return () => {
      clearTimeout(wait);
      clearTimeout(retry);
      ctrl.abort();
    };
  }, [route, leaveAt, riding]);
  const rain = weather && route ? rainView(weather.s, weather.f) : null;
  const soft = weather && route ? softGround(weather.s, weather.f, route.unpaved) : null;
  // While riding: the forecast for the road ahead, asked every 15 minutes
  // from where the rider is. Spoken when rain first shows up ahead, and again
  // only after a dry spell or 45 minutes.
  const [ahead, setAhead] = useState<RainAhead | null>(null);
  const aheadFrom = useRef({ km: 0, coords: route?.coords, kmh: 60 });
  aheadFrom.current = { km: ride.view?.alongKm ?? 0, coords: route?.coords, kmh: route && route.hours > 0 ? route.km / route.hours : 60 };
  const aheadSaid = useRef(0);
  useEffect(() => {
    setAhead(null);
    aheadSaid.current = 0;
    if (!riding) return;
    let off = false;
    const check = async () => {
      const { km, coords, kmh } = aheadFrom.current;
      if (!coords || coords.length < 2 || !navigator.onLine) return;
      try {
        const s = samplesAhead(coords, km, kmh);
        if (!s.points.length) return;
        const res = await fetch('/api/weather', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ points: s.points, leave: new Date().toISOString() }) });
        if (!res.ok || off) return;
        const hit = rainAhead(s, (await res.json()) as Forecast, km);
        setAhead(hit ? { ...hit, at: Date.now() } : null);
        if (!hit) aheadSaid.current = 0;
        else if (Date.now() - aheadSaid.current > 45 * 60000) {
          aheadSaid.current = Date.now();
          ride.say(hit.km < 5 ? `${rainWord(hit.mm)} likely on the road here` : `${rainWord(hit.mm)} likely in about ${Math.round(hit.km / 5) * 5} kilometres`);
        }
      } catch {
        // no connection: the next round tries again
      }
    };
    const first = setTimeout(check, 20000);
    const every = setInterval(check, 15 * 60000);
    return () => {
      off = true;
      clearTimeout(first);
      clearInterval(every);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riding]);
  return { weather, rain, soft, ahead, wxOpen, setWxOpen };
}
