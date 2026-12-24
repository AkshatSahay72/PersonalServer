package com.personalserver.bridge;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.net.wifi.ScanResult;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.util.Log;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.List;
import java.util.Locale;

/**
 * Phase 2 Android Device Controls & Diagnostics Manager.
 * Provides on-demand actuators (vibrator, standalone torch, beep tone, TTS, volume),
 * RF/Wi-Fi info, last-known GPS fix, detailed power stats, and optional WRITE_SECURE_SETTINGS
 * ADB-WiFi toggle for zero-touch recovery after reboot.
 */
public class DeviceControlBridgeManager {

    private static final String TAG = "DeviceControlBridge";
    private final Context context;
    private volatile TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean torchEnabled = false;
    private final Object ttsLock = new Object();

    public DeviceControlBridgeManager(Context context) {
        this.context = context.getApplicationContext();
    }

    public JSONObject handleOperation(String operation, JSONObject params) throws JSONException {
        if (params == null) params = new JSONObject();
        switch (operation) {
            case "CTRL_DISCOVER":
                return discover();
            case "CTRL_VIBRATE":
                return vibrate(params);
            case "CTRL_TORCH":
                return setTorch(params);
            case "CTRL_VOLUME_GET":
                return getVolumes();
            case "CTRL_VOLUME_SET":
                return setVolume(params);
            case "CTRL_TONE_BEEP":
                return playBeep(params);
            case "CTRL_TTS_SPEAK":
                return speakTts(params);
            case "CTRL_WIFI_INFO":
                return getWifiInfo(params.optBoolean("include_scan", false));
            case "CTRL_GPS_FIX":
                return getGpsFix();
            case "CTRL_POWER_INFO":
                return getPowerInfo();
            case "CTRL_ENABLE_ADB_WIFI":
                return enableAdbWifi();
            default:
                JSONObject err = new JSONObject();
                err.put("supported", false);
                err.put("error", "Unknown device control operation: " + operation);
                return err;
        }
    }

    private String findFlashCameraId() {
        try {
            CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
            if (cm == null) return null;
            for (String id : cm.getCameraIdList()) {
                CameraCharacteristics chars = cm.getCameraCharacteristics(id);
                Boolean hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                Integer lens = chars.get(CameraCharacteristics.LENS_FACING);
                if (Boolean.TRUE.equals(hasFlash) && lens != null && lens == CameraCharacteristics.LENS_FACING_BACK) {
                    return id;
                }
            }
            for (String id : cm.getCameraIdList()) {
                Boolean hasFlash = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (Boolean.TRUE.equals(hasFlash)) return id;
            }
        } catch (Exception e) {
            Log.w(TAG, "Error finding flash camera: " + e.getMessage());
        }
        return null;
    }

    private boolean hasSecureSettingsPermission() {
        return context.checkCallingOrSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private JSONObject discover() throws JSONException {
        JSONObject out = new JSONObject();
        Vibrator vib = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        LocationManager lm = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        WifiManager wm = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);

        out.put("vibrator", vib != null && vib.hasVibrator());
        out.put("torch", findFlashCameraId() != null);
        out.put("torch_enabled", torchEnabled);
        out.put("volume", context.getSystemService(Context.AUDIO_SERVICE) != null);
        out.put("tone", true);
        out.put("tts", true);
        out.put("wifi", wm != null);
        out.put("gps", lm != null && hasLocationPermission());
        out.put("gps_permission_granted", hasLocationPermission());
        out.put("write_secure_settings", hasSecureSettingsPermission());
        out.put("power", true);
        out.put("volumes", getVolumes());
        out.put("wifi_info", getWifiInfo(false));
        out.put("power_info", getPowerInfo());
        return out;
    }

    private JSONObject vibrate(JSONObject params) throws JSONException {
        JSONObject out = new JSONObject();
        Vibrator vib = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        if (vib == null || !vib.hasVibrator()) {
            out.put("ok", false);
            out.put("error", "Vibrator not available on device");
            return out;
        }
        long durationMs = Math.max(50L, Math.min(5000L, params.optLong("duration_ms", 400L)));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vib.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE));
        } else {
            vib.vibrate(durationMs);
        }
        out.put("ok", true);
        out.put("duration_ms", durationMs);
        return out;
    }

    private JSONObject setTorch(JSONObject params) throws JSONException {
        JSONObject out = new JSONObject();
        String camId = findFlashCameraId();
        if (camId == null) {
            out.put("ok", false);
            out.put("error", "No camera flash unit found");
            return out;
        }
        boolean enable = params.optBoolean("enabled", !torchEnabled);
        try {
            CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
            cm.setTorchMode(camId, enable);
            torchEnabled = enable;
            out.put("ok", true);
            out.put("torch_enabled", torchEnabled);
        } catch (Exception e) {
            out.put("ok", false);
            out.put("error", "Torch toggle failed: " + e.getMessage());
        }
        return out;
    }

    private int streamFromName(String name) {
        if ("alarm".equalsIgnoreCase(name)) return AudioManager.STREAM_ALARM;
        if ("ring".equalsIgnoreCase(name)) return AudioManager.STREAM_RING;
        return AudioManager.STREAM_MUSIC;
    }

    private JSONObject getVolumes() throws JSONException {
        JSONObject out = new JSONObject();
        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) return out;
        for (String name : new String[]{"music", "alarm", "ring"}) {
            int st = streamFromName(name);
            JSONObject s = new JSONObject();
            s.put("current", am.getStreamVolume(st));
            s.put("max", am.getStreamMaxVolume(st));
            out.put(name, s);
        }
        return out;
    }

    private JSONObject setVolume(JSONObject params) throws JSONException {
        JSONObject out = new JSONObject();
        AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (am == null) {
            out.put("ok", false);
            out.put("error", "AudioManager unavailable");
            return out;
        }
        String streamName = params.optString("stream", "music");
        int st = streamFromName(streamName);
        int maxVol = am.getStreamMaxVolume(st);
        int target;
        if (params.has("percent")) {
            double pct = Math.max(0.0, Math.min(100.0, params.optDouble("percent", 100.0)));
            target = (int) Math.round((pct / 100.0) * maxVol);
        } else {
            target = Math.max(0, Math.min(maxVol, params.optInt("level", maxVol)));
        }
        am.setStreamVolume(st, target, 0);
        out.put("ok", true);
        out.put("stream", streamName);
        out.put("current", am.getStreamVolume(st));
        out.put("max", maxVol);
        return out;
    }

    private JSONObject playBeep(JSONObject params) throws JSONException {
        JSONObject out = new JSONObject();
        int durationMs = Math.max(100, Math.min(3000, params.optInt("duration_ms", 600)));
        int volume = Math.max(10, Math.min(100, params.optInt("volume", 90)));
        try {
            ToneGenerator tg = new ToneGenerator(AudioManager.STREAM_ALARM, volume);
            tg.startTone(ToneGenerator.TONE_CDMA_ALERT_CALL_GUARD, durationMs);
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                try { tg.release(); } catch (Exception ignored) {}
            }, durationMs + 150L);
            out.put("ok", true);
            out.put("duration_ms", durationMs);
        } catch (Exception e) {
            out.put("ok", false);
            out.put("error", "Tone playback failed: " + e.getMessage());
        }
        return out;
    }

    private void ensureTts() {
        synchronized (ttsLock) {
            if (tts != null) return;
            try {
                tts = new TextToSpeech(context, status -> {
                    if (status == TextToSpeech.SUCCESS) {
                        try { tts.setLanguage(Locale.getDefault()); } catch (Exception ignored) {}
                        ttsReady = true;
                    }
                });
            } catch (Exception e) {
                Log.w(TAG, "TTS init failed: " + e.getMessage());
            }
        }
    }

    private JSONObject speakTts(JSONObject params) throws JSONException {
        JSONObject out = new JSONObject();
        String text = params.optString("text", "").trim();
        if (text.isEmpty()) {
            out.put("ok", false);
            out.put("error", "Missing required 'text' field");
            return out;
        }
        if (text.length() > 500) {
            text = text.substring(0, 500);
        }
        ensureTts();
        if (!ttsReady) {
            for (int i = 0; i < 15 && !ttsReady; i++) {
                try { Thread.sleep(100); } catch (InterruptedException ignored) { break; }
            }
        }
        if (tts == null || !ttsReady) {
            out.put("ok", false);
            out.put("error", "TextToSpeech engine still initializing; try again");
            return out;
        }
        int res = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "ps-tts-" + System.currentTimeMillis());
        out.put("ok", res == TextToSpeech.SUCCESS);
        out.put("text", text);
        return out;
    }

    private JSONObject getWifiInfo(boolean includeScan) throws JSONException {
        JSONObject out = new JSONObject();
        WifiManager wm = (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm == null) {
            out.put("available", false);
            return out;
        }
        out.put("available", true);
        out.put("enabled", wm.isWifiEnabled());
        try {
            WifiInfo info = wm.getConnectionInfo();
            if (info != null) {
                out.put("ssid", info.getSSID());
                out.put("bssid", info.getBSSID());
                out.put("rssi_dbm", info.getRssi());
                out.put("link_speed_mbps", info.getLinkSpeed());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    out.put("frequency_mhz", info.getFrequency());
                }
            }
        } catch (Exception e) {
            out.put("error", e.getMessage());
        }
        if (includeScan && hasLocationPermission()) {
            try {
                List<ScanResult> results = wm.getScanResults();
                JSONArray arr = new JSONArray();
                if (results != null) {
                    int limit = Math.min(20, results.size());
                    for (int i = 0; i < limit; i++) {
                        ScanResult r = results.get(i);
                        JSONObject item = new JSONObject();
                        item.put("ssid", r.SSID);
                        item.put("bssid", r.BSSID);
                        item.put("rssi_dbm", r.level);
                        item.put("frequency_mhz", r.frequency);
                        arr.put(item);
                    }
                }
                out.put("nearby", arr);
            } catch (Exception e) {
                out.put("scan_error", e.getMessage());
            }
        }
        return out;
    }

    private JSONObject getGpsFix() throws JSONException {
        JSONObject out = new JSONObject();
        if (!hasLocationPermission()) {
            out.put("ok", false);
            out.put("error", "Location permission not granted");
            return out;
        }
        LocationManager lm = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) {
            out.put("ok", false);
            out.put("error", "LocationManager unavailable");
            return out;
        }
        Location best = null;
        for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
            try {
                Location loc = lm.getLastKnownLocation(provider);
                if (loc != null && (best == null || loc.getTime() > best.getTime())) {
                    best = loc;
                }
            } catch (Exception ignored) {}
        }
        if (best == null) {
            out.put("ok", false);
            out.put("error", "No cached GPS fix available yet");
            return out;
        }
        out.put("ok", true);
        out.put("latitude", best.getLatitude());
        out.put("longitude", best.getLongitude());
        out.put("accuracy_m", best.getAccuracy());
        out.put("altitude_m", best.getAltitude());
        out.put("speed_mps", best.getSpeed());
        out.put("provider", best.getProvider());
        out.put("timestamp_ms", best.getTime());
        return out;
    }

    private JSONObject getPowerInfo() throws JSONException {
        JSONObject out = new JSONObject();
        try {
            BatteryManager bm = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
            Intent intent = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (intent != null) {
                out.put("voltage_mv", intent.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1));
                out.put("temperature_c", intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1) / 10.0);
                out.put("plugged", intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0));
                out.put("health", intent.getIntExtra(BatteryManager.EXTRA_HEALTH, -1));
                int level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (level >= 0 && scale > 0) {
                    out.put("percent", Math.round((level * 100.0) / scale));
                }
            }
            if (bm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                out.put("current_ua", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW));
            }
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                out.put("screen_on", pm.isInteractive());
            }
        } catch (Exception e) {
            out.put("error", e.getMessage());
        }
        return out;
    }

    private JSONObject enableAdbWifi() throws JSONException {
        JSONObject out = new JSONObject();
        if (!hasSecureSettingsPermission()) {
            out.put("ok", false);
            out.put("error", "WRITE_SECURE_SETTINGS not granted. Run: adb shell pm grant com.personalserver.bridge android.permission.WRITE_SECURE_SETTINGS");
            return out;
        }
        try {
            Settings.Global.putInt(context.getContentResolver(), "adb_wifi_enabled", 1);
            out.put("ok", true);
            out.put("adb_wifi_enabled", true);
        } catch (Exception e) {
            out.put("ok", false);
            out.put("error", "Failed enabling adb_wifi_enabled: " + e.getMessage());
        }
        return out;
    }

    public void shutdown() {
        try {
            if (torchEnabled) {
                String camId = findFlashCameraId();
                if (camId != null) {
                    CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
                    if (cm != null) cm.setTorchMode(camId, false);
                }
                torchEnabled = false;
            }
        } catch (Exception ignored) {}
        synchronized (ttsLock) {
            if (tts != null) {
                try { tts.stop(); tts.shutdown(); } catch (Exception ignored) {}
                tts = null;
                ttsReady = false;
            }
        }
    }
}
