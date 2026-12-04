// Iron Butt Association rides: a set distance inside a set time on the
// clock, proven with receipts. Rules as published on ironbutt.com (SaddleSore
// km series v7.1, August 2026):
//  - 1,610 km or 2,000 km in under 24 h, 2,500 km in under 36 h; the time is
//    wall-clock time from the start receipt to the finish receipt
//  - a receipt at the start, the finish, every fuel stop and every corner or
//    turnaround point; each photographed in front of the odometer
//  - a fuel stop at least every 350 miles (563 km), for documentation
//  - a log entry per stop: date, time, time zone, place, odometer; stops over
//    30 minutes are logged too
//  - distance is checked on a map, not by the odometer (which reads high), so
//    plan about 5 % over
import type { LonLat } from './routing';

export type IronRide = { id: string; name: string; km: number; hours: number };
export const IRON_RIDES: IronRide[] = [
  { id: 'ss1600', name: 'SaddleSore 1600K', km: 1610, hours: 24 },
  { id: 'ss2000', name: 'SaddleSore 2000K', km: 2000, hours: 24 },
  { id: 'bb2500', name: 'Bun Burner 2500K', km: 2500, hours: 36 },
];
export const ironRide = (id: unknown) => IRON_RIDES.find((r) => r.id === id) ?? null;

// Planned distance over the certificate distance: 1,690 km for the 1,610 km
// ride, and never under 1,680 or over 1,710. Odometers and maps disagree,
// and a ride that comes out short earns nothing.
export const IRON_OVER = 1.05;
export const IRON_MIN = 1.043;
export const IRON_MAX = 1.062;
export const IRON_MAX_GAP_KM = 540; // between fuel receipts; the rule is 563

// `atH`: planned arrival, in hours on the clock after the start receipt.
export type IronReceipt = { type: 'start' | 'fuel' | 'turn' | 'finish'; name: string; alongKm: number; lon: number; lat: number; atH: number };
export type IronPlan = {
  id: string;
  name: string;
  needKm: number;
  countedKm: number; // between the start and finish receipts
  limitH: number;
  rideH: number; // riding time at legal speeds
  stopH: number; // receipts, fuel, meals, and sleep on the 36 h ride
  spareH: number; // what is left of the limit
  receipts: IronReceipt[];
  warnings: string[];
};

// The time on the clock, from the start receipt to the finish receipt:
// riding at the speed limits, 12 minutes at every receipt stop, 20 minutes
// more to eat at the stop after every 7 hours of riding, and 6 hours of
// sleep at the turnaround of a 36 h ride. Gives each stop its planned time.
export function ironPlan(
  ride: IronRide,
  route: { km: number; hours: number; coords: LonLat[] },
  fuel: { name: string; alongKm: number; lon: number; lat: number }[],
  turns: { name: string; alongKm: number; lon: number; lat: number }[], // the turnaround, or every corner of a loop
  origin: { name: string; alongKm: number; lon: number; lat: number } | null, // the station the ride starts at
  finish: { name: string; alongKm: number; lon: number; lat: number } | null, // the station it ends at; the same one on a ride that comes home
  fuelWarning: string | null,
): IronPlan {
  const first = route.coords[0];
  const fromKm = origin?.alongKm ?? 0;
  const receipts: Omit<IronReceipt, 'atH'>[] = [
    { type: 'start', name: origin?.name ?? 'No fuel station near the start: get a timed receipt somewhere', alongKm: fromKm, lon: origin?.lon ?? first[0], lat: origin?.lat ?? first[1] },
  ];
  for (const f of fuel.filter((x) => x.alongKm > fromKm + 3 && x.alongKm < route.km - 3)) receipts.push({ type: 'fuel', name: f.name || 'Fuel station', alongKm: f.alongKm, lon: f.lon, lat: f.lat });
  // the turnaround needs its own receipt unless a fuel stop is already there
  for (const turn of turns) {
    const at = receipts.find((r) => r.type === 'fuel' && Math.abs(r.alongKm - turn.alongKm) < 3);
    if (at) at.type = 'turn';
    else receipts.push({ type: 'turn', name: turn.name || 'Turn point', alongKm: turn.alongKm, lon: turn.lon, lat: turn.lat });
  }
  receipts.sort((a, b) => a.alongKm - b.alongKm);
  const end = route.coords[route.coords.length - 1];
  receipts.push({ type: 'finish', name: finish?.name ?? 'No fuel station near the end: get a timed receipt somewhere', alongKm: route.km, lon: finish?.lon ?? end[0], lat: finish?.lat ?? end[1] });

  const counted = route.km - fromKm; // from the start receipt to the finish receipt
  const rideH = route.hours * (counted / Math.max(1, route.km));
  let clock = 0;
  let ridden = 0; // hours in the saddle so far
  let meals = 0;
  // on a 36 h ride: sleep at the turn point nearest half-way
  const bed = receipts.filter((r) => r.type === 'turn').sort((a, b) => Math.abs(a.alongKm - fromKm - counted / 2) - Math.abs(b.alongKm - fromKm - counted / 2))[0];
  const timed: IronReceipt[] = receipts.map((r, n) => {
    if (n === 0) return { ...r, atH: 0 };
    const leg = ((r.alongKm - receipts[n - 1].alongKm) / Math.max(1, counted)) * rideH;
    clock += leg;
    ridden += leg;
    const atH = clock;
    if (r.type !== 'finish') {
      clock += 0.2;
      if (Math.floor(ridden / 7) > meals) {
        meals = Math.floor(ridden / 7);
        clock += 1 / 3;
      }
      if (r === bed && ride.hours > 24) clock += 6;
    }
    return { ...r, atH };
  });
  const stopH = clock - rideH;
  const spareH = ride.hours - clock;
  const warnings: string[] = [];
  if (counted < ride.km) warnings.push(`${Math.round(ride.km - counted)} km short: only ${Math.round(counted)} km between the start and finish receipts, ${ride.km} km needed.`);
  else if (counted < ride.km * IRON_MIN - 1) warnings.push(`Only ${Math.round(counted)} km between the start and finish receipts: plan at least ${Math.round(ride.km * IRON_MIN)} km to be sure of the ${ride.km} km.`);
  if (spareH < 0) warnings.push('Does not fit in the time limit at legal speeds with these stops.');
  else if (spareH < 1.5) warnings.push('Under an hour and a half to spare: little room for traffic or weather.');
  let last = fromKm;
  for (const r of timed.slice(1)) {
    if (r.alongKm - last > 563) warnings.push(`More than 563 km (350 miles) without a receipt before km ${Math.round(r.alongKm)}: add a stop.`);
    last = r.alongKm;
  }
  if (fuelWarning) warnings.push(fuelWarning);
  return { id: ride.id, name: ride.name, countedKm: Math.round(counted), needKm: ride.km, limitH: ride.hours, rideH, stopH, spareH, receipts: timed, warnings };
}
