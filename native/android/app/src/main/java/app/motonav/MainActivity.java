package app.motonav;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String HOST = "motonav.app";
    private static final String APP = "https://motonav.app/app";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(RidePlugin.class); // before super: the bridge is made there
        super.onCreate(savedInstanceState);
        // the app is dark whatever the phone's own mode: light icons in the status and navigation bars
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        // The app shows the app, never the website. The website's front page (where signing out
        // lands) goes back to the app, which asks to sign in; its other pages open in the browser.
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost()) && request.isForMainFrame()) {
                    String path = u.getPath() == null ? "/" : u.getPath();
                    if (inApp(path)) return super.shouldOverrideUrlLoading(view, request);
                    if (path.equals("/") || path.isEmpty()) {
                        view.loadUrl(APP);
                        return true;
                    }
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                    return true;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }

            // Privacy and terms are read inside the app: without the website's bar and foot, with a Back bar on top.
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                Uri u = Uri.parse(url);
                if (HOST.equals(u.getHost()) && isDoc(u.getPath())) view.evaluateJavascript(BACK_BAR, null);
            }
        });
        // Android's back key on privacy or terms returns to the app instead of closing it.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView w = bridge.getWebView();
                Uri u = w.getUrl() == null ? null : Uri.parse(w.getUrl());
                if (u != null && HOST.equals(u.getHost()) && isDoc(u.getPath())) {
                    if (w.canGoBack()) w.goBack();
                    else w.loadUrl(APP);
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    static boolean isDoc(String path) {
        return "/privacy".equals(path) || "/terms".equals(path);
    }

    // The web view already starts below the status bar, so the bar is just 56 px tall.
    private static final String BACK_BAR = "(function(){if(document.getElementById('mn-back'))return;"
        + "var s=document.createElement('style');s.textContent="
        + "'.skip,header.nav,footer.colophon{display:none!important}"
        + "body{padding-top:56px!important}"
        + "#mn-back{position:fixed;left:0;right:0;top:0;z-index:99;padding:0 8px;height:56px;box-sizing:border-box;background:#10151f;display:flex;align-items:center}"
        + "#mn-back button{min-height:48px;padding:0 14px;border:0;border-radius:12px;background:transparent;color:#f2f5fa;font:600 18px system-ui,sans-serif}"
        + "#mn-back button:focus-visible{outline:2px solid #ff6a1a;outline-offset:2px}';"
        + "document.head.appendChild(s);"
        + "var b=document.createElement('div');b.id='mn-back';"
        + "var k=document.createElement('button');k.type='button';k.textContent='‹ Back';"
        + "k.onclick=function(){if(history.length>1)history.back();else location.href='/app'};"
        + "b.appendChild(k);document.body.appendChild(b)})()";

    // the app's own pages: the app, sign-in and its return, the server calls, invite and follow links, privacy and terms
    static boolean inApp(String path) {
        return path.equals("/app") || path.startsWith("/app/") || path.startsWith("/api/") || path.startsWith("/join/") || path.startsWith("/follow/") || isDoc(path);
    }

    // Opened again from the home screen or a notification on a website page (an old link, a page
    // reached before this rule): back to the app.
    @Override
    public void onResume() {
        super.onResume();
        WebView w = bridge == null ? null : bridge.getWebView();
        String url = w == null ? null : w.getUrl();
        if (url == null) return;
        Uri u = Uri.parse(url);
        if (HOST.equals(u.getHost()) && !inApp(u.getPath() == null ? "/" : u.getPath())) w.loadUrl(APP);
    }
}
