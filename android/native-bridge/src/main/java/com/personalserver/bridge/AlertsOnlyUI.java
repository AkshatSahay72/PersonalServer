package com.personalserver.bridge;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.Executors;

/**
 * Minimal dark flat UI for "Notification alerts only" mode inside com.personalserver.bridge.
 * Exact dashboard CSS tokens: #0d1117, #161b22, #30363d, #e6edf3, #8b949e, #3fb950, #d29922, #f85149.
 */
public class AlertsOnlyUI {
    private static final int BG_PAGE = Color.parseColor("#0d1117");
    private static final int BG_PANEL = Color.parseColor("#161b22");
    private static final int BORDER = Color.parseColor("#30363d");
    private static final int TEXT_MAIN = Color.parseColor("#e6edf3");
    private static final int TEXT_MUTED = Color.parseColor("#8b949e");
    private static final int GREEN = Color.parseColor("#3fb950");
    private static final int YELLOW = Color.parseColor("#d29922");
    private static final int RED = Color.parseColor("#f85149");

    private final Activity activity;
    private final AlertsNotifier notifier;
    private LinearLayout content;
    private TextView statusText;
    private boolean showingLogins = false;

    public AlertsOnlyUI(Activity activity) {
        this.activity = activity;
        this.notifier = new AlertsNotifier(activity);
    }

    private int dp(int v) {
        return Math.round(v * activity.getResources().getDisplayMetrics().density);
    }

    private GradientDrawable panelBg(int fill, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(fill);
        d.setStroke(dp(1), stroke);
        d.setCornerRadius(dp(2));
        return d;
    }

    private Button makeBtn(String label, boolean primary) {
        Button b = new Button(activity);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(12);
        b.setTextColor(primary ? Color.WHITE : TEXT_MAIN);
        b.setBackground(panelBg(primary ? Color.parseColor("#238636") : BG_PANEL, primary ? Color.parseColor("#2ea043") : BORDER));
        b.setPadding(dp(12), dp(6), dp(12), dp(6));
        return b;
    }

    public void show() {
        // Ensure node services & accessibility are stopped/disabled in Alerts-Only mode
        activity.stopService(new Intent(activity, BridgeService.class));
        TailscaleAccessibilityService.disableIfRunning();
        AlertsNotifier.schedulePeriodicJob(activity);

        if (notifier.getCookie().isEmpty()) {
            showSignInWebView();
        } else {
            showMainScreen();
            triggerCheckNow();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showSignInWebView() {
        LinearLayout wrap = new LinearLayout(activity);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setBackgroundColor(BG_PAGE);
        wrap.setPadding(dp(10), dp(12), dp(10), dp(10));

        wrap.addView(buildModeToggleRow(true));

        TextView head = new TextView(activity);
        head.setText("Sign in via Cloudflare Access (email OTP)");
        head.setTextColor(TEXT_MAIN);
        head.setTextSize(13);
        head.setTypeface(null, Typeface.BOLD);
        head.setPadding(dp(4), dp(10), dp(4), dp(8));
        wrap.addView(head);

        WebView wv = new WebView(activity);
        WebSettings ws = wv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        wv.setBackgroundColor(BG_PAGE);
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                String cookie = CookieManager.getInstance().getCookie("https://server.akshatsahay.in/");
                if (cookie != null && cookie.contains("CF_Authorization=")) {
                    notifier.setCookie(cookie);
                    showMainScreen();
                    triggerCheckNow();
                }
            }
        });
        wv.loadUrl(AlertsNotifier.ALERTS_URL);
        wrap.addView(wv, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        activity.setContentView(wrap);
    }

    private LinearLayout buildModeToggleRow(boolean checked) {
        LinearLayout row = new LinearLayout(activity);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(panelBg(BG_PANEL, BORDER));
        row.setPadding(dp(12), dp(8), dp(12), dp(8));

        TextView label = new TextView(activity);
        label.setText("Notification alerts only");
        label.setTextColor(TEXT_MAIN);
        label.setTextSize(13);
        row.addView(label, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Switch sw = new Switch(activity);
        sw.setChecked(checked);
        sw.setOnCheckedChangeListener((buttonView, isChecked) -> {
            AlertsNotifier.setAlertsOnly(activity, isChecked);
            activity.recreate();
        });
        row.addView(sw);
        return row;
    }

    private void showMainScreen() {
        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG_PAGE);
        root.setPadding(dp(14), dp(14), dp(14), dp(14));

        root.addView(buildModeToggleRow(true));

        // Warn if Android still reports our accessibility service enabled
        if (TailscaleAccessibilityService.isAccessibilityPermissionGranted(activity)) {
            TextView a11yWarn = new TextView(activity);
            a11yWarn.setText("Note: Android still shows PersonalServer Accessibility enabled. You can turn it off in Settings -> Accessibility.");
            a11yWarn.setTextColor(YELLOW);
            a11yWarn.setTextSize(11);
            a11yWarn.setPadding(0, dp(8), 0, 0);
            root.addView(a11yWarn);
        }

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(0, dp(12), 0, 0);
        TextView title = new TextView(activity);
        title.setText("PersonalServer Alerts");
        title.setTextColor(TEXT_MAIN);
        title.setTextSize(16);
        title.setTypeface(null, Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button checkBtn = makeBtn("Check now", true);
        checkBtn.setOnClickListener(v -> triggerCheckNow());
        header.addView(checkBtn);
        root.addView(header);

        statusText = new TextView(activity);
        statusText.setTextColor(TEXT_MUTED);
        statusText.setTextSize(11);
        statusText.setTypeface(Typeface.MONOSPACE);
        statusText.setPadding(0, dp(6), 0, dp(10));
        root.addView(statusText);

        LinearLayout tabs = new LinearLayout(activity);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        Button tabW = makeBtn("Warnings", false);
        Button tabL = makeBtn("Login Activity", false);
        Button tabAuth = makeBtn("Re-sign in", false);
        tabW.setOnClickListener(v -> { showingLogins = false; renderCached(); });
        tabL.setOnClickListener(v -> { showingLogins = true; renderCached(); });
        tabAuth.setOnClickListener(v -> { notifier.clearSession(); showSignInWebView(); });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = dp(6);
        tabs.addView(tabW, lp);
        tabs.addView(tabL, lp);
        tabs.addView(tabAuth);
        root.addView(tabs);

        ScrollView scroll = new ScrollView(activity);
        content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(0, dp(12), 0, dp(12));
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        activity.setContentView(root);
        renderCached();
    }

    private void triggerCheckNow() {
        if (statusText != null) statusText.setText("Checking https://server.akshatsahay.in ...");
        Executors.newSingleThreadExecutor().execute(() -> {
            String res = notifier.pollOnce();
            activity.runOnUiThread(() -> {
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
        String lastCheck = notifier.getLastCheck();
        String lastErr = notifier.getLastError();
        statusText.setText("Last check: " + (lastCheck.isEmpty() ? "never" : lastCheck) + (lastErr.isEmpty() ? "" : " · " + lastErr));

        if (!lastErr.isEmpty()) addCard("Error", lastErr, RED);

        String raw = notifier.getLastPayload();
        if (raw == null || raw.isEmpty()) {
            addCard(lastErr.isEmpty() ? "Loading..." : "No data", lastErr.isEmpty() ? "Tap Check now." : lastErr, TEXT_MUTED);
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
                    String body = summary + "\nState: " + st + " · Node: " + node + " · Count: " + count + (step.isEmpty() ? "" : "\nAction: " + step);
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
        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(panelBg(BG_PANEL, BORDER));
        card.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(8);

        TextView tvTitle = new TextView(activity);
        tvTitle.setText(title);
        tvTitle.setTextColor(accent);
        tvTitle.setTextSize(12);
        tvTitle.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        card.addView(tvTitle);

        TextView tvBody = new TextView(activity);
        tvBody.setText(body);
        tvBody.setTextColor(TEXT_MAIN);
        tvBody.setTextSize(12);
        tvBody.setPadding(0, dp(4), 0, 0);
        card.addView(tvBody);

        content.addView(card, lp);
    }
}
