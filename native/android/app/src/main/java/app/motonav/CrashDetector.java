package app.motonav;

// Crash detection, the same rules as the web version (app/lib/crashDetect.ts), so the phone
// behaves alike in the browser and in the app. Keep the two in step.
//
// Three things must come together: the bike was moving (20 km/h or more within ten seconds),
// then a hard knock or the phone lying far from its riding pose (the bike on its side), then
// stillness for twelve seconds with the phone still tipped, or after a knock that also spun it.
// Riding on steadily cancels it. Leaning in a bend keeps the forces pointing down through the
// bike, so it does not look like tipping over.
final class CrashDetector {
    interface Events {
        void suspect(); // a very hard knock: tell the server now, in case the phone does not survive
        void lapse(); // false alarm, the ride goes on: take that back
        void confirm(); // ask the rider
    }

    private static final double FAST_MS = 5.5;
    private static final double MOVING_MS = 2;
    private static final long ARMED_MS = 10_000;
    private static final double KNOCK = 35;
    private static final double HARD_KNOCK = 60;
    private static final double TIPPED_DEG = 60;
    private static final double STILL_TIPPED_DEG = 45;
    private static final long TIP_HOLD_MS = 1500;
    private static final double SPIN_DEG_S = 250;
    private static final long SPIN_WINDOW_MS = 3000;
    private static final long STILL_MS = 12_000;
    private static final long GIVE_UP_MS = 45_000;
    private static final long GPS_LAG_MS = 3000;
    private static final long RIDE_ON_MS = 5000;
    private static final double POSE_NEAR_DEG = 30;

    private final Events on;
    private double speed;
    private long speedAt = -1_000_000, lastFast = -1_000_000, tippedSince;
    private double[] cur, pose;
    private boolean paused;
    private Cand cand;

    private static final class Cand {
        long at, stillSince, fastSince;
        boolean knock, spun, told;
    }

    CrashDetector(Events on) {
        this.on = on;
    }

    private static double len(double[] v) {
        return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    }

    private static double angle(double[] a, double[] b) {
        double l = len(a) * len(b);
        double d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (l == 0 ? 1 : l);
        return Math.toDegrees(Math.acos(Math.max(-1, Math.min(1, d))));
    }

    private double tilt() {
        return cur != null && pose != null ? angle(cur, pose) : 0;
    }

    /** One motion reading: g with gravity (m/s²), linear acceleration size (m/s²), fastest spin (deg/s). */
    synchronized void motion(long now, double[] g, double lin, double spin) {
        cur = cur == null ? g.clone() : new double[] {cur[0] * 0.9 + g[0] * 0.1, cur[1] * 0.9 + g[1] * 0.1, cur[2] * 0.9 + g[2] * 0.1};
        boolean riding = now - speedAt < 5000 && speed >= FAST_MS;
        if (riding && cand == null && (pose == null || angle(g, pose) < POSE_NEAR_DEG))
            pose = pose == null ? g.clone() : new double[] {pose[0] * 0.995 + g[0] * 0.005, pose[1] * 0.995 + g[1] * 0.005, pose[2] * 0.995 + g[2] * 0.005};
        if (paused || pose == null) return;
        if (cand != null) {
            if (spin >= SPIN_DEG_S && now - cand.at < SPIN_WINDOW_MS) cand.spun = true;
            if (lin >= HARD_KNOCK && !cand.told) {
                cand.told = true;
                on.suspect();
            }
            return;
        }
        if (now - lastFast > ARMED_MS) return;
        if (lin >= KNOCK) {
            cand = new Cand();
            cand.at = now;
            cand.knock = true;
            cand.spun = spin >= SPIN_DEG_S;
            cand.told = lin >= HARD_KNOCK;
            if (cand.told) on.suspect();
        } else if (tilt() >= TIPPED_DEG) {
            if (tippedSince == 0) tippedSince = now;
            if (now - tippedSince >= TIP_HOLD_MS) {
                cand = new Cand();
                cand.at = now;
            }
        } else tippedSince = 0;
    }

    synchronized void point(long now, double speedMs) {
        speedAt = now;
        speed = speedMs;
        if (speed >= FAST_MS) lastFast = now;
    }

    /** Once a second. */
    synchronized void tick(long now) {
        if (cand == null || paused) return;
        if (now - cand.at < GPS_LAG_MS) return;
        boolean fresh = now - speedAt < 5000;
        if (fresh && speed >= FAST_MS) {
            if (cand.fastSince == 0) cand.fastSince = now;
            cand.stillSince = 0;
            if (now - cand.fastSince < RIDE_ON_MS) return;
            if (cand.told) on.lapse();
            cand = null;
            tippedSince = 0;
            return;
        }
        cand.fastSince = 0;
        if (fresh && speed >= MOVING_MS) cand.stillSince = 0;
        else if (cand.stillSince == 0) cand.stillSince = now;
        if (cand.stillSince != 0 && now - cand.stillSince >= STILL_MS && (tilt() >= STILL_TIPPED_DEG || (cand.knock && cand.spun))) {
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
    }

    /** The rider answered: watch again, and learn the riding pose afresh (the phone may be back on the mount at another angle). */
    synchronized void resume() {
        paused = false;
        pose = null;
        cur = null;
    }

    /** For the log while testing. */
    synchronized String state(long now) {
        return String.format(java.util.Locale.ROOT, "speed=%.1f fresh=%b armed=%b pose=%b tilt=%.0f cand=%s paused=%b", speed, now - speedAt < 5000, now - lastFast <= ARMED_MS, pose != null, tilt(), cand == null ? "-" : (cand.knock ? "knock" : "tip") + " still=" + (cand.stillSince == 0 ? 0 : (now - cand.stillSince) / 1000), paused);
    }

    synchronized boolean waiting() {
        return cand != null && cand.told;
    }
}
