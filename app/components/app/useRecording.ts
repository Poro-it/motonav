// Recording a ride, and playing it back (moved out of App.tsx).
// With the switch on, a ride is recorded from Ride to Stop: where the rider
// really went, off the planned line too. "Record without a route" does the
// same with no navigation at all.
import { useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import { t } from '@/lib/i18n';
import {
  beginRecording,
  dropRecording,
  setCounted,
  endRecording,
  getRecording,
  listRecordings,
  pointCount,
  pointOf,
  recordedSoFar,
  recordingAt,
  recordingGpx,
  recordingNow,
  recordPoint,
  settleRecordings,
  speedPieces,
  type Recording,
  type RecSummary,
} from '@/lib/rideLog';
import type { Route } from './types';
import { SPEED_COLORS } from './util';

type WakeLockNavigator = Navigator & { wakeLock?: { request: (kind: 'screen') => Promise<{ release: () => Promise<void> }> } };

export function useRecording({
  map,
  riding,
  ridingRef,
  route,
  routeName,
  testRide,
  setMessage,
  setShowSaved,
}: {
  map: RefObject<maplibregl.Map | null>;
  riding: boolean;
  ridingRef: RefObject<boolean>;
  route: Route | null;
  routeName: (r: { km: number }) => string;
  testRide: boolean;
  setMessage: (text: string) => void;
  setShowSaved: (open: boolean) => void;
}) {
  const [recordOn, setRecordOn] = useState(false);
  const [recordings, setRecordings] = useState<RecSummary[]>([]);
  const [freeRec, setFreeRec] = useState<{ km: number; seconds: number } | null>(null);
  const [replay, setReplay] = useState<Recording | null>(null);
  const [replayS, setReplayS] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playX, setPlayX] = useState(20);
  const navRec = useRef(false);
  const freeWatch = useRef<{ watch: number; tick: ReturnType<typeof setInterval>; lock: { release: () => Promise<void> } | null } | null>(null);
  const replayMarker = useRef<maplibregl.Marker | null>(null);
  const loadRecordings = () => void listRecordings().then(setRecordings);
  useEffect(() => {
    try {
      setRecordOn(localStorage.getItem('motonav.record') === '1');
    } catch {
      /* no storage: off */
    }
    void settleRecordings().then(loadRecordings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const recorded = (rec: Recording | null) => {
    if (rec) setMessage(t('Ride recorded: {km} km. It is under Saved, Recorded rides.', { km: rec.km.toFixed(1) }));
    loadRecordings();
  };
  useEffect(() => {
    if (riding && recordOn && !recordingNow()) {
      beginRecording(route ? routeName(route) : t('Recorded ride'), testRide);
      navRec.current = true;
    } else if (!riding && navRec.current) {
      navRec.current = false;
      void endRecording().then(recorded);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [riding]);
  const stopFreeRec = () => {
    const f = freeWatch.current;
    if (!f) return;
    freeWatch.current = null;
    navigator.geolocation.clearWatch(f.watch);
    clearInterval(f.tick);
    void f.lock?.release().catch(() => {});
    setFreeRec(null);
    // navigation started meanwhile and took the recording over: it ends with the ride
    if (!navRec.current) void endRecording().then(recorded);
  };
  const startFreeRec = async () => {
    if (freeWatch.current || recordingNow()) return;
    if (!navigator.geolocation) {
      setMessage(t('This browser gives no location, so there is nothing to record.'));
      return;
    }
    beginRecording(t('Ride without a route'), false);
    let lock: { release: () => Promise<void> } | null = null;
    try {
      lock = (await (navigator as WakeLockNavigator).wakeLock?.request('screen')) ?? null;
    } catch {
      /* the screen may dim */
    }
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        // while navigating, the ride itself passes the positions on
        if (ridingRef.current) return;
        recordPoint(
          [pos.coords.longitude, pos.coords.latitude],
          pos.coords.speed != null && !Number.isNaN(pos.coords.speed) ? pos.coords.speed : null,
          pos.coords.altitude ?? null,
          pos.coords.accuracy ?? 30,
        );
      },
      () => setMessage(t('No GPS position. Check that location is allowed for this page.')),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
    const tick = setInterval(() => setFreeRec(recordedSoFar()), 2000);
    freeWatch.current = { watch, tick, lock };
    setFreeRec({ km: 0, seconds: 0 });
    setMessage(t('Recording. Keep this page open and the screen on: a phone stops giving positions to a page in the background.'));
  };

  const drawReplay = (rec: Recording | null) => {
    const m = map.current;
    if (!m) return;
    if (!m.getSource('replay')) {
      if (!rec) return;
      m.addSource('replay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'replay',
        type: 'line',
        source: 'replay',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'band'], 0, SPEED_COLORS[0], 1, SPEED_COLORS[1], 2, SPEED_COLORS[2], 3, SPEED_COLORS[3], SPEED_COLORS[4]],
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 3, 14, 6, 18, 10],
        },
      });
    }
    (m.getSource('replay') as maplibregl.GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: rec ? speedPieces(rec).map((x) => ({ type: 'Feature', properties: { band: x.band }, geometry: { type: 'LineString', coordinates: x.line } })) : [],
    });
  };
  const openRecording = async (id: string) => {
    const rec = await getRecording(id);
    if (!rec || pointCount(rec) < 2) {
      setMessage(t('Could not open that ride: no connection, and it is not on this phone.'));
      return;
    }
    setShowSaved(false);
    setMessage('');
    setPlaying(false);
    setReplayS(0);
    setReplay(rec);
    drawReplay(rec);
    const m = map.current;
    if (!m) return;
    const box = new maplibregl.LngLatBounds();
    for (let i = 0; i < pointCount(rec); i++) box.extend(pointOf(rec, i).p);
    m.fitBounds(box, { padding: { top: 80, bottom: 280, left: 40, right: 40 }, duration: 600, maxZoom: 16 });
    const dot = document.createElement('div');
    dot.className = 'marker marker-replay';
    replayMarker.current?.remove();
    replayMarker.current = new maplibregl.Marker({ element: dot }).setLngLat(pointOf(rec, 0).p).addTo(m);
  };
  const closeReplay = () => {
    setPlaying(false);
    setReplay(null);
    drawReplay(null);
    replayMarker.current?.remove();
    replayMarker.current = null;
  };
  const replayNow = replay ? recordingAt(replay, replayS) : null;
  useEffect(() => {
    if (replay) replayMarker.current?.setLngLat(recordingAt(replay, replayS).p);
  }, [replay, replayS]);
  useEffect(() => {
    if (!playing || !replay) return;
    let last = Date.now();
    const t = setInterval(() => {
      const now = Date.now();
      const step = ((now - last) / 1000) * playX;
      last = now;
      setReplayS((s) => {
        const next = Math.min(replay.seconds, s + step);
        if (next >= replay.seconds) setPlaying(false);
        return next;
      });
    }, 100);
    return () => clearInterval(t);
  }, [playing, replay, playX]);
  const gpxOfRecording = async (id: string) => {
    const rec = replay?.id === id ? replay : await getRecording(id);
    if (!rec) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([recordingGpx(rec)], { type: 'application/gpx+xml' }));
    a.download = `motonav-ride-${rec.startedAt.slice(0, 10)}.gpx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  const deleteRecording = async (id: string) => {
    if (replay?.id === id) closeReplay();
    await dropRecording(id);
    loadRecordings();
  };
  // a planned route kept as ridden: in or out of the ridden roads
  const countRecording = async (id: string, counted: boolean) => {
    setRecordings((list) => list.map((r) => (r.id === id ? { ...r, counted } : r)));
    if (!(await setCounted(id, counted))) {
      setMessage(t('Could not change that. Try again when you have a network.'));
      loadRecordings();
    }
  };

  return {
    recordOn,
    setRecordOn,
    recordings,
    loadRecordings,
    freeRec,
    startFreeRec,
    stopFreeRec,
    replay,
    replayNow,
    replayS,
    setReplayS,
    playing,
    setPlaying,
    playX,
    setPlayX,
    openRecording,
    closeReplay,
    gpxOfRecording,
    deleteRecording,
    countRecording,
  };
}
