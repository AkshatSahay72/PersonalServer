// PersonalServer Storage v2 Enhancements
// Modular layer over storage.js:
// - Quick Access views: Home, Recent, Pinned, Shared links (expiry & revoke), Large files, Trash (restore), App Storage, + Add shortcut
// - Nodes drive cards with free space, usage bar, greyed offline + last_seen
// - App Storage expandable rows, read-only folder browser, per-node totals, leftover cleanup
// - Bulk selection bar (long-press on mobile, checkbox/shift on desktop)
// - Holding node(s) + 2-copy replication toggle in Properties panel
// - Mobile (<768px) drawer, "This PC" start screen, bottom command bar
// - PWA service worker registration

(function () {
  "use strict";

  let currentQA = "home";
  let selectedPaths = new Set();
  let cachedPins = [];
  let cachedShortcuts = [];
  let longPressTimer = null;

  function esc(str) {
    if (typeof escapeHtml === "function") return escapeHtml(String(str ?? ""));
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtBytes(b) {
    if (typeof formatBytes === "function") return formatBytes(Number(b || 0));
    const n = Number(b || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }

  function fmtDate(val) {
    if (!val) return "—";
    try {
      if (typeof formatDateIST === "function") return formatDateIST(val);
      return new Date(val).toLocaleString();
    } catch {
      return String(val);
    }
  }

  function nodeParam() {
    const clean = (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "";
    return clean ? `&node=${encodeURIComponent(clean)}` : "";
  }

  function nodeQueryOnly() {
    const clean = (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "";
    return clean ? `?node=${encodeURIComponent(clean)}` : "";
  }

  function isMobile() {
    return window.innerWidth < 768;
  }

  function parseUsagePct(storageObj) {
    if (!storageObj) return 0;
    const raw = String(storageObj.used_percent || storageObj.percent || "").replace("%", "").trim();
    const num = parseFloat(raw);
    return Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : 0;
  }

  // =========================================================================
  // 1. Mobile Drawer
  // =========================================================================
  window.toggleStorageDrawer = function () {
    const sb = document.getElementById("storage-sidebar");
    const bd = document.getElementById("storage-drawer-backdrop");
    if (!sb) return;
    const willOpen = !sb.classList.contains("open");
    sb.classList.toggle("open", willOpen);
    if (bd) bd.classList.toggle("active", willOpen);
  };

  window.closeStorageDrawer = function () {
    document.getElementById("storage-sidebar")?.classList.remove("open");
    document.getElementById("storage-drawer-backdrop")?.classList.remove("active");
  };

  // =========================================================================
  // 2. Custom Shortcuts & Pins
  // =========================================================================
  async function loadQuickAccessMeta() {
    try {
      const [pinsRes, scRes] = await Promise.allSettled([
        apiFetch("/storage/pins"),
        apiFetch("/storage/shortcuts")
      ]);
      cachedPins = (pinsRes.status === "fulfilled" && Array.isArray(pinsRes.value?.pins)) ? pinsRes.value.pins : [];
      cachedShortcuts = (scRes.status === "fulfilled" && Array.isArray(scRes.value?.shortcuts)) ? scRes.value.shortcuts : [];
    } catch {
      cachedPins = [];
      cachedShortcuts = [];
    }
    renderCustomShortcuts();
  }

  function renderCustomShortcuts() {
    const host = document.getElementById("storage-custom-shortcuts");
    if (!host) return;
    host.innerHTML = cachedShortcuts.map(sc => `
      <div class="explorer-custom-shortcut-row">
        <a href="javascript:void(0)" class="explorer-shortcut" onclick="openCustomShortcut('${esc(sc.path || "")}', '${esc(sc.node_id || "")}')">
          <span class="shortcut-glyph mono">◆</span>
          <span>${esc(sc.label || sc.path || "Shortcut")}</span>
        </a>
        <button type="button" class="explorer-shortcut-del" title="Remove shortcut" onclick="removeCustomShortcut('${esc(sc.id)}')">×</button>
      </div>
    `).join("");
  }

  window.openCustomShortcut = function (path, nodeId) {
    closeStorageDrawer();
    if (nodeId) selectedStorageNode = nodeId;
    openQuickAccess("home", path || "");
  };

  window.promptAddShortcut = async function () {
    const label = await showCustomPrompt({
      title: "Add Quick Access Shortcut",
      label: "Shortcut label",
      placeholder: "e.g. Photos",
      confirmText: "Next"
    });
    if (!label) return;
    const relPath = await showCustomPrompt({
      title: "Add Quick Access Shortcut",
      label: "Folder path inside storage",
      initialValue: currentPath || "",
      placeholder: "e.g. Media/Photos",
      confirmText: "Save"
    });
    if (relPath === null || relPath === undefined) return;
    try {
      await apiFetch("/storage/shortcuts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim(),
          path: relPath.trim(),
          node_id: (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : ""
        })
      });
      await loadQuickAccessMeta();
    } catch (err) {
      showCustomAlert({ title: "Shortcut Failed", message: err.message, isError: true });
    }
  };

  window.removeCustomShortcut = async function (id) {
    try {
      await apiFetch(`/storage/shortcuts?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadQuickAccessMeta();
    } catch (err) {
      showCustomAlert({ title: "Remove Failed", message: err.message, isError: true });
    }
  };

  window.togglePinItem = async function (relPath, isDir, alreadyPinned) {
    try {
      if (alreadyPinned) {
        await apiFetch(`/storage/pins?path=${encodeURIComponent(relPath)}`, { method: "DELETE" });
      } else {
        await apiFetch("/storage/pins", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: relPath,
            is_dir: !!isDir,
            node_id: (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : ""
          })
        });
      }
      await loadQuickAccessMeta();
      if (currentQA === "pinned") renderPinnedView();
    } catch (err) {
      showCustomAlert({ title: "Pin Failed", message: err.message, isError: true });
    }
  };

  // =========================================================================
  // 3. Simplified Quick Access metadata (Nodes list removed from Storage sidebar)
  // =========================================================================
  const origLoadStorageNodes = window.loadStorageNodes;
  window.loadStorageNodes = async function () {
    if (typeof origLoadStorageNodes === "function") {
      await origLoadStorageNodes();
    }
    await loadQuickAccessMeta();
    renderMobileStartScreen();
  };

  function renderMobileStartScreen() {
    const startEl = document.getElementById("storage-mobile-start");
    if (!startEl) return;
    const showStart = isMobile() && currentQA === "home" && !currentPath;
    if (!showStart) {
      startEl.style.display = "none";
      return;
    }
    const tiles = [
      { id: "recent", glyph: "◷", label: "Recent" },
      { id: "pinned", glyph: "★", label: "Pinned" },
      { id: "shares", glyph: "⇄", label: "Shared links" },
      { id: "trash", glyph: "⌫", label: "Trash" },
    ];

    startEl.innerHTML = `
      <div class="mobile-start-section">
        <div class="explorer-section-title">QUICK ACCESS</div>
        <div class="mobile-qa-grid">
          ${tiles.map(t => `
            <button type="button" class="mobile-qa-tile" onclick="openQuickAccess('${t.id}')">
              <span class="mobile-qa-glyph mono">${t.glyph}</span>
              <span>${t.label}</span>
            </button>
          `).join("")}
        </div>
      </div>
      <div class="explorer-section-title" style="margin-top:8px;">FILES IN HOME</div>
    `;
    startEl.style.display = "block";
  }

  // =========================================================================
  // 4. Quick Access Dispatcher
  // =========================================================================
  function setActiveQA(qa) {
    currentQA = qa;
    document.querySelectorAll("#storage-quick-access-nav .explorer-shortcut[data-qa]").forEach(el => {
      el.classList.toggle("active", el.getAttribute("data-qa") === qa);
    });
  }

  window.openQuickAccess = function (qa, homePath = "") {
    closeStorageDrawer();
    setActiveQA(qa);
    clearStorageSelection();
    const qaPanel = document.getElementById("storage-qa-panel");
    const tableWrap = document.getElementById("storage-table-wrap");
    const startEl = document.getElementById("storage-mobile-start");

    if (qa === "home") {
      if (qaPanel) qaPanel.style.display = "none";
      if (tableWrap) tableWrap.style.display = "block";
      if (typeof loadStorage === "function") {
        loadStorage(homePath, selectedStorageNode, true).then(() => renderMobileStartScreen());
      }
      return;
    }

    if (startEl) startEl.style.display = "none";
    if (tableWrap) tableWrap.style.display = "none";
    if (qaPanel) {
      qaPanel.style.display = "block";
      qaPanel.innerHTML = `<div class="cell-muted mono" style="padding:20px;">Loading ${esc(qa)}...</div>`;
    }

    if (qa === "recent") renderRecentView();
    else if (qa === "pinned") renderPinnedView();
    else if (qa === "shares") renderSharesView();
    else if (qa === "large") renderLargeFilesView();
    else if (qa === "trash") renderTrashView();
    else if (qa === "apps") renderAppStorageView(false);
  };

  async function renderRecentView() {
    const qaPanel = document.getElementById("storage-qa-panel");
    try {
      const data = await apiFetch(`/storage/recent${nodeQueryOnly()}`);
      const items = data.items || [];
      if (!items.length) {
        qaPanel.innerHTML = `<div class="storage-empty-state"><span class="storage-empty-icon">◷</span><span class="storage-empty-title">No recent files yet.</span></div>`;
        return;
      }
      qaPanel.innerHTML = `
        <div class="qa-header"><span class="qa-title">Recent Files</span><span class="cell-muted mono">${items.length} items</span></div>
        <div class="qa-list">
          ${items.map(it => `
            <div class="qa-row" onclick="openPreviewModal('${esc(it.path)}')">
              <span class="file-icon">${typeof getFileIcon === "function" ? getFileIcon(it.name, false) : "📄"}</span>
              <div class="qa-row-main">
                <div class="mono qa-row-title">${esc(it.name)}</div>
                <div class="cell-muted mono qa-row-sub">${esc(it.path)} · ${fmtBytes(it.size_bytes)} · ${fmtDate(it.modified * 1000)}</div>
              </div>
              <button type="button" class="btn btn-sm" onclick="event.stopPropagation(); togglePinItem('${esc(it.path)}', false, ${cachedPins.some(p => p.path === it.path)})">${cachedPins.some(p => p.path === it.path) ? "Unpin" : "Pin"}</button>
            </div>
          `).join("")}
        </div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Failed to load recent files: ${esc(err.message)}</div>`;
    }
  }

  async function renderPinnedView() {
    const qaPanel = document.getElementById("storage-qa-panel");
    await loadQuickAccessMeta();
    if (!cachedPins.length) {
      qaPanel.innerHTML = `<div class="storage-empty-state"><span class="storage-empty-icon">★</span><span class="storage-empty-title">No pinned items yet.</span><span class="cell-muted">Pin files or folders from any row menu to access them quickly.</span></div>`;
      return;
    }
    qaPanel.innerHTML = `
      <div class="qa-header"><span class="qa-title">Pinned</span><span class="cell-muted mono">${cachedPins.length} items</span></div>
      <div class="qa-list">
        ${cachedPins.map(p => `
          <div class="qa-row" onclick="${p.is_dir ? `openQuickAccess('home', '${esc(p.path)}')` : `openPreviewModal('${esc(p.path)}')`}">
            <span class="file-icon">${p.is_dir ? "📁" : "★"}</span>
            <div class="qa-row-main">
              <div class="mono qa-row-title">${esc(p.label || p.path)}</div>
              <div class="cell-muted mono qa-row-sub">${esc(p.path)}${p.node_id ? " · " + esc(p.node_id) : ""}</div>
            </div>
            <button type="button" class="btn btn-sm" onclick="event.stopPropagation(); togglePinItem('${esc(p.path)}', ${!!p.is_dir}, true)">Unpin</button>
          </div>
        `).join("")}
      </div>
    `;
  }

  async function renderSharesView() {
    const qaPanel = document.getElementById("storage-qa-panel");
    try {
      const data = await apiFetch("/storage/shares");
      const shares = data.shares || [];
      if (!shares.length) {
        qaPanel.innerHTML = `<div class="storage-empty-state"><span class="storage-empty-icon">⇄</span><span class="storage-empty-title">No active shared links.</span></div>`;
        return;
      }
      qaPanel.innerHTML = `
        <div class="qa-header"><span class="qa-title">Shared Links</span><span class="cell-muted mono">${shares.length} active</span></div>
        <div class="qa-list">
          ${shares.map(s => `
            <div class="qa-row">
              <span class="file-icon">${s.is_dir ? "📁" : "⇄"}</span>
              <div class="qa-row-main">
                <div class="mono qa-row-title">${esc(s.filename || s.path)} ${s.expired ? `<span class="badge badge-danger">Expired</span>` : ""} ${s.pin_protected ? `<span class="badge badge-secondary">PIN</span>` : ""}</div>
                <div class="cell-muted mono qa-row-sub">${esc(s.path)} · Expires: ${s.expires_at ? esc(fmtDate(s.expires_at)) : "Never"}</div>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" onclick="promptShareExpiry('${esc(s.share_id)}', '${esc(s.expires_at || "")}')">Expiry</button>
                <button type="button" class="btn btn-sm btn-danger" onclick="revokeShareFromList('${esc(s.share_id)}')">Revoke</button>
              </div>
            </div>
          `).join("")}
        </div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Failed to load shares: ${esc(err.message)}</div>`;
    }
  }

  window.promptShareExpiry = async function (shareId, currentVal) {
    const val = await showCustomPrompt({
      title: "Set Share Expiry",
      label: "ISO date/time (e.g. 2027-01-01T00:00:00Z, or blank for Never)",
      initialValue: currentVal || "",
      confirmText: "Save"
    });
    if (val === null || val === undefined) return;
    try {
      await apiFetch("/storage/share/expiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ share_id: shareId, expires_at: val.trim() })
      });
      renderSharesView();
    } catch (err) {
      showCustomAlert({ title: "Expiry Failed", message: err.message, isError: true });
    }
  };

  window.revokeShareFromList = async function (shareId) {
    const ok = await showCustomConfirm({
      title: "Revoke Share Link",
      message: "Revoke this public share link immediately?",
      confirmText: "Revoke",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch(`/storage/share?share_id=${encodeURIComponent(shareId)}`, { method: "DELETE" });
      renderSharesView();
    } catch (err) {
      showCustomAlert({ title: "Revoke Failed", message: err.message, isError: true });
    }
  };

  async function renderLargeFilesView() {
    const qaPanel = document.getElementById("storage-qa-panel");
    try {
      const data = await apiFetch(`/storage/large${nodeQueryOnly()}`);
      const items = data.items || [];
      if (!items.length) {
        qaPanel.innerHTML = `<div class="storage-empty-state"><span class="storage-empty-icon">▲</span><span class="storage-empty-title">No files found.</span></div>`;
        return;
      }
      qaPanel.innerHTML = `
        <div class="qa-header"><span class="qa-title">Large Files</span><span class="cell-muted mono">Top ${items.length} by size</span></div>
        <div class="qa-list">
          ${items.map(it => `
            <div class="qa-row" onclick="openPreviewModal('${esc(it.path)}')">
              <span class="file-icon">${typeof getFileIcon === "function" ? getFileIcon(it.name, false) : "📄"}</span>
              <div class="qa-row-main">
                <div class="mono qa-row-title">${esc(it.name)}</div>
                <div class="cell-muted mono qa-row-sub">${esc(it.path)} · ${fmtDate(it.modified * 1000)}</div>
              </div>
              <span class="mono" style="font-weight:600;">${fmtBytes(it.size_bytes)}</span>
            </div>
          `).join("")}
        </div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Failed to load large files: ${esc(err.message)}</div>`;
    }
  }

  async function renderTrashView() {
    const qaPanel = document.getElementById("storage-qa-panel");
    try {
      const data = await apiFetch(`/storage/trash${nodeQueryOnly()}`);
      const items = data.items || [];
      if (!items.length) {
        qaPanel.innerHTML = `<div class="storage-empty-state"><span class="storage-empty-icon">⌫</span><span class="storage-empty-title">Trash is empty.</span></div>`;
        return;
      }
      qaPanel.innerHTML = `
        <div class="qa-header">
          <span class="qa-title">Trash (${items.length})</span>
          <button type="button" class="btn btn-sm btn-danger" onclick="emptyStorageTrash()">Empty Trash</button>
        </div>
        <div class="qa-list">
          ${items.map(it => `
            <div class="qa-row">
              <span class="file-icon">${it.is_dir ? "📁" : "📄"}</span>
              <div class="qa-row-main">
                <div class="mono qa-row-title">${esc(it.name)}</div>
                <div class="cell-muted mono qa-row-sub">From: ${esc(it.original_path)} · ${fmtBytes(it.size_bytes)} · Deleted ${fmtDate(it.deleted_at)}</div>
              </div>
              <div style="display:flex; gap:6px;">
                <button type="button" class="btn btn-sm btn-primary" onclick="restoreTrashItem('${esc(it.trash_id)}')">Restore</button>
                <button type="button" class="btn btn-sm btn-danger" onclick="purgeTrashItem('${esc(it.trash_id)}', '${esc(it.name)}')">Delete</button>
              </div>
            </div>
          `).join("")}
        </div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Failed to load Trash: ${esc(err.message)}</div>`;
    }
  }

  window.restoreTrashItem = async function (trashId) {
    try {
      await apiFetch(`/storage/trash/restore${nodeQueryOnly()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trash_id: trashId })
      });
      renderTrashView();
    } catch (err) {
      showCustomAlert({ title: "Restore Failed", message: err.message, isError: true });
    }
  };

  window.purgeTrashItem = async function (trashId, name) {
    const ok = await showCustomConfirm({
      title: "Delete Permanently",
      message: `Permanently delete "${name}"? This cannot be undone.`,
      confirmText: "Delete Forever",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch(`/storage/trash?trash_id=${encodeURIComponent(trashId)}${nodeParam()}`, { method: "DELETE" });
      renderTrashView();
    } catch (err) {
      showCustomAlert({ title: "Purge Failed", message: err.message, isError: true });
    }
  };

  window.emptyStorageTrash = async function () {
    const ok = await showCustomConfirm({
      title: "Empty Trash",
      message: "Permanently delete all items in Trash? This cannot be undone.",
      confirmText: "Empty Trash",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch(`/storage/trash${nodeQueryOnly()}`, { method: "DELETE" });
      renderTrashView();
    } catch (err) {
      showCustomAlert({ title: "Empty Failed", message: err.message, isError: true });
    }
  };

  // =========================================================================
  // 5. App Storage (ONLY inside Quick Access, NEVER in Home)
  // =========================================================================
  async function renderAppStorageView(forceRefresh) {
    const qaPanel = document.getElementById("storage-qa-panel");
    try {
      const qs = `?refresh=${forceRefresh ? "1" : "0"}${nodeParam()}`;
      const data = await apiFetch(`/storage/apps${qs}`);
      const items = data.items || [];
      const totals = data.per_node_totals || [];

      const totalsHtml = totals.map(t => `
        <div class="app-storage-total-card mono">
          <strong>${esc(t.node_name || t.node_id)}</strong>
          <span>${esc(t.size_human)}</span>
          <span class="cell-muted">${t.items} item${t.items === 1 ? "" : "s"}${t.leftovers ? ` · ${t.leftovers} leftover` : ""}</span>
        </div>
      `).join("");

      const rowsHtml = items.length ? items.map((e, idx) => {
        const s = e.sections || {};
        return `
          <div class="app-storage-item ${e.is_leftover ? "is-leftover" : ""}">
            <div class="app-storage-row" onclick="toggleAppStorageExpand(${idx})">
              <div class="app-storage-main">
                <div class="mono" style="font-weight:600;">${esc(e.name)} ${e.is_leftover ? `<span class="badge badge-danger">Leftover</span>` : ""}</div>
                <div class="cell-muted mono" style="font-size:11px;">${esc(e.type)} · ${esc(e.node_name || e.node)} · ${esc(e.storage_path)}</div>
              </div>
              <div class="app-storage-metrics mono">
                <span>${esc(e.size_human)}</span>
                <span class="cell-muted">${esc(e.status)}</span>
              </div>
            </div>
            <div class="app-storage-details" id="app-st-detail-${idx}" style="display:none;">
              <div class="detail-grid mono">
                <div class="detail-item"><span class="detail-label">Source Code</span><span class="detail-value">${s.source_code?.exists ? `${esc(s.source_code.path)} (${fmtBytes(s.source_code.size_bytes)})` : "None"}</span></div>
                <div class="detail-item"><span class="detail-label">Container Image</span><span class="detail-value">${esc(s.container_image?.ref || "None")}</span></div>
                <div class="detail-item"><span class="detail-label">Volumes</span><span class="detail-value">${s.volumes?.exists ? `${esc(s.volumes.path)} (${fmtBytes(s.volumes.size_bytes)})` : "None"}</span></div>
                <div class="detail-item"><span class="detail-label">Database Data</span><span class="detail-value">${s.database_data?.exists ? `${esc(s.database_data.path)} (${fmtBytes(s.database_data.size_bytes)})` : "None"}</span></div>
                <div class="detail-item"><span class="detail-label">Logs</span><span class="detail-value">${s.logs?.exists ? `${esc(s.logs.path)} (${fmtBytes(s.logs.size_bytes)})` : "None"}</span></div>
                <div class="detail-item"><span class="detail-label">Old Deployments</span><span class="detail-value">${s.old_deployments?.count || 0}</span></div>
                <div class="detail-item"><span class="detail-label">Last Write</span><span class="detail-value">${fmtDate(e.last_write)}</span></div>
              </div>
              <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" onclick="browseAppFolderReadOnly('${esc(e.storage_path)}')">Open Folder (Read-Only)</button>
                ${e.is_leftover ? `<button type="button" class="btn btn-sm btn-danger" onclick="cleanupAppLeftover('${esc(e.id)}', '${esc(e.name)}')">Clean Up Leftover</button>` : ""}
              </div>
            </div>
          </div>
        `;
      }).join("") : `<div class="cell-muted mono" style="padding:18px;">No app, container, or database storage records found on this node.</div>`;

      qaPanel.innerHTML = `
        <div class="qa-header">
          <div>
            <span class="qa-title">App Storage</span>
            <span class="cell-muted mono" style="margin-left:8px; font-size:11px;">Cached · TTL ${data.cache_ttl_sec || 120}s</span>
          </div>
          <button type="button" class="btn btn-sm" onclick="window._refreshAppStorage()">⟳ Refresh Sizes</button>
        </div>
        ${totalsHtml ? `<div class="app-storage-totals">${totalsHtml}</div>` : ""}
        <div class="app-storage-list">${rowsHtml}</div>
        <div id="app-storage-ro-browser" style="display:none; margin-top:12px;"></div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Failed to load App Storage: ${esc(err.message)}</div>`;
    }
  }

  window._refreshAppStorage = function () {
    renderAppStorageView(true);
  };

  window.toggleAppStorageExpand = function (idx) {
    const el = document.getElementById(`app-st-detail-${idx}`);
    if (el) el.style.display = (el.style.display === "none") ? "block" : "none";
  };

  window.browseAppFolderReadOnly = async function (folderPath) {
    const host = document.getElementById("app-storage-ro-browser");
    if (!host) return;
    host.style.display = "block";
    host.innerHTML = `<div class="cell-muted mono" style="padding:12px;">Loading read-only folder...</div>`;
    try {
      const data = await apiFetch(`/storage/apps/browse?path=${encodeURIComponent(folderPath)}${nodeParam()}`);
      const items = data.items || [];
      host.innerHTML = `
        <div class="qa-header">
          <span class="mono" style="font-size:12px;">🔒 Read-Only: ${esc(data.path)}</span>
          <button type="button" class="btn btn-sm" onclick="document.getElementById('app-storage-ro-browser').style.display='none'">Close</button>
        </div>
        <div class="qa-list">
          ${items.length ? items.map(it => `
            <div class="qa-row" ${it.is_dir ? `onclick="browseAppFolderReadOnly('${esc(data.path + "/" + it.name)}')"` : ""}>
              <span class="file-icon">${it.is_dir ? "📁" : "📄"}</span>
              <div class="qa-row-main"><div class="mono qa-row-title">${esc(it.name)}</div></div>
              <span class="mono cell-muted">${it.is_dir ? "Folder" : fmtBytes(it.size_bytes)}</span>
            </div>
          `).join("") : `<div class="cell-muted mono" style="padding:12px;">Empty folder.</div>`}
        </div>
      `;
    } catch (err) {
      host.innerHTML = `<div class="qa-error mono">Cannot open folder: ${esc(err.message)}</div>`;
    }
  };

  window.cleanupAppLeftover = async function (id, name) {
    const ok = await showCustomConfirm({
      title: "Clean Up Leftover Data",
      message: `Remove orphaned/leftover storage for "${name}"?\nActive apps and databases are never touched.`,
      confirmText: "Clean Up",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch("/storage/apps/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, confirmed: true })
      });
      renderAppStorageView(true);
    } catch (err) {
      showCustomAlert({ title: "Cleanup Failed", message: err.message, isError: true });
    }
  };

  // =========================================================================
  // 6. Bulk Selection (long-press on mobile)
  // =========================================================================
  function updateBulkBar() {
    const bar = document.getElementById("storage-bulk-bar");
    const cnt = document.getElementById("storage-bulk-count");
    if (!bar || !cnt) return;
    if (selectedPaths.size > 0) {
      bar.style.display = "flex";
      cnt.textContent = `${selectedPaths.size} selected`;
    } else {
      bar.style.display = "none";
    }
  }

  window.clearStorageSelection = function () {
    selectedPaths.clear();
    document.querySelectorAll(".explorer-row.bulk-selected").forEach(tr => tr.classList.remove("bulk-selected"));
    updateBulkBar();
  };

  window.bulkPinSelected = async function (pin) {
    if (!selectedPaths.size) return;
    try {
      await apiFetch("/storage/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: pin ? "pin" : "unpin",
          paths: Array.from(selectedPaths),
          node_id: (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : ""
        })
      });
      clearStorageSelection();
      await loadQuickAccessMeta();
    } catch (err) {
      showCustomAlert({ title: "Bulk Action Failed", message: err.message, isError: true });
    }
  };

  window.bulkDeleteSelected = async function () {
    if (!selectedPaths.size) return;
    const ok = await showCustomConfirm({
      title: `Move ${selectedPaths.size} item(s) to Trash`,
      message: "Selected items will be moved to Trash and can be restored later.",
      confirmText: "Move to Trash",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch("/storage/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", paths: Array.from(selectedPaths) })
      });
      clearStorageSelection();
      if (typeof loadStorage === "function") loadStorage(currentPath, selectedStorageNode, false);
    } catch (err) {
      showCustomAlert({ title: "Bulk Delete Failed", message: err.message, isError: true });
    }
  };

  // Attach long-press multi-select listener on explorer table
  document.addEventListener("pointerdown", (e) => {
    const row = e.target.closest("#storage-tbody .explorer-row");
    if (!row || e.target.closest("button, a")) return;
    longPressTimer = setTimeout(() => {
      const btn = row.querySelector("[data-path]");
      const raw = btn ? decodeURIComponent(btn.getAttribute("data-path") || "") : "";
      if (!raw) return;
      if (selectedPaths.has(raw)) {
        selectedPaths.delete(raw);
        row.classList.remove("bulk-selected");
      } else {
        selectedPaths.add(raw);
        row.classList.add("bulk-selected");
      }
      updateBulkBar();
    }, 500);
  });
  ["pointerup", "pointercancel", "pointermove"].forEach(ev => {
    document.addEventListener(ev, () => {
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    });
  });

  // =========================================================================
  // 7. Properties Panel Enhancement: Holding Node(s) + 2-Copy Replication Toggle
  // =========================================================================
  const origViewProps = window.viewStorageProperties;
  if (typeof origViewProps === "function") {
    window.viewStorageProperties = function (itemRelPath, isDir, nodeOverride = "") {
      origViewProps(itemRelPath, isDir, nodeOverride);
      const grid = document.getElementById("storage-props-grid");
      if (!grid) return;
      const isPinned = cachedPins.some(p => p.path === itemRelPath);
      const extrasId = "storage-props-v2-extras";
      document.getElementById(extrasId)?.remove();
      const wrap = document.createElement("div");
      wrap.id = extrasId;
      wrap.className = "detail-item";
      wrap.style.gridColumn = "1 / -1";
      wrap.innerHTML = `<span class="detail-label">Cluster Copies & Quick Access</span><span class="detail-value mono">Checking replicas...</span>`;
      grid.appendChild(wrap);

      const cleanNode = (nodeOverride && nodeOverride !== "auto") ? nodeOverride : "";
      const repQuery = cleanNode
        ? `/storage/replicas?path=${encodeURIComponent(itemRelPath)}&node=${encodeURIComponent(cleanNode)}`
        : `/storage/replicas?path=${encodeURIComponent(itemRelPath)}`;
      const moveRowId = "storage-props-relocate-row";
      document.getElementById(moveRowId)?.remove();
      const targetOptions = (cachedStorageNodes || [])
        .filter(n => {
          const nid = n.node_id || n.name;
          return nid !== cleanNode && n.name !== cleanNode
            && nid !== "server-v2334-a531"
            && (n.status || "").toUpperCase() === "ONLINE"
            && n.storage_supported !== false;
        })
        .map(n => {
          const nid = n.node_id || n.name;
          const free = n.storage?.available ? ` (${esc(n.storage.available)} free)` : "";
          return `<option value="${esc(nid)}">${esc(n.name || nid)}${free}</option>`;
        }).join("");
      const moveRow = document.createElement("div");
      moveRow.id = moveRowId;
      moveRow.className = "detail-item";
      moveRow.style.gridColumn = "1 / -1";
      moveRow.innerHTML = targetOptions
        ? `<span class="detail-label">Change Node</span>
           <span class="detail-value mono" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
             <select id="props-relocate-node-select" class="form-input form-input-sm mono" style="width:auto; min-width:170px; padding:3px 8px;">${targetOptions}</select>
             <button type="button" class="btn btn-sm btn-primary" id="props-relocate-btn" onclick="relocateItemToNode('${esc(itemRelPath)}', '${esc(cleanNode)}', ${!!isDir})">Move to Node</button>
           </span>`
        : `<span class="detail-label">Change Node</span><span class="detail-value mono cell-muted">No other online storage node available</span>`;
      grid.appendChild(moveRow);

      apiFetch(repQuery).then(res => {
        const holders = (res.holders || []).map(h => `${h.name || h.node_id}${h.replicated ? " (replica)" : ""}`).join(", ") || "Unavailable";
        const repOn = !!res.replicated;
        wrap.innerHTML = `
          <span class="detail-label">Held on node(s)</span>
          <span class="detail-value mono" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <span>${esc(holders)}</span>
            <button type="button" class="btn btn-sm" onclick="togglePinItem('${esc(itemRelPath)}', ${!!isDir}, ${isPinned})">${isPinned ? "★ Unpin" : "☆ Pin"}</button>
            ${isDir ? `<button type="button" class="btn btn-sm ${repOn ? "btn-primary" : ""}" onclick="toggleFolderReplication('${esc(itemRelPath)}', ${!repOn}, '${esc(cleanNode)}')">${repOn ? "2-Copy: ON" : "Keep 2 Copies"}</button>` : ""}
          </span>
        `;
      }).catch(() => {
        wrap.innerHTML = `<span class="detail-label">Quick Access</span><span class="detail-value"><button type="button" class="btn btn-sm" onclick="togglePinItem('${esc(itemRelPath)}', ${!!isDir}, ${isPinned})">${isPinned ? "★ Unpin" : "☆ Pin"}</button></span>`;
      });
    };
  }

  window.relocateItemToNode = async function (relPath, sourceNode, isDir) {
    const sel = document.getElementById("props-relocate-node-select");
    const btn = document.getElementById("props-relocate-btn");
    const targetNode = sel?.value || "";
    if (!targetNode) return;
    const dstObj = (cachedStorageNodes || []).find(n => (n.node_id || n.name) === targetNode);
    const dstLabel = dstObj ? (dstObj.name || targetNode) : targetNode;
    const confirmed = await showCustomConfirm({
      title: `Move ${isDir ? "Folder" : "File"} to Another Node`,
      message: `Move "${relPath}" to ${dstLabel}?\n\nAll files are verified on ${dstLabel} before removing the original copy.`,
      confirmText: "Move",
      isDanger: false
    });
    if (!confirmed) return;
    if (btn) { btn.disabled = true; btn.textContent = "Moving..."; }
    try {
      const res = await apiFetch("/storage/relocate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath, source_node: sourceNode, target_node: targetNode })
      });
      await loadStorage(currentPath, null, false);
      if (typeof window.viewStorageProperties === "function") {
        window.viewStorageProperties(relPath, isDir, res.to_node || targetNode);
      }
    } catch (err) {
      showCustomAlert({ title: "Move to Node Failed", message: err.message, isError: true });
      if (btn) { btn.disabled = false; btn.textContent = "Move to Node"; }
    }
  };

  window.toggleFolderReplication = async function (relPath, enabled, nodeOverride = "") {
    try {
      const cleanNode = (nodeOverride && nodeOverride !== "auto") ? nodeOverride : "";
      const url = cleanNode ? `/storage/replication?node=${encodeURIComponent(cleanNode)}` : "/storage/replication";
      await apiFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath, enabled: !!enabled, node: cleanNode })
      });
      if (typeof window.viewStorageProperties === "function") {
        window.viewStorageProperties(relPath, true, cleanNode);
      }
    } catch (err) {
      showCustomAlert({ title: "Replication Toggle Failed", message: err.message, isError: true });
    }
  };

  // =========================================================================
  // 8. Register PWA Service Worker
  // =========================================================================
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }

  window.addEventListener("resize", () => {
    if (document.getElementById("view-storage")?.classList.contains("active")) {
      renderMobileStartScreen();
    }
  });
})();
