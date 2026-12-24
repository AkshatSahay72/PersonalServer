package com.personalserver.alerts;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;

import java.util.HashSet;
import java.util.Set;

public class AlertsStorage {
    private static final String PREFS_NAME = "ps_alerts_secure_prefs";
    private static final String KEY_COOKIE = "cf_cookie";
    private static final String KEY_LAST_CHECK = "last_check_ts";
    private static final String KEY_LAST_ERROR = "last_error";
    private static final String KEY_LAST_PAYLOAD = "last_payload_json";
    private static final String KEY_ACTIVE_KEYS = "seen_active_keys";
    private static final String KEY_FAIL_STREAK = "fail_streak";
    private static final String KEY_AUTH_NOTIFIED = "auth_expired_notified";

    private final SharedPreferences prefs;

    public AlertsStorage(Context context) {
        SharedPreferences p;
        try {
            MasterKey masterKey = new MasterKey.Builder(context)
                    .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                    .build();
            p = EncryptedSharedPreferences.create(
                    context,
                    PREFS_NAME,
                    masterKey,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            );
        } catch (Exception e) {
            p = context.getSharedPreferences(PREFS_NAME + "_fallback", Context.MODE_PRIVATE);
        }
        this.prefs = p;
    }

    public String getCookie() { return prefs.getString(KEY_COOKIE, ""); }
    public void setCookie(String cookie) {
        prefs.edit().putString(KEY_COOKIE, cookie == null ? "" : cookie).putBoolean(KEY_AUTH_NOTIFIED, false).apply();
    }

    public String getLastCheck() { return prefs.getString(KEY_LAST_CHECK, ""); }
    public void setLastCheck(String ts) { prefs.edit().putString(KEY_LAST_CHECK, ts).apply(); }

    public String getLastError() { return prefs.getString(KEY_LAST_ERROR, ""); }
    public void setLastError(String err) { prefs.edit().putString(KEY_LAST_ERROR, err == null ? "" : err).apply(); }

    public String getLastPayload() { return prefs.getString(KEY_LAST_PAYLOAD, ""); }
    public void setLastPayload(String json) { prefs.edit().putString(KEY_LAST_PAYLOAD, json == null ? "" : json).apply(); }

    public Set<String> getSeenActiveKeys() {
        return new HashSet<>(prefs.getStringSet(KEY_ACTIVE_KEYS, new HashSet<>()));
    }
    public void setSeenActiveKeys(Set<String> keys) {
        prefs.edit().putStringSet(KEY_ACTIVE_KEYS, new HashSet<>(keys)).apply();
    }

    public int getFailStreak() { return prefs.getInt(KEY_FAIL_STREAK, 0); }
    public void setFailStreak(int n) { prefs.edit().putInt(KEY_FAIL_STREAK, n).apply(); }

    public boolean isAuthExpiredNotified() { return prefs.getBoolean(KEY_AUTH_NOTIFIED, false); }
    public void setAuthExpiredNotified(boolean v) { prefs.edit().putBoolean(KEY_AUTH_NOTIFIED, v).apply(); }

    public void clearSession() {
        prefs.edit().remove(KEY_COOKIE).remove(KEY_LAST_PAYLOAD).putBoolean(KEY_AUTH_NOTIFIED, false).apply();
    }
}
