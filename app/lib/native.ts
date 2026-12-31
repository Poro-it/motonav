// The MotoNav Android app (native/ in the repo) opens this site in a web view and adds what a
// page cannot do, such as keeping the ride, the group position and crash detection running with
// the screen locked. These calls reach it; in a browser they do nothing.
type Cap = { isNativePlatform?: () => boolean; nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<unknown> };
const cap = (): Cap | undefined => (typeof window === 'undefined' ? undefined : (window as unknown as { Capacitor?: Cap }).Capacitor);

export const inApp = () => !!cap()?.isNativePlatform?.() && typeof cap()?.nativePromise === 'function';

// Never throws: an older app without the call just does not do it.
export async function rideApp(method: 'start' | 'stop' | 'status', options?: unknown): Promise<unknown> {
  if (!inApp()) return null;
  try {
    return await cap()!.nativePromise!('MotoNavRide', method, options);
  } catch {
    return null;
  }
}
