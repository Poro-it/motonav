package app.motonav;

import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

// Calls to motonav.app from the ride service, signed in as the rider: the session cookie is
// the one the app's web view holds. Used while the screen is locked, when the page itself sleeps.
final class Server {
    static final String BASE = "https://motonav.app";

    /** POST a JSON body; the answer's text, or null when it did not get through. */
    static String post(String path, String json) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(BASE + path).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(10_000);
            c.setReadTimeout(15_000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            // the server takes changes only from its own pages
            c.setRequestProperty("Origin", BASE);
            String cookie = CookieManager.getInstance().getCookie(BASE);
            if (cookie != null) c.setRequestProperty("Cookie", cookie);
            try (OutputStream o = c.getOutputStream()) {
                o.write(json.getBytes(StandardCharsets.UTF_8));
            }
            int code = c.getResponseCode();
            if (code >= 500) return null;
            InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            if (in == null) return "";
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return code < 400 ? b.toString("UTF-8") : "";
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Tried until it gets through or a minute has passed: at a crash site the signal may come and go. */
    static boolean postHard(String path, String json) {
        for (int i = 0; i < 12; i++) {
            if (post(path, json) != null) return true;
            try {
                Thread.sleep(5000);
            } catch (InterruptedException e) {
                return false;
            }
        }
        return false;
    }
}
