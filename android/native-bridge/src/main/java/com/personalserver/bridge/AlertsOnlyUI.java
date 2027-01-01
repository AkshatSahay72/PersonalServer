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
    private boolean showingNodes = false;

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
                if (url == null || !url.startsWith("https://server.akshatsahay.in/api/mobile/alerts")) {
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
        Button tabN = makeBtn("Nodes", false);
        Button tabAuth = makeBtn("Sign in", false);
        Button tabFix = makeBtn("Fixes", false);
        tabW.setOnClickListener(v -> { showingNodes = false; renderCached(); });
        tabN.setOnClickListener(v -> { showingNodes = true; renderCached(); });
        tabAuth.setOnClickListener(v -> showSignInWebView(true));
        tabFix.setOnClickListener(v -> showRemoteFixesDialog());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = dp(6);
        tabs.addView(tabW, lp);
        tabs.addView(tabN, lp);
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
            if (!showingNodes) {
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
                    int col = "resolved".equals(st) || "info".equals(sev) ? GREEN : ("critical".equals(sev) ? RED : YELLOW);
                    String body = summary + "\nState: " + st + " · Node: " + node + " · Count: " + count + (step.isEmpty() ? "" : "\nAction: " + step);
                    addCard(sev.toUpperCase() + " · " + st.toUpperCase(), body, col);
                }
            } else {
                JSONArray nodes = obj.optJSONArray("node_statuses");
                if (nodes == null || nodes.length() == 0) {
                    addCard("No node data", "Tap Check now to fetch live cluster status.", TEXT_MUTED);
                    return;
                }
                for (int i = 0; i < nodes.length(); i++) {
                    JSONObject n = nodes.getJSONObject(i);
                    String name = n.optString("name", n.optString("node_id", "node"));
                    boolean online = n.optBoolean("online", false);
                    String role = n.optString("role", "standby").toUpperCase();
                    String ip = n.optString("ip", "-");
                    StringBuilder sb = new StringBuilder();
                    sb.append("IP: ").append(ip).append(" · Role: ").append(role);
                    if (n.optBoolean("is_android", false)) {
                        String bat = n.isNull("battery_level") ? "?" : (n.optInt("battery_level") + "%");
                        String tmp = n.isNull("battery_temp_c") ? "" : (" · " + n.optDouble("battery_temp_c") + "°C");
                        String chg = n.optBoolean("charging", false) ? " · Charging" : " · Discharging";
                        sb.append("\nBattery: ").append(bat).append(tmp).append(chg);
                        String tm = n.isNull("termux_bridge_alive") ? "unknown" : (n.optBoolean("termux_bridge_alive") ? "Running" : "Stopped");
                        String adb = n.isNull("adb_connected") ? "unknown" : (n.optBoolean("adb_connected") ? "Connected" : "Offline");
                        sb.append("\nTermux/Bridge: ").append(tm).append(" · ADB: ").append(adb);
                    }
                    String ts = n.optBoolean("tailscale_ok", false) ? "Connected" : "Offline";
                    sb.append("\nTailscale: ").append(ts);
                    if (!n.isNull("disk_used_pct")) {
                        sb.append(" · Disk: ").append(Math.round(n.optDouble("disk_used_pct"))).append("%");
                    }
                    if (!n.isNull("free_ram_mb")) {
                        sb.append(" · Free RAM: ").append(Math.round(n.optDouble("free_ram_mb"))).append(" MB");
                    }
                    JSONArray warns = n.optJSONArray("warnings");
                    if (warns != null && warns.length() > 0) {
                        for (int j = 0; j < warns.length(); j++) {
                            sb.append("\nWarning: ").append(warns.optString(j));
                        }
                    }
                    addCard(name + " — " + (online ? "ONLINE" : "OFFLINE"), sb.toString(), online ? GREEN : RED);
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
            int httpCode = 0;
            String rawBody;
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
                httpCode = conn.getResponseCode();
                java.io.InputStream is = (httpCode >= 200 && httpCode < 300) ? conn.getInputStream() : conn.getErrorStream();
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is));
                StringBuilder sb = new StringBuilder();
                String ln;
                while ((ln = br.readLine()) != null) sb.append(ln);
                br.close();
                rawBody = sb.toString();
            } catch (Exception e) {
                rawBody = e.getMessage() != null ? e.getMessage() : "Request failed";
            }
            final int finalCode = httpCode;
            final String finalRaw = rawBody;
            activity.runOnUiThread(() -> showActionResultDialog(title, finalCode, finalRaw));
        });
    }

    private static String stripAnsi(String s) {
        if (s == null) return "";
        return s.replaceAll("\\u001B\\[[0-9;]*[A-Za-z]", "").replace("\r", "");
    }

    private void showActionResultDialog(String title, int httpCode, String rawBody) {
        boolean isOk = httpCode >= 200 && httpCode < 300;
        String metaLine = httpCode > 0 ? "HTTP " + httpCode : "Network error";
        String outputText = rawBody == null ? "" : rawBody;
        String errText = "";

        try {
            JSONObject obj = new JSONObject(rawBody);
            if (obj.has("ok")) isOk = obj.optBoolean("ok", isOk);
            String via = obj.optString("via", "").replace("_", " ");
            long durMs = obj.optLong("duration_ms", -1);
            StringBuilder meta = new StringBuilder(isOk ? "SUCCESS" : "FAILED");
            if (httpCode > 0) meta.append(" · HTTP ").append(httpCode);
            if (durMs >= 0) meta.append(" · ").append(String.format(java.util.Locale.US, "%.1fs", durMs / 1000.0));
            if (!via.isEmpty()) meta.append(" · ").append(via);
            metaLine = meta.toString();
            outputText = obj.optString("output", "");
            errText = obj.optString("error", "");
            if (outputText.isEmpty() && errText.isEmpty()) {
                outputText = obj.toString(2);
            }
        } catch (Exception ignored) {
            // Non-JSON response; show stripped text as-is
        }

        android.app.Dialog dialog = new android.app.Dialog(activity);
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);

        LinearLayout root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(panelBg(BG_PAGE, BORDER));
        root.setPadding(dp(14), dp(14), dp(14), dp(12));

        TextView tvTitle = new TextView(activity);
        tvTitle.setText(title);
        tvTitle.setTextColor(TEXT_MAIN);
        tvTitle.setTextSize(15);
        tvTitle.setTypeface(null, Typeface.BOLD);
        root.addView(tvTitle);

        TextView tvMeta = new TextView(activity);
        tvMeta.setText(metaLine);
        tvMeta.setTextColor(isOk ? GREEN : RED);
        tvMeta.setTextSize(11);
        tvMeta.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        tvMeta.setPadding(0, dp(4), 0, dp(10));
        root.addView(tvMeta);

        ScrollView sv = new ScrollView(activity);
        LinearLayout list = new LinearLayout(activity);
        list.setOrientation(LinearLayout.VERTICAL);

        if (!errText.isEmpty()) {
            list.addView(buildReportRow("Error", "FAIL", stripAnsi(errText), RED));
        }

        String cleanOut = stripAnsi(outputText).trim();
        if (!cleanOut.isEmpty()) {
            String[] lines = cleanOut.split("\\n");
            for (String rawLine : lines) {
                String line = rawLine.trim();
                if (line.isEmpty()) continue;
                // Skip decorative ASCII rulers and table header
                if (line.matches("^[=\\-_]{3,}$")) continue;
                if (line.equalsIgnoreCase("PersonalServer Diagnostic Engine (Doctor)")) continue;
                if (line.toUpperCase(java.util.Locale.US).startsWith("SERVICE") && line.contains("|") && line.toUpperCase(java.util.Locale.US).contains("STATE")) continue;

                if (line.contains("|")) {
                    String[] cols = line.split("\\|");
                    String svc = cols.length > 0 ? cols[0].trim() : "";
                    String st = cols.length > 1 ? cols[1].trim() : "";
                    String detail = cols.length > 2 ? cols[2].trim() : "";
                    String stUp = (st + " " + svc).toUpperCase(java.util.Locale.US);
                    int col = stUp.contains("OK")
                            || stUp.contains("HEALTHY")
                            || stUp.contains("RUNNING")
                            ? GREEN
                            : (stUp.contains("WARN")
                            || stUp.contains("SKIP") ? YELLOW : RED);
                    list.addView(buildReportRow(svc, st, detail, col));
                } else {
                    TextView tvLine = new TextView(activity);
                    tvLine.setText(line);
                    int lCol = line.contains("[HEALTHY]") ? GREEN : (line.contains("[WARN") ? YELLOW : (line.contains("[FAIL") || line.contains("[ERROR") ? RED : TEXT_MUTED));
                    tvLine.setTextColor(lCol);
                    tvLine.setTextSize(12);
                    tvLine.setPadding(dp(2), dp(2), dp(2), dp(4));
                    list.addView(tvLine);
                }
            }
        }
        sv.addView(list);
        LinearLayout.LayoutParams svLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        svLp.bottomMargin = dp(10);
        root.addView(sv, svLp);

        Button okBtn = makeBtn("Close", true);
        okBtn.setOnClickListener(v -> dialog.dismiss());
        root.addView(okBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        dialog.setContentView(root);
        if (dialog.getWindow() != null) {
            dialog.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
            int screenH = activity.getResources().getDisplayMetrics().heightPixels;
            int screenW = activity.getResources().getDisplayMetrics().widthPixels;
            dialog.getWindow().setLayout(Math.round(screenW * 0.94f), Math.round(screenH * 0.78f));
        }
        dialog.show();
    }

    private LinearLayout buildReportRow(String service, String state, String detail, int stateColor) {
        LinearLayout row = new LinearLayout(activity);
        row.setOrientation(LinearLayout.VERTICAL);
        row.setBackground(panelBg(BG_PANEL, BORDER));
        row.setPadding(dp(10), dp(8), dp(10), dp(8));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(6);
        row.setLayoutParams(lp);

        LinearLayout top = new LinearLayout(activity);
        top.setOrientation(LinearLayout.HORIZONTAL);
        top.setGravity(Gravity.CENTER_VERTICAL);

        TextView tvSvc = new TextView(activity);
        tvSvc.setText(service);
        tvSvc.setTextColor(TEXT_MAIN);
        tvSvc.setTextSize(13);
        tvSvc.setTypeface(null, Typeface.BOLD);
        top.addView(tvSvc, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (!state.isEmpty()) {
            TextView tvSt = new TextView(activity);
            tvSt.setText(state);
            tvSt.setTextColor(stateColor);
            tvSt.setTextSize(11);
            tvSt.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            top.addView(tvSt);
        }
        row.addView(top);

        if (!detail.isEmpty()) {
            TextView tvDet = new TextView(activity);
            tvDet.setText(detail);
            tvDet.setTextColor(TEXT_MUTED);
            tvDet.setTextSize(11);
            tvDet.setPadding(0, dp(3), 0, 0);
            row.addView(tvDet);
        }
        return row;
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
