// Rides kept on this phone for riding without a network, and the map download for a new one (moved out of App.tsx).
// Also registers the service worker that keeps the app and the map on the phone.
import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/i18n';
import { newId } from '@/lib/favorites';
import { canKeepMaps, downloadMap, dropRide, keepRide, offlineRides, type MapProgress, type OfflineSummary } from '@/lib/offline';
import type { KeptChoices, Route } from './types';

export function useOffline({ setMessage }: { setMessage: (text: string) => void }) {
  const [offlineList, setOfflineList] = useState<OfflineSummary[]>([]);
  const [download, setDownload] = useState<MapProgress | null>(null);
  const downloadStop = useRef<AbortController | null>(null);
  useEffect(() => {
    void offlineRides().then(setOfflineList);
    // The service worker keeps the app and the map on the phone. Not in
    // development: it would serve yesterday's code.
    if (process.env.NODE_ENV !== 'production' || !navigator.serviceWorker) return;
    void navigator.serviceWorker
      .register('/sw.js')
      // the 3D bike is loaded only when a ride starts: fetch it now, so it is kept too
      .then(() => import('@/lib/bikeLayer').catch(() => null))
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // files this page loaded before the worker was there
        const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((u) => u.startsWith(location.origin) && !u.includes('/api/'));
        reg.active?.postMessage({ type: 'keep', urls });
      })
      .catch(() => {
        /* no worker here: the app works, but only with a network */
      });
  }, []);
  // Keep the route on screen on this phone, with the map along it. `name` is what the route is called.
  const keepOffline = async (route: Route, name: string, choices: KeptChoices) => {
    if (download) return;
    const stop = new AbortController();
    downloadStop.current = stop;
    setDownload({ done: 0, total: 0, mb: 0 });
    let mapMb = 0;
    try {
      void navigator.storage?.persist?.(); // ask the phone not to clear it when space runs low
      if (canKeepMaps()) mapMb = await downloadMap(route.coords, setDownload, stop.signal);
    } catch {
      if (stop.signal.aborted) {
        setDownload(null);
        return;
      }
      // the map failed (no network now?): the route is still worth keeping
    }
    try {
      await keepRide({
        id: newId(),
        name: `${name} · ${new Date().toLocaleDateString()}`,
        savedAt: new Date().toISOString(),
        km: route.km,
        hours: route.hours,
        mapMb,
        route,
        choices,
      });
      setOfflineList(await offlineRides());
      setMessage(
        mapMb
          ? t('Kept on this phone: the route and {mb} MB of map. Open it from Saved.', { mb: mapMb < 10 ? mapMb.toFixed(1) : Math.round(mapMb) })
          : t('The route is kept on this phone, but not the map: that needs the installed app.'),
      );
    } catch {
      setMessage(t('This phone would not store the route'));
    }
    setDownload(null);
  };
  const dropOffline = async (id: string) => {
    await dropRide(id).catch(() => {});
    setOfflineList(await offlineRides());
  };
  return { offlineList, download, downloadStop, keepOffline, dropOffline };
}
