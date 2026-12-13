/* PersonalServer Operations Console — Domains & Route Manager (M6) */
let domainBaseName = "akshatsahay.in";

async function loadDomains() {
  const tbody = document.getElementById("domains-table-body");
  const domainBadge = document.getElementById("domains-primary-domain");
  const syncBadge = document.getElementById("domains-cf-sync-badge");
  const nodeSelect = document.getElementById("domain-route-node");
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="6" class="cell-muted mono">Loading domain routes...</td></tr>';
  }
  try {
    const [routesRes, nodesRes] = await Promise.all([
      apiFetch("/api/domains/routes"),
      apiFetch("/api/nodes").catch(() => ({ nodes: [] }))
    ]);
    domainBaseName = routesRes.domain || "akshatsahay.in";
    if (domainBadge) domainBadge.textContent = domainBaseName;
    if (syncBadge) {
      if (routesRes.cf_configured) {
        syncBadge.textContent = "Cloudflare API Connected";
        syncBadge.className = "badge badge-success mono";
      } else {
        syncBadge.textContent = "Wildcard / Local Router";
        syncBadge.className = "badge badge-secondary mono";
      }
    }
    const suffixEl = document.getElementById("domain-subdomain-suffix");
    if (suffixEl) suffixEl.textContent = `.${domainBaseName}`;
    const prefixEl = document.getElementById("domain-path-prefix");
    if (prefixEl) prefixEl.textContent = `${domainBaseName}/`;

    if (nodeSelect) {
      const nodes = Array.isArray(nodesRes) ? nodesRes : (nodesRes.nodes || []);
      let opts = '<option value="local">Local Node (127.0.0.1)</option>';
      nodes.forEach(n => {
        const nid = n.node_id || n.id || n.name;
        const label = n.name ? `${n.name} (${n.tailscale_ip || n.ip || nid})` : nid;
        if (nid) opts += `<option value="${escapeHtml(nid)}">${escapeHtml(label)}</option>`;
      });
      nodeSelect.innerHTML = opts;
    }

    const routes = routesRes.routes || [];
    if (!tbody) return;
    if (routes.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="cell-muted mono">No custom domain routes yet. Click "+ Add Route" to create one.</td></tr>';
      return;
    }
    tbody.innerHTML = routes.map(r => {
      const url = r.public_url || `https://${r.host}${r.path === "/" ? "" : r.path}`;
      const typeLabel = r.mode === "subdomain" ? "Subdomain" : "Path";
      const targetLabel = r.target_type === "redirect"
        ? `Redirect -> ${r.redirect_url}`
        : r.target_type === "proxy_url"
          ? `Proxy -> ${r.redirect_url}`
          : `${r.target_node || "local"}:${r.target_port}`;
      const accessLabel = r.access === "cloudflare" ? "Cloudflare Access" : "Public";
      const statusHtml = r.enabled
        ? '<span class="badge badge-success mono">ACTIVE</span>'
        : '<span class="badge badge-secondary mono">DISABLED</span>';
      return `
        <tr>
          <td class="mono"><a href="${escapeHtml(url)}" target="_blank" rel="noopener" style="color: var(--accent, #58a6ff);">${escapeHtml(url)}</a></td>
          <td class="mono">${typeLabel}</td>
          <td class="mono">${escapeHtml(targetLabel)}</td>
          <td class="mono">${accessLabel}</td>
          <td>${statusHtml}</td>
          <td class="mono" style="white-space: nowrap;">
            <button class="btn btn-sm" onclick="toggleDomainRoute('${escapeHtml(r.route_id)}')">${r.enabled ? "Disable" : "Enable"}</button>
            <button class="btn btn-sm btn-danger" onclick="deleteDomainRoute('${escapeHtml(r.route_id)}')">Delete</button>
          </td>
        </tr>`;
    }).join("");
  } catch (err) {
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" class="cell-muted mono">Failed loading routes: ${escapeHtml(err.message)}</td></tr>`;
    }
  }
}

window.onDomainModeChange = function() {
  const mode = document.getElementById("domain-route-mode")?.value || "subdomain";
  const subRow = document.getElementById("domain-subdomain-row");
  const pathRow = document.getElementById("domain-path-row");
  if (subRow) subRow.style.display = mode === "subdomain" ? "block" : "none";
  if (pathRow) pathRow.style.display = mode === "path" ? "block" : "none";
};

window.onDomainTargetTypeChange = function() {
  const t = document.getElementById("domain-target-type")?.value || "node_port";
  const isUrl = (t === "redirect" || t === "proxy_url");
  const portRow = document.getElementById("domain-port-row");
  const redirRow = document.getElementById("domain-redirect-row");
  if (portRow) portRow.style.display = isUrl ? "none" : "block";
  if (redirRow) redirRow.style.display = isUrl ? "block" : "none";
};

window.openAddDomainModal = function() {
  const m = document.getElementById("domain-add-modal");
  if (m) m.style.display = "flex";
  onDomainModeChange();
  onDomainTargetTypeChange();
};

window.closeAddDomainModal = function() {
  const m = document.getElementById("domain-add-modal");
  if (m) m.style.display = "none";
};

window.submitAddDomainRoute = async function() {
  const errEl = document.getElementById("domain-add-error");
  if (errEl) errEl.style.display = "none";
  const mode = document.getElementById("domain-route-mode")?.value || "subdomain";
  const targetType = document.getElementById("domain-target-type")?.value || "node_port";
  const payload = {
    mode,
    subdomain: document.getElementById("domain-subdomain-input")?.value?.trim() || "",
    path: document.getElementById("domain-path-input")?.value?.trim() || "",
    target_type: targetType,
    target_node: document.getElementById("domain-route-node")?.value || "local",
    target_port: Number(document.getElementById("domain-route-port")?.value || 0),
    redirect_url: document.getElementById("domain-redirect-url")?.value?.trim() || "",
    access: document.getElementById("domain-route-access")?.value || "public"
  };
  try {
    const res = await apiFetch("/api/domains/routes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.success) throw new Error(res.error || "Failed to add route");
    closeAddDomainModal();
    await loadDomains();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message;
      errEl.style.display = "block";
    }
  }
};

window.toggleDomainRoute = async function(routeId) {
  await apiFetch("/api/domains/routes/toggle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ route_id: routeId })
  });
  await loadDomains();
};

window.deleteDomainRoute = async function(routeId) {
  await apiFetch("/api/domains/routes/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ route_id: routeId })
  });
  await loadDomains();
};

window.openCloudflareConfigModal = function() {
  const m = document.getElementById("domain-cf-modal");
  if (m) m.style.display = "flex";
};

window.closeCloudflareConfigModal = function() {
  const m = document.getElementById("domain-cf-modal");
  if (m) m.style.display = "none";
};

window.submitCloudflareConfig = async function() {
  const payload = {
    api_token: document.getElementById("cf-api-token-input")?.value?.trim() || "",
    zone_id: document.getElementById("cf-zone-id-input")?.value?.trim() || "",
    tunnel_id: document.getElementById("cf-tunnel-id-input")?.value?.trim() || ""
  };
  await apiFetch("/api/domains/cloudflare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  closeCloudflareConfigModal();
  await loadDomains();
};
