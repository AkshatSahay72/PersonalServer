// PersonalServer Operations Console — Shared Warnings & Login Activity View
// Reuses the exact dark CSS tokens from style.css and single backend /api/mobile/alerts

let cachedWarningsPayload = { warnings: [], login_activity: [], active_count: 0 };
let warningsFilter = "all";

function _wEsc(v) {
  if (typeof escapeHtml === "function") return escapeHtml(String(v ?? ""));
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _wFmtTime(iso) {
  if (!iso) return "-";
  try { return new Date(iso).toLocaleString(); } catch { return String(iso); }
}

window.refreshWarningsBadge = async function () {
  try {
    const data = await apiFetch("/api/mobile/alerts");
    cachedWarningsPayload = data || cachedWarningsPayload;
    const badge = document.getElementById("topbar-warnings-badge");
    const count = Number(data?.active_count || 0);
    const crit = Number(data?.critical_count || 0);
    if (badge) {
      if (count > 0) {
        badge.style.display = "inline-flex";
        badge.textContent = `${count} warning${count === 1 ? "" : "s"}`;
        badge.className = `btn btn-sm warnings-badge ${crit > 0 ? "warnings-badge-critical" : "warnings-badge-warn"}`;
      } else {
        badge.style.display = "none";
      }
    }
    renderDashboardWarningsStrip();
    if (document.getElementById("view-warnings")?.classList.contains("active")) {
      renderWarningsPage();
    }
  } catch {
    // Non-blocking badge refresh
  }
};

window.loadWarnings = async function () {
  await window.refreshWarningsBadge();
  renderWarningsPage();
};

function renderDashboardWarningsStrip() {
  const host = document.getElementById("dash-warnings-strip");
  if (!host) return;
  const active = (cachedWarningsPayload.warnings || []).filter(w => w.state === "active");
  if (!active.length) {
    host.style.display = "none";
    host.innerHTML = "";
    return;
  }
  host.style.display = "flex";
  host.innerHTML = active.slice(0, 3).map(w => `
    <div class="warnings-strip-item ${w.severity === "critical" ? "is-critical" : "is-warning"}">
      <div class="warnings-strip-main">
        <span class="badge ${w.severity === "critical" ? "badge-danger" : "badge-warning"} mono">${_wEsc(w.severity)}</span>
        <span>${_wEsc(w.summary)}</span>
        ${w.node ? `<span class="cell-muted mono">${_wEsc(w.node)}</span>` : ""}
      </div>
      <div class="warnings-strip-actions">
        <button type="button" class="btn btn-sm" onclick="ackWarning('${_wEsc(w.key)}')">Acknowledge</button>
        <a href="#warnings" class="btn btn-sm">View all</a>
      </div>
    </div>
  `).join("");
}

window.setWarningsFilter = function (f) {
  warningsFilter = f;
  document.querySelectorAll("#warnings-filter-bar .btn").forEach(b => {
    b.classList.toggle("btn-primary", b.getAttribute("data-wf") === f);
  });
  renderWarningsPage();
};

function renderWarningsPage() {
  const tbody = document.getElementById("warnings-tbody");
  const loginsBody = document.getElementById("login-activity-tbody");
  const meta = document.getElementById("warnings-meta");
  const list = cachedWarningsPayload.warnings || [];
  const filtered = list.filter(w => {
    if (warningsFilter === "all") return true;
    if (warningsFilter === "warning" || warningsFilter === "critical") return w.severity === warningsFilter;
    return w.state === warningsFilter;
  });

  if (meta) {
    meta.textContent = `${cachedWarningsPayload.active_count || 0} active · ${list.length} total`;
  }
  if (tbody) {
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="cell-muted" style="text-align:center; padding:20px;">No warnings match this filter.</td></tr>`;
    } else {
      tbody.innerHTML = filtered.map(w => `
        <tr>
          <td><span class="badge ${w.severity === "critical" ? "badge-danger" : "badge-warning"} mono">${_wEsc(w.severity)}</span></td>
          <td class="mono">${_wEsc(w.state)}</td>
          <td>
            <div>${_wEsc(w.summary)}</div>
            ${w.manual_step ? `<div class="cell-muted" style="font-size:11px; margin-top:2px;">${_wEsc(w.manual_step)}</div>` : ""}
          </td>
          <td class="mono cell-muted">${_wEsc(w.node || "-")}</td>
          <td class="mono cell-muted">${Number(w.count || 1)}</td>
          <td class="mono cell-muted">${_wEsc(_wFmtTime(w.last_seen))}</td>
          <td style="text-align:right;">
            ${w.state === "active" ? `<button type="button" class="btn btn-sm" onclick="ackWarning('${_wEsc(w.key)}')">Acknowledge</button>` : `<span class="cell-muted mono">—</span>`}
          </td>
        </tr>
      `).join("");
    }
  }

  if (loginsBody) {
    const logins = cachedWarningsPayload.login_activity || [];
    if (!logins.length) {
      loginsBody.innerHTML = `<tr><td colspan="7" class="cell-muted" style="text-align:center; padding:20px;">No login events recorded yet.</td></tr>`;
    } else {
      loginsBody.innerHTML = logins.map(ev => {
        const displayDev = ev.device_name || ev.device_label || ev.user_agent || "-";
        const subDev = (ev.device_name && ev.device_label) ? `<div class="cell-muted" style="font-size:11px;">${_wEsc(ev.device_label)}</div>` : "";
        return `
        <tr>
          <td class="mono cell-muted">${_wEsc(_wFmtTime(ev.timestamp))}</td>
          <td class="mono">${_wEsc(ev.email || "-")}</td>
          <td class="mono cell-muted">${_wEsc(ev.ip || "-")}</td>
          <td class="mono cell-muted">${_wEsc(ev.country || "-")}</td>
          <td style="max-width:240px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${_wEsc(ev.user_agent || "")}">
            <strong>${_wEsc(displayDev)}</strong>${subDev}
          </td>
          <td class="mono cell-muted">${_wEsc(ev.device_id || "-")}</td>
          <td style="text-align:right; white-space:nowrap;">
            <button type="button" class="btn btn-sm" onclick="renameLoginDevice('${_wEsc(ev.device_id)}', '${_wEsc(ev.device_name || ev.device_label || "")}')">Rename</button>
            ${ev.trusted
              ? `<span class="text-online mono" style="margin-left:6px;">Trusted</span>`
              : `<button type="button" class="btn btn-sm" style="margin-left:6px;" onclick="trustLoginDevice('${_wEsc(ev.device_id)}', '${_wEsc(ev.device_name || ev.device_label || "")}')">Mark trusted</button>`
            }
          </td>
        </tr>
      `;
      }).join("");
    }
  }
}

window.ackWarning = async function (key) {
  try {
    await apiFetch("/api/warnings/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key })
    });
    await window.refreshWarningsBadge();
  } catch (err) {
    alert(`Failed to acknowledge: ${err.message}`);
  }
};

window.trustLoginDevice = async function (deviceId, suggestedName = "") {
  const customName = prompt("Optional custom name for this device (e.g. HP Laptop, Akshat's Vivo):", suggestedName || "");
  if (customName === null) return;
  try {
    await apiFetch("/api/logins/trust", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: deviceId, name: customName.trim() })
    });
    await window.refreshWarningsBadge();
  } catch (err) {
    alert(`Failed to trust device: ${err.message}`);
  }
};

window.renameLoginDevice = async function (deviceId, currentName = "") {
  const customName = prompt("Custom name for this device:", currentName || "");
  if (customName === null) return;
  try {
    await apiFetch("/api/logins/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: deviceId, name: customName.trim() })
    });
    await window.refreshWarningsBadge();
  } catch (err) {
    alert(`Failed to rename device: ${err.message}`);
  }
};
