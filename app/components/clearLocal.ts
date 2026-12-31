import { clearLocalRides } from '@/lib/offline';

// On sign-out and account removal: what this browser holds about where the rider goes.
// Offline rides and the ride in progress (IndexedDB), the Iron Butt log, the test start
// and the old local lists of routes and places. Bikes and map settings stay.
const PERSONAL = ['motonav.ironLog', 'motonav.testStart', 'motonav.routes', 'motonav.places'];

export async function clearLocal(): Promise<void> {
  for (const key of PERSONAL) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* storage blocked: nothing to clear */
    }
  }
  await clearLocalRides();
}
