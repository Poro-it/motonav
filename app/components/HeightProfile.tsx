'use client';

// The route's height profile under the route (on trial, admins): climbs,
// descents and the highest point, drawn from the map's height tiles. It sits
// shut behind one row, like the weather, and loads the tiles only when opened.
import { useEffect, useMemo, useState } from 'react';
import { heightProfile, type HeightProfile as Profile } from '@/lib/heights';
import { measure, type LonLat } from '@/lib/nav';
import { t } from '@/lib/i18n';

const W = 320;
const H = 72;
const KEY = 'motonav.heights';

export default function HeightProfile({ coords }: { coords: LonLat[] }) {
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<Profile | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    try {
      setOpen(localStorage.getItem(KEY) === '1');
    } catch {
      /* stays shut */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    setP(null);
    setFailed(false);
    heightProfile(coords, measure(coords), stop.signal).then(
      (r) => {
        if (stop.signal.aborted) return;
        if (r) setP(r);
        else setFailed(true);
      },
      () => !stop.signal.aborted && setFailed(true),
    );
    return () => stop.abort();
  }, [coords, open]);

  const shape = useMemo(() => {
    if (!p) return null;
    const total = p.km[p.km.length - 1] || 1;
    // the scale starts at sea level unless the whole ride is high up
    const lo = p.low.m > 400 ? Math.floor(p.low.m / 100) * 100 : 0;
    const hi = Math.max(lo + 50, Math.ceil(p.top.m / 50) * 50);
    const x = (km: number) => (km / total) * W;
    const y = (m: number) => H - ((m - lo) / (hi - lo)) * (H - 4);
    const line = p.km.map((km, i) => `${i ? 'L' : 'M'}${x(km).toFixed(1)},${y(p.m[i]).toFixed(1)}`).join('');
    return { line, area: `${line}L${W},${H}L0,${H}Z`, lo, hi };
  }, [p]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
      /* not remembered */
    }
  };

  return (
    <div className="heights-box">
      <button className="wx-toggle" aria-expanded={open} aria-controls="heights-body" onClick={toggle}>
        <span>{open && p ? t('Heights: highest point {m} m', { m: p.top.m }) : t('Height profile')}</span>
        <span className="wx-chev" aria-hidden />
      </button>
      {open && (
        <div id="heights-body">
          {failed ? (
            <p className="note muted">{t('Heights for this route could not be loaded.')}</p>
          ) : !p || !shape ? (
            <p className="note muted">{t('Loading heights…')}</p>
          ) : (
            <figure className="heights">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('Height profile: from {lo} m to {hi} m', { lo: p.low.m, hi: p.top.m })}>
                <path className="heights-area" d={shape.area} />
                <path className="heights-line" d={shape.line} vectorEffect="non-scaling-stroke" />
              </svg>
              <figcaption>
                <span>{t('Highest point {m} m above sea, {km} km from the start', { m: p.top.m, km: Math.round(p.top.km) })}</span>
                <span>{t('All uphill added up: {m} m', { m: p.climb.toLocaleString() })}</span>
                <span>{t('All downhill added up: {m} m', { m: p.descent.toLocaleString() })}</span>
              </figcaption>
            </figure>
          )}
        </div>
      )}
    </div>
  );
}
