/* PersonalServer — Unified #apps Resources UI (Apps, Containers & PostgreSQL Databases)
   Preserves existing dark theme, CSS variables, fonts, and every backend API route. */

const _psResState = {
  tab: "all",
  apps: [],
  containers: [],
  databases: [],
  nodes: [],
  runtime: {},
  selectedNodeId: "",
  openKebabId: null,
  loading: false,
  error: "",
};

function _psNormStatus(raw) {
  const s = String(raw || "").toUpperCase();
  if (["RUNNING", "ACTIVE", "HEALTHY", "SUCCESS", "ONLINE"].includes(s)) return "running";
  if (["DEPLOYING", "FETCHING_SOURCE", "BUILDING", "STARTING", "HEALTH_CHECK", "QUEUED", "PENDING", "DETECTING", "SCHEDULING", "PUBLISHING", "ACTIVATING"].includes(s)) return "deploying";
  if (["FAILED", "ERROR", "DEGRADED", "CRASHED"].includes(s)) return "failed";
  return "stopped";
}

function _psStatusLabel(norm) {
  return norm === "running" ? "Running" : norm === "deploying" ? "Deploying" : norm === "failed" ? "Failed" : "Stopped";
}

function _psBadgeHtml(norm) {
  return `<span class="ps-status-badge ps-status-${norm}">${_psStatusLabel(norm)}</span>`;
}

function _psDeployStepHtml(rawStatus) {
  const s = String(rawStatus || "").toUpperCase();
  const order = ["clone", "build", "start", "health"];
  let idx = 0;
  if (["BUILDING", "DETECTING", "SCHEDULING"].includes(s)) idx = 1;
  else if (["STARTING", "PUBLISHING"].includes(s)) idx = 2;
  else if (["HEALTH_CHECK", "ACTIVATING"].includes(s)) idx = 3;
  return `<div class="ps-deploy-steps">${order.map((st, i) => {
    const cls = i < idx ? "done" : (i === idx ? "active" : "");
    return `<span class="ps-step-pill ${cls}">${st}</span>`;
  }).join(`<span class="cell-muted">→</span>`)}</div>`;
}

function _psAppEndpoint(app) {
  const routePath = app.route?.path || (app.name ? `/${app.name}` : "");
  if (typeof getPublicAppUrl === "function" && routePath) return getPublicAppUrl(routePath, app);
  const slug = String(routePath || "").replace(/^\/+|\/+$/g, "").replace(/^apps?\//, "");
  return slug ? `https://akshatsahay.in/app/${slug}/` : "";
}

function _psShortReason(msg) {
  const line = String(msg || "Deployment failed").split(/\r?\n/)[0].trim();
  return line.length > 120 ? line.slice(0, 117) + "…" : line;
}

function _psAllResources() {
  const items = [];
  for (const a of _psResState.apps) {
    const src = a.source?.type === "github"
      ? `GitHub: ${a.source.repository || "repo"}`
      : (a.image || a.source?.image || "Manual");
    const ep = _psAppEndpoint(a);
    const portTxt = a.host_port || a.port ? `${a.host_port || a.port}→${a.container_port || "-"}` : "-";
    items.push({
      uid: `app:${a.app_id}`,
      id: a.app_id,
      kind: "app",
      kindLabel: "App",
      name: a.name || a.app_id,
      sub: a.app_id,
      status: _psNormStatus(a.status),
      rawStatus: a.status,
      source: src,
      endpoint: ep,
      endpointLabel: ep ? ep.replace(/^https?:\/\//, "") : "—",
      node: a.selected_node || a.target || "auto",
      port: portTxt,
      failureReason: a.failure_reason || "",
      raw: a,
    });
  }
  for (const c of _psResState.containers) {
    items.push({
      uid: `container:${c.id}`,
      id: c.id,
      kind: "container",
      kindLabel: c.runtime === "udocker" ? "udocker" : "Container",
      name: c.name || c.id,
      sub: c.container_name || c.id,
      status: _psNormStatus(c.status),
      rawStatus: c.status,
      source: c.repo_url || c.image || "—",
      endpoint: c.url || "",
      endpointLabel: c.url ? c.url.replace(/^https?:\/\//, "") : `${c.host || "-"}:${c.host_port || "-"}`,
      node: c.host || "local",
      port: c.host_port ? `${c.host_port}→${c.container_port || "-"}` : "-",
      failureReason: "",
      raw: c,
    });
  }
  for (const db of _psResState.databases) {
    items.push({
      uid: `database:${db.id}`,
      id: db.id,
      kind: "database",
      kindLabel: "PostgreSQL",
      name: db.name || db.id,
      sub: db.database || db.id,
      status: _psNormStatus(db.status),
      rawStatus: db.status,
      source: db.image || "postgres:16-alpine",
      endpoint: db.connection_uri || "",
      endpointLabel: `${db.host || "-"}:${db.port || 5432}/${db.database || ""}`,
      node: db.host || "local",
      port: String(db.port || 5432),
      failureReason: "",
      raw: db,
    });
  }
  return items;
}

window.loadManagedServices = async function() {
  await refreshAllResources();
};

window.refreshAllResources = async function() {
  _psResState.loading = true;
  _psResState.error = "";
  renderResourcesTable();
  try {
    const [clusterRes, appsRes, qdRes, dbRes] = await Promise.allSettled([
      apiFetch("/api/cluster"),
      apiFetch("/api/apps"),
      apiFetch("/api/deploy/quick"),
      apiFetch("/api/databases"),
    ]);
    if (clusterRes.status === "fulfilled") {
      _psResState.nodes = (clusterRes.value.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
    }
    if (appsRes.status === "fulfilled") {
      const list = appsRes.value.apps || appsRes.value.applications || [];
      _psResState.apps = Array.isArray(list) ? list : Object.values(list);
      if (typeof cachedApps !== "undefined") cachedApps = _psResState.apps;
    }
    if (qdRes.status === "fulfilled") {
      _psResState.containers = qdRes.value.deployments || [];
      _psResState.runtime = qdRes.value.runtime || _psResState.runtime;
    }
    if (dbRes.status === "fulfilled") {
      _psResState.databases = dbRes.value.databases || [];
      if (dbRes.value.runtime) _psResState.runtime = dbRes.value.runtime;
    }
    _renderNodeSelectors();
    _updateCounts();
  } catch (err) {
    _psResState.error = err.message || "Failed loading resources";
  } finally {
    _psResState.loading = false;
    renderResourcesTable();
  }
};

function _renderNodeSelectors() {
  const topSel = document.getElementById("ps-target-node-select");
  const filterSel = document.getElementById("ps-res-node-filter");
  const pillsEl = document.getElementById("ps-node-cap-pills");
  const nodes = _psResState.nodes;
  const rt = _psResState.runtime || {};

  if (topSel) {
    const prev = _psResState.selectedNodeId || topSel.value;
    topSel.innerHTML = nodes.map(n => {
      const ip = n.tailscale_ip || n.ip || "";
      const dot = n.status === "ONLINE" ? "🟢" : "⚪";
      return `<option value="${escapeHtml(n.node_id)}">${dot} ${escapeHtml(n.name || n.hostname || n.node_id)} ${ip ? `(${escapeHtml(ip)})` : ""}</option>`;
    }).join("") || `<option value="">Local Node</option>`;
    if (prev && nodes.some(n => n.node_id === prev)) topSel.value = prev;
    else {
      const hostMatch = nodes.find(n => (n.tailscale_ip || n.ip) === rt.host_ip);
      if (hostMatch) topSel.value = hostMatch.node_id;
    }
    _psResState.selectedNodeId = topSel.value;
  }

  if (pillsEl) {
    pillsEl.innerHTML = [
      `<span class="ps-cap-pill ${rt.docker_ready ? "on" : ""}">Docker</span>`,
      `<span class="ps-cap-pill ${rt.udocker ? "on" : ""}">udocker</span>`,
      `<span class="ps-cap-pill ${rt.postgres_supported ? "on" : ""}">PG</span>`,
    ].join("");
  }

  if (filterSel) {
    const cur = filterSel.value || "all";
    filterSel.innerHTML = `<option value="all">All nodes</option>` +
      nodes.map(n => `<option value="${escapeHtml(n.node_id)}">${escapeHtml(n.name || n.hostname || n.node_id)}</option>`).join("");
    filterSel.value = cur;
  }
  _updateDrawerCapabilityGating();
}

window.onAppsTargetNodeChange = function() {
  const sel = document.getElementById("ps-target-node-select");
  _psResState.selectedNodeId = sel ? sel.value : "";
  _updateDrawerCapabilityGating();
};

function _updateDrawerCapabilityGating() {
  const rt = _psResState.runtime || {};
  const dbBtn = document.getElementById("ps-choice-database");
  const createBtn = document.getElementById("pg-create-btn");
  const note = document.getElementById("ps-new-node-note");
  const pgNote = document.getElementById("pg-runtime-note");
  if (dbBtn) {
    dbBtn.disabled = false; // Allow viewing message explaining which node supports PG
    dbBtn.title = rt.postgres_supported ? "Supported on this node" : "Use HP / Mint Laptop (100.115.49.74)";
  }
  if (createBtn) createBtn.disabled = !rt.postgres_supported;
  const pgMsg = rt.postgres_supported
    ? `PostgreSQL ready on ${rt.host_ip} (ext4 volume: ${rt.docker_volume_root}).`
    : `Current ingress node doesn't have Docker ready. PostgreSQL runs on HP / Mint Laptop (100.115.49.74).`;
  if (pgNote) pgNote.textContent = pgMsg;
  if (note) note.textContent = `Host: ${rt.host_ip || "-"} · Docker: ${rt.docker_ready ? "READY" : "NO"} · udocker: ${rt.udocker ? "READY" : "NO"}`;
}

function _updateCounts() {
  const all = _psAllResources();
  const counts = { all: all.length, app: 0, container: 0, database: 0 };
  all.forEach(i => { if (counts[i.kind] !== undefined) counts[i.kind]++; });
  ["all", "app", "container", "database"].forEach(k => {
    const el = document.getElementById(`res-count-${k}`);
    if (el) el.textContent = String(counts[k]);
  });
}

window.setResourcesTab = function(tab) {
  _psResState.tab = tab;
  document.querySelectorAll(".ps-res-tab").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-res-tab") === tab);
  });
  renderResourcesTable();
};

window.renderResourcesTable = function() {
  const tbody = document.getElementById("ps-resources-tbody");
  const mobile = document.getElementById("ps-resources-mobile");
  if (!tbody) return;

  if (_psResState.loading && !_psAllResources().length) {
    tbody.innerHTML = `<tr><td colspan="7" class="cell-muted" style="text-align:center;padding:24px;">Loading resources…</td></tr>`;
    if (mobile) mobile.innerHTML = `<div class="cell-muted" style="padding:12px;">Loading resources…</div>`;
    return;
  }
  if (_psResState.error) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--status-red);">${escapeHtml(_psResState.error)}</td></tr>`;
    return;
  }

  const q = (document.getElementById("ps-res-search")?.value || "").trim().toLowerCase();
  const stFilter = document.getElementById("ps-res-status-filter")?.value || "all";
  const nodeFilter = document.getElementById("ps-res-node-filter")?.value || "all";

  const filtered = _psAllResources().filter(item => {
    if (_psResState.tab !== "all" && item.kind !== _psResState.tab) return false;
    if (stFilter !== "all" && item.status !== stFilter) return false;
    if (nodeFilter !== "all" && item.node !== nodeFilter && !String(item.node).includes(nodeFilter)) return false;
    if (q) {
      const hay = `${item.name} ${item.source} ${item.endpointLabel} ${item.node} ${item.kindLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="cell-muted" style="text-align:center;padding:28px;">No resources match. Click <strong>+ New</strong> to deploy an app, container, or database.</td></tr>`;
    if (mobile) mobile.innerHTML = `<div class="cell-muted" style="padding:16px;text-align:center;">No resources found.</div>`;
    return;
  }

  tbody.innerHTML = filtered.map(item => {
    const primaryBtn = _primaryActionBtn(item);
    const kebabOpen = _psResState.openKebabId === item.uid;
    const epHtml = item.endpoint
      ? `<div class="ps-endpoint-cell" onclick="event.stopPropagation()">
           ${item.kind === "database"
             ? `<span class="mono" style="font-size:12px;" title="${escapeHtml(item.endpoint)}">${escapeHtml(item.endpointLabel)}</span>`
             : `<a href="${escapeHtml(item.endpoint)}" target="_blank" rel="noopener">${escapeHtml(item.endpointLabel)}</a>`}
           <button type="button" class="ps-icon-btn" onclick="copyTextValue('${escapeHtml(item.endpoint)}')" title="Copy">Copy</button>
         </div>`
      : `<span class="cell-muted">—</span>`;

    let extraRow = "";
    if (item.status === "failed" && item.failureReason) {
      extraRow = `<tr><td colspan="7" style="padding:0;border-top:none;">
        <div class="ps-fail-inline">
          <span>${escapeHtml(_psShortReason(item.failureReason))}</span>
          <button type="button" class="ps-icon-btn" onclick="openResourceLogs('${escapeHtml(item.kind)}','${escapeHtml(item.id)}')">View logs</button>
          <button type="button" class="ps-icon-btn" onclick="runResourcePrimary('${escapeHtml(item.kind)}','${escapeHtml(item.id)}','redeploy')">Fix / Retry</button>
        </div>
      </td></tr>`;
    } else if (item.status === "deploying") {
      extraRow = `<tr><td colspan="7" style="padding:0;border-top:none;">${_psDeployStepHtml(item.rawStatus)}</td></tr>`;
    }

    return `<tr class="ps-res-row" onclick="openResourceDetail('${escapeHtml(item.kind)}','${escapeHtml(item.id)}')">
      <td><div style="font-weight:500;">${escapeHtml(item.name)}</div><div class="mono cell-muted" style="font-size:11px;">${escapeHtml(item.sub)}</div></td>
      <td><span class="ps-type-pill">${escapeHtml(item.kindLabel)}</span></td>
      <td>${_psBadgeHtml(item.status)}</td>
      <td class="mono" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;" title="${escapeHtml(item.source)}">${escapeHtml(item.source)}</td>
      <td>${epHtml}</td>
      <td class="mono" style="font-size:12px;"><div>${escapeHtml(item.node)}</div><div class="cell-muted">${escapeHtml(item.port)}</div></td>
      <td style="text-align:right;" onclick="event.stopPropagation()">
        <div class="ps-row-actions">
          ${primaryBtn}
          <button type="button" class="btn btn-sm" onclick="toggleKebab('${escapeHtml(item.uid)}')" aria-label="More actions">⋯</button>
          ${kebabOpen ? _kebabMenuHtml(item) : ""}
        </div>
      </td>
    </tr>${extraRow}`;
  }).join("");

  if (mobile) {
    mobile.innerHTML = filtered.map(item => `
      <div class="section-card" style="padding:12px;display:flex;flex-direction:column;gap:8px;" onclick="openResourceDetail('${escapeHtml(item.kind)}','${escapeHtml(item.id)}')">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>${escapeHtml(item.name)}</strong>
          ${_psBadgeHtml(item.status)}
        </div>
        <div class="mono cell-muted" style="font-size:12px;">${escapeHtml(item.kindLabel)} · ${escapeHtml(item.node)} · ${escapeHtml(item.port)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;" onclick="event.stopPropagation()">
          ${_primaryActionBtn(item)}
          <button type="button" class="btn btn-sm" onclick="openResourceDetail('${escapeHtml(item.kind)}','${escapeHtml(item.id)}')">Details</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="deleteResourceConfirm('${escapeHtml(item.kind)}','${escapeHtml(item.id)}','${escapeHtml(item.name)}')">Delete</button>
        </div>
      </div>`).join("");
  }
};

function _primaryActionBtn(item) {
  if (item.kind === "app") {
    if (item.status === "running") return `<button type="button" class="btn btn-sm" onclick="runResourcePrimary('app','${escapeHtml(item.id)}','stop')">Stop</button>`;
    return `<button type="button" class="btn btn-sm btn-primary" onclick="runResourcePrimary('app','${escapeHtml(item.id)}','redeploy')">Redeploy</button>`;
  }
  if (item.kind === "container") {
    if (item.status === "running") return `<button type="button" class="btn btn-sm" onclick="quickDeployAction('${escapeHtml(item.id)}','stop')">Stop</button>`;
    return `<button type="button" class="btn btn-sm btn-primary" onclick="quickDeployAction('${escapeHtml(item.id)}','start')">Start</button>`;
  }
  return `<button type="button" class="btn btn-sm" onclick="copyTextValue('${escapeHtml(item.endpoint)}')">Copy URI</button>`;
}

function _kebabMenuHtml(item) {
  const syncBtn = item.kind === "container" && item.raw?.runtime === "docker"
    ? `<button type="button" onclick="syncImageToNodes('${escapeHtml(item.raw.image || "")}');closeKebabs();">Sync to Nodes</button>` : "";
  const logsBtn = item.kind !== "database"
    ? `<button type="button" onclick="openResourceLogs('${escapeHtml(item.kind)}','${escapeHtml(item.id)}');closeKebabs();">View Logs</button>` : "";
  return `<div class="ps-kebab-menu">
    <button type="button" onclick="openResourceDetail('${escapeHtml(item.kind)}','${escapeHtml(item.id)}');closeKebabs();">Details</button>
    ${logsBtn}
    ${syncBtn}
    <button type="button" class="danger" onclick="deleteResourceConfirm('${escapeHtml(item.kind)}','${escapeHtml(item.id)}','${escapeHtml(item.name)}');closeKebabs();">Delete</button>
  </div>`;
}

window.toggleKebab = function(uid) {
  _psResState.openKebabId = _psResState.openKebabId === uid ? null : uid;
  renderResourcesTable();
};
window.closeKebabs = function() {
  if (_psResState.openKebabId) {
    _psResState.openKebabId = null;
    renderResourcesTable();
  }
};
document.addEventListener("click", () => window.closeKebabs());

window.runResourcePrimary = async function(kind, id, action) {
  if (kind === "app") {
    if (action === "stop" && typeof stopApp === "function") await stopApp(id);
    else if (typeof redeployApp === "function") await redeployApp(id);
    await refreshAllResources();
  }
};

window.deleteResourceConfirm = async function(kind, id, name) {
  if (!confirm(`Delete ${kind} '${name || id}'? This cannot be undone.`)) return;
  if (kind === "app" && typeof deleteApp === "function") {
    await deleteApp(id);
  } else if (kind === "container") {
    await apiFetch("/api/deploy/quick/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "delete" }) });
  } else if (kind === "database") {
    await apiFetch("/api/databases/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
  }
  closeResourceDetail();
  await refreshAllResources();
};

window.openResourceDetail = async function(kind, id) {
  if (kind === "app") {
    closeResourceDetail();
    if (typeof openAppDetails === "function") openAppDetails(id);
    return;
  }
  if (typeof closeAppDetails === "function") closeAppDetails();
  const panel = document.getElementById("ps-res-detail-panel");
  const title = document.getElementById("ps-res-detail-title");
  const badge = document.getElementById("ps-res-detail-badge");
  const tabs = document.getElementById("ps-res-detail-tabs");
  const body = document.getElementById("ps-res-detail-body");
  if (!panel || !body) return;

  const list = kind === "container" ? _psResState.containers : _psResState.databases;
  const rec = list.find(x => x.id === id);
  if (!rec) return;

  panel.style.display = "block";
  if (title) title.textContent = `${kind === "container" ? "Container" : "PostgreSQL"}: ${rec.name || rec.id}`;
  if (badge) badge.innerHTML = _psBadgeHtml(_psNormStatus(rec.status));

  if (kind === "container") {
    tabs.innerHTML = `
      <button class="tab-btn active" onclick="renderContainerDetailTab('${escapeHtml(id)}','overview')">Overview</button>
      <button class="tab-btn" onclick="renderContainerDetailTab('${escapeHtml(id)}','logs')">Logs</button>
      <button class="tab-btn" onclick="renderContainerDetailTab('${escapeHtml(id)}','settings')">Settings</button>`;
    window.renderContainerDetailTab(id, "overview");
  } else {
    tabs.innerHTML = `
      <button class="tab-btn active" onclick="renderDbDetailTab('${escapeHtml(id)}','overview')">Overview</button>
      <button class="tab-btn" onclick="renderDbDetailTab('${escapeHtml(id)}','settings')">Settings</button>`;
    window.renderDbDetailTab(id, "overview");
  }
};

window.closeResourceDetail = function() {
  const panel = document.getElementById("ps-res-detail-panel");
  if (panel) panel.style.display = "none";
};

window.renderContainerDetailTab = async function(id, tab) {
  const body = document.getElementById("ps-res-detail-body");
  const rec = _psResState.containers.find(x => x.id === id);
  if (!body || !rec) return;
  if (tab === "overview") {
    body.innerHTML = `<div class="sys-kv-list mono">
      <div class="sys-kv-row"><span class="sys-kv-k">Name</span><span>${escapeHtml(rec.name || rec.id)}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Runtime</span><span>${escapeHtml(rec.runtime || "-")}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Image</span><span>${escapeHtml(rec.image || "-")}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Endpoint</span><span><a href="${escapeHtml(rec.url || "#")}" target="_blank">${escapeHtml(rec.url || "-")}</a></span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Ports</span><span>${escapeHtml(`${rec.host_port || "-"} -> ${rec.container_port || "-"}`)}</span></div>
    </div>`;
  } else if (tab === "logs") {
    body.innerHTML = `<div class="cell-muted mono">Loading container logs…</div>`;
    const res = await apiFetch("/api/deploy/quick/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "logs" }) });
    body.innerHTML = `<pre class="log-box mono" style="max-height:300px;overflow:auto;padding:10px;font-size:12px;">${escapeHtml(res.logs || "No logs yet.")}</pre>`;
  } else {
    body.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;">
      ${rec.runtime === "docker" ? `<button type="button" class="btn btn-sm" onclick="syncImageToNodes('${escapeHtml(rec.image || "")}')">Sync Image to Nodes</button>` : ""}
      <button type="button" class="btn btn-sm btn-danger" onclick="deleteResourceConfirm('container','${escapeHtml(rec.id)}','${escapeHtml(rec.name || rec.id)}')">Delete Container</button>
    </div>`;
  }
};

window.renderDbDetailTab = function(id, tab) {
  const body = document.getElementById("ps-res-detail-body");
  const rec = _psResState.databases.find(x => x.id === id);
  if (!body || !rec) return;
  if (tab === "overview") {
    body.innerHTML = `<div class="sys-kv-list mono">
      <div class="sys-kv-row"><span class="sys-kv-k">Database</span><span>${escapeHtml(rec.database || rec.id)}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Host / Port</span><span>${escapeHtml(`${rec.host}:${rec.port}`)}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Volume</span><span>${escapeHtml(rec.volume_path || "-")}</span></div>
      <div class="sys-kv-row"><span class="sys-kv-k">Connection URI</span><span><code>${escapeHtml(rec.connection_uri || "-")}</code> <button type="button" class="ps-icon-btn" onclick="copyTextValue('${escapeHtml(rec.connection_uri || "")}')">Copy</button></span></div>
    </div>`;
  } else {
    body.innerHTML = `<button type="button" class="btn btn-sm btn-danger" onclick="deleteResourceConfirm('database','${escapeHtml(rec.id)}','${escapeHtml(rec.name || rec.id)}')">Delete Database</button>`;
  }
};

window.openResourceLogs = function(kind, id) {
  if (kind === "app" && typeof openAppDetails === "function") {
    openAppDetails(id);
    if (typeof switchAppTab === "function") switchAppTab("logs");
  } else if (kind === "container") {
    openResourceDetail("container", id);
    renderContainerDetailTab(id, "logs");
  }
};

/* + New Slide-Over Drawer */
window.openNewResourceDrawer = function(kind) {
  document.getElementById("ps-new-drawer-backdrop")?.classList.add("open");
  document.getElementById("ps-new-drawer")?.classList.add("open");
  selectNewResourceKind(kind || "github");
  _updateDrawerCapabilityGating();
};
window.closeNewResourceDrawer = function() {
  document.getElementById("ps-new-drawer-backdrop")?.classList.remove("open");
  document.getElementById("ps-new-drawer")?.classList.remove("open");
};
window.selectNewResourceKind = function(kind) {
  document.querySelectorAll("[data-new-kind]").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-new-kind") === kind);
  });
  ["github", "container", "database"].forEach(k => {
    const p = document.getElementById(`ps-new-panel-${k}`);
    if (p) p.style.display = k === kind ? "flex" : "none";
  });
};
window.launchFullGithubDeployer = function() {
  closeNewResourceDrawer();
  if (typeof showDeployContainer === "function") showDeployContainer();
  const radio = document.querySelector('input[name="deploy-source-type"][value="github"]');
  if (radio) {
    radio.checked = true;
    if (typeof toggleDeploySourceType === "function") toggleDeploySourceType();
  }
};

window.submitQuickDeploy = async function() {
  const name = (document.getElementById("qd-name")?.value || "").trim();
  const source = (document.getElementById("qd-source")?.value || "").trim();
  const portRaw = (document.getElementById("qd-port")?.value || "Auto").trim();
  const port = /^auto$/i.test(portRaw) || !portRaw ? 8080 : Number(portRaw);
  const runtime = document.getElementById("qd-runtime")?.value || "auto";
  const msgEl = document.getElementById("qd-action-msg");
  if (!name || !source) {
    if (msgEl) msgEl.textContent = "Enter both name and image or GitHub URL.";
    return;
  }
  const isRepo = source.startsWith("http://") || source.startsWith("https://") || source.endsWith(".git");
  if (msgEl) msgEl.textContent = `Deploying '${name}'…`;
  try {
    const res = await apiFetch("/api/deploy/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, repo_url: isRepo ? source : "", image: isRepo ? "" : source, port, runtime }),
    });
    if (!res.success) {
      if (msgEl) msgEl.textContent = `Error: ${res.error || "failed"}`;
      return;
    }
    if (msgEl) msgEl.textContent = `Deployed! ${res.deployment.url}`;
    closeNewResourceDrawer();
    await refreshAllResources();
  } catch (err) {
    if (msgEl) msgEl.textContent = `Error: ${err.message}`;
  }
};

window.createManagedDb = async function() {
  const name = (document.getElementById("pg-new-name")?.value || "").trim();
  const user = (document.getElementById("pg-new-user")?.value || "").trim();
  const msgEl = document.getElementById("pg-action-msg");
  if (!name) {
    if (msgEl) msgEl.textContent = "Enter a database name first.";
    return;
  }
  if (msgEl) msgEl.textContent = "Provisioning PostgreSQL container…";
  try {
    const res = await apiFetch("/api/databases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, user }),
    });
    if (!res.success) {
      if (msgEl) msgEl.textContent = `Error: ${res.error || "failed"}`;
      return;
    }
    if (msgEl) msgEl.textContent = `Created! URI copied if supported: ${res.database.connection_uri}`;
    closeNewResourceDrawer();
    await refreshAllResources();
  } catch (err) {
    if (msgEl) msgEl.textContent = `Error: ${err.message}`;
  }
};

window.quickDeployAction = async function(id, action) {
  if (action === "delete" && !confirm(`Delete container '${id}'?`)) return;
  await apiFetch("/api/deploy/quick/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, action }),
  });
  await refreshAllResources();
};

window.syncImageToNodes = async function(image) {
  if (!image) return;
  try {
    const res = await apiFetch("/api/deploy/quick/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image }),
    });
    alert(res.success ? `Synced ${res.size_mb} MB to peers.\n${res.arch_warning || ""}` : `Sync failed: ${res.error || "error"}`);
  } catch (err) {
    alert(`Sync error: ${err.message}`);
  }
};

window.copyTextValue = function(val) {
  if (val && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(val).catch(() => {});
  }
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    if ((window.location.hash || "").startsWith("#apps")) refreshAllResources();
  });
} else if ((window.location.hash || "").startsWith("#apps")) {
  refreshAllResources();
}
