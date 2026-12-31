package app.motonav;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

// The ride, kept running with the screen locked: a foreground service (the notification that
// says a ride is on) that reads GPS and the motion sensors itself, because a web page in the
// background gets neither.
//  - Group ride: the position goes to the server every 5 s while the rider is in a group ride.
//  - Crash detection (when switched on): CrashDetector decides; then an alarm with a 60 s
//    countdown, shown over the lock screen; no answer raises the alarm on the server.
// Started and stopped by the page (RidePlugin) with the ride.
public class RideService extends Service implements LocationListener, SensorEventListener, CrashDetector.Events {
    static final String START = "app.motonav.START", STOP = "app.motonav.STOP", OK = "app.motonav.OK";
    private static final String CH_RIDE = "ride", CH_CRASH = "crash";
    private static final int N_RIDE = 1, N_CRASH = 2;
    private static final int COUNT_S = 60;

    static volatile RideService running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private LocationManager locations;
    private SensorManager sensors;
    private PowerManager.WakeLock wake;
    private TextToSpeech voice;
    private CrashDetector detector;
    private Ringtone ring;
    private Vibrator buzz;

    private boolean crash;
    private Bundle texts = new Bundle();
    private Location last;
    private double[] gravity = {0, 9.81, 0};
    private double linear, spin;
    private boolean inGroup;
    private long nextPos;
    private long alarmUntil; // elapsedRealtime when the countdown ends, 0 when there is none
    private boolean alarmOut; // the alarm went out to the server

    String text(String key, String fallback) {
        String v = texts.getString(key);
        return v == null || v.isEmpty() ? fallback : v;
    }

    int secondsLeft() {
        return alarmUntil == 0 ? 0 : (int) Math.max(0, Math.ceil((alarmUntil - SystemClock.elapsedRealtime()) / 1000.0));
    }

    boolean alarmOut() {
        return alarmOut;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH_RIDE, "Ride", NotificationManager.IMPORTANCE_LOW));
        NotificationChannel c = new NotificationChannel(CH_CRASH, "Crash alarm", NotificationManager.IMPORTANCE_HIGH);
        c.setBypassDnd(true);
        c.setSound(null, null); // the alarm plays its own sound, which loops
        nm.createNotificationChannel(c);
        locations = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        sensors = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        buzz = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
        wake = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MotoNav:ride");
        wake.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if ((STOP.equals(action) || OK.equals(action)) && running == null) {
            // the service had already ended (a notification button pressed late): nothing to do
            stopSelf();
            return START_NOT_STICKY;
        }
        if (STOP.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (OK.equals(action)) {
            fine();
            return START_NOT_STICKY;
        }
        boolean first = running == null;
        running = this;
        if (intent != null && intent.getBundleExtra("texts") != null) texts = intent.getBundleExtra("texts");
        boolean wantCrash = intent != null && intent.getBooleanExtra("crash", false);
        Notification n = new Notification.Builder(this, CH_RIDE)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle(text("rideTitle", "MotoNav ride"))
            .setContentText(wantCrash ? text("rideCrash", "Navigation and crash detection are on.") : text("ride", "Navigation is on."))
            .setOngoing(true)
            .setContentIntent(openApp())
            .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(N_RIDE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(N_RIDE, n);
        if (first) {
            wake.acquire(30L * 3600_000); // a day ride at most; released when the ride ends
            try {
                locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
            } catch (SecurityException | IllegalArgumentException e) {
                /* no location allowed: the page asks for it before a ride */
            }
            voice = new TextToSpeech(this, s -> {
                if (s == TextToSpeech.SUCCESS) voice.setLanguage(Locale.forLanguageTag(text("lang", "en")));
            });
            main.post(clock);
        }
        setCrash(wantCrash);
        return START_STICKY;
    }

    private void setCrash(boolean on) {
        if (on == crash) return;
        crash = on;
        if (on) {
            detector = new CrashDetector(this);
            Sensor a = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            Sensor l = sensors.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
            Sensor g = sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
            if (a != null) sensors.registerListener(this, a, SensorManager.SENSOR_DELAY_GAME);
            if (l != null) sensors.registerListener(this, l, SensorManager.SENSOR_DELAY_GAME);
            if (g != null) sensors.registerListener(this, g, SensorManager.SENSOR_DELAY_GAME);
        } else {
            sensors.unregisterListener(this);
            if (detector != null && detector.waiting()) lapse();
            detector = null;
        }
    }

    private PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE);
    }

    // once a second: the crash clock, the countdown and the group position
    private final Runnable clock = new Runnable() {
        @Override
        public void run() {
            long now = SystemClock.elapsedRealtime();
            if (detector != null) detector.tick(now);
            if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 && detector != null && now / 1000 % 3 == 0) android.util.Log.d("MotoNavRide", detector.state(now));
            if (alarmUntil != 0) countdown();
            if (last != null && now >= nextPos) sendPos(now);
            main.postDelayed(this, 1000);
        }
    };

    // In a group ride every 5 s; out of one, a look once a minute whether a ride has begun.
    private void sendPos(long now) {
        nextPos = now + (inGroup ? 5000 : 60_000);
        final Location p = last;
        net.execute(() -> {
            try {
                JSONObject b = new JSONObject().put("action", "pos").put("lon", p.getLongitude()).put("lat", p.getLatitude());
                if (p.hasBearing()) b.put("heading", (double) p.getBearing());
                if (p.hasSpeed()) b.put("speed", Math.min(150.0, (double) p.getSpeed()));
                String r = Server.post("/api/group", b.toString());
                if (r == null || r.isEmpty()) return;
                inGroup = !new JSONObject(r).isNull("ride");
            } catch (Exception e) {
                /* no signal: next time */
            }
        });
    }

    @Override
    public void onLocationChanged(Location l) {
        last = l;
        if (detector != null) detector.point(SystemClock.elapsedRealtime(), l.hasSpeed() ? l.getSpeed() : 0);
    }

    @Override
    public void onSensorChanged(SensorEvent e) {
        if (detector == null) return;
        switch (e.sensor.getType()) {
            case Sensor.TYPE_ACCELEROMETER:
                gravity = new double[] {e.values[0], e.values[1], e.values[2]};
                detector.motion(SystemClock.elapsedRealtime(), gravity, linear, spin);
                spin = 0;
                break;
            case Sensor.TYPE_LINEAR_ACCELERATION:
                linear = Math.sqrt(e.values[0] * e.values[0] + e.values[1] * e.values[1] + e.values[2] * e.values[2]);
                break;
            case Sensor.TYPE_GYROSCOPE:
                // rad/s to deg/s, the largest axis, held until the next accelerometer reading
                spin = Math.max(spin, Math.toDegrees(Math.max(Math.abs(e.values[0]), Math.max(Math.abs(e.values[1]), Math.abs(e.values[2])))));
                break;
            default:
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private String place() {
        Location p = last;
        if (p == null) return null;
        try {
            return new JSONObject().put("action", "suspect").put("lon", p.getLongitude()).put("lat", p.getLatitude()).toString();
        } catch (Exception e) {
            return null;
        }
    }

    // ---- CrashDetector.Events (called on the sensor and clock threads) ----
    @Override
    public void suspect() {
        final String body = place();
        if (body != null) net.execute(() -> Server.postHard("/api/crash", body));
    }

    @Override
    public void lapse() {
        net.execute(() -> Server.postHard("/api/crash", "{\"action\":\"ok\"}"));
    }

    @Override
    public void confirm() {
        main.post(this::startAlarm);
    }

    // ---- the alarm ----
    private void startAlarm() {
        alarmUntil = SystemClock.elapsedRealtime() + COUNT_S * 1000L;
        alarmOut = false;
        suspect(); // the alarm goes out from the server in 90 s even if this phone dies now
        showAlarm(text("ask", "Did you fall?"), text("askBody", "Tap I am OK if you are fine."));
        try {
            ring = RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
            if (ring != null) {
                ring.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
                if (Build.VERSION.SDK_INT >= 28) ring.setLooping(true);
                ring.play();
            }
        } catch (Exception e) {
            /* no sound: the screen and the vibration still ask */
        }
        if (buzz != null) buzz.vibrate(VibrationEffect.createWaveform(new long[] {0, 800, 400}, 0));
        say(text("askSpoken", "Did you fall? Tap I am OK if you are fine."));
        AlarmActivity.update();
    }

    private void showAlarm(String title, String body) {
        Intent full = new Intent(this, AlarmActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        PendingIntent fullPi = PendingIntent.getActivity(this, 1, full, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent okPi = PendingIntent.getService(this, 2, new Intent(this, RideService.class).setAction(OK), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CH_CRASH)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle(title)
            .setContentText(body)
            .setCategory(Notification.CATEGORY_ALARM)
            .setFullScreenIntent(fullPi, true)
            .setContentIntent(fullPi)
            .addAction(new Notification.Action.Builder(null, text("ok", "I am OK"), okPi).build())
            .setOngoing(true)
            .setOnlyAlertOnce(true) // updated in place, it does not pop up again over the alarm screen
            .build();
        getSystemService(NotificationManager.class).notify(N_CRASH, n);
    }

    private void countdown() {
        int left = secondsLeft();
        AlarmActivity.update();
        if (left == 30) say(text("askAgain", "Tap I am OK if you are fine."));
        if (left > 0 || alarmOut) return;
        alarmOut = true;
        quiet();
        say(text("telling", "Telling your group and your emergency contact."));
        showAlarm(text("toldTitle", "Help has been told"), text("toldBody", "Your group and your emergency contact know where you are. Call 112 if you need help."));
        net.execute(() -> Server.postHard("/api/crash", "{\"action\":\"raise\"}"));
        AlarmActivity.update();
    }

    private void quiet() {
        if (ring != null) ring.stop();
        ring = null;
        if (buzz != null) buzz.cancel();
    }

    /** The rider tapped I am OK (in the alarm screen or the notification). */
    void fine() {
        boolean was = alarmUntil != 0;
        alarmUntil = 0;
        alarmOut = false;
        quiet();
        getSystemService(NotificationManager.class).cancel(N_CRASH);
        if (detector != null) detector.resume();
        if (was) net.execute(() -> Server.postHard("/api/crash", "{\"action\":\"ok\"}"));
        AlarmActivity.close();
    }

    private void say(String s) {
        if (voice != null) voice.speak(s, TextToSpeech.QUEUE_FLUSH, null, "crash");
    }

    @Override
    public void onDestroy() {
        running = null;
        main.removeCallbacks(clock);
        try {
            locations.removeUpdates(this);
        } catch (Exception e) {
            /* already gone */
        }
        sensors.unregisterListener(this);
        // a fall still waiting for an answer is not dropped by ending the ride: only I am OK clears it
        quiet();
        if (voice != null) voice.shutdown();
        if (wake.isHeld()) wake.release();
        net.shutdown();
        super.onDestroy();
    }
}
