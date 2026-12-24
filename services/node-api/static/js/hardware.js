/* PersonalServer Operations Console — Dynamic Node Hardware & Sensors Tab (Phase 1) */

const _hwActiveSessions = {};
let _hwPollTimer = null;
let _hwSelectedNodeId = "";

const _HW_SENSOR_LABELS = {
  accelerometer: { title: "Accelerometer", icon: "⇅" },
  gyroscope: { title: "Gyroscope", icon: "⟳" },
  magnetometer: { title: "Magnetometer / Compass", icon: "⌖" },
  ambient_light: { title: "Ambient Light", icon: "☀" },
  proximity: { title: "Proximity", icon: "◉" },
};

function _hwNodeQuery() {
  return _hwSelectedNodeId ? `?node_id=${encodeURIComponent(_hwSelectedNodeId)}` : "";
}

async function loadHardware() {
  const select = document.getElementById("hw-node-select");
  if (select) {
    try {
      const data = await apiFetch("/api/cluster");
      const nodes = (data.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
      const prev = _hwSelectedNodeId;
      select.innerHTML = `<option value="">This Node (Local)</option>` +
        nodes.map(n => {
          const label = `${n.name || n.hostname || n.node_id} (${n.status || "UNKNOWN"})`;
          return `<option value="${escapeHtml(n.node_id)}">${escapeHtml(label)}</option>`;
        }).join("");
      select.value = prev;
    } catch (_e) {
      /* keep default local option */
    }
  }
  await refreshHardwarePanel();
}

window.onHardwareNodeChange = async function() {
  await stopAllHardwareSensors();
  const select = document.getElementById("hw-node-select");
  _hwSelectedNodeId = select ? select.value : "";
  await refreshHardwarePanel();
};

window.refreshHardwarePanel = async function() {
  const telemEl = document.getElementById("hw-telemetry-grid");
  const sensorsEl = document.getElementById("hw-sensors-grid");
  const noteEl = document.getElementById("hw-sensors-note");
  const subEl = document.getElementById("hw-status-subtitle");

  try {
    const data = await apiFetch(`/api/hardware/sensors${_hwNodeQuery()}`);
    if (subEl) {
      const plat = data.platform || (data.is_android ? "Android / Termux" : "Desktop / Linux");
      const bState = data.is_android
        ? (data.bridge_available ? "Native Bridge CONNECTED" : `Bridge unavailable (${data.bridge_error || "offline"})`)
        : "No Android sensor bridge on this node";
      subEl.textContent = `${plat} · ${bState}`;
    }

    if (telemEl) {
      const bat = data.battery || {};
      const thm = data.thermals || {};
      const cpu = data.cpu || {};
      const mem = data.memory || {};
      const batPct = bat.percentage ?? bat.level ?? "-";
      const batState = bat.status || (bat.charging ? "Charging" : "-");
      const tempVal = thm.cpu_temp_c ?? thm.battery_temp_c ?? thm.max_temp_c ?? "-";
      const cpuPct = cpu.usage_percent ?? cpu.percent ?? "-";
      const memPct = mem.usage_percent ?? mem.percent ?? "-";

      telemEl.innerHTML = [
        { k: "BATTERY", v: batPct !== "-" ? `${batPct}%` : "N/A", s: batState },
        { k: "TEMPERATURE", v: tempVal !== "-" ? `${tempVal} °C` : "N/A", s: thm.status || "normal" },
        { k: "CPU LOAD", v: cpuPct !== "-" ? `${cpuPct}%` : "N/A", s: cpu.cores ? `${cpu.cores} cores` : "" },
        { k: "MEMORY", v: memPct !== "-" ? `${memPct}%` : "N/A", s: mem.total_mb ? `${Math.round(mem.total_mb)} MB total` : "" },
      ].map(c => `
        <div class="stat-card" style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;background:var(--bg-elevated,rgba(255,255,255,0.02));">
          <div class="mono cell-muted" style="font-size:10px;letter-spacing:0.06em;">${escapeHtml(c.k)}</div>
          <div class="mono" style="font-size:20px;font-weight:600;margin:4px 0;">${escapeHtml(String(c.v))}</div>
          <div class="mono cell-muted" style="font-size:11px;">${escapeHtml(String(c.s))}</div>
        </div>
      `).join("");
    }

    if (sensorsEl) {
      const sensors = data.sensors || {};
      const keys = Object.keys(sensors);
      if (!keys.length) {
        sensorsEl.innerHTML = `<div class="mono cell-muted" style="padding:14px;border:1px dashed var(--border-color,#2a2f3a);border-radius:8px;">No physical Android sensors reported by this node. Select an Android node with the Native Bridge running to stream live accelerometer, gyroscope, magnetometer, light, or proximity readings.</div>`;
      } else {
        sensorsEl.innerHTML = keys.map(st => {
          const info = sensors[st] || {};
          const meta = _HW_SENSOR_LABELS[st] || { title: st, icon: "◈" };
          const avail = Boolean(info.available);
          const active = Boolean(_hwActiveSessions[st]);
          const btnHtml = avail
            ? `<button type="button" id="hw-btn-${escapeHtml(st)}" class="btn btn-sm ${active ? "btn-primary" : "btn-secondary"}" onclick="toggleHardwareSensor('${escapeHtml(st)}')">${active ? "■ Stop" : "▶ Start"}</button>`
            : `<span class="badge mono" style="font-size:10px;">Not Present</span>`;
          const desc = avail
            ? `${info.name || "Physical sensor"} · ${info.units || ""}`
            : (info.error || "Not present on device");
          return `
            <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <div class="mono" style="font-size:13px;font-weight:600;">${escapeHtml(meta.icon)} ${escapeHtml(meta.title)}</div>
                  <div class="mono cell-muted" style="font-size:10px;">${escapeHtml(desc)}</div>
                </div>
                ${btnHtml}
              </div>
              <pre id="hw-read-${escapeHtml(st)}" class="mono" style="margin:0;font-size:12px;padding:8px;border-radius:6px;background:rgba(0,0,0,0.22);min-height:36px;">${active ? "Streaming..." : "IDLE"}</pre>
            </div>
          `;
        }).join("");
      }
    }

    if (noteEl) {
      noteEl.textContent = "Zero-idle-drain policy: sensor sessions automatically stop after 120s or when you leave the Hardware tab. Phase 2 APK additions (GPS, Vibration, Torch, TTS, Wi-Fi/Cell RSSI) are tracked in docs/operations/remote-adb-and-hardware.md.";
    }
    await loadHardwareControls();
  } catch (err) {
    if (sensorsEl) {
      sensorsEl.innerHTML = `<div class="mono" style="color:#f87171;">Failed loading hardware capabilities: ${escapeHtml(err.message)}</div>`;
    }
  }
};

async function loadHardwareControls() {
  const el = document.getElementById("hw-controls-grid");
  if (!el) return;
  try {
    const res = await apiFetch(`/api/hardware/controls${_hwNodeQuery()}`);
    if (!res.success) {
      el.innerHTML = `<div class="mono cell-muted" style="padding:12px;border:1px dashed var(--border-color,#2a2f3a);border-radius:8px;">Phase 2 controls unavailable on this node (${escapeHtml(res.error || "update Native Bridge APK")}).</div>`;
      return;
    }
    const c = res.controls || {};
    const cards = [];
    if (c.vibrator || c.torch || c.tone) {
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:8px;">
          <div class="mono" style="font-size:12px;font-weight:600;">⚡ Quick Actuators</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${c.vibrator ? `<button type="button" class="btn btn-sm btn-secondary" onclick="runHwControl('VIBRATE',{duration_ms:400})">〰 Vibrate</button>` : ""}
            ${c.torch ? `<button type="button" id="hw-torch-btn" class="btn btn-sm ${c.torch_enabled ? "btn-primary" : "btn-secondary"}" onclick="toggleHwTorch()">${c.torch_enabled ? "🔦 Torch: ON" : "🔦 Torch: OFF"}</button>` : ""}
            ${c.tone ? `<button type="button" class="btn btn-sm btn-secondary" onclick="runHwControl('BEEP',{duration_ms:600,volume:90})">🔔 Beep</button>` : ""}
          </div>
          <div id="hw-act-status" class="mono cell-muted" style="font-size:11px;">Ready</div>
        </div>`);
    }
    if (c.tts) {
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:8px;">
          <div class="mono" style="font-size:12px;font-weight:600;">🗣 Text-to-Speech</div>
          <div style="display:flex;gap:6px;">
            <input type="text" id="hw-tts-input" class="form-input mono" placeholder="Say something on node..." style="flex:1;min-width:120px;">
            <button type="button" class="btn btn-sm btn-primary" onclick="sendHwTts()">Speak</button>
          </div>
        </div>`);
    }
    if (c.volume && c.volumes) {
      const m = c.volumes.music || { current: 0, max: 15 };
      const a = c.volumes.alarm || { current: 0, max: 15 };
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:8px;">
          <div class="mono" style="font-size:12px;font-weight:600;">🔊 Volume Control</div>
          <label class="mono cell-muted" style="font-size:11px;">Music (${m.current}/${m.max})
            <input type="range" min="0" max="${m.max}" value="${m.current}" onchange="runHwControl('VOLUME_SET',{stream:'music',level:Number(this.value)})" style="width:100%;">
          </label>
          <label class="mono cell-muted" style="font-size:11px;">Alarm (${a.current}/${a.max})
            <input type="range" min="0" max="${a.max}" value="${a.current}" onchange="runHwControl('VOLUME_SET',{stream:'alarm',level:Number(this.value)})" style="width:100%;">
          </label>
        </div>`);
    }
    if (c.wifi) {
      const w = c.wifi_info || {};
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="mono" style="font-size:12px;font-weight:600;">📶 Wi-Fi / RF</span>
            <button type="button" class="btn btn-sm btn-secondary" onclick="refreshHwWifi()">Scan</button>
          </div>
          <pre id="hw-wifi-out" class="mono" style="margin:0;font-size:11px;padding:6px;border-radius:6px;background:rgba(0,0,0,0.22);">${escapeHtml(`SSID: ${w.ssid || "-"}\nRSSI: ${w.rssi_dbm ?? "-"} dBm · ${w.frequency_mhz ?? "-"} MHz\nSpeed: ${w.link_speed_mbps ?? "-"} Mbps`)}</pre>
        </div>`);
    }
    if (c.notify) {
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:8px;">
          <div class="mono" style="font-size:12px;font-weight:600;">💬 Desktop Notification</div>
          <div style="display:flex;gap:6px;">
            <input type="text" id="hw-notify-input" class="form-input mono" placeholder="Popup message..." style="flex:1;min-width:120px;">
            <button type="button" class="btn btn-sm btn-secondary" onclick="sendHwNotify()">Send</button>
          </div>
          <div id="hw-act-status" class="mono cell-muted" style="font-size:11px;">Ready</div>
        </div>`);
    }
    if (c.mounts && c.mounts.length) {
      const mLines = c.mounts.map(m => `${m.mount}: ${m.used}/${m.size} (${m.percent}) · free ${m.avail}`).join("\n");
      const tLines = (c.thermals || []).slice(0, 4).join("\n");
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:6px;">
          <div class="mono" style="font-size:12px;font-weight:600;">💾 Mounts &amp; Thermals</div>
          <pre class="mono" style="margin:0;font-size:11px;padding:6px;border-radius:6px;background:rgba(0,0,0,0.22);">${escapeHtml(mLines + (tLines ? "\n" + tLines : ""))}</pre>
        </div>`);
    }
    if (!c.desktop) {
      cards.push(`
        <div style="padding:12px;border:1px solid var(--border-color,#2a2f3a);border-radius:8px;display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="mono" style="font-size:12px;font-weight:600;">📍 GPS &amp; Power</span>
            <button type="button" class="btn btn-sm btn-secondary" onclick="refreshHwGps()">Get Fix</button>
          </div>
          <pre id="hw-gps-out" class="mono" style="margin:0;font-size:11px;padding:6px;border-radius:6px;background:rgba(0,0,0,0.22);">${escapeHtml(`GPS perm: ${c.gps_permission_granted ? "OK" : "missing"}\nADB WiFi perm: ${c.write_secure_settings ? "OK" : "grant via adb"}`)}</pre>
        </div>`);
    }
    el.innerHTML = cards.join("");
  } catch (err) {
    el.innerHTML = `<div class="mono cell-muted" style="padding:12px;">Controls unavailable: ${escapeHtml(err.message)}</div>`;
  }
}

let _hwTorchState = false;
window.runHwControl = async function(action, params) {
  const st = document.getElementById("hw-act-status");
  if (st) st.textContent = `Running ${action}...`;
  try {
    const res = await apiFetch(`/api/hardware/controls${_hwNodeQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, params: params || {} }),
    });
    if (st) st.textContent = res.success && (!res.data || res.data.ok !== false) ? `${action} OK` : `${action}: ${(res.data && res.data.error) || res.error || "failed"}`;
    return res;
  } catch (err) {
    if (st) st.textContent = `${action} error: ${err.message}`;
    return null;
  }
};

window.toggleHwTorch = async function() {
  const next = !_hwTorchState;
  const res = await window.runHwControl("TORCH", { enabled: next });
  if (res && res.data && res.data.ok) {
    _hwTorchState = Boolean(res.data.torch_enabled);
    const btn = document.getElementById("hw-torch-btn");
    if (btn) {
      btn.textContent = _hwTorchState ? "🔦 Torch: ON" : "🔦 Torch: OFF";
      btn.classList.toggle("btn-primary", _hwTorchState);
      btn.classList.toggle("btn-secondary", !_hwTorchState);
    }
  }
};

window.sendHwTts = async function() {
  const inp = document.getElementById("hw-tts-input");
  const text = inp ? inp.value.trim() : "";
  if (!text) return;
  await window.runHwControl("TTS_SPEAK", { text });
};

window.sendHwNotify = async function() {
  const inp = document.getElementById("hw-notify-input");
  const text = inp ? inp.value.trim() : "";
  if (!text) return;
  await window.runHwControl("NOTIFY", { title: "PersonalServer", text });
};

window.refreshHwWifi = async function() {
  const out = document.getElementById("hw-wifi-out");
  const res = await window.runHwControl("WIFI_INFO", { include_scan: true });
  if (out && res && res.data) {
    const d = res.data;
    const nearby = (d.nearby || []).slice(0, 5).map(n => `  ${n.ssid || "(hidden)"}: ${n.rssi_dbm} dBm`).join("\n");
    out.textContent = `SSID: ${d.ssid || "-"}\nRSSI: ${d.rssi_dbm ?? "-"} dBm · ${d.frequency_mhz ?? "-"} MHz\nSpeed: ${d.link_speed_mbps ?? "-"} Mbps${nearby ? "\nNearby:\n" + nearby : ""}`;
  }
};

window.refreshHwGps = async function() {
  const out = document.getElementById("hw-gps-out");
  const res = await window.runHwControl("GPS_FIX", {});
  if (out && res && res.data) {
    const d = res.data;
    out.textContent = d.ok
      ? `Lat: ${Number(d.latitude).toFixed(6)}\nLon: ${Number(d.longitude).toFixed(6)}\nAcc: ${d.accuracy_m}m (${d.provider})`
      : `GPS: ${d.error || "no fix"}`;
  }
};

window.toggleHardwareSensor = async function(sensorType) {
  if (_hwActiveSessions[sensorType]) {
    await stopHardwareSensor(sensorType);
    return;
  }
  const btn = document.getElementById(`hw-btn-${sensorType}`);
  const out = document.getElementById(`hw-read-${sensorType}`);
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch(`/api/hardware/sensors/start${_hwNodeQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sensor_type: sensorType,
        sampling_interval_ms: 250,
        max_duration_sec: 120,
      }),
    });
    if (!res.success || !res.session_id) {
      if (out) out.textContent = `Error: ${res.error || "Failed to start"}`;
      return;
    }
    _hwActiveSessions[sensorType] = res.session_id;
    if (btn) {
      btn.textContent = "■ Stop";
      btn.classList.remove("btn-secondary");
      btn.classList.add("btn-primary");
    }
    if (out) out.textContent = "Starting stream...";
    _ensureHwPollLoop();
  } catch (err) {
    if (out) out.textContent = `Error: ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
};

async function stopHardwareSensor(sensorType) {
  const sid = _hwActiveSessions[sensorType];
  if (!sid) return;
  delete _hwActiveSessions[sensorType];
  const btn = document.getElementById(`hw-btn-${sensorType}`);
  const out = document.getElementById(`hw-read-${sensorType}`);
  if (btn) {
    btn.textContent = "▶ Start";
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-secondary");
  }
  if (out) out.textContent = "IDLE";
  try {
    await apiFetch(`/api/hardware/sensors/stop${_hwNodeQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sid, sensor_type: sensorType, reason: "Operator stopped" }),
    });
  } catch (_e) {
    /* best effort stop */
  }
  if (!Object.keys(_hwActiveSessions).length && _hwPollTimer) {
    clearInterval(_hwPollTimer);
    _hwPollTimer = null;
  }
}

window.stopAllHardwareSensors = async function() {
  const types = Object.keys(_hwActiveSessions);
  for (const st of types) {
    await stopHardwareSensor(st);
  }
  stopSpatialMonitor();
};

let _hwSpatialTimer = null;

function stopSpatialMonitor() {
  if (_hwSpatialTimer) {
    clearInterval(_hwSpatialTimer);
    _hwSpatialTimer = null;
  }
  const btn = document.getElementById("hw-spatial-toggle-btn");
  if (btn) {
    btn.textContent = "▶ Start Monitor";
    btn.classList.remove("btn-primary");
    btn.classList.add("btn-secondary");
  }
}

window.toggleSpatialMonitor = async function() {
  if (_hwSpatialTimer) {
    stopSpatialMonitor();
    return;
  }
  const btn = document.getElementById("hw-spatial-toggle-btn");
  if (btn) {
    btn.textContent = "■ Stop Monitor";
    btn.classList.remove("btn-secondary");
    btn.classList.add("btn-primary");
  }
  await pollSpatialSample();
  _hwSpatialTimer = setInterval(pollSpatialSample, 1500);
};

window.resetSpatialBaseline = async function() {
  try {
    await apiFetch(`/api/hardware/spatial/reset${_hwNodeQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await pollSpatialSample();
  } catch (_e) {}
};

async function pollSpatialSample() {
  const metaEl = document.getElementById("hw-spatial-meta");
  const badgeEl = document.getElementById("hw-spatial-badge");
  const svgEl = document.getElementById("hw-spatial-chart");
  try {
    const res = await apiFetch(`/api/hardware/spatial/fusion${_hwNodeQuery()}`);
    const rf = res.rf || res;
    if (badgeEl) {
      const st = res.fusion_state || rf.status || "IDLE";
      badgeEl.textContent = st;
      badgeEl.className = "badge mono " + (
        st === "PRESENCE_ALERT" || st === "MOTION_ALERT" ? "badge-danger" :
        st === "ACTIVITY" || st === "DISTURBED" ? "badge-warning" :
        st === "QUIET" || st === "STEADY" ? "badge-success" : "badge-secondary"
      );
    }
    if (metaEl) {
      const score = res.presence_score !== undefined ? `${res.presence_score}/100` : "-";
      metaEl.textContent = `Score: ${score} · AP: ${rf.ssid || "-"} · Base: ${rf.baseline_rssi_dbm ?? "-"} dBm · Cur: ${rf.current_rssi_dbm ?? "-"} dBm · Δ: ${rf.delta_dbm ?? "-"} dB · σ: ${rf.std_dbm ?? "-"} (${rf.samples || 0} samples)`;
    }
    if (svgEl) {
      const hist = rf.history || [];
      if (hist.length < 2) {
        svgEl.innerHTML = `<text x="12" y="48" fill="#8b949e" font-size="11" font-family="monospace">Collecting Wi-Fi RSSI baseline samples...</text>`;
        return;
      }
      const vals = hist.map(h => h.rssi_dbm);
      const minV = Math.min(...vals) - 2;
      const maxV = Math.max(...vals) + 2;
      const span = Math.max(1, maxV - minV);
      const w = 600, h = 90, pad = 8;
      const pts = vals.map((v, i) => {
        const x = pad + (i / (vals.length - 1)) * (w - pad * 2);
        const y = h - pad - ((v - minV) / span) * (h - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");
      let baseLine = "";
      if (rf.baseline_rssi_dbm !== null && rf.baseline_rssi_dbm !== undefined) {
        const by = h - pad - ((rf.baseline_rssi_dbm - minV) / span) * (h - pad * 2);
        baseLine = `<line x1="${pad}" y1="${by.toFixed(1)}" x2="${w - pad}" y2="${by.toFixed(1)}" stroke="#6e7681" stroke-dasharray="4 4" stroke-width="1"/>`;
      }
      const stroke = (res.fusion_state === "PRESENCE_ALERT" || rf.status === "MOTION_ALERT") ? "#f87171" :
                     (res.fusion_state === "ACTIVITY" || rf.status === "DISTURBED") ? "#fbbf24" : "#34d399";
      svgEl.innerHTML = `${baseLine}<polyline fill="none" stroke="${stroke}" stroke-width="2" points="${pts}"/>`;
    }
  } catch (err) {
    if (metaEl) metaEl.textContent = `Spatial error: ${err.message}`;
  }
}

const _ROOM_MAP_KEY = "ps_room_map_positions_v1";
let _roomMapNodes = [];
let _roomMapDrag = null;

function _loadRoomPositions() {
  try {
    return JSON.parse(localStorage.getItem(_ROOM_MAP_KEY) || "{}") || {};
  } catch (_e) {
    return {};
  }
}

function _saveRoomPositions(pos) {
  try {
    localStorage.setItem(_ROOM_MAP_KEY, JSON.stringify(pos));
  } catch (_e) {}
}

window.resetRoomMapLayout = function() {
  try { localStorage.removeItem(_ROOM_MAP_KEY); } catch (_e) {}
  renderRoomMap();
};

async function renderRoomMap() {
  const svg = document.getElementById("hw-room-map");
  if (!svg) return;
  try {
    const data = await apiFetch("/api/cluster");
    const clusterNodes = (data.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
    _roomMapNodes = [
      { id: "__router__", label: "Wi-Fi Router", status: "ONLINE", isRouter: true },
      ...clusterNodes.map(n => ({ id: n.node_id, label: n.name || n.hostname || n.node_id, status: n.status || "UNKNOWN", isRouter: false })),
    ];
  } catch (_e) {
    if (!_roomMapNodes.length) {
      _roomMapNodes = [{ id: "__router__", label: "Wi-Fi Router", status: "ONLINE", isRouter: true }];
    }
  }

  const saved = _loadRoomPositions();
  const defaults = [
    [320, 48], [140, 155], [320, 175], [500, 155], [140, 68], [500, 68],
  ];
  _roomMapNodes.forEach((n, idx) => {
    if (saved[n.id]) {
      n.x = saved[n.id].x;
      n.y = saved[n.id].y;
    } else {
      const d = defaults[idx % defaults.length];
      n.x = d[0];
      n.y = d[1];
    }
  });

  _drawRoomMapSvg(svg);

  if (!svg._roomBound) {
    svg._roomBound = true;
    const toSvgPt = (ev) => {
      const rect = svg.getBoundingClientRect();
      return {
        x: Math.max(24, Math.min(616, ((ev.clientX - rect.left) / rect.width) * 640)),
        y: Math.max(24, Math.min(216, ((ev.clientY - rect.top) / rect.height) * 240)),
      };
    };
    svg.addEventListener("pointerdown", (ev) => {
      const g = ev.target.closest("[data-node-id]");
      if (!g) return;
      _roomMapDrag = g.getAttribute("data-node-id");
      svg.setPointerCapture(ev.pointerId);
    });
    svg.addEventListener("pointermove", (ev) => {
      if (!_roomMapDrag) return;
      const pt = toSvgPt(ev);
      const node = _roomMapNodes.find(n => n.id === _roomMapDrag);
      if (node) {
        node.x = Math.round(pt.x);
        node.y = Math.round(pt.y);
        _drawRoomMapSvg(svg);
      }
    });
    svg.addEventListener("pointerup", () => {
      if (!_roomMapDrag) return;
      const pos = {};
      _roomMapNodes.forEach(n => { pos[n.id] = { x: n.x, y: n.y }; });
      _saveRoomPositions(pos);
      _roomMapDrag = null;
    });
  }
}

function _drawRoomMapSvg(svg) {
  const router = _roomMapNodes.find(n => n.isRouter);
  const grid = `<rect x="12" y="12" width="616" height="216" rx="8" fill="none" stroke="#30363d" stroke-dasharray="6 4"/>`;
  const links = router ? _roomMapNodes.filter(n => !n.isRouter).map(n => {
    const color = n.status === "ONLINE" ? "#34d399" : "#6e7681";
    const dx = n.x - router.x, dy = n.y - router.y;
    const dist = Math.round(Math.hypot(dx, dy));
    const mx = (n.x + router.x) / 2, my = (n.y + router.y) / 2;
    return `<line x1="${router.x}" y1="${router.y}" x2="${n.x}" y2="${n.y}" stroke="${color}" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="4 3"/>
      <text x="${mx}" y="${my - 4}" fill="#8b949e" font-size="9" text-anchor="middle" font-family="monospace">${dist}px</text>`;
  }).join("") : "";
  const nodes = _roomMapNodes.map(n => {
    const fill = n.isRouter ? "#3b82f6" : (n.status === "ONLINE" ? "#10b981" : "#6b7280");
    const r = n.isRouter ? 13 : 11;
    return `<g data-node-id="${escapeHtml(n.id)}" style="cursor:move;">
      <circle cx="${n.x}" cy="${n.y}" r="${r}" fill="${fill}" fill-opacity="0.25" stroke="${fill}" stroke-width="2"/>
      <circle cx="${n.x}" cy="${n.y}" r="3.5" fill="${fill}"/>
      <text x="${n.x}" y="${n.y + r + 13}" fill="#e6edf3" font-size="10" text-anchor="middle" font-family="monospace">${escapeHtml(n.label)}</text>
    </g>`;
  }).join("");
  svg.innerHTML = grid + links + nodes;
}

const _origRefreshHardwarePanel = window.refreshHardwarePanel;
window.refreshHardwarePanel = async function() {
  if (typeof _origRefreshHardwarePanel === "function") {
    await _origRefreshHardwarePanel();
  }
  renderRoomMap();
};

function _formatSensorSample(sensorType, sample) {
  if (!sample) return "Waiting for sample...";
  const vals = sample.values || sample.data || sample;
  if (Array.isArray(vals)) {
    if (vals.length >= 3) {
      return `X: ${Number(vals[0]).toFixed(3)}   Y: ${Number(vals[1]).toFixed(3)}   Z: ${Number(vals[2]).toFixed(3)}`;
    }
    return `Value: ${Number(vals[0]).toFixed(3)}`;
  }
  if (vals && typeof vals === "object") {
    if ("x" in vals && "y" in vals && "z" in vals) {
      return `X: ${Number(vals.x).toFixed(3)}   Y: ${Number(vals.y).toFixed(3)}   Z: ${Number(vals.z).toFixed(3)}`;
    }
    if ("value" in vals) {
      return `Value: ${Number(vals.value).toFixed(3)}`;
    }
    return JSON.stringify(vals);
  }
  return String(vals);
}

function _ensureHwPollLoop() {
  if (_hwPollTimer) return;
  _hwPollTimer = setInterval(async () => {
    const entries = Object.entries(_hwActiveSessions);
    if (!entries.length) {
      clearInterval(_hwPollTimer);
      _hwPollTimer = null;
      return;
    }
    for (const [sensorType, sid] of entries) {
      const out = document.getElementById(`hw-read-${sensorType}`);
      try {
        const qs = _hwNodeQuery() ? `${_hwNodeQuery()}&` : "?";
        const res = await apiFetch(`/api/hardware/sensors/read${qs}session_id=${encodeURIComponent(sid)}&sensor_type=${encodeURIComponent(sensorType)}&max_samples=1`);
        if (!res.success) {
          if (out) out.textContent = `Stopped: ${res.error || "session ended"}`;
          delete _hwActiveSessions[sensorType];
          continue;
        }
        const samples = (res.data && (res.data.samples || res.data.readings)) || [];
        const latest = samples.length ? samples[samples.length - 1] : res.data;
        if (out) out.textContent = _formatSensorSample(sensorType, latest);
      } catch (err) {
        if (out) out.textContent = `Read error: ${err.message}`;
      }
    }
  }, 500);
}
