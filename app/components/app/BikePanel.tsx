// The bike line of the planner, the ask for the rider's own bike, and the bike form (moved out of App.tsx).
import Link from 'next/link';
import { t } from '@/lib/i18n';
import BikeForm from './BikeForm';
import { DEFAULT_BIKE } from './bikes';
import type { Garage } from './useBikes';
import { store } from './util';

export default function BikePanel({ garage, planKm }: { garage: Garage; planKm: number | undefined }) {
  const { bikes, bike, editBike, setEditBike, exampleBikes, setExampleBikes } = garage;
  return (
    <>
      <div className="from-row">
        <p className="from">
          {bike.name} · {t('fuel by {km} km', { km: planKm ?? Math.round(bike.rangeKm * (1 - bike.reservePct / 100)) })}
        </p>
        <button className="link" onClick={() => setEditBike(editBike ? null : bike)}>
          {editBike ? t('Close') : t('Bike')}
        </button>
        <Link className="link" href="/app/garage">
          {t('Garage')}
        </Link>
      </div>
      {exampleBikes && !editBike && (
        <div className="bike-ask">
          <p className="from">{t('This is an example bike. Fuel stops follow its tank range, so add your own bike or use the default.')}</p>
          <div className="actions">
            <button className="secondary" onClick={() => setEditBike({ ...DEFAULT_BIKE, id: `bike${Date.now()}`, name: '', rangeKm: 300 })}>
              {t('Add your bike')}
            </button>
            <button
              className="link"
              onClick={() => {
                store('motonav.bikes', bikes);
                setExampleBikes(false);
              }}
            >
              {t('Use the default')}
            </button>
          </div>
        </div>
      )}
      <BikeForm garage={garage} />
    </>
  );
}
