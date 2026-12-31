// Iron Butt on the road: the clock, the next receipt stop, the alarms, and the ride log (moved out of App.tsx).
import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';
import { measure, pointAt } from '@/lib/nav';
import type { useRide } from '../useRide';
import type { LogEntry, Route } from './types';
import { lateText, readStored, RECEIPT_LABEL, store } from './util';

export type Ride = ReturnType<typeof useRide>;
export type IronNow = {
  next: NonNullable<Route['ironbutt']>['receipts'][number];
  toKm: number;
  lateMin: number;
  due: string;
  eta: string;
  deadline: string;
  leftH: number;
  atStop: boolean;
};

export function useIronRide({ route, ride, riding }: { route: Route | null; ride: Ride; riding: boolean }) {
  const [ironLog, setIronLog] = useState<LogEntry[]>(() => readStored<LogEntry[]>('motonav.ironLog', []));
  const [logging, setLogging] = useState<string | null>(null); // odometer being typed for a log entry

  // --- Iron Butt on the road: the clock, the next receipt stop, and alarms ---
  // The clock starts with the ride and restarts when the start receipt is
  // logged. It is kept, so reloading the page mid-ride does not lose it.
  const [ironClock, setIronClock] = useState(0);
  const ironAlarm = useRef({ stoppedSince: 0, lateSaid: 0, goSaid: 0 });
  useEffect(() => {
    const plan = route?.ironbutt;
    if (!riding || !plan) return;
    const kept = readStored('motonav.ironClock', { at: 0, id: '' });
    const fresh = kept.id === plan.id && Date.now() - kept.at < plan.limitH * 3.6e6;
    const at = fresh ? kept.at : Date.now();
    if (!fresh) store('motonav.ironClock', { at, id: plan.id });
    setIronClock(at);
    ironAlarm.current = { stoppedSince: 0, lateSaid: 0, goSaid: 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riding, route?.ironbutt?.id]);
  // Where the ride stands against its plan, worked out again at every position.
  const ironNow: IronNow | null = (() => {
    const plan = route?.ironbutt;
    const v = ride.view;
    if (!plan || !v || !ironClock || v.phase === 'arrived') return null;
    const next = plan.receipts.find((r) => r.alongKm > v.alongKm + 0.3) ?? plan.receipts[plan.receipts.length - 1];
    const toKm = Math.max(0, next.alongKm - v.alongKm);
    const elapsedH = (Date.now() - ironClock) / 3.6e6;
    // arrival at the planned pace (the speed limits), from where the rider is now
    const etaH = elapsedH + toKm / (plan.countedKm / plan.rideH);
    const lateMin = Math.round((etaH - next.atH) * 60);
    // clock time, with "tomorrow" when it is past midnight from now
    const hhmm = (h: number) => {
      const d = new Date(ironClock + h * 3.6e6);
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return d.toDateString() === new Date().toDateString() ? time : `${time} ${d.getTime() > Date.now() ? t('tomorrow') : t('yesterday')}`;
    };
    const atStop = plan.receipts.some((r) => Math.abs(r.alongKm - v.alongKm) < 1);
    return { next, toKm, lateMin, due: hhmm(next.atH), eta: hhmm(etaH), deadline: hhmm(plan.limitH), leftH: plan.limitH - elapsedH, atStop };
  })();
  // While the ride is paused no positions come in: a slow tick keeps the
  // pause time on screen and the Iron Butt stop alarm alive.
  const [pauseTick, setPauseTick] = useState(0);
  useEffect(() => {
    if (!ride.pausedAt) return;
    const t = setInterval(() => setPauseTick((n) => n + 1), 10000);
    return () => clearInterval(t);
  }, [ride.pausedAt]);
  const pausedMin = ride.pausedAt ? Math.floor((Date.now() - ride.pausedAt) / 60000) : 0;
  // Alarms: behind schedule (again every 15 minutes), and standing at a stop
  // longer than the 12 minutes the plan allows (again every 5 minutes).
  // A test ride runs at many times real speed, so the clock means nothing there.
  useEffect(() => {
    const v = ride.view;
    if (!ironNow || !v || ride.testRide) return;
    const a = ironAlarm.current;
    const now = Date.now();
    if (ride.pausedAt) a.stoppedSince ||= ride.pausedAt;
    else if (v.speedKmh < 3) a.stoppedSince ||= now;
    else a.stoppedSince = 0;
    const stoppedMin = a.stoppedSince ? (now - a.stoppedSince) / 60000 : 0;
    if (stoppedMin >= 12 && now - a.goSaid > 5 * 60000) {
      a.goSaid = now;
      ride.say(`You have been stopped for ${Math.round(stoppedMin)} minutes. Time to ride.`, true);
    } else if (!a.stoppedSince && ironNow.lateMin >= 10 && now - a.lateSaid > 15 * 60000) {
      a.lateSaid = now;
      ride.say(`You are late. ${lateText(ironNow.lateMin).replace('min', 'minutes').replace(' h ', ' hours ')} behind schedule for the next stop.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ride.view, pauseTick]);
  const ironStoppedMin = ironAlarm.current.stoppedSince && !ride.testRide ? Math.floor((Date.now() - ironAlarm.current.stoppedSince) / 60000) : 0;

  // --- Iron Butt ride log ---
  const saveLog = (list: LogEntry[]) => {
    setIronLog(list);
    store('motonav.ironLog', list);
  };
  // One entry: now, here, with the odometer the rider typed. The place is
  // the planned receipt stop when within 3 km of one.
  const logStop = (odometer: string) => {
    const plan = route?.ironbutt;
    if (!route || !plan) return;
    const km = ride.view?.alongKm ?? 0;
    const at = pointAt(route.coords, measure(route.coords), km).point;
    const stop = plan.receipts.find((r) => Math.abs(r.alongKm - km) < 3);
    const now = new Date();
    saveLog([
      ...ironLog,
      {
        at: now.toISOString(),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone || `UTC${-now.getTimezoneOffset() / 60}`,
        place: stop ? `${RECEIPT_LABEL[stop.type]}: ${stop.name}` : `Route km ${Math.round(km)}`,
        lat: +at[1].toFixed(5),
        lon: +at[0].toFixed(5),
        routeKm: Math.round(km),
        odometer: +odometer > 0 ? Math.round(+odometer) : null,
        ride: plan.name,
      },
    ]);
    // the start receipt is what starts the official clock
    if (stop?.type === 'start') {
      store('motonav.ironClock', { at: now.getTime(), id: plan.id });
      setIronClock(now.getTime());
    }
    setLogging(null);
  };
  const exportLog = () => {
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [
      ['Ride', 'Date', 'Time', 'Time zone', 'Place', 'Latitude', 'Longitude', 'Route km', 'Odometer km'],
      ...ironLog.map((e) => {
        const d = new Date(e.at);
        return [e.ride, d.toLocaleDateString('en-CA'), d.toLocaleTimeString('en-GB'), e.zone, e.place, e.lat, e.lon, e.routeKm, e.odometer ?? ''];
      }),
    ];
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'iron-butt-ride-log.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return { ironLog, saveLog, logging, setLogging, logStop, exportLog, ironNow, pausedMin, ironStoppedMin };
}
