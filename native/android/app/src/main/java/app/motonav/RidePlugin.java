package app.motonav;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.Iterator;

// What the page calls (Capacitor.nativePromise('MotoNavRide', ...)):
//   start({ crash, texts })  the ride begins: the service runs until stop
//   stop()                   the ride ended
//   status()                 { running, native: true }
@CapacitorPlugin(name = "MotoNavRide", permissions = {@Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})})
public class RidePlugin extends Plugin {
    @PluginMethod
    public void start(PluginCall call) {
        // the ride notification, and the crash alarm, need notifications from Android 13 on
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterAsk");
            return;
        }
        go(call);
    }

    @PermissionCallback
    private void afterAsk(PluginCall call) {
        go(call); // without the permission the ride still runs; the alarm then shows only in the app
    }

    private void go(PluginCall call) {
        Bundle texts = new Bundle();
        JSObject t = call.getObject("texts", new JSObject());
        for (Iterator<String> it = t.keys(); it.hasNext(); ) {
            String k = it.next();
            texts.putString(k, t.optString(k));
        }
        Intent i = new Intent(getContext(), RideService.class).setAction(RideService.START);
        i.putExtra("crash", Boolean.TRUE.equals(call.getBoolean("crash", false)));
        i.putExtra("texts", texts);
        getContext().startForegroundService(i);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (RideService.running != null) getContext().startService(new Intent(getContext(), RideService.class).setAction(RideService.STOP));
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", RideService.running != null);
        r.put("native", true);
        call.resolve(r);
    }
}
