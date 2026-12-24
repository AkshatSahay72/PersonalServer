/* PersonalServer — Quick Container Deploy (Render/Vercel style) & Managed PostgreSQL (Neon style) */

async function loadManagedServices() {
  await Promise.all([loadManagedDatabases(), loadQuickDeployments()]);
}

window.loadManagedDatabases = async function() {
  const tbody = document.getElementById("pg-db-tbody");
  const note = document.getElementById("pg-runtime-note");
  if (!tbody) return;
  try {
    const res = await apiFetch("/api/databases");
    const rt = res.runtime || {};
    if (note) {
      note.textContent = rt.postgres_supported
        ? `Docker READY (${rt.host_ip}) · Persistent ext4 volume: ${rt.docker_volume_root}`
        : `This node (${rt.is_android ? "Android/Termux" : "Host"}) doesn't have Docker ready. Use HP / Mint Laptop (100.115.49.74) for managed PostgreSQL.`;
    }
    const dbs = res.databases || [];
    if (!dbs.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="cell-muted mono" style="text-align:center;padding:14px;">No PostgreSQL databases provisioned yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = dbs.map(db => `
      <tr>
        <td class="mono">${escapeHtml(db.name || db.id)}</td>
        <td><span class="badge ${db.status === "running" ? "badge-success" : "badge-secondary"} mono">${escapeHtml(db.status || "unknown")}</span></td>
        <td class="mono">${escapeHtml(`${db.host}:${db.port}/${db.database}`)}</td>
        <td class="mono" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(db.connection_uri || "")}">${escapeHtml(db.connection_uri || "-")}</td>
        <td style="text-align:right;white-space:nowrap;">
          <button type="button" class="btn btn-sm btn-secondary" onclick="copyTextValue('${escapeHtml(db.connection_uri || "")}')">Copy URI</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="deleteManagedDb('${escapeHtml(db.id)}')">Delete</button>
        </td>
      </tr>`).join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="mono" style="color:#f87171;">Failed loading databases: ${escapeHtml(err.message)}</td></tr>`;
  }
};

window.createManagedDb = async function() {
  const nameEl = document.getElementById("pg-new-name");
  const userEl = document.getElementById("pg-new-user");
  const msgEl = document.getElementById("pg-action-msg");
  const name = nameEl ? nameEl.value.trim() : "";
  if (!name) {
    if (msgEl) msgEl.textContent = "Enter a database name first.";
    return;
  }
  if (msgEl) msgEl.textContent = "Provisioning PostgreSQL container (first pull may take ~30s)...";
  try {
    const res = await apiFetch("/api/databases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, user: userEl ? userEl.value.trim() : "" }),
    });
    if (!res.success) {
      if (msgEl) msgEl.textContent = `Error: ${res.error || "failed"}`;
      return;
    }
    if (nameEl) nameEl.value = "";
    if (msgEl) msgEl.textContent = `Created! URI: ${res.database.connection_uri}`;
    await loadManagedDatabases();
  } catch (err) {
    if (msgEl) msgEl.textContent = `Error: ${err.message}`;
  }
};

window.deleteManagedDb = async function(id) {
  if (!confirm(`Stop and remove PostgreSQL container '${id}'?`)) return;
  await apiFetch("/api/databases/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  await loadManagedDatabases();
};

window.loadQuickDeployments = async function() {
  const tbody = document.getElementById("qd-tbody");
  const note = document.getElementById("qd-runtime-note");
  if (!tbody) return;
  try {
    const res = await apiFetch("/api/deploy/quick");
    const rt = res.runtime || {};
    if (note) {
      note.textContent = `Runtime: Docker=${rt.docker_ready ? "READY" : "NO"} · udocker=${rt.udocker ? "READY" : "NO"} · Host=${rt.host_ip || "-"} (always-on, no sleep)`;
    }
    const items = res.deployments || [];
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="cell-muted mono" style="text-align:center;padding:14px;">No quick container deployments yet.</td></tr>`;
      return;
    }
    tbody.innerHTML = items.map(d => `
      <tr>
        <td class="mono">${escapeHtml(d.name || d.id)}</td>
        <td class="mono">${escapeHtml(d.runtime || "-")}</td>
        <td><span class="badge ${d.status === "running" ? "badge-success" : "badge-secondary"} mono">${escapeHtml(d.status || "-")}</span></td>
        <td class="mono"><a href="${escapeHtml(d.url || "#")}" target="_blank">${escapeHtml(`${d.host}:${d.host_port} → ${d.container_port}`)}</a></td>
        <td style="text-align:right;white-space:nowrap;">
          ${d.runtime === "docker" ? `<button type="button" class="btn btn-sm btn-secondary" onclick="syncImageToNodes('${escapeHtml(d.image || "")}')">Sync to Nodes</button>` : ""}
          <button type="button" class="btn btn-sm btn-secondary" onclick="quickDeployAction('${escapeHtml(d.id)}','${d.status === "running" ? "stop" : "start"}')">${d.status === "running" ? "Stop" : "Start"}</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="quickDeployAction('${escapeHtml(d.id)}','delete')">Delete</button>
        </td>
      </tr>`).join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="mono" style="color:#f87171;">Failed loading deployments: ${escapeHtml(err.message)}</td></tr>`;
  }
};

window.submitQuickDeploy = async function() {
  const name = (document.getElementById("qd-name")?.value || "").trim();
  const source = (document.getElementById("qd-source")?.value || "").trim();
  const port = Number(document.getElementById("qd-port")?.value || 8080);
  const runtime = document.getElementById("qd-runtime")?.value || "auto";
  const msgEl = document.getElementById("qd-action-msg");
  if (!name || !source) {
    if (msgEl) msgEl.textContent = "Enter both app name and GitHub URL or Docker image.";
    return;
  }
  const isRepo = source.startsWith("http://") || source.startsWith("https://") || source.endsWith(".git");
  if (msgEl) msgEl.textContent = `Deploying '${name}' (pull/build may take a minute)...`;
  try {
    const res = await apiFetch("/api/deploy/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        repo_url: isRepo ? source : "",
        image: isRepo ? "" : source,
        port,
        runtime,
      }),
    });
    if (!res.success) {
      if (msgEl) msgEl.textContent = `Error: ${res.error || "failed"}`;
      return;
    }
    if (msgEl) msgEl.textContent = `Deployed! Live at ${res.deployment.url}`;
    await loadQuickDeployments();
  } catch (err) {
    if (msgEl) msgEl.textContent = `Error: ${err.message}`;
  }
};

window.quickDeployAction = async function(id, action) {
  if (action === "delete" && !confirm(`Delete deployment '${id}'?`)) return;
  await apiFetch("/api/deploy/quick/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, action }),
  });
  await loadQuickDeployments();
};

window.syncImageToNodes = async function(image) {
  const msgEl = document.getElementById("qd-action-msg");
  if (!image) return;
  if (msgEl) msgEl.textContent = `Exporting & replicating '${image}' to peer nodes...`;
  try {
    const res = await apiFetch("/api/deploy/quick/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
    });
    if (!res.success) {
      if (msgEl) msgEl.textContent = `Sync failed: ${res.error || "error"}`;
      return;
    }
    const okCount = (res.results || []).filter(r => r.ok).length;
    if (msgEl) msgEl.textContent = `Synced ${res.size_mb} MB to ${okCount}/${(res.results || []).length} peer nodes. ${res.arch_warning || ""}`;
  } catch (err) {
    if (msgEl) msgEl.textContent = `Sync error: ${err.message}`;
  }
};

window.copyTextValue = function(val) {
  if (!val) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(val).catch(() => {});
  }
};

// Auto-populate when landing directly on #apps
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    if ((window.location.hash || "").startsWith("#apps")) loadManagedServices();
  });
} else if ((window.location.hash || "").startsWith("#apps")) {
  loadManagedServices();
}
