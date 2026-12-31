'use client';
// The garage page (/app/garage): every bike as a card with its 3D model, the one in
// use marked, and the bike form to change one or add one. The bikes are the same
// list the planner uses, kept in this browser (components/app/useBikes.ts).
import Link from 'next/link';
import { useSyncExternalStore } from 'react';
import BikeModel from './BikeModel';
import BikeForm from './app/BikeForm';
import { CURSOR_LABEL, DEFAULT_BIKE } from './app/bikes';
import { useBikes } from './app/useBikes';
import { getLang, subscribeLang, t, type Lang } from '@/lib/i18n';

export default function GaragePage() {
  useSyncExternalStore(subscribeLang, getLang, () => 'en' as Lang); // redraw when the language changes
  const garage = useBikes();
  const { bikes, bike, editBike, setEditBike, exampleBikes, pickBike } = garage;
  const adding = !!editBike && !bikes.some((b) => b.id === editBike.id);

  return (
    <div className="overlay garage">
      <header>
        <h2>{t('Garage')}</h2>
        <Link className="link" href="/app">
          {t('Back to the map')}
        </Link>
      </header>
      <div className="overlay-body">
        {exampleBikes && <p className="note">{t('These are example bikes. Add your own: fuel stops follow its tank range.')}</p>}
        <ul className="garage-list">
          {bikes.map((b) => {
            const inUse = b.id === bike.id;
            const open = editBike?.id === b.id;
            return (
              <li key={b.id} className={inUse ? 'in-use' : ''}>
                <div className="garage-card">
                  {b.cursor === 'arrow' ? <span className="arrow-model big" aria-hidden="true" /> : <BikeModel kind={b.cursor} label={t(CURSOR_LABEL[b.cursor])} />}
                  <div className="garage-text">
                    <h3>{b.name}</h3>
                    <p className="muted">
                      {t('{km} km on a full tank', { km: b.rangeKm })}
                      {b.fastRangeKm ? `, ${t('{km} km riding fast', { km: b.fastRangeKm })}` : ''}
                    </p>
                    <p className="muted">
                      {t('Keeps {pct} % in reserve', { pct: b.reservePct })}
                      {b.gravel ? `. ${t('Rides gravel')}` : ''}
                    </p>
                    <div className="actions">
                      {inUse ? (
                        <span className="in-use-mark">{t('In use')}</span>
                      ) : (
                        <button className="secondary" onClick={() => pickBike(b)}>
                          {t('Ride this one')}
                        </button>
                      )}
                      <button className="link" aria-expanded={open} onClick={() => setEditBike(open ? null : b)}>
                        {open ? t('Close') : t('Change')}
                      </button>
                    </div>
                  </div>
                </div>
                {open && <BikeForm garage={garage} list={false} />}
              </li>
            );
          })}
        </ul>
        {bikes.length < 12 &&
          (adding ? (
            <section className="garage-add">
              <h3>{t('New bike')}</h3>
              <BikeForm garage={garage} list={false} />
              <button className="link" onClick={() => setEditBike(null)}>
                {t('Cancel')}
              </button>
            </section>
          ) : (
            <button className="secondary garage-add-btn" onClick={() => setEditBike({ ...DEFAULT_BIKE, id: `bike${Date.now()}`, name: '', rangeKm: 300 })}>
              {t('+ Add bike')}
            </button>
          ))}
      </div>
    </div>
  );
}
