// Route preview: the camera flies along the planned route in 3D, high and quick,
// so the passes and valleys are seen before the ride. The whole route takes
// 30 to 90 s (by its length); 3x on a tap. A drag on the map pauses it. At the
// end, or on Close, the map goes back to where it was.
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { t } from '@/lib/i18n';

type LonLat = [number, number];

const kmBetween = (a: LonLat, b: LonLat) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const bearingOf = (a: LonLat, b: LonLat) => {
  const r = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
  const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
};

// the point `km` along the line; `along` holds the km at each point
function pointAt(coords: LonLat[], along: number[], km: number): LonLat {
  if (km <= 0) return coords[0];
  if (km >= along[along.length - 1]) return coords[coords.length - 1];
  let lo = 0;
  let hi = along.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (along[mid] <= km) lo = mid;
    else hi = mid;
  }
  const f = (km - along[lo]) / (along[hi] - along[lo] || 1);
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * f, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * f];
}

export function useFlyover(map: MutableRefObject<maplibregl.Map | null>, coords: LonLat[] | null) {
  const [on, setOn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [km, setKm] = useState(0);
  const at = useRef(0);
  const before = useRef<maplibregl.EaseToOptions | null>(null);
  const line = useRef<{ coords: LonLat[]; along: number[]; total: number } | null>(null);

  const close = useCallback(() => {
    setOn(false);
    setPlaying(false);
    const m = map.current;
    if (m && before.current) m.easeTo({ ...before.current, duration: 800 });
    before.current = null;
  }, [map]);

  const start = useCallback(() => {
    const m = map.current;
    if (!m || !coords || coords.length < 2) return;
    const along = [0];
    for (let i = 1; i < coords.length; i++) along.push(along[i - 1] + kmBetween(coords[i - 1], coords[i]));
    line.current = { coords, along, total: along[along.length - 1] };
    before.current = { center: m.getCenter(), zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch(), padding: m.getPadding() };
    at.current = 0;
    setKm(0);
    setSpeed(1);
    setOn(true);
    setPlaying(true);
  }, [map, coords]);

  // a new route ends the preview of the old one (the same route given again, with more on it, does not)
  useEffect(() => {
    const was = line.current?.coords;
    const same = (a: LonLat[] | null | undefined, b: LonLat[] | null | undefined) =>
      !!a && !!b && a.length === b.length && a[0][0] === b[0][0] && a[0][1] === b[0][1] && a[a.length - 1][0] === b[b.length - 1][0] && a[a.length - 1][1] === b[b.length - 1][1];
    if (on && was && !same(was, coords)) close();
  }, [coords, on, close]);

  useEffect(() => {
    const m = map.current;
    const l = line.current;
    if (!on || !playing || !m || !l) return;
    const { total } = l;
    // 100 km in about 30 s, 1000 km in 60 s, the longest in 90 s
    const seconds = Math.min(90, Math.max(30, 25 + total * 0.035));
    const kmPerS = (total / seconds) * speed;
    // higher over a long route: the land goes by at a speed the eye can follow
    // (closer than about 12 and the camera sits inside the Alps' mountainsides)
    const zoom = Math.min(11.8, Math.max(9, 12.2 - Math.log2(Math.max(1, total / 40)) * 0.55));
    // the spot now flown over sits low on the screen, the way ahead above it
    const padding = { top: Math.round(m.getContainer().clientHeight * 0.35), bottom: 0, left: 0, right: 0 };
    const lookKm = 1.5 * 2 ** (12 - zoom); // the way ahead the camera turns to
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let heading = bearingOf(pointAt(l.coords, l.along, at.current), pointAt(l.coords, l.along, at.current + lookKm));
    const place = () => {
      const here = pointAt(l.coords, l.along, at.current);
      const want = bearingOf(pointAt(l.coords, l.along, at.current - lookKm), pointAt(l.coords, l.along, at.current + lookKm));
      return { here, want };
    };
    // the rider takes the map: the preview waits (only their own drag or pinch, not the camera's jumps)
    const pause = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) setPlaying(false);
    };
    m.on('dragstart', pause);
    m.on('zoomstart', pause);
    let raf = 0;
    let timer = 0;
    let last = performance.now();
    let shown = 0;
    if (still) {
      // no gliding: the camera stops at twelve places along the route
      const step = () => {
        const { here, want } = place();
        m.jumpTo({ center: here, zoom, pitch: 60, bearing: want, padding });
        setKm(at.current);
        if (at.current >= total) return setPlaying(false);
        at.current = Math.min(total, at.current + total / 12);
        timer = window.setTimeout(step, 2000 / speed);
      };
      step();
    } else {
      const frame = (now: number) => {
        const dt = Math.min(0.1, (now - last) / 1000);
        last = now;
        at.current = Math.min(total, at.current + kmPerS * dt);
        const { here, want } = place();
        // the camera turns smoothly, the short way round
        const diff = ((want - heading + 540) % 360) - 180;
        heading = (heading + diff * (1 - Math.exp(-dt / 0.9)) + 360) % 360;
        m.jumpTo({ center: here, zoom, pitch: 62, bearing: heading, padding });
        if (now - shown > 250) {
          shown = now;
          setKm(at.current);
        }
        if (at.current >= total) {
          setKm(total);
          setPlaying(false);
          return;
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    }
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      m.off('dragstart', pause);
      m.off('zoomstart', pause);
    };
  }, [on, playing, speed, map]);

  const toggle = useCallback(() => {
    const l = line.current;
    if (!playing && l && at.current >= l.total) at.current = 0;
    setPlaying(!playing);
  }, [playing]);

  return { on, playing, speed, km, total: line.current?.total ?? 0, start, close, toggle, faster: () => setSpeed(speed === 1 ? 3 : 1) };
}

export function FlyBar({ fly }: { fly: ReturnType<typeof useFlyover> }) {
  return (
    <section className="ridebar replaybar flybar" aria-label={t('Route preview')}>
      <p className="note">
        <b>{t('Route preview')}</b>{' '}
        {t('{km} of {total} km', { km: Math.round(fly.km), total: Math.round(fly.total) })}
      </p>
      <div className="actions">
        <button className="primary" onClick={fly.toggle}>
          {fly.playing ? t('Pause') : t('Play')}
        </button>
        <button className="secondary" onClick={fly.faster} title={t('Playback speed')}>
          {fly.speed}×
        </button>
        <button className="secondary" onClick={fly.close}>
          {t('Close')}
        </button>
      </div>
    </section>
  );
}
