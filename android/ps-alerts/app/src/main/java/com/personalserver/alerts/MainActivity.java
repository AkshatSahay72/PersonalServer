package com.personalserver.alerts;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * PS Alerts — Read-only PersonalServer Alerts App.
 * Matches exact dashboard CSS tokens (#0d1117, #161b22, #30363d, #e6edf3, #8b949e, #3fb950, #d29922, #f85149).
 * NO server controls. NO accessibility, Tailscale, camera, mic, or overlay permissions.
 */
public class MainActivity extends AppCompatActivity {
    private static final int BG_PAGE = Color.parseColor("#0d1117");
    private static final int BG_PANEL = Color.parseColor("#161b22");
    private static final int BORDER = Color.parseColor("#30363d");
    private static final int TEXT_MAIN = Color.parseColor("#e6edf3");
    private static final int TEXT_MUTED = Color.parseColor("#8b949e");
    private static final int GREEN = Color.parseColor("#3fb950");
    private static final int YELLOW = Color.parseColor("#d29922");
    private static final int RED = Color.parseColor("#f85149");
    private static final int BLUE = Color.parseColor("#58a6ff");

    private AlertsStorage store;
    private LinearLayout root;
    private LinearLayout content;
    private TextView statusText;
    private boolean showingLogins = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        store = new AlertsStorage(this);
        AlertsWorker.ensureChannel(this);
        requestNotificationPermission();
        schedulePeriodicCheck();

        if (store.getCookie().isEmpty()) {
            showSignInWebView();
        } else {
            showMainScreen();
            triggerCheckNow();
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 101);
            }
        }
    }

    private void schedulePeriodicCheck() {
        Constraints c = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(AlertsWorker.class, 15, TimeUnit.MINUTES)
                .setConstraints(c)
                .build();
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
                AlertsWorker.UNIQUE_WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                req
        );
    }

    private GradientDrawable panelBg(int fill, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setStroke(dp(1), stroke);
        d.setCornerRadius(dp(2));
        return d;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private Button makeBtn(String label, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(12);
        b.setTextColor(primary ? Color.WHITE : TEXT_MAIN);
        b.setBackground(panelBg(primary ? Color.parseColor("#238636") : BG_PANEL, primary ? Color.parseColor("#2ea043") : BORDER));
        b.setPadding(dp(12), dp(6), dp(12), dp(6));
        return b;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showSignInWebView() {
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setBackgroundColor(BG_PAGE);

        TextView head = new TextView(this);
        head.setText("PS Alerts — Sign in with Cloudflare Access");
        head.setTextColor(TEXT_MAIN);
        head.setTextSize(14);
        head.setTypeface(null, Typeface.BOLD);
        head.setPadding(dp(14), dp(14), dp(14), dp(10));
        wrap.addView(head);

        WebView wv = new WebView(this);
        WebSettings ws = wv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        wv.setBackgroundColor(BG_PAGE);
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                String cookie = CookieManager.getInstance().getCookie("https://server.akshatsahay.in/");
                if (cookie != null && cookie.contains("CF_Authorization=")) {
                    store.setCookie(cookie);
                    showMainScreen();
                    triggerCheckNow();
                }
            }
        });
        wv.loadUrl(AlertsWorker.ALERTS_URL);
        wrap.addView(wv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(wrap);
    }

    private void showMainScreen() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG_PAGE);
        root.setPadding(dp(14), dp(14), dp(14), dp(14));

        // Header
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("PS Alerts");
        title.setTextColor(TEXT_MAIN);
        title.setTextSize(16);
        title.setTypeface(null, Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button checkBtn = makeBtn("Check now", true);
        checkBtn.setOnClickListener(v -> triggerCheckNow());
        header.addView(checkBtn);
        root.addView(header);

        statusText = new TextView(this);
        statusText.setTextColor(TEXT_MUTED);
        statusText.setTextSize(11);
        statusText.setTypeface(Typeface.MONOSPACE);
        statusText.setPadding(0, dp(6), 0, dp(10));
        root.addView(statusText);

        // Tabs: Warnings | Login Activity | Sign in
        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        Button tabW = makeBtn("Warnings", false);
        Button tabL = makeBtn("Login Activity", false);
        Button tabAuth = makeBtn("Re-sign in", false);
        tabW.setOnClickListener(v -> { showingLogins = false; renderCached(); });
        tabL.setOnClickListener(v -> { showingLogins = true; renderCached(); });
        tabAuth.setOnClickListener(v -> { store.clearSession(); showSignInWebView(); });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = dp(6);
        tabs.addView(tabW, lp);
        tabs.addView(tabL, lp);
        tabs.addView(tabAuth);
        root.addView(tabs);

        ScrollView scroll = new ScrollView(this);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, dp(12), 0, dp(12));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        setContentView(root);
        renderCached();
    }

    private void triggerCheckNow() {
        if (statusText != null) statusText.setText("Checking https://server.akshatsahay.in ...");
        Executors.newSingleThreadExecutor().execute(() -> {
            String res = AlertsWorker.checkNow(getApplicationContext());
            runOnUiThread(() -> {
                if ("auth_expired".equals(res) || "auth_required".equals(res)) {
                    showSignInWebView();
                } else {
                    renderCached();
                }
            });
        });
    }

    private void renderCached() {
        if (content == null) return;
        content.removeAllViews();
        String lastCheck = store.getLastCheck();
        String lastErr = store.getLastError();
        statusText.setText("Last check: " + (lastCheck.isEmpty() ? "never" : lastCheck) + (lastErr.isEmpty() ? "" : " · " + lastErr));

        if (!lastErr.isEmpty()) {
            addCard("Error", lastErr, RED);
        }

        String raw = store.getLastPayload();
        if (raw == null || raw.isEmpty()) {
            addCard(lastErr.isEmpty() ? "Loading..." : "No data", lastErr.isEmpty() ? "Tap Check now to fetch alerts." : lastErr, TEXT_MUTED);
            return;
        }
        try {
            JSONObject obj = new JSONObject(raw);
            if (!showingLogins) {
                JSONArray arr = obj.optJSONArray("warnings");
                if (arr == null || arr.length() == 0) {
                    addCard("All clear", "No active or recent warnings.", GREEN);
                    return;
                }
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject w = arr.getJSONObject(i);
                    String sev = w.optString("severity", "warning");
                    String st = w.optString("state", "active");
                    String summary = w.optString("summary", "");
                    String step = w.optString("manual_step", "");
                    String node = w.optString("node", "");
                    int count = w.optInt("count", 1);
                    int col = "resolved".equals(st) ? GREEN : ("critical".equals(sev) ? RED : YELLOW);
                    String body = summary + "\n" + "State: " + st + " · Node: " + node + " · Count: " + count + (step.isEmpty() ? "" : "\nAction: " + step);
                    addCard(sev.toUpperCase() + " · " + st.toUpperCase(), body, col);
                }
            } else {
                JSONArray arr = obj.optJSONArray("login_activity");
                if (arr == null || arr.length() == 0) {
                    addCard("No login events", "No logins recorded yet.", TEXT_MUTED);
                    return;
                }
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject ev = arr.getJSONObject(i);
                    String title = ev.optString("email", "unknown") + " (" + ev.optString("country", "-") + ")";
                    String body = ev.optString("timestamp", "") + "\nIP: " + ev.optString("ip", "-") + " · Device: " + ev.optString("device_id", "-") + (ev.optBoolean("trusted") ? " · Trusted" : " · Untrusted");
                    addCard(title, body, ev.optBoolean("trusted") ? GREEN : YELLOW);
                }
            }
        } catch (Exception e) {
            addCard("Parse error", e.getMessage(), RED);
        }
    }

    private void addCard(String title, String body, int accent) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(panelBg(BG_PANEL, BORDER));
        card.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);

        TextView tvTitle = new TextView(this);
        tvTitle.setText(title);
        tvTitle.setTextColor(accent);
        tvTitle.setTextSize(12);
        tvTitle.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        card.addView(tvTitle);

        TextView tvBody = new TextView(this);
        tvBody.setText(body);
        tvBody.setTextColor(TEXT_MAIN);
        tvBody.setTextSize(12);
        tvBody.setPadding(0, dp(4), 0, 0);
        card.addView(tvBody);

        content.addView(card, lp);
    }
}
