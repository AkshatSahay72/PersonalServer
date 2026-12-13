/* PersonalServer Operations Console — Maintenance & Logs Tab (M3B) */

async function loadMaintenance() {
  const gitEl = document.getElementById("maint-git-info");
  const schedBody = document.getElementById("maint-schedule-body");
  const benchBody = document.getElementById("maint-benchmark-body");
  const auditBox = document.getElementById("maint-audit-log-box");
  const errBox = document.getElementById("maint-error-log-box");

  try {
    const data = await apiFetch("/api/maintenance/status");
    const git = data.git || {};
    if (gitEl) {
      gitEl.textContent = `Branch: ${git.branch || "-"} · Commit: ${git.commit || "-"}`;
    }

    if (schedBody) {
      const sched = data.schedule || [];
      schedBody.innerHTML = sched.map(s => `
        <tr>
          <td>${escapeHtml(s.node)}</td>
          <td class="mono">${escapeHtml(s.node_id)}</td>
          <td class="mono">${escapeHtml(s.cron_time)}</td>
          <td class="mono">${escapeHtml(s.interval_gap)}</td>
        </tr>`).join("");
    }

    if (benchBody) {
      const b = data.benchmark || {};
      benchBody.innerHTML = `
        <tr>
          <td class="mono">${escapeHtml(b.platform || "-")} (${escapeHtml(b.arch || "-")})</td>
          <td class="mono">${b.cpu_ms !== undefined ? `${b.cpu_ms} ms` : "-"}</td>
          <td class="mono">${b.docker_capable ? "YES (Docker)" : "NO (Unrooted)"}</td>
          <td class="mono"><span class="badge badge-success mono">${escapeHtml(b.assigned_role || "-")}</span></td>
        </tr>`;
    }

    if (auditBox) {
      const lines = data.maintenance_logs || [];
      auditBox.textContent = lines.length ? lines.join("\n") : "No maintenance runs recorded yet. Click 'Run Maintenance Now'.";
    }
    if (errBox) {
      const errs = data.error_logs || [];
      errBox.textContent = errs.length ? errs.join("\n") : "No error traces detected in node logs.";
    }
  } catch (err) {
    if (auditBox) auditBox.textContent = `Failed loading maintenance status: ${err.message}`;
  }
}

window.checkMaintenanceUpdates = async function() {
  const gitEl = document.getElementById("maint-git-info");
  if (gitEl) gitEl.textContent = "Checking origin/main...";
  try {
    const res = await apiFetch("/api/maintenance/updates");
    if (gitEl) {
      gitEl.textContent = res.update_available
        ? `Branch: ${res.branch} · Local: ${res.local_commit} -> Remote main: ${res.remote_main_commit} (Update Available)`
        : `Branch: ${res.branch} · Commit: ${res.local_commit} (Up to date)`;
    }
  } catch (err) {
    if (gitEl) gitEl.textContent = `Update check failed: ${err.message}`;
  }
};

window.triggerMaintenanceRun = async function() {
  const btn = document.getElementById("maint-run-btn");
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/api/maintenance/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    await loadMaintenance();
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.triggerDynamicBenchmark = async function() {
  const btn = document.getElementById("maint-bench-btn");
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/api/maintenance/benchmark", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    await loadMaintenance();
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.switchMaintLogTab = function(tab) {
  const auditBox = document.getElementById("maint-audit-log-box");
  const errBox = document.getElementById("maint-error-log-box");
  const btnAudit = document.getElementById("maint-tab-audit");
  const btnErr = document.getElementById("maint-tab-errors");
  if (tab === "errors") {
    if (auditBox) auditBox.style.display = "none";
    if (errBox) errBox.style.display = "block";
    if (btnAudit) btnAudit.classList.remove("btn-primary");
    if (btnErr) btnErr.classList.add("btn-primary");
  } else {
    if (auditBox) auditBox.style.display = "block";
    if (errBox) errBox.style.display = "none";
    if (btnErr) btnErr.classList.remove("btn-primary");
    if (btnAudit) btnAudit.classList.add("btn-primary");
  }
};
