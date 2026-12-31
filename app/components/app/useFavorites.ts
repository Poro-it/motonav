// Favourites live on the server, shared by phone, PC and the MCP (moved out of App.tsx).
import { useEffect, useState } from 'react';
import { HOME_ID, loadPlaces, loadRoutes, type SavedPlace, type SavedRoute } from '@/lib/favorites';
import { exportGpx } from '@/lib/gpx';
import { t } from '@/lib/i18n';
import type { RouteSummary } from './types';
import { readTestStart, saveTestStart } from './util';

export function useFavorites({ setMessage }: { setMessage: (text: string) => void }) {
  const [savedRoutes, setSavedRoutes] = useState<RouteSummary[]>([]);
  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
  const [signedOut, setSignedOut] = useState(false); // the session ran out while the app was open

  // --- favourites live on the server, shared by phone, PC and the MCP ---
  const applyFavorites = (data: unknown) => {
    const d = data as { routes?: unknown; places?: unknown } | null;
    if (Array.isArray(d?.routes)) setSavedRoutes(d.routes);
    if (Array.isArray(d?.places)) setSavedPlaces(d.places);
  };
  // a failure is shown in the summary line and, while the Saved sheet covers that line, inside the sheet too
  const [savedError, setSavedError] = useState('');
  const favFailed = (text: string) => {
    setMessage(text);
    setSavedError(text);
  };
  const favRequest = async <T = unknown>(url: string, init?: RequestInit): Promise<T | null> => {
    try {
      setSavedError('');
      const res = await fetch(url, init);
      const data = await res.json();
      if (res.status === 401) {
        // the session ran out: said in place, with a button to sign in again, not a jump away mid-save
        favFailed(t('Your session has ended. Sign in again, then try once more.'));
        setSignedOut(true);
        return null;
      }
      if (!res.ok) {
        favFailed(data.error ?? t('Could not reach your saved list'));
        return null;
      }
      return data as T;
    } catch {
      favFailed(t('Could not reach your saved list'));
      return null;
    }
  };
  const postFavorite = (type: 'route' | 'place', item: unknown) =>
    favRequest('/api/favorites', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, item }) });

  useEffect(() => {
    (async () => {
      // Favourites saved in this browser before they moved to the server are
      // uploaded once, then removed here.
      const oldPlaces = loadPlaces();
      const oldRoutes = loadRoutes();
      let ok = true;
      for (const x of oldPlaces.reverse()) ok = !!(await postFavorite('place', x)) && ok;
      for (const r of oldRoutes.reverse()) ok = !!(await postFavorite('route', r)) && ok;
      if (ok && (oldPlaces.length || oldRoutes.length)) {
        try {
          localStorage.removeItem('motonav.places');
          localStorage.removeItem('motonav.routes');
        } catch {
          /* nothing to clean in a private window */
        }
      }
      const list = await favRequest<{ places?: SavedPlace[] }>('/api/favorites');
      // The test location this browser used to keep becomes home, once, if there is none yet.
      const old = readTestStart();
      if (list && old) {
        const has = Array.isArray(list.places) && list.places.some((x) => x.id === HOME_ID);
        const done = has || (await postFavorite('place', { id: HOME_ID, name: old.name, detail: old.detail, point: old.point }));
        if (done) saveTestStart(null);
        applyFavorites(has || !done ? list : done);
      } else applyFavorites(list);
    })();
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const gpxOfSaved = async (summary: RouteSummary) => {
    const r = await favRequest<SavedRoute>(`/api/favorites?route=${summary.id}`);
    if (r) exportGpx(r.name, r.route.coords);
  };
  const deleteRoute = async (id: string) => applyFavorites(await favRequest(`/api/favorites?type=route&id=${id}`, { method: 'DELETE' }));
  const deletePlace = async (id: string) => applyFavorites(await favRequest(`/api/favorites?type=place&id=${id}`, { method: 'DELETE' }));

  return { savedRoutes, savedPlaces, signedOut, savedError, applyFavorites, favRequest, postFavorite, gpxOfSaved, deleteRoute, deletePlace };
}
