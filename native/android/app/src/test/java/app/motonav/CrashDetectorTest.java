package app.motonav;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

// The same simulated rides as the web version's check, so both decide alike.
public class CrashDetectorTest {
    static final double[] UP = {0, 9.81, 0}; // phone upright on the mount
    static final double[] SIDE = {9.81, 0, 0}; // bike on its side

    static final class Step {
        final long ms; final double speed; final double[] g; final double lin, spin;
        Step(long ms, double speed, double[] g, double lin, double spin) { this.ms = ms; this.speed = speed; this.g = g; this.lin = lin; this.spin = spin; }
    }
    static Step s(long ms, double speed, double[] g) { return new Step(ms, speed, g, 0, 0); }
    static Step s(long ms, double speed, double[] g, double lin, double spin) { return new Step(ms, speed, g, lin, spin); }

    static String run(Step... steps) {
        List<String> got = new ArrayList<>();
        CrashDetector d = new CrashDetector(new CrashDetector.Events() {
            public void suspect() { got.add("suspect"); }
            public void lapse() { got.add("lapse"); }
            public void confirm() { got.add("confirm"); }
        });
        long now = 0, lastGps = -1000, nextTick = 1000;
        for (Step st : steps) {
            long end = now + st.ms;
            while (now < end) {
                now += 20; // 50 Hz
                if (now - lastGps >= 1000) { lastGps = now; d.point(now, st.speed); }
                double[] g = {st.g[0], st.g[1], st.g[2] + st.lin};
                d.motion(now, g, st.lin, st.spin);
                if (now >= nextTick) { nextTick += 1000; d.tick(now); }
            }
        }
        return got.isEmpty() ? "nothing" : String.join(",", got);
    }

    final Step ride = s(60_000, 25, UP);

    @Test public void realFall() { assertEquals("suspect,confirm", run(ride, s(100, 20, UP, 70, 400), s(1000, 5, SIDE, 0, 300), s(30_000, 0, SIDE))); }
    @Test public void lowSide() { assertEquals("confirm", run(ride, s(3000, 8, SIDE), s(30_000, 0, SIDE))); }
    @Test public void pothole() { assertEquals("suspect,lapse", run(ride, s(100, 25, UP, 65, 0), s(30_000, 25, UP))); }
    @Test public void hardBraking() { assertEquals("nothing", run(ride, s(3000, 3, UP, 9, 0), s(30_000, 0, UP))); }
    @Test public void longBend() { assertEquals("nothing", run(ride, s(20_000, 25, UP))); }
    @Test public void droppedAtFuelStop() { assertEquals("nothing", run(ride, s(300_000, 0, UP), s(100, 0, UP, 80, 500), s(30_000, 0, SIDE))); }
    @Test public void getsUpAndRidesOn() { assertEquals("nothing", run(ride, s(100, 20, UP, 40, 400), s(5000, 0, UP), s(30_000, 10, UP))); }
}
