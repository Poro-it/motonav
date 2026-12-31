// The garage: the example bikes, the limits of the bike form, and the stored list (moved out of App.tsx).
import { t } from '@/lib/i18n';
import type { Bike } from './types';

// Sami's bike is the default: 600 km is the low end of what a tank gives, and
// the reserve keeps the plan well short of empty.
export const DEFAULT_BIKE: Bike = { id: 'gsa', name: 'BMW R 1250 GS Adventure', rangeKm: 600, fastRangeKm: null, reservePct: 20, gravel: false, cursor: 'adventure' };
// What Save bike will do with numbers outside the limits, told beside each field before saving
// (the same limits as saveBike): range 50-2000 km, reserve 0-60 %, fast range 50 km up to under the full range.
export function bikeNotes(b: Bike) {
  const raw = Math.round(b.rangeKm);
  const range = Math.min(2000, Math.max(50, raw || DEFAULT_BIKE.rangeKm));
  const pct = Math.round(b.reservePct);
  const fast = Math.round(b.fastRangeKm ?? 0);
  return {
    range: raw === range ? '' : t('The range must be 50 to 2000 km: it will be saved as {km} km.', { km: range }),
    fast: fast && (fast < 50 || fast >= range) ? t('The fast range must be at least 50 km and less than the full range: it will be left out.') : '',
    reserve: pct >= 0 && pct <= 60 ? '' : t('The reserve must be 0 to 60 %: it will be saved as {pct} %.', { pct: Math.min(60, Math.max(0, pct || 0)) }),
  };
}
// Fuel chains a rider can prefer (bonus card). Matched against station names.
export const FUEL_BRANDS = ['Circle K', 'Neste', 'Alexela', 'Olerex', 'Terminal', 'Jetoil', 'Hepa', 'Krooning', 'ABC', 'St1', 'Teboil', 'SEO', 'Shell', 'Gulf'];
const FAT_BOY: Bike = { id: 'fatboy', name: 'Harley-Davidson Fat Boy', rangeKm: 300, fastRangeKm: 250, reservePct: 20, gravel: false, cursor: 'cruiser' };
export const CURSORS: Bike['cursor'][] = ['adventure', 'tourer', 'cruiser', 'sport', 'naked', 'arrow'];
export const CURSOR_LABEL = { adventure: '3D adventure bike', tourer: '3D touring bike', cruiser: '3D cruiser', sport: '3D sports bike', naked: '3D naked bike', arrow: 'Arrow' };
const tidyBike = (b: Partial<Bike>, i: number): Bike => ({
  ...DEFAULT_BIKE,
  ...b,
  id: typeof b.id === 'string' && b.id ? b.id : `bike${i}`,
  fastRangeKm: b.fastRangeKm ? +b.fastRangeKm : null,
  cursor: CURSORS.includes(b.cursor as Bike['cursor']) ? (b.cursor as Bike['cursor']) : 'adventure',
});
// The garage. The first time, it is the bike saved before there was a list, plus the Fat Boy.
export function storedBikes(): Bike[] {
  try {
    const list = JSON.parse(localStorage.getItem('motonav.bikes') ?? 'null');
    if (Array.isArray(list) && list.length) return list.slice(0, 12).map(tidyBike);
    const old = JSON.parse(localStorage.getItem('motonav.bike') ?? 'null');
    return [tidyBike({ ...(old ?? {}), id: 'gsa' }, 0), FAT_BOY];
  } catch {
    return [DEFAULT_BIKE, FAT_BOY];
  }
}
