# Remote Tailscale ADB & Node Hardware Capabilities

**Last Updated:** 2026-12-24  
**Scope:** Remote ADB configuration over Tailscale (`scripts/adb_remote.py`) and planned direct hardware/sensor access across Android and desktop nodes.

---

## 1. Remote Tailscale ADB Setup

Both Android cluster nodes are pinned to **TCP port `5555`** over Tailscale so ADB remains reachable across Wi-Fi switches without randomized ports.

### Current Node Status (Verified 2026-12-24)

| Node | Tailscale ADB Endpoint | Termux `android-tools` (`adb`) | Notes |
| :--- | :--- | :--- | :--- |
| **Vivo Y31** (`V2036`) | `100.85.108.5:5555` | Installed (`/data/data/com.termux/files/usr/bin/adb`) | `tcpip 5555` verified |
| **Realme 5 Pro** (`RMX1971`) | `100.73.52.72:5555` | Installed (`android-tools 37.0.1`) | `tcpip 5555` verified |
| **Mint Laptop (HP 14s)** | `100.115.49.74` (SSH) | Not yet installed | Optional always-on ADB hub: `sudo apt install -y adb` |

Node aliases are stored locally in `config/adb_nodes.json`.

### Quick Commands (`scripts/adb_remote.py`)

Pure Python 3.9+ stdlib helper (works on Windows PC, Linux Mint, and Termux):

```bash
# Check TCP port 5555 reachability and active adb devices
python scripts/adb_remote.py status

# Connect to all configured nodes (or a single alias/IP)
python scripts/adb_remote.py connect
python scripts/adb_remote.py connect vivo-y31

# Save a node alias to config/adb_nodes.json
python scripts/adb_remote.py add <alias> <tailscale-ip> --port 5555 --name "<Display Name>"

# Pair a new phone over Tailscale Wireless Debugging and pin port 5555
python scripts/adb_remote.py pair <tailscale-ip> <pair-port> <6-digit-code> --connect-port <port> --pin

# Pin an already-connected node to TCP port 5555
python scripts/adb_remote.py pin <ip:port>

# Re-apply Doze whitelist, background appops, phantom-process kill fix, and accessibility
python scripts/adb_remote.py harden vivo-y31
```

---

## 2. Android Reboot Caveat & Future Zero-Touch Fix

- **Behavior on reboot:** On unrooted Android, `adb tcpip 5555` persists across Wi-Fi switches and app restarts, **but resets on a full reboot** (and Wireless Debugging turns off).
- **Verified gap:** `com.personalserver.bridge` does **not** currently declare `android.permission.WRITE_SECURE_SETTINGS` in `AndroidManifest.xml`, so it cannot yet re-enable `adb_wifi_enabled` automatically on boot.
- **Planned APK upgrade:**
  1. Declare `android.permission.WRITE_SECURE_SETTINGS` in `android/native-bridge/src/main/AndroidManifest.xml`.
  2. Grant it once via ADB after installing the updated APK:
     ```bash
     adb -s <ip:port> shell pm grant com.personalserver.bridge android.permission.WRITE_SECURE_SETTINGS
     ```
     *(This grant persists across reboots.)*
  3. Add an optional bridge action / boot helper to re-enable `adb_wifi_enabled=1` via `Settings.Global` if needed.

---

## 3. Node Hardware & Sensor Capabilities Backlog

### Architecture Rules (Keep It 100% Dynamic)
- **Single Capability Manifest per Node:** Each node reports what it physically supports (e.g., `sensors.gyroscope`, `location.gps`, `actuator.vibrator`, `actuator.tts`, `system.volume`).
- **One "Hardware" Tab in the Dashboard:** Select any node → the UI dynamically renders only the cards/controls that node supports (missing sensors show nothing or `Not Present`).
- **Zero Idle Drain:** Every sensor/GPS/camera stream is bounded (e.g., max 5 min auto-stop) and released to `IDLE` the moment the tab is closed.

### Implementation Status (Verified 2026-12-24)
- **Phase 1 — Hardware & Sensors Tab (No APK Rebuild):** **COMPLETED & VERIFIED LIVE** (`f352b15`)
  - Direct Native Bridge `:8765` RPC for `accelerometer`, `gyroscope`, `magnetometer`, `ambient_light`, `proximity` (`START` / `READ` / `STOP` verified on both Vivo Y31 and Realme 5 Pro).
- **Phase 2 — Android Native Bridge Controls APK:** **COMPLETED & VERIFIED LIVE** (`a70aaa4`)
  - Added `DeviceControlBridgeManager.java` with `VIBRATE`, `TORCH`, `VOLUME_GET/SET`, `TONE_BEEP`, `TTS_SPEAK`, `WIFI_INFO`, `GPS_FIX`, `POWER_INFO`, `ENABLE_ADB_WIFI` (`WRITE_SECURE_SETTINGS` granted on both phones).
- **Phase 3 — Desktop / Laptop Controls (Mint HP 14s & Windows Aki):** **COMPLETED & VERIFIED LIVE** (`33af8f8`)
  - Added `config/desktop_hardware.py` (`pactl`/`amixer` volume, `spd-say`/`System.Speech` TTS, `notify-send`, `nmcli` Wi-Fi/RF scan, `df` mounts, `sensors` thermals).
- **Spatial Stage 1 — Wi-Fi RSSI Baseline & Walk-By Variance Monitor:** **COMPLETED & VERIFIED LIVE**
  - Added `/api/hardware/spatial` + `/api/hardware/spatial/reset` and live SVG RSSI sparkline with `STEADY` / `DISTURBED` / `MOTION_ALERT` detection inside `#hardware`.

### Suggested Rollout Order (Original Plan)
- **Phase 1 (No APK rebuild):** Add the **Hardware** tab exposing the 5 existing sensors + battery/thermal/volume telemetry from the Python API.
- **Phase 2 (Single APK update):** Add GPS, Vibrator, Standalone Torch, TTS, Volume API, Wi-Fi/Cell RSSI, and Significant Motion trigger to `com.personalserver.bridge`.
- **Phase 3 (Desktop agents):** Add volume, brightness, notifications, disk/mount health, and SMART temps to the Linux/Windows workers.

### Already Implemented in Android Bridge (Phase 1 — Needs Direct UI Panel)
- **Sensors** (`SensorBridgeManager.java`):
  - Accelerometer (`m/s²`)
  - Gyroscope (`rad/s`)
  - Magnetometer / Compass (`µT`)
  - Ambient Light (`lux`)
  - Proximity (`cm`)
- **Media & Telemetry:**
  - Camera2 + Torch + Mic/Speaker (`LiveMediaBridgeManager.java`, `MicrophoneBridgeManager.java`)
  - Battery (`BatteryBridgeManager.java`)
  - Thermal (`ThermalBridgeManager.java`)

### Planned Android Capabilities (Phase 2 — Native Bridge APK)

**Location & Movement**
- **GPS / Location (`LocationManager`):** On-demand single fix or bounded tracking (lat, lon, accuracy, altitude, speed) — useful for locating a node or geofencing.
- **Step Counter & Significant Motion (`TYPE_STEP_COUNTER`, `TYPE_SIGNIFICANT_MOTION`):** Ultra-low-power trigger to alert you if a mounted phone/node gets bumped or moved without keeping the camera running 24/7.
- **Rotation Vector / Gravity / Linear Acceleration:** Direct tilt/pitch/roll orientation (great for checking if a camera node shifted).
- **Barometer (`TYPE_PRESSURE`):** If present on the device (discovered dynamically, hidden if absent).

**Actuators (Control the Phone Remotely)**
- **Vibration / Haptics (`Vibrator` / `VibrationEffect`):** Single buzz, custom patterns, or continuous alert — handy for testing or locating a hidden node.
- **Standalone Torch / Strobe:** Turn flashlight ON/OFF or blink outside of Live Call mode.
- **Siren / Beep / Volume Controls:** Play a loud tone (`ToneGenerator` / `AudioManager`), inspect/set `STREAM_MUSIC`, `STREAM_ALARM`, and `STREAM_RING` volumes directly in the UI.
- **Text-to-Speech (TTS):** Type text in the browser and make the phone speak it aloud (intercom/announcement mode without keeping a mic stream open).
- **Screen Control & Notifications:** Show a toast/banner notification on the phone, read/set screen brightness, toggle `FLAG_KEEP_SCREEN_ON`, or read current lock/screen state.

**RF, Network & Diagnostics**
- **Wi-Fi Scanner:** Connected SSID, RSSI (dBm), link speed, frequency band (2.4/5 GHz), and nearby networks.
- **Cellular Signal Info:** Carrier, network type (4G/5G), signal strength (dBm), and roaming/airplane state.
- **Bluetooth / BLE Scan:** Nearby Bluetooth devices (presence detection for beacons, headphones, or your other devices).
- **NFC Status:** Read-only availability/tag trigger if supported.
- **Power / Charging Details:** Charge current (mA), voltage (mV), plugged source (AC/USB/Wireless), and battery health/cycle estimate.

> **Android Restriction Note:** Android restricts background silent access for some capabilities (such as GPS and BLE). Keep them strictly on-demand inside the foreground bridge service, matching the zero-idle-drain rule.

### Planned Desktop / Laptop Capabilities — Mint HP 14s & Windows Aki (Phase 3)
- **System Audio:** Master volume slider, mute toggle, and TTS announcement.
- **Display & Power:** Screen brightness, lid state (laptop), charging status, uptime, and sleep/reboot actions (behind confirmation).
- **Hardware Health:** CPU/GPU temps, fan speeds, RAM breakdown, and disk SMART health / free space per mount (e.g., SSD `/` vs HDD `/mnt/DATA`).
- **Webcam & Mic:** Standard V4L2/DirectShow capture so laptops can participate in Live Call when desired.
- **Network:** Wi-Fi SSID/RSSI, Ethernet link speed, Tailscale peer latency, and Wake-on-LAN sender.
- **Desktop Notifications:** Send a popup alert to the laptop/PC screen.

---

## 4. Spatial Awareness, RF Tripwire & Future Radar Roadmap

### Feasible Today (Current Hardware, Zero Extra Cost)
- **Wi-Fi "RF Tripwire" (Walk-By Detection):** Track RSSI drops/variance spikes (typically 2–8 dBm) across node-to-router and node-to-node links. **Mint Laptop (`HP 14s`)** can poll continuously via `iw`/`nmcli` with no Android scan throttling (on Android, disable *Wi-Fi scan throttling* in Developer Options while plugged in for faster scans).
- **3D Node Orientation & Camera FOV Cones:** Combine accelerometer + gyroscope + magnetometer to compute live pitch, roll, and compass heading for each phone node — visualize FOV cones on a room map and detect if a node was bumped/rotated.
- **Multi-Sensor Presence Fusion (Zero-Camera Trigger):** Combine Wi-Fi RSSI variance, ambient light drop, proximity trigger, significant motion, and mic RMS spike into a low-power alert score that wakes Camera2 only when needed for confirmation.
- **Relative Room Map (2D/3D Digital Twin):** Place router, Mint Laptop, Vivo Y31, Realme 5 Pro, and rough walls once in a **Spatial / Map** tab; color peer links by stability (green = steady, amber/red = motion) and calibrate baseline empty-room RSSI for rough zone estimation (~1–3 m).
- **Experimental Acoustic Chirp Ranging (`experimental` branch):** Short high-frequency chirp (16–18 kHz) between two nodes for rough distance/echo change experiments in pure Python DSP.

### Honest Hardware Limits (Unrooted Phones)
- **No raw Wi-Fi CSI:** Unrooted Android exposes only coarse averaged RSSI, not per-subcarrier amplitude/phase — so true 3D wall reconstruction or through-wall pose estimation is not possible with standard phones alone.
- **No UWB:** Vivo Y31 and Realme 5 Pro lack Ultra-Wideband hardware for centimeter-level ranging.

### Future Upgrade Path (Real Through-Wall / 2D–3D Radar)
- **ESP32-S3 Wi-Fi CSI Nodes (2–3× boards, ~₹400–₹800 each):** Stream raw CSI amplitude/phase variance to PersonalServer for sub-second through-wall motion and presence detection without cameras.
- **HLK-LD2450 24 GHz mmWave Radar (+ ESP32):** Provides true X/Y coordinates, speed, and tracking for up to 3 people in complete darkness, feeding directly into the dashboard's room map.

### Suggested Spatial Rollout Order
1. **Stage 1 (No extra hardware):** Mint Laptop Wi-Fi RSSI variance monitor + live node orientation/heading cones in a dashboard link view.
2. **Stage 2 (APK upgrade):** Add `WifiInfo`/scan + ambient light + significant motion fusion trigger to `com.personalserver.bridge`.
3. **Stage 3 (Optional hardware):** Add ESP32-S3 CSI or HLK-LD2450 mmWave nodes for true 2D/3D human tracking.
