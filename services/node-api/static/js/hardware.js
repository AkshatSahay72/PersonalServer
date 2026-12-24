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
  } catch (err) {
    if (sensorsEl) {
      sensorsEl.innerHTML = `<div class="mono" style="color:#f87171;">Failed loading hardware capabilities: ${escapeHtml(err.message)}</div>`;
    }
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
