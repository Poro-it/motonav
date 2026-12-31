// Plans the route again on every change of the choices: asks /api/route, waits out a long plan,
// and keeps "Another loop" from showing the same loops (moved out of App.tsx).
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '@/lib/i18n';
import type { Weights } from '@/lib/model';
import { encodePath, thinPath } from '@/lib/pathCode';
import type { Added, Bike, LonLat, Mode, Place, Route, Shun } from './types';
import { fmtTime } from './util';

export function useRoutePlan({
  start,
  points,
  mode,
  end,
  weights,
  gravel,
  rough,
  targetBy,
  hours,
  km,
  seed,
  iron,
  ironStation,
  ironShape,
  shunAsked,
  shunKey,
  bike,
  brands,
  retryNo,
  pinnedKey,
  requestNo,
  anotherTap,
  baseRoute,
  setPlanFailed,
  setRoute,
  setChoices,
  setBusy,
  setMessage,
  setAdded,
}: {
  start: LonLat | null;
  points: Place[];
  mode: Mode;
  end: Place | null;
  weights: Weights;
  gravel: boolean;
  rough: boolean;
  targetBy: 'hours' | 'km';
  hours: number;
  km: number;
  seed: number;
  iron: string;
  ironStation: boolean;
  ironShape: string;
  shunAsked: Shun | undefined;
  shunKey: string;
  bike: Bike;
  brands: string[];
  retryNo: number;
  pinnedKey: RefObject<string>;
  requestNo: RefObject<number>;
  anotherTap: RefObject<boolean>;
  baseRoute: RefObject<Route | null>;
  setPlanFailed: (why: '' | 'retry' | 'offline' | 'signin') => void;
  setRoute: (r: Route | null) => void;
  setChoices: (list: Route[]) => void;
  setBusy: (on: boolean) => void;
  setMessage: (text: string) => void;
  setAdded: (list: Added[]) => void;
}) {
  // Loops shown for the current start and settings, so "Another loop" asks
  // for one that is at least 70% new road.
  const shownLoops = useRef<{ key: string; codes: string[] }>({ key: '', codes: [] });
  // A plan that takes long: seconds waited so far (0 when none), the job the
  // server runs it as, and how to give up on it.
  const [longPlan, setLongPlan] = useState(0);
  const planJob = useRef('');
  const planStop = useRef(() => {});
  useEffect(() => {
    if (!start) return;
    setPlanFailed('');
    // (a saved route has no route points, so its key stays as it was written)
    if (!points.length && JSON.stringify([mode, start, end?.point ?? null, weights, gravel, targetBy, hours, km, seed, iron, ironStation, ironShape]) === pinnedKey.current)
      return;
    if (mode === 'ab' && !end) {
      setRoute(null);
      return;
    }
    const no = ++requestNo.current;
    const ctrl = new AbortController();
    const loopKey = mode === 'round' && !iron ? JSON.stringify([start, points.map((p) => p.point), weights, gravel, rough, targetBy, hours, km]) : '';
    const avoid = anotherTap.current && loopKey && shownLoops.current.key === loopKey ? shownLoops.current.codes : [];
    anotherTap.current = false;
    const timer = setTimeout(async () => {
      setBusy(true);
      setPlanFailed('');
      try {
        let res = await fetch('/api/route', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            wait: true, // a long plan answers "still planning" and is asked for again
            mode,
            start,
            end: end?.point,
            weights,
            gravel,
            rough: gravel && rough,
            ...(shunAsked ? { shun: shunAsked } : {}),
            target: targetBy === 'hours' ? { hours } : { km },
            seed,
            ...(avoid.length ? { avoid } : {}),
            bike: { rangeKm: bike.rangeKm, fastRangeKm: bike.fastRangeKm, reservePct: bike.reservePct, brands },
            ...(iron ? { ironbutt: iron, ironStation, ironShape } : {}),
            ...(!iron && points.length ? { through: points.map((p) => ({ name: p.name, lon: p.point[0], lat: p.point[1] })) } : {}),
          }),
        });
        let data = await res.json();
        // A long one: the server plans on, and is asked every few seconds.
        // The wait survives a locked screen; asking the same ride again after
        // a reload joins the plan already under way.
        if (res.status === 202 && data.job) {
          const job = data.job as string;
          const since = Date.now();
          planJob.current = job;
          setLongPlan(8); // the server waited this long before saying so
          while (res.status === 202) {
            await new Promise((r) => setTimeout(r, 3000));
            if (ctrl.signal.aborted) return;
            setLongPlan(8 + Math.round((Date.now() - since) / 1000));
            try {
              res = await fetch(`/api/route?job=${job}`, { signal: ctrl.signal });
              data = await res.json();
            } catch (e) {
              if ((e as Error).name === 'AbortError') return;
              // no connection for a moment: the plan goes on, keep asking
            }
          }
          planJob.current = '';
        }
        if (no !== requestNo.current) return;
        if (res.status === 401) {
          // the session ran out: said plainly, with a button to sign in again (not a silent jump away)
          setRoute(null);
          setMessage(t('Your session has ended. Sign in again to plan.'));
          setPlanFailed('signin');
        } else if (!res.ok) {
          setRoute(null);
          setMessage(data.error ?? t('Could not calculate a route'));
          setPlanFailed(res.status >= 500 ? 'offline' : 'retry');
        } else {
          // the other loops the planner found come along, to pick from
          const { others, ...main } = data as Route & { others?: Route[] };
          const all = [main, ...(Array.isArray(others) ? others : [])];
          baseRoute.current = main;
          setAdded([]);
          setRoute(main);
          setChoices(all.length > 1 ? all : []);
          if (loopKey) {
            // all of them count as shown: "Another loop" then brings new ones
            const codes = all.map((r) => encodePath(thinPath(r.coords)));
            const list = shownLoops.current.key === loopKey ? shownLoops.current.codes : [];
            shownLoops.current = { key: loopKey, codes: [...list.filter((c) => !codes.includes(c)), ...codes].slice(-12) };
          }
          // A loop through chosen places is as long as they make it.
          const want = targetBy === 'hours' ? hours : km;
          const got = targetBy === 'hours' ? data.hours : data.km;
          const text = (v: number) => (targetBy === 'hours' ? fmtTime(v) : `${Math.round(v)} km`);
          const same = typeof data.same === 'number' && data.same > 0.3 ? Math.round(data.same * 100) : 0;
          setMessage(
            same
              ? t('No loop here is 70% new road: {pct}% of this one was in loops shown before.', { pct: same })
              : mode === 'round' && !iron && points.length && Math.abs(got - want) / want > 0.2
              ? (points.length === 1 ? t('Through {place} the ride is {got}, not {want}.', { place: points[0].name, got: text(got), want: text(want) }) : t('Through these places the ride is {got}, not {want}.', { got: text(got), want: text(want) }))
              : typeof data.newShare === 'number'
              ? t('{pct}% of this loop is road you have not ridden.', { pct: Math.round(data.newShare * 100) })
              : '',
          );
        }
      } catch (e) {
        if ((e as Error).name !== 'AbortError' && no === requestNo.current) {
          setRoute(null);
          setMessage(t('Could not reach the route server'));
          setPlanFailed('offline');
        }
      } finally {
        if (no === requestNo.current) {
          setBusy(false);
          setLongPlan(0);
        }
      }
    }, 300);
    planStop.current = () => {
      ctrl.abort();
      if (planJob.current) void fetch(`/api/route?job=${planJob.current}`, { method: 'DELETE' }).catch(() => {});
      planJob.current = '';
      setLongPlan(0);
    };
    return () => {
      clearTimeout(timer);
      planStop.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- shunKey stands for shunAsked
  }, [mode, start, end, points, weights, gravel, rough, targetBy, hours, km, seed, bike.rangeKm, bike.fastRangeKm, bike.reservePct, brands, iron, ironStation, ironShape, shunKey, retryNo]);
  return { longPlan, planStop };
}
