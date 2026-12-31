// The bike form: pick a bike, its name and range, the 3D model shown while riding,
// and the preferred fuel chains. Used by the planner's bike line and the garage page.
import BikeModel from '../BikeModel';
import { t } from '@/lib/i18n';
import { CURSOR_LABEL, CURSORS, DEFAULT_BIKE, FUEL_BRANDS } from './bikes';
import type { Garage } from './useBikes';
import { store } from './util';

// `list`: the row of bikes to switch between (the garage page shows its own cards instead).
export default function BikeForm({ garage, list = true }: { garage: Garage; list?: boolean }) {
  const { bikes, brands, setBrands, editBike, setEditBike, bikeNote, saveBike, pickBike, removeBike } = garage;
  if (!editBike) return null;
  return (
    <div className="bike-form">
      {list && (<div className="bike-list">
        {bikes.map((b) => (
          <button
            key={b.id}
            className={b.id === editBike.id ? 'on' : ''} aria-pressed={b.id === editBike.id}
            onClick={() => {
              pickBike(b);
              setEditBike(b);
            }}
          >
            {b.name}
          </button>
        ))}
        {bikes.length < 12 && (
          <button
            className={bikes.some((b) => b.id === editBike.id) ? '' : 'on'} aria-pressed={!(bikes.some((b) => b.id === editBike.id))}
            onClick={() => setEditBike({ ...DEFAULT_BIKE, id: `bike${Date.now()}`, name: '', rangeKm: 300 })}
          >
            {t('+ Add bike')}
          </button>
        )}
      </div>)}
      <label>
        {t('Bike')}
        <input value={editBike.name} maxLength={60} onChange={(e) => setEditBike({ ...editBike, name: e.target.value })} />
      </label>
      <label>
        {t('Range on a full tank, km')}
        <input
          type="number"
          inputMode="numeric"
          min={50}
          max={2000}
          aria-describedby={bikeNote?.range ? 'bike-range-note' : undefined}
          value={editBike.rangeKm || ''}
          onChange={(e) => setEditBike({ ...editBike, rangeKm: +e.target.value })}
        />
      </label>
      {bikeNote?.range && (
        <p className="note warn" id="bike-range-note">
          {bikeNote.range}
        </p>
      )}
      <label>
        {t('Range when riding fast (about 140 km/h), km: leave empty if the same')}
        <input
          type="number"
          inputMode="numeric"
          min={50}
          aria-describedby={bikeNote?.fast ? 'bike-fast-note' : undefined}
          value={editBike.fastRangeKm || ''}
          onChange={(e) => setEditBike({ ...editBike, fastRangeKm: +e.target.value || null })}
        />
      </label>
      {bikeNote?.fast && (
        <p className="note warn" id="bike-fast-note">
          {bikeNote.fast}
        </p>
      )}
      <label>
        {t('Keep in reserve, %')}
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={60}
          aria-describedby={bikeNote?.reserve ? 'bike-reserve-note' : undefined}
          value={editBike.reservePct}
          onChange={(e) => setEditBike({ ...editBike, reservePct: +e.target.value })}
        />
      </label>
      {bikeNote?.reserve && (
        <p className="note warn" id="bike-reserve-note">
          {bikeNote.reserve}
        </p>
      )}
      <label className="toggle">
        <input type="checkbox" checked={editBike.gravel} onChange={(e) => setEditBike({ ...editBike, gravel: e.target.checked })} />
        <span>{t('This bike rides gravel')}</span>
      </label>
      <fieldset className="model-pick">
        <legend>{t('Shown on the map as')}</legend>
        {CURSORS.map((c) => (
          <label key={c} className={editBike.cursor === c ? 'on' : ''}>
            <input type="radio" name="bike-model" value={c} checked={editBike.cursor === c} onChange={() => setEditBike({ ...editBike, cursor: c })} />
            {c === 'arrow' ? <span className="arrow-model" aria-hidden="true" /> : <BikeModel kind={c} label={t(CURSOR_LABEL[c])} />}
            <span>{t(CURSOR_LABEL[c])}</span>
          </label>
        ))}
      </fieldset>
      <button className="secondary save-bike" onClick={saveBike}>
        {t('Save bike')}
      </button>
      <div className="brands">
        <p>{t('Preferred fuel stations (your bonus card): chosen for fuel stops when one is in reach')}</p>
        <div className="bike-list">
          {FUEL_BRANDS.map((name) => {
            const key = name.toLowerCase();
            const on = brands.includes(key);
            return (
              <button
                key={key}
                className={on ? 'on' : ''}
                aria-pressed={on}
                onClick={() => {
                  const list = on ? brands.filter((b) => b !== key) : [...brands, key];
                  setBrands(list);
                  store('motonav.fuelBrands', list);
                }}
              >
                {name}
              </button>
            );
          })}
        </div>
      </div>
      {bikes.length > 1 && bikes.some((b) => b.id === editBike.id) && (
        <button className="link remove-bike" onClick={() => removeBike(editBike.id)}>
          {t('Remove this bike')}
        </button>
      )}
    </div>
  );
}
