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
            showSignInWebView(false);
        } else {
            showMainScreen();
            triggerCheckNow();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showSignInWebView(boolean forceReauth) {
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

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (forceReauth) {
            // Only expire CF_Authorization when the user explicitly tapped "Sign in",
            // so Cloudflare presents a fresh OTP login instead of bouncing back with a stale JWT.
            cm.setCookie("https://server.akshatsahay.in", "CF_Authorization=; Max-Age=0; Path=/; Secure");
            cm.flush();
            notifier.setCookie("");
        }

        WebView wv = new WebView(activity);
        WebSettings ws = wv.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_NO_CACHE);
        cm.setAcceptThirdPartyCookies(wv, true);
        notifier.setUserAgent(ws.getUserAgentString());
        wv.setBackgroundColor(BG_PAGE);
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                if (url == null) return;
                if (url.contains("/cdn-cgi/access/logout")) {
                    view.loadUrl(AlertsNotifier.ALERTS_URL);
                    return;
                }
                if (!url.startsWith("https://server.akshatsahay.in/api/mobile/alerts")) {
                    return;
                }
                String cookie = CookieManager.getInstance().getCookie("https://server.akshatsahay.in/");
                if (cookie != null && cookie.contains("CF_Authorization=")) {
                    notifier.setCookie(cookie);
                    showMainScreen();
                    triggerCheckNow();
                }
            }
        });
        wv.loadUrl(forceReauth ? "https://server.akshatsahay.in/cdn-cgi/access/logout" : AlertsNotifier.ALERTS_URL);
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
            if (!isChecked) {
                new android.app.AlertDialog.Builder(activity)
                        .setTitle("Switch to Node mode?")
                        .setMessage("Node mode enables Tailscale, Accessibility, Termux, and local server services. Do NOT enable this on your personal daily phone.")
                        .setPositiveButton("Switch to Node", (d, w) -> {
                            AlertsNotifier.setAlertsOnly(activity, false);
                            activity.recreate();
                        })
                        .setNegativeButton("Cancel", (d, w) -> buttonView.setChecked(true))
                        .setOnCancelListener(d -> buttonView.setChecked(true))
                        .show();
            } else {
                AlertsNotifier.setAlertsOnly(activity, true);
                activity.recreate();
            }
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
        Button tabAuth = makeBtn("Sign in", false);
        Button tabFix = makeBtn("Fixes", false);
        tabW.setOnClickListener(v -> { showingLogins = false; renderCached(); });
        tabL.setOnClickListener(v -> { showingLogins = true; renderCached(); });
        tabAuth.setOnClickListener(v -> showSignInWebView(true));
        tabFix.setOnClickListener(v -> showRemoteFixesDialog());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = dp(6);
        tabs.addView(tabW, lp);
        tabs.addView(tabL, lp);
        tabs.addView(tabFix, lp);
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
                if ("auth_required".equals(res)) {
                    showSignInWebView(false);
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
        String appVer = "";
        try {
            android.content.pm.PackageInfo pi = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            appVer = "v" + pi.versionName + " (" + pi.versionCode + ") · ";
        } catch (Exception ignored) {}
        statusText.setText(appVer + "Alerts only · Last check: " + (lastCheck.isEmpty() ? "never" : lastCheck) + (lastErr.isEmpty() ? "" : " · " + lastErr));

        if (!lastErr.isEmpty()) {
            addCard("Error", lastErr, RED);
            Button signInBtn = makeBtn("Sign in via Cloudflare Access", true);
            signInBtn.setOnClickListener(v -> showSignInWebView(true));
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            slp.bottomMargin = dp(10);
            content.addView(signInBtn, slp);
        }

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

    private void showRemoteFixesDialog() {
        android.app.KeyguardManager km = (android.app.KeyguardManager) activity.getSystemService(android.content.Context.KEYGUARD_SERVICE);
        if (km == null || !km.isDeviceSecure()) {
            new android.app.AlertDialog.Builder(activity)
                    .setTitle("Screen lock required")
                    .setMessage("Remote fixes require a secure phone screen lock (PIN, pattern, or fingerprint).")
                    .setPositiveButton("OK", null)
                    .show();
            return;
        }
        final String[] nodeNames = {"Mint Laptop (HP 14s)", "Vivo Y31", "Realme 5 Pro"};
        final String[] nodeIds = {"server-mint-hp14s", "server-5387a86bf36116b1", "server-95bad5ff01424d4c8d184330d6d2e394"};
        new android.app.AlertDialog.Builder(activity)
                .setTitle("Choose cluster node")
                .setItems(nodeNames, (d, idx) -> showActionPicker(nodeNames[idx], nodeIds[idx]))
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void showActionPicker(String nodeName, String nodeId) {
        final String[] labels = {"Status", "Run doctor", "Doctor fix (safe)", "Restart service", "Sync / update"};
        final String[] actions = {"status", "run_doctor", "doctor_fix", "restart_service", "sync_update"};
        new android.app.AlertDialog.Builder(activity)
                .setTitle(nodeName + " — Fixed allowlist")
                .setItems(labels, (d, idx) -> {
                    final String action = actions[idx];
                    final String label = labels[idx];
                    new android.app.AlertDialog.Builder(activity)
                            .setTitle("Confirm: " + label)
                            .setMessage("Run '" + action + "' on " + nodeName + " over Cloudflare Access?")
                            .setPositiveButton("Run", (d2, w2) -> executeRemoteAction(nodeId, nodeName, action))
                            .setNegativeButton("Cancel", null)
                            .show();
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void executeRemoteAction(String nodeId, String nodeName, String action) {
        if (statusText != null) statusText.setText("Running " + action + " on " + nodeName + "...");
        Executors.newSingleThreadExecutor().execute(() -> {
            String title = nodeName + " — " + action;
            String body;
            try {
                java.net.URL url = new java.net.URL("https://server.akshatsahay.in/api/mobile/actions");
                java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(70000);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("Accept", "application/json");
                conn.setRequestProperty("Cookie", notifier.getCookie());
                conn.setRequestProperty("User-Agent", notifier.getUserAgent());
                JSONObject payload = new JSONObject();
                payload.put("node_id", nodeId);
                payload.put("action", action);
                byte[] bytes = payload.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
                conn.getOutputStream().write(bytes);
                int code = conn.getResponseCode();
                java.io.InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is));
                StringBuilder sb = new StringBuilder();
                String ln;
                while ((ln = br.readLine()) != null) sb.append(ln);
                br.close();
                body = "HTTP " + code + "\n" + sb.toString();
            } catch (Exception e) {
                body = "Failed: " + e.getMessage();
            }
            final String finalBody = body;
            activity.runOnUiThread(() -> new android.app.AlertDialog.Builder(activity)
                    .setTitle(title)
                    .setMessage(finalBody.length() > 1800 ? finalBody.substring(0, 1800) + "..." : finalBody)
                    .setPositiveButton("OK", null)
                    .show());
        });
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
