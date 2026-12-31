package app.motonav;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.lang.ref.WeakReference;

// The crash question, shown over the lock screen: the countdown and one big I am OK.
public class AlarmActivity extends Activity {
    private static WeakReference<AlarmActivity> shown = new WeakReference<>(null);
    private TextView title, count, body;
    private Button ok;

    static void update() {
        AlarmActivity a = shown.get();
        if (a != null) a.runOnUiThread(a::draw);
    }

    static void close() {
        AlarmActivity a = shown.get();
        if (a != null) a.runOnUiThread(a::finish);
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        int red = Color.rgb(0xff, 0x4d, 0x3d), ink = Color.rgb(0x1a, 0x05, 0x03);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(red);
        int pad = dp(24);
        box.setPadding(pad, pad, pad, pad);
        title = text(34, ink, true);
        count = text(96, ink, true);
        body = text(17, ink, false);
        ok = new Button(this);
        ok.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        ok.setTypeface(Typeface.DEFAULT_BOLD);
        ok.setAllCaps(false);
        ok.setTextColor(red);
        ok.setBackgroundColor(ink);
        ok.setMinHeight(dp(96));
        ok.setOnClickListener(v -> {
            startService(new Intent(this, RideService.class).setAction(RideService.OK));
            finish();
        });
        box.addView(title);
        box.addView(count);
        box.addView(body);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(24);
        box.addView(ok, lp);
        setContentView(box);
        shown = new WeakReference<>(this);
        draw();
    }

    private TextView text(int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void draw() {
        RideService s = RideService.running;
        if (s == null) {
            finish();
            return;
        }
        boolean out = s.alarmOut();
        title.setText(out ? s.text("toldTitle", "Help has been told") : s.text("ask", "Did you fall?"));
        count.setText(out ? "" : String.valueOf(s.secondsLeft()));
        body.setText(out ? s.text("toldBody", "Your group and your emergency contact know where you are. Call 112 if you need help.") : s.text("askBody", "When the count reaches zero, your group and your emergency contact are told where you are."));
        ok.setText(s.text("ok", "I am OK"));
    }

    @Override
    protected void onDestroy() {
        if (shown.get() == this) shown = new WeakReference<>(null);
        super.onDestroy();
    }
}
