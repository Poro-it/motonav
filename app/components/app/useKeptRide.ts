// A ride stopped for later, kept on the phone and on the account, and continued from where it stopped (moved out of App.tsx).
import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '@/lib/i18n';
import { forgetRide, keepLine, keepProgress, keptRide, type RideState } from '@/lib/rideState';
import type { Route } from './types';
import type { Ride } from './useIronRide';

export function useKeptRide({
  ride,
  riding,
  route,
  baseRoute,
  rideLine,
  showKept,
  setMessage,
}: {
  ride: Ride;
  riding: boolean;
  route: Route | null;
  baseRoute: RefObject<Route | null>;
  // the line of a ride as it is kept: its name, length, route and the choices behind it
  rideLine: (r: Route) => { name: string; km: number; route: Route; choices: Record<string, unknown> };
  showKept: (choices: RideState['choices'], r: Route) => void;
  setMessage: (text: string) => void;
}) {
  // --- a ride stopped for later ---
  // The ride keeps itself while it is ridden: the line when it changes, the
  // progress every few seconds. Stopped for the night, closed or crashed, it
  // is offered again when the app opens.
  const [keptRideState, setKeptRideState] = useState<RideState | null>(null);
  const [stopAsk, setStopAsk] = useState(false);
  const resuming = useRef<RideState | null>(null);
  const lineSent = useRef<{ route: Route | null; at: number }>({ route: null, at: 0 });
  useEffect(() => {
    void keptRide().then(setKeptRideState);
  }, []);
  const rideProgress = () => ({ savedAt: new Date().toISOString(), ...ride.progress() });
  const ridingOn = riding && ride.view?.phase !== 'arrived';
  useEffect(() => {
    if (!ridingOn || !route) return;
    // a test ride stays on this phone; a real one also goes to the account,
    // the line at most every five minutes (a reroute makes a new one)
    const real = !ride.testRide;
    const save = (account: boolean) => {
      const r = baseRoute.current ?? route;
      if (lineSent.current.route !== r) {
        const send = account && real;
        void keepLine(rideLine(r), rideProgress(), send);
        if (send) lineSent.current = { route: r, at: Date.now() };
        else if (lineSent.current.route) lineSent.current.route = null;
      } else void keepProgress(rideProgress(), account && real);
    };
    lineSent.current = { route: null, at: 0 };
    save(true);
    const every = setInterval(() => save(Date.now() - lineSent.current.at > 300000), 15000);
    const hidden = () => document.visibilityState === 'hidden' && save(false);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', hidden);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ridingOn, route?.coords]);
  // Arrived: there is nothing left to continue.
  useEffect(() => {
    if (ride.view?.phase !== 'arrived') return;
    void forgetRide();
    setKeptRideState(null);
  }, [ride.view?.phase]);
  const saveForLater = async () => {
    const r = baseRoute.current ?? route;
    if (r) {
      const state = { ...rideLine(r), ...rideProgress() };
      await keepLine(state, state, !ride.testRide);
      setKeptRideState(state);
      setMessage(t('Ride saved. Continue it any time from here.'));
    }
    setStopAsk(false);
    ride.stop();
  };
  const endRide = () => {
    void forgetRide();
    setKeptRideState(null);
    setStopAsk(false);
    ride.stop();
  };
  const continueRide = () => {
    const k = keptRideState;
    if (!k) return;
    resuming.current = k;
    showKept(k.choices, k.route as Route);
    setKeptRideState(null);
    setMessage('');
  };
  // The kept line is on screen: ride on from where it stopped. From there the
  // ride finds the rider itself, and plans a new way when they are elsewhere.
  useEffect(() => {
    const k = resuming.current;
    if (!k || route !== k.route) return;
    resuming.current = null;
    ride.start(k.test, { alongKm: k.alongKm, usedKm: k.usedKm });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);
  return { keptRideState, setKeptRideState, stopAsk, setStopAsk, saveForLater, endRide, continueRide };
}
