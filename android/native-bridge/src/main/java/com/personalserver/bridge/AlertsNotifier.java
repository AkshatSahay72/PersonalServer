package com.personalserver.bridge;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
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
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Lightweight alert poller living inside the existing Native Bridge app.
 * Uses only existing INTERNET & POST_NOTIFICATIONS permissions.
 * Notifies once per new active warning and once when resolved.
 */
public class AlertsNotifier {
    private static final String TAG = "AlertsNotifier";
    private static final String CHANNEL_ID = "PersonalServer_Alerts_Channel";
    private static final String PREFS_NAME = "PersonalServer_AlertsNotifier";
    private static final String KEY_SEEN = "seen_active_keys";
    private static final String KEY_LAST_POLL_MS = "last_poll_ms";
    private static final long POLL_INTERVAL_MS = 15L * 60L * 1000L; // 15 minutes
    private static final String LOCAL_ALERTS_URL = "http://127.0.0.1:8080/api/mobile/alerts";

    private final Context context;
    private final SharedPreferences prefs;

    public AlertsNotifier(Context context) {
        this.context = context.getApplicationContext();
        this.prefs = this.context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public void maybePoll(long nowMs) {
        long last = prefs.getLong(KEY_LAST_POLL_MS, 0L);
        if ((nowMs - last) < POLL_INTERVAL_MS) {
            return;
        }
        prefs.edit().putLong(KEY_LAST_POLL_MS, nowMs).apply();
        pollOnce();
    }

    public void pollOnce() {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(LOCAL_ALERTS_URL);
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("User-Agent", "PersonalServer-Bridge/1.1 AlertsNotifier");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return;
            }
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();

            JSONObject obj = new JSONObject(sb.toString());
            JSONArray warnings = obj.optJSONArray("warnings");
            Set<String> oldActive = new HashSet<>(prefs.getStringSet(KEY_SEEN, new HashSet<>()));
            Set<String> newActive = new HashSet<>();

            if (warnings != null) {
                for (int i = 0; i < warnings.length(); i++) {
                    JSONObject w = warnings.getJSONObject(i);
                    String state = w.optString("state", "");
                    String key = w.optString("key", "");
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
                if (!newActive.contains(prev)) {
                    notifyUser(prev.hashCode() + 7, "[RESOLVED] PersonalServer", "Cleared: " + prev);
                }
            }
            prefs.edit().putStringSet(KEY_SEEN, newActive).apply();
        } catch (Exception e) {
            Log.d(TAG, "Alerts poll skipped: " + e.getMessage());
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
