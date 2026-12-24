package com.personalserver.alerts;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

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

public class AlertsWorker extends Worker {
    public static final String ALERTS_URL = "https://server.akshatsahay.in/api/mobile/alerts";
    public static final String CHANNEL_ID = "ps_alerts_channel";
    public static final String UNIQUE_WORK_NAME = "ps_alerts_periodic_poll";

    public AlertsWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        checkNow(getApplicationContext());
        return Result.success();
    }

    public static String checkNow(Context context) {
        AlertsStorage store = new AlertsStorage(context);
        String cookie = store.getCookie();
        String nowStr = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date());
        if (cookie == null || cookie.isEmpty()) {
            store.setLastError("Sign-in required");
            return "auth_required";
        }
        try {
            URL url = new URL(ALERTS_URL);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("Cookie", cookie);
            conn.setRequestProperty("User-Agent", "PSAlerts/1.0 Android");
            int code = conn.getResponseCode();

            if (code == 302 || code == 303 || code == 401 || code == 403) {
                store.setLastCheck(nowStr);
                store.setLastError("Session expired — please sign in again.");
                if (!store.isAuthExpiredNotified()) {
                    notifyUser(context, 1001, "PS Alerts: Sign-in expired", "Open PS Alerts to sign in again via Cloudflare Access.");
                    store.setAuthExpiredNotified(true);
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

            Set<String> oldActive = store.getSeenActiveKeys();
            Set<String> newActive = new HashSet<>();
            if (warnings != null) {
                for (int i = 0; i < warnings.length(); i++) {
                    JSONObject w = warnings.getJSONObject(i);
                    String state = w.optString("state", "");
                    String key = w.optString("key", "");
                    String summary = w.optString("summary", key);
                    String sev = w.optString("severity", "warning");
                    if ("active".equals(state)) {
                        newActive.add(key);
                        if (!oldActive.contains(key)) {
                            notifyUser(context, key.hashCode(), "[" + sev.toUpperCase(Locale.US) + "] PersonalServer", summary);
                        }
                    }
                }
            }
            for (String prev : oldActive) {
                if (!newActive.contains(prev)) {
                    notifyUser(context, prev.hashCode() + 7, "[RESOLVED] PersonalServer", "Warning cleared: " + prev);
                }
            }

            store.setSeenActiveKeys(newActive);
            store.setLastPayload(jsonText);
            store.setLastCheck(nowStr);
            store.setLastError("");
            store.setFailStreak(0);
            store.setAuthExpiredNotified(false);
            return "ok";
        } catch (Exception e) {
            int streak = store.getFailStreak() + 1;
            store.setFailStreak(streak);
            store.setLastCheck(nowStr);
            store.setLastError("Unreachable: " + e.getMessage());
            if (streak == 2) {
                notifyUser(context, 1002, "PS Alerts: Server unreachable", "Could not reach server.akshatsahay.in twice in a row.");
            }
            return "error";
        }
    }

    public static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "PersonalServer Alerts", NotificationManager.IMPORTANCE_HIGH);
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private static void notifyUser(Context context, int id, String title, String text) {
        ensureChannel(context);
        Intent intent = new Intent(context, MainActivity.class);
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
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(id, b.build());
    }
}
