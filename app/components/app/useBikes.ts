// The garage: the bikes, the one in use, the bike form being edited, and preferred fuel chains (moved out of App.tsx).
import { useState } from 'react';
import { t } from '@/lib/i18n';
import { bikeNotes, DEFAULT_BIKE, storedBikes } from './bikes';
import type { Bike } from './types';
import { readStored, store } from './util';

export function useBikes() {
  const [bikes, setBikes] = useState<Bike[]>(storedBikes);
  const [brands, setBrands] = useState<string[]>(() => readStored<string[]>('motonav.fuelBrands', []).filter((b) => typeof b === 'string'));
  const [bikeId, setBikeId] = useState<string>(() => readStored('motonav.bikeId', { id: '' }).id);
  const bike = bikes.find((b) => b.id === bikeId) ?? bikes[0];
  const [editBike, setEditBike] = useState<Bike | null>(null);
  // A rider who has never saved a bike is looking at the example garage: ask once for their own.
  const [exampleBikes, setExampleBikes] = useState(() => {
    try {
      return !localStorage.getItem('motonav.bikes') && !localStorage.getItem('motonav.bike');
    } catch {
      return false;
    }
  });
  const [gravel, setGravel] = useState(() => {
    const list = storedBikes();
    return (list.find((b) => b.id === readStored('motonav.bikeId', { id: '' }).id) ?? list[0]).gravel;
  });

  const bikeNote = editBike ? bikeNotes(editBike) : null;
  const saveBike = () => {
    if (!editBike) return;
    const fast = Math.round(editBike.fastRangeKm ?? 0);
    const b: Bike = {
      id: editBike.id,
      name: editBike.name.trim().slice(0, 60) || t('My bike'),
      rangeKm: Math.min(2000, Math.max(50, Math.round(editBike.rangeKm) || DEFAULT_BIKE.rangeKm)),
      reservePct: Math.min(60, Math.max(0, Math.round(editBike.reservePct) || 0)),
      gravel: editBike.gravel,
      cursor: editBike.cursor,
      fastRangeKm: null,
    };
    if (fast >= 50 && fast < b.rangeKm) b.fastRangeKm = fast;
    // the rider's first own bike takes the place of the examples
    const list = bikes.some((x) => x.id === b.id) ? bikes.map((x) => (x.id === b.id ? b : x)) : exampleBikes ? [b] : [...bikes, b];
    setExampleBikes(false);
    setBikes(list);
    store('motonav.bikes', list);
    pickBike(b);
    setEditBike(null);
  };
  const pickBike = (b: Bike) => {
    setBikeId(b.id);
    store('motonav.bikeId', { id: b.id });
    setGravel(b.gravel);
  };
  const removeBike = (id: string) => {
    const list = bikes.filter((x) => x.id !== id);
    if (!list.length) return;
    setBikes(list);
    store('motonav.bikes', list);
    pickBike(list[0]);
    setEditBike(null);
  };

  return { bikes, brands, setBrands, bike, editBike, setEditBike, exampleBikes, setExampleBikes, gravel, setGravel, bikeNote, saveBike, pickBike, removeBike };
}
export type Garage = ReturnType<typeof useBikes>;
