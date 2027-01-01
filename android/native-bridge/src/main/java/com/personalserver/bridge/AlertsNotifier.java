package com.personalserver.bridge;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Shared alert poller & Alerts-Only mode state inside the existing Native Bridge app.
 * Polls https://server.akshatsahay.in/api/mobile/alerts via built-in JobScheduler
 * (zero new Gradle dependencies, survives reboot, independent of RecoveryCoordinator).
 */
public class AlertsNotifier {
    private static final String TAG = "AlertsNotifier";
    public static final String ALERTS_URL = "https://server.akshatsahay.in/api/mobile/alerts";
    private static final String CHANNEL_ID = "PersonalServer_Alerts_Channel";
    public static final String MODE_PREFS = "PersonalServer_Mode";
    public static final String KEY_ALERTS_ONLY = "alerts_only";

    private static final String PREFS_NAME = "PersonalServer_AlertsNotifier";
    private static final String KEY_COOKIE = "cf_cookie";
    private static final String KEY_USER_AGENT = "cf_user_agent";
    private static final String KEY_SEEN = "seen_active_keys";
    private static final String KEY_LAST_CHECK = "last_check_str";
    private static final String KEY_LAST_ERROR = "last_error";
    private static final String KEY_LAST_PAYLOAD = "last_payload_json";
    private static final String KEY_FAIL_STREAK = "fail_streak";
    private static final String KEY_AUTH_NOTIFIED = "auth_expired_notified";
    private static final String KEY_LAST_POLL_MS = "last_poll_ms";
    private static final int JOB_ID = 9871;
    private static final long POLL_INTERVAL_MS = 15L * 60L * 1000L; // 15 minutes

    private final Context context;
    private final SharedPreferences prefs;

    public AlertsNotifier(Context context) {
        this.context = context.getApplicationContext();
        this.prefs = this.context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean isAlertsOnly(Context context) {
        return context.getSharedPreferences(MODE_PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ALERTS_ONLY, false);
    }

    public static void setAlertsOnly(Context context, boolean enabled) {
        context.getSharedPreferences(MODE_PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ALERTS_ONLY, enabled).apply();
        if (enabled) {
            schedulePeriodicJob(context);
        }
    }

    public static void schedulePeriodicJob(Context context) {
        try {
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return;
            ComponentName cn = new ComponentName(context, AlertsJobService.class);
            JobInfo info = new JobInfo.Builder(JOB_ID, cn)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(POLL_INTERVAL_MS)
                    .setPersisted(true)
                    .build();
            js.schedule(info);
            Log.i(TAG, "Scheduled AlertsJobService (15 min, persisted across reboot)");
        } catch (Exception e) {
            Log.w(TAG, "Failed scheduling AlertsJobService: " + e.getMessage());
        }
    }

    public static void cancelPeriodicJob(Context context) {
        try {
            JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) js.cancel(JOB_ID);
        } catch (Exception ignored) {}
    }

    public String getCookie() {
        // Always prefer live CookieManager jar when available, fall back to persisted copy
        try {
            String live = android.webkit.CookieManager.getInstance().getCookie("https://server.akshatsahay.in/");
            if (live != null && live.contains("CF_Authorization=")) {
                prefs.edit().putString(KEY_COOKIE, live).apply();
                return live;
            }
        } catch (Exception ignored) {}
        return prefs.getString(KEY_COOKIE, "");
    }
    public void setCookie(String cookie) {
        prefs.edit().putString(KEY_COOKIE, cookie == null ? "" : cookie).putBoolean(KEY_AUTH_NOTIFIED, false).apply();
    }
    public void setUserAgent(String ua) {
        if (ua != null && !ua.isEmpty()) {
            prefs.edit().putString(KEY_USER_AGENT, ua).apply();
        }
    }
    public String getUserAgent() {
        return prefs.getString(KEY_USER_AGENT, "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");
    }
    public void clearSession() {
        prefs.edit().remove(KEY_COOKIE).remove(KEY_LAST_PAYLOAD).putBoolean(KEY_AUTH_NOTIFIED, false).apply();
    }
    public String getLastCheck() { return prefs.getString(KEY_LAST_CHECK, ""); }
    public String getLastError() { return prefs.getString(KEY_LAST_ERROR, ""); }
    public String getLastPayload() { return prefs.getString(KEY_LAST_PAYLOAD, ""); }

    public void maybePoll(long nowMs) {
        long last = prefs.getLong(KEY_LAST_POLL_MS, 0L);
        if ((nowMs - last) < POLL_INTERVAL_MS) {
            return;
        }
        prefs.edit().putLong(KEY_LAST_POLL_MS, nowMs).apply();
        pollOnce();
    }

    public String pollOnce() {
        String cookie = getCookie();
        String nowStr = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date());
        if (cookie == null || cookie.isEmpty()) {
            prefs.edit().putString(KEY_LAST_ERROR, "Sign-in required").apply();
            return "auth_required";
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URL(ALERTS_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("Cookie", cookie);
            conn.setRequestProperty("User-Agent", getUserAgent());
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();

            if (code == 302 || code == 303 || code == 401 || code == 403) {
                String detail = "";
                try {
                    java.io.InputStream es = conn.getErrorStream();
                    if (es != null) {
                        BufferedReader ebr = new BufferedReader(new InputStreamReader(es));
                        StringBuilder esb = new StringBuilder();
                        String eln;
                        while ((eln = ebr.readLine()) != null && esb.length() < 200) esb.append(eln);
                        ebr.close();
                        String rawErr = esb.toString();
                        if (rawErr.contains("error")) {
                            JSONObject eo = new JSONObject(rawErr);
                            detail = " (" + eo.optString("error", "") + ")";
                        }
                    }
                } catch (Exception ignored) {}
                String errMsg = "Session expired (HTTP " + code + ")" + detail + " — tap Re-sign in.";
                prefs.edit().putString(KEY_LAST_CHECK, nowStr).putString(KEY_LAST_ERROR, errMsg).apply();
                if (!prefs.getBoolean(KEY_AUTH_NOTIFIED, false)) {
                    notifyUser(1001, "PersonalServer: Sign-in expired", "Open the app and tap Re-sign in.");
                    prefs.edit().putBoolean(KEY_AUTH_NOTIFIED, true).apply();
                }
                return "auth_expired";
            }
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }

            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();

            String jsonText = sb.toString();
            JSONObject obj = new JSONObject(jsonText);
            JSONArray warnings = obj.optJSONArray("warnings");
            Set<String> oldActive = new HashSet<>(prefs.getStringSet(KEY_SEEN, new HashSet<>()));
            Set<String> newActive = new HashSet<>();

            if (warnings != null) {
                for (int i = 0; i < warnings.length(); i++) {
                    JSONObject w = warnings.getJSONObject(i);
                    String state = w.optString("state", "");
                    String key = w.optString("key", "");
                    if (key.startsWith("login:")) {
                        continue;
                    }
                    if ("active".equals(state) && !key.isEmpty()) {
                        newActive.add(key);
                        if (!oldActive.contains(key)) {
                            String sev = w.optString("severity", "warning").toUpperCase(Locale.US);
                            String summary = w.optString("summary", key);
                            notifyUser(key.hashCode(), "[" + sev + "] PersonalServer", summary);
                        }
                    }
                }
            }
            for (String prev : oldActive) {
                if (prev.startsWith("login:")) {
                    continue;
                }
                if (!newActive.contains(prev)) {
                    notifyUser(prev.hashCode() + 7, "[RESOLVED] PersonalServer", "Cleared: " + prev);
                }
            }
            prefs.edit()
                    .putStringSet(KEY_SEEN, newActive)
                    .putString(KEY_LAST_PAYLOAD, jsonText)
                    .putString(KEY_LAST_CHECK, nowStr)
                    .putString(KEY_LAST_ERROR, "")
                    .putInt(KEY_FAIL_STREAK, 0)
                    .putBoolean(KEY_AUTH_NOTIFIED, false)
                    .apply();
            return "ok";
        } catch (Exception e) {
            int streak = prefs.getInt(KEY_FAIL_STREAK, 0) + 1;
            prefs.edit()
                    .putInt(KEY_FAIL_STREAK, streak)
                    .putString(KEY_LAST_CHECK, nowStr)
                    .putString(KEY_LAST_ERROR, "Unreachable: " + e.getMessage())
                    .apply();
            if (streak == 2) {
                notifyUser(1002, "PersonalServer: Unreachable", "Could not reach server.akshatsahay.in twice in a row.");
            }
            Log.d(TAG, "Alerts poll failed: " + e.getMessage());
            return "error";
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void notifyUser(int id, String title, String text) {
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "PersonalServer Alerts", NotificationManager.IMPORTANCE_HIGH);
                nm.createNotificationChannel(ch);
            }
            Intent intent = new Intent(context, BridgeActivity.class);
            PendingIntent pi = PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            NotificationCompat.Builder b = new NotificationCompat.Builder(context, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_warning)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                    .setColor(0xFF0D1117)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .setPriority(NotificationCompat.PRIORITY_HIGH);
            nm.notify(id, b.build());
        } catch (Exception e) {
            Log.w(TAG, "Notification failed: " + e.getMessage());
        }
    }
}
