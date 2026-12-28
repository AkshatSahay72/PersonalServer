package com.personalserver.bridge;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Foreground Android Service hosting the loopback-only LocalBridgeServer.
 * Uses foregroundServiceType="specialUse" for Android 14-16 compatibility.
 */
public class BridgeService extends Service {

    private static final String TAG = "BridgeService";
    public static final String CHANNEL_ID = "PersonalServer_Native_Bridge_Channel";
    private static final int NOTIFICATION_ID = 8765;

    public static final String ACTION_START = "com.personalserver.bridge.ACTION_START";
    public static final String ACTION_STOP = "com.personalserver.bridge.ACTION_STOP";

    private static volatile BridgeService activeInstance = null;
    private static volatile boolean serviceCreated = false;
    private static volatile boolean running = false;
    private static volatile boolean starting = false;
    private static volatile boolean recordingActive = false;
    private static volatile String activeRecordingSessionId = null;
    private static volatile boolean liveCallActive = false;
    private static volatile String activeLiveCallSessionId = null;
    private static volatile String lastStartError = null;
    private LocalBridgeServer bridgeServer;
    private PowerManager.WakeLock wakeLock;
    private final android.os.Handler selfHealHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable selfHealTask = new Runnable() {
        @Override
        public void run() {
            if (!running) {
                return;
            }
            final LocalBridgeServer srv = bridgeServer;
            if (srv != null && !srv.isListening()) {
                Log.w(TAG, "Self-heal: loopback IPC :8765 not listening, rebinding...");
                new Thread(() -> {
                    try {
                        boolean ok = srv.startAndAwaitBind(LocalBridgeServer.DEFAULT_START_TIMEOUT_MS);
                        Log.i(TAG, "Self-heal rebind result: " + ok);
                    } catch (Exception e) {
                        Log.w(TAG, "Self-heal rebind error: " + e.getMessage());
                    }
                }, "ps-ipc-self-heal").start();
            }
            // Refresh 30-minute WakeLock continuously while running
            acquireWakeLock();
            selfHealHandler.postDelayed(this, 60_000L);
        }
    };

    public static boolean isProcessActive() {
        return serviceCreated || running || activeInstance != null;
    }

    public static boolean isRunning() {
        BridgeService inst = activeInstance;
        return running && inst != null && inst.bridgeServer != null && inst.bridgeServer.isListening();
    }

    public static boolean isRecordingActive() {
        return recordingActive && isRunning();
    }

    public static String getActiveRecordingSessionId() {
        return recordingActive ? activeRecordingSessionId : null;
    }

    public static boolean isStarting() {
        return starting;
    }

    public static String getLastStartError() {
        return lastStartError;
    }

    protected LocalBridgeServer createBridgeServer() {
        return new LocalBridgeServer(this, LocalBridgeServer.DEFAULT_PORT);
    }

    protected void startForegroundWithCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            int fgsTypes = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
            boolean micGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
            if (micGranted) {
                fgsTypes |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            boolean cameraGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                    == PackageManager.PERMISSION_GRANTED;
            if (cameraGranted) {
                fgsTypes |= ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
            }
            try {
                startForeground(NOTIFICATION_ID, notification, fgsTypes);
            } catch (SecurityException fgsEx) {
                Log.w(TAG, "Microphone/Camera FGS type unavailable cleanly falling back to SPECIAL_USE: " + fgsEx.getMessage());
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            }
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void onLiveCallNotificationUpdate(boolean active, String sessionId, String details) {
        liveCallActive = active;
        activeLiveCallSessionId = active ? sessionId : null;
        if (!running || bridgeServer == null || !bridgeServer.isListening()) {
            return;
        }
        if (active) {
            acquireWakeLock();
        }
        String text = active
                ? ("CCTV Live Stream Active (" + sessionId + "): " + details)
                : ("Loopback IPC active on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
        try {
            Notification n = buildNotification(text);
            startForegroundWithCompat(n);
        } catch (Exception e) {
            Log.w(TAG, "Failed updating live call notification: " + e.getMessage());
        }
    }

    private void onRecordingNotificationUpdate(boolean active, String sessionId, int maxDurationSec) {
        recordingActive = active;
        activeRecordingSessionId = active ? sessionId : null;
        if (!running || bridgeServer == null || !bridgeServer.isListening()) {
            return;
        }
        String text = active
                ? ("Recording microphone audio (" + sessionId + ", max " + maxDurationSec + "s)")
                : ("Loopback IPC active on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
        try {
            Notification n = buildNotification(text);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, n);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed updating recording notification: " + e.getMessage());
        }
    }

    protected void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        serviceCreated = true;
        Log.i(TAG, "Creating PersonalServer Bridge Service...");
        createNotificationChannel();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PersonalServer:NativeBridgeWakeLock");
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        activeInstance = this;
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            Log.i(TAG, "Received ACTION_STOP; stopping PersonalServer Bridge Service.");
            starting = false;
            running = false;
            lastStartError = null;
            stopServiceResources();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }

        // Satisfy Android FGS contract immediately before awaiting socket bind
        Notification startingNotification = buildNotification("Starting loopback IPC on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
        startForegroundWithCompat(startingNotification);

        // Idempotent reuse when loopback socket is already bound and healthy
        if (bridgeServer != null && bridgeServer.isListening()) {
            starting = false;
            running = true;
            lastStartError = null;
            acquireWakeLock();
            if (bridgeServer.getRecoveryCoordinator() != null && !bridgeServer.getRecoveryCoordinator().isRunning()) {
                bridgeServer.getRecoveryCoordinator().start();
            }
            Notification activeNotification = buildNotification("Loopback IPC active on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
            startForegroundWithCompat(activeNotification);
            return START_STICKY;
        }

        starting = true;
        running = false;
        lastStartError = null;

        if (bridgeServer == null) {
            bridgeServer = createBridgeServer();
            bridgeServer.setRecordingNotificationListener(this::onRecordingNotificationUpdate);
            bridgeServer.setLiveCallNotificationListener(this::onLiveCallNotificationUpdate);
        }
        boolean bound = bridgeServer.startAndAwaitBind(LocalBridgeServer.DEFAULT_START_TIMEOUT_MS);
        if (bound && bridgeServer != null && bridgeServer.isListening()) {
            starting = false;
            running = true;
            lastStartError = null;
            acquireWakeLock();
            if (bridgeServer.getRecoveryCoordinator() != null) {
                bridgeServer.getRecoveryCoordinator().start();
            }
            if (intent != null && "BOOT_COMPLETED".equals(intent.getStringExtra("source"))) {
                scheduleUnattendedBootStartup();
            }
            Notification activeNotification = buildNotification("Loopback IPC active on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
            startForegroundWithCompat(activeNotification);
            selfHealHandler.removeCallbacks(selfHealTask);
            selfHealHandler.postDelayed(selfHealTask, 60_000L);
            Log.i(TAG, "PersonalServer Bridge Service started on 127.0.0.1:" + LocalBridgeServer.DEFAULT_PORT);
            return START_STICKY;
        }

        String err = (bridgeServer != null && bridgeServer.getLastError() != null)
                ? bridgeServer.getLastError()
                : "Loopback socket bind failed";
        Log.e(TAG, "BridgeService startup aborted because loopback IPC bind failed: " + err);
        lastStartError = err;
        starting = false;
        running = false;
        stopServiceResources();
        stopForegroundCompat();
        stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        Log.i(TAG, "Stopping PersonalServer Bridge Service...");
        starting = false;
        running = false;
        serviceCreated = false;
        if (activeInstance == this) {
            activeInstance = null;
        }
        stopServiceResources();
        super.onDestroy();
    }

    private void stopServiceResources() {
        selfHealHandler.removeCallbacks(selfHealTask);
        recordingActive = false;
        activeRecordingSessionId = null;
        liveCallActive = false;
        activeLiveCallSessionId = null;
        releaseWakeLock();
        LocalBridgeServer server = bridgeServer;
        bridgeServer = null;
        if (server != null) {
            if (server.getLiveMediaManager() != null && server.getLiveMediaManager().isSessionActive()) {
                try {
                    server.getLiveMediaManager().stopLiveCall("Service shutdown");
                } catch (Exception ignored) {}
            }
            if (server.getRecoveryCoordinator() != null) {
                server.getRecoveryCoordinator().stop();
            }
            server.stop();
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(30 * 60 * 1000L);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to acquire WakeLock: " + e.getMessage());
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void scheduleUnattendedBootStartup() {
        new Thread(() -> {
            try {
                Log.i(TAG, "Unattended boot recovery: waiting 10s for OS network stack and Tailscale to settle...");
                Thread.sleep(10000L);

                TermuxRecoveryManager termuxMgr = new TermuxRecoveryManager(this);
                TailscaleRecoveryManager tailscaleMgr = new TailscaleRecoveryManager(this);

                if (tailscaleMgr.isTailscaleInstalled() && !tailscaleMgr.isVpnActive()) {
                    Log.i(TAG, "Unattended boot recovery: Tailscale disconnected; triggering auto-reconnect...");
                    tailscaleMgr.triggerReconnection();
                    Thread.sleep(5000L);
                }

                if (termuxMgr.isCommandIntegrationReady()) {
                    Log.i(TAG, "Unattended boot recovery: dispatching start.sh to awaken PersonalServer services...");
                    termuxMgr.executeApprovedCommand(TermuxRecoveryManager.OP_START_SERVICES, null);
                }
            } catch (Exception e) {
                Log.w(TAG, "Unattended boot startup encountered error: " + e.getMessage());
            }
        }, "UnattendedBootStartupThread").start();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "PersonalServer Native Bridge",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Local loopback IPC service for Android sensors, battery, and thermals");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String text) {
        Intent activityIntent = new Intent(this, BridgeActivity.class);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                activityIntent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("PersonalServer Native Bridge")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.ic_menu_info_details)
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }
}
