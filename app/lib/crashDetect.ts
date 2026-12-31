// Crash detection on the phone: reads the motion sensors during a ride and
// decides when the rider has probably fallen.
//
// Three things must come together, so that a pothole, hard braking or a
// phone dropped at a fuel stop does not raise an alarm:
//   1. the bike was moving (20 km/h or more within the last ten seconds),
//   2. then a hard knock, or the phone ended up lying far from its riding
//      pose (the bike is on its side),
//   3. then stillness: no real speed for twelve seconds, with the phone still
//      tipped over, or after a knock that also spun it.
// Riding on cancels it. Leaning in a bend does not look like tipping over:
// in a bend the forces still point down through the bike.
//
// The same code runs in the browser (phone on the mount, screen on) and in
// the native app's web view. The limits are the sensors' own: with the page
// in the background the browser gives no readings.

const FAST_MS = 5.5; // 20 km/h
const MOVING_MS = 2; // below this the rider is taken to be stopped
const ARMED_MS = 10_000; // how long after riding a knock still counts
const KNOCK = 35; // m/s² beyond gravity: about 3.5 g
const HARD_KNOCK = 60; // about 6 g: the server is told at once, in case the phone does not survive
const TIPPED_DEG = 60; // from the riding pose, to start watching
const STILL_TIPPED_DEG = 45; // still tipped when stopped
const TIP_HOLD_MS = 1500;
const SPIN_DEG_S = 250;
const SPIN_WINDOW_MS = 3000;
const STILL_MS = 12_000;
const GIVE_UP_MS = 45_000;
const GPS_LAG_MS = 3000; // right after a fall the GPS still reports the old speed for a few seconds
const RIDE_ON_MS = 5000; // riding steadily this long after a knock means it was a pothole
const POSE_NEAR_DEG = 30; // only readings this close teach the riding pose, so lying on its side is never learned as normal

type V3 = [number, number, number];
const len = (v: V3) => Math.hypot(v[0], v[1], v[2]);
const angle = (a: V3, b: V3) => {
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (len(a) * len(b) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
};

export type CrashEvents = {
  suspect: () => void; // a very hard knock: tell the server now, quietly
  lapse: () => void; // false alarm, the ride goes on: take that back
  confirm: () => void; // knock or tip-over followed by stillness: ask the rider
};
export type CrashWatch = { stop: () => void; point: (speedMs: number | null) => void; resume: () => void };

export const motionAvailable = () => typeof window !== 'undefined' && 'DeviceMotionEvent' in window;

// iPhones hand out motion readings only after a tap on a button asks for them. Call this from a tap.
export async function askMotion(): Promise<boolean> {
  if (!motionAvailable()) return false;
  const ask = (DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission;
  if (typeof ask !== 'function') return true;
  try {
    return (await ask()) === 'granted';
  } catch {
    return false;
  }
}

export function watchCrash(on: CrashEvents): CrashWatch | null {
  if (!motionAvailable()) return null;
  let speed = 0;
  let speedAt = 0;
  let lastFast = 0;
  let cur: V3 | null = null; // where "down" is now, smoothed over about a second
  let pose: V3 | null = null; // where "down" is while riding, smoothed over half a minute
  let tippedSince = 0;
  let paused = false; // the rider is being asked: nothing more is raised until that is answered
  let cand: { at: number; knock: boolean; spun: boolean; stillSince: number; fastSince: number; told: boolean } | null = null;
  const tilt = () => (cur && pose ? angle(cur, pose) : 0);

  const motion = (e: DeviceMotionEvent) => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null || g.y == null || g.z == null) return;
    const now = performance.now();
    const a: V3 = [g.x, g.y, g.z];
    cur = cur ? [cur[0] * 0.9 + a[0] * 0.1, cur[1] * 0.9 + a[1] * 0.1, cur[2] * 0.9 + a[2] * 0.1] : a;
    const riding = now - speedAt < 5000 && speed >= FAST_MS;
    if (riding && !cand && (!pose || angle(a, pose) < POSE_NEAR_DEG)) pose = pose ? [pose[0] * 0.995 + a[0] * 0.005, pose[1] * 0.995 + a[1] * 0.005, pose[2] * 0.995 + a[2] * 0.005] : a;
    if (paused || !pose) return;
    const lin = e.acceleration && e.acceleration.x != null ? Math.hypot(e.acceleration.x, e.acceleration.y ?? 0, e.acceleration.z ?? 0) : Math.abs(len(a) - 9.81);
    const r = e.rotationRate;
    const spin = r ? Math.max(Math.abs(r.alpha ?? 0), Math.abs(r.beta ?? 0), Math.abs(r.gamma ?? 0)) : 0;
    if (cand) {
      if (spin >= SPIN_DEG_S && now - cand.at < SPIN_WINDOW_MS) cand.spun = true;
      if (lin >= HARD_KNOCK && !cand.told) {
        cand.told = true;
        on.suspect();
      }
      return;
    }
    if (now - lastFast > ARMED_MS) return;
    if (lin >= KNOCK) {
      cand = { at: now, knock: true, spun: spin >= SPIN_DEG_S, stillSince: 0, fastSince: 0, told: lin >= HARD_KNOCK };
      if (cand.told) on.suspect();
    } else if (tilt() >= TIPPED_DEG) {
      tippedSince ||= now;
      if (now - tippedSince >= TIP_HOLD_MS) cand = { at: now, knock: false, spun: false, stillSince: 0, fastSince: 0, told: false };
    } else tippedSince = 0;
  };

  // once a second: has the rider stopped, and stayed down?
  const clock = setInterval(() => {
    if (!cand || paused) return;
    const now = performance.now();
    const fresh = now - speedAt < 5000;
    if (now - cand.at < GPS_LAG_MS) return;
    if (fresh && speed >= FAST_MS) {
      // riding on: it was a pothole
      cand.fastSince ||= now;
      cand.stillSince = 0;
      if (now - cand.fastSince < RIDE_ON_MS) return;
      if (cand.told) on.lapse();
      cand = null;
      tippedSince = 0;
      return;
    }
    cand.fastSince = 0;
    if (fresh && speed >= MOVING_MS) cand.stillSince = 0;
    else cand.stillSince ||= now;
    if (cand.stillSince && now - cand.stillSince >= STILL_MS && (tilt() >= STILL_TIPPED_DEG || (cand.knock && cand.spun))) {
      cand = null;
      tippedSince = 0;
      paused = true;
      on.confirm();
      return;
    }
    if (now - cand.at > GIVE_UP_MS) {
      if (cand.told) on.lapse();
      cand = null;
      tippedSince = 0;
    }
  }, 1000);

  window.addEventListener('devicemotion', motion);
  return {
    stop: () => {
      window.removeEventListener('devicemotion', motion);
      clearInterval(clock);
      if (cand?.told) on.lapse();
      cand = null;
    },
    point: (speedMs) => {
      const now = performance.now();
      speedAt = now;
      speed = speedMs ?? 0;
      if (speed >= FAST_MS) lastFast = now;
    },
    resume: () => {
      paused = false;
      pose = null; // the phone may be back on the mount at another angle
      cur = null;
    },
  };
}
