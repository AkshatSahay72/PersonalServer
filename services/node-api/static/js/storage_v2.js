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
  // 3. Upgrade Nodes Drive List (online/offline, free space, usage bar)
  // =========================================================================
  const origLoadStorageNodes = window.loadStorageNodes;
  window.loadStorageNodes = async function () {
    if (typeof origLoadStorageNodes === "function") {
      await origLoadStorageNodes();
    }
    const list = document.getElementById("explorer-node-list");
    if (list && Array.isArray(cachedStorageNodes)) {
      list.innerHTML = cachedStorageNodes.map(n => {
        const isOnline = (n.status || "").toUpperCase() === "ONLINE";
        const canonicalId = n.node_id || n.name;
        const isSelected = n.name === selectedStorageNode || n.node_id === selectedStorageNode || (!selectedStorageNode && n.is_local);
        const noStorage = (n.storage_supported === false);
        const pct = parseUsagePct(n.storage);
        const lastSeen = (!isOnline && n.last_seen) ? `Last seen: ${fmtDate(n.last_seen)}` : "";
        const freeStr = (n.storage?.available && n.storage.available !== "-" && n.storage.available !== "N/A") ? String(n.storage.available).trim() : "";
        const freeMeta = isOnline ? (freeStr ? `${esc(freeStr)} free · ${pct}%` : `${pct}% used`) : `Offline${lastSeen ? " · " + esc(lastSeen) : ""}`;
      return `
          <a href="javascript:void(0)" class="explorer-node-card ${isSelected ? "active" : ""} ${!isOnline ? "node-offline" : ""} ${noStorage ? "disabled-node" : ""}" onclick="closeStorageDrawer(); openQuickAccess('home', ''); switchStorageNode('${esc(canonicalId)}')">
            <div class="explorer-node-card-head">
              <span class="${isOnline ? "text-online" : "text-offline"}" style="font-size:9px;">●</span>
              <span class="explorer-node-card-name">${esc(n.name || n.node_id)}${n.is_local ? " (Local)" : ""}</span>
            </div>
            ${noStorage
              ? `<div class="cell-muted" style="font-size:10px;">Compute only</div>`
              : `<div class="explorer-node-usage-bar"><span style="width:${pct}%"></span></div>
                 <div class="explorer-node-card-meta cell-muted">${freeMeta}</div>`
            }
          </a>
        `;
      }).join("");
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
      { id: "large", glyph: "▲", label: "Large files" },
      { id: "trash", glyph: "⌫", label: "Trash" },
      { id: "apps", glyph: "▣", label: "App Storage" },
    ];
    const nodeCards = (cachedStorageNodes || []).map(n => {
      const isOnline = (n.status || "").toUpperCase() === "ONLINE";
      const pct = parseUsagePct(n.storage);
      const freeRaw = (n.storage?.available && n.storage.available !== "-" && n.storage.available !== "N/A") ? `${esc(String(n.storage.available).trim())} free` : "";
      const cid = n.node_id || n.name;
      return `
        <button type="button" class="mobile-drive-card ${!isOnline ? "node-offline" : ""}" onclick="switchStorageNode('${esc(cid)}'); document.getElementById('storage-mobile-start').style.display='none';">
          <div class="mobile-drive-top">
            <span class="${isOnline ? "text-online" : "text-offline"}">●</span>
            <strong>${esc(n.name || cid)}</strong>
            ${freeRaw ? `<span class="cell-muted mono" style="margin-left:auto;font-size:11px;">${freeRaw}</span>` : ""}
          </div>
          <div class="explorer-node-usage-bar"><span style="width:${pct}%"></span></div>
          <div class="cell-muted mono" style="font-size:11px;">${isOnline ? `${pct}% used` : `Offline${n.last_seen ? " · " + esc(fmtDate(n.last_seen)) : ""}`}</div>
        </button>
      `;
    }).join("");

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
      <div class="mobile-start-section">
        <div class="explorer-section-title">NODES AS DRIVES</div>
        <div class="mobile-drive-list">${nodeCards}</div>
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

  function setAppStorageToolbarMode(active) {
    const actionsEl = document.getElementById("storage-actions-container");
    const nodePicker = document.querySelector(".explorer-node-picker");
    const bottomBar = document.getElementById("storage-mobile-bottom-bar");
    if (actionsEl) actionsEl.style.display = active ? "none" : "";
    if (nodePicker) nodePicker.style.display = active ? "none" : "";
    if (bottomBar) bottomBar.style.display = active ? "none" : "";
  }

  function setExplorerBreadcrumbs(parts) {
    const bc = document.getElementById("storage-breadcrumbs");
    if (!bc) return;
    bc.innerHTML = parts.map((p, i) => {
      const isLast = i === parts.length - 1;
      const sep = i > 0 ? `<span class="cell-muted">&nbsp;&gt;&nbsp;</span>` : "";
      if (isLast || !p.onclick) {
        return `${sep}<span class="crumb ${isLast ? "current" : ""}">${esc(p.label)}</span>`;
      }
      return `${sep}<span class="crumb" style="cursor:pointer;" onclick="${p.onclick}">${esc(p.label)}</span>`;
    }).join("");
  }

  function setExplorerStatusBar(leftText, rightText) {
    const left = document.getElementById("storage-footer-stats-left");
    const right = document.getElementById("storage-footer-stats-right");
    if (left && leftText !== undefined) left.textContent = leftText;
    if (right && rightText !== undefined) right.textContent = rightText;
  }

  window.openQuickAccess = function (qa, homePath = "") {
    closeStorageDrawer();
    setActiveQA(qa);
    clearStorageSelection();
    closeAppContextMenu();
    setAppStorageToolbarMode(qa === "apps");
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
  // 5. App Storage — Minimal Windows File Explorer "Details" View
  // =========================================================================
  let appStorageItems = [];
  let appStorageSortKey = "name";
  let appStorageSortDir = 1; // 1 = asc, -1 = desc
  let appStorageSelectedId = null;

  function sortAppItems(list) {
    const arr = list.slice();
    arr.sort((a, b) => {
      let av = a[appStorageSortKey];
      let bv = b[appStorageSortKey];
      if (appStorageSortKey === "size_bytes") {
        av = Number(av || 0);
        bv = Number(bv || 0);
        return (av - bv) * appStorageSortDir;
      }
      if (appStorageSortKey === "last_write") {
        av = av ? new Date(av).getTime() : 0;
        bv = bv ? new Date(bv).getTime() : 0;
        return (av - bv) * appStorageSortDir;
      }
      if (appStorageSortKey === "node") {
        av = String(a.node_name || a.node || "").toLowerCase();
        bv = String(b.node_name || b.node || "").toLowerCase();
      } else {
        av = String(av || "").toLowerCase();
        bv = String(bv || "").toLowerCase();
      }
      return av < bv ? -1 * appStorageSortDir : av > bv ? 1 * appStorageSortDir : 0;
    });
    return arr;
  }

  function sortArrow(key) {
    if (appStorageSortKey !== key) return "";
    return appStorageSortDir === 1 ? " ▲" : " ▼";
  }

  window.sortAppStorageBy = function (key) {
    if (appStorageSortKey === key) appStorageSortDir *= -1;
    else { appStorageSortKey = key; appStorageSortDir = 1; }
    drawAppStorageTable();
  };

  async function renderAppStorageView(forceRefresh) {
    const qaPanel = document.getElementById("storage-qa-panel");
    setExplorerBreadcrumbs([{ label: "App Storage" }]);
    try {
      const data = await apiFetch(`/storage/apps?refresh=${forceRefresh ? "1" : "0"}`);
      appStorageItems = data.items || [];
      if (appStorageSelectedId && !appStorageItems.some(x => x.id === appStorageSelectedId)) {
        appStorageSelectedId = null;
      }
      const totalHuman = data.total_human || fmtBytes(data.total_bytes || 0);
      setExplorerStatusBar(`${appStorageItems.length} item${appStorageItems.length === 1 ? "" : "s"} · ${totalHuman}`, "");
      drawAppStorageTable();
    } catch (err) {
      if (qaPanel) qaPanel.innerHTML = `<div class="qa-error mono">Failed to load App Storage: ${esc(err.message)}</div>`;
    }
  }

  function drawAppStorageTable() {
    const qaPanel = document.getElementById("storage-qa-panel");
    if (!qaPanel) return;
    const sorted = sortAppItems(appStorageItems);
    const sel = appStorageItems.find(x => x.id === appStorageSelectedId) || null;

    const rowsHtml = sorted.length ? sorted.map(e => {
      const isSel = e.id === appStorageSelectedId;
      const eid = esc(e.id);
      return `
        <tr class="app-dt-row ${isSel ? "selected" : ""}"
            data-app-id="${eid}"
            onclick="onAppRowClick(event, '${eid}')"
            ondblclick="openAppFolderById('${eid}')"
            oncontextmenu="openAppContextMenu(event, '${eid}')">
          <td class="app-dt-name">
            <span class="file-icon">📁</span>
            <span class="app-dt-name-text">${esc(e.name)}</span>
            ${e.is_leftover ? `<span class="app-leftover-tag">Leftover</span>` : ""}
          </td>
          <td class="mono app-dt-muted">${esc(e.status)}</td>
          <td class="app-dt-muted">${esc(e.type)}</td>
          <td class="app-dt-muted">${esc(e.node_name || e.node)}</td>
          <td class="mono app-dt-size">${esc(e.size_human)}</td>
          <td class="mono app-dt-muted">${esc(fmtDate(e.last_write))}</td>
          <td class="app-dt-menu-cell">
            <button type="button" class="app-dt-kebab" title="Actions" onclick="event.stopPropagation(); openAppContextMenu(event, '${eid}')">⋮</button>
          </td>
        </tr>
      `;
    }).join("") : `<tr><td colspan="7" class="cell-muted mono" style="padding:20px; text-align:center;">No app storage items found.</td></tr>`;

    qaPanel.innerHTML = `
      <div class="app-dt-shell ${sel ? "has-details" : ""}">
        <div class="app-dt-main">
          <div class="app-dt-toolbar">
            <span class="app-dt-title">App Storage</span>
            <button type="button" class="explorer-icon-btn app-dt-refresh" title="Refresh" aria-label="Refresh App Storage" onclick="window._refreshAppStorage()">⟳</button>
          </div>
          <div class="app-dt-table-wrap">
            <table class="data-table app-dt-table">
              <thead>
                <tr>
                  <th onclick="sortAppStorageBy('name')">Name${sortArrow("name")}</th>
                  <th onclick="sortAppStorageBy('status')">Status${sortArrow("status")}</th>
                  <th onclick="sortAppStorageBy('type')">Type${sortArrow("type")}</th>
                  <th onclick="sortAppStorageBy('node')">Node${sortArrow("node")}</th>
                  <th onclick="sortAppStorageBy('size_bytes')" style="text-align:right;">Size${sortArrow("size_bytes")}</th>
                  <th onclick="sortAppStorageBy('last_write')">Date modified${sortArrow("last_write")}</th>
                  <th style="width:32px;"></th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>
        ${sel ? renderAppDetailsPaneHtml(sel) : ""}
      </div>
    `;
  }

  function renderAppDetailsPaneHtml(e) {
    const s = e.sections || {};
    const fields = [];
    if (e.app_id) fields.push(["App ID", e.app_id, true]);
    if (e.storage_path) fields.push(["Path", e.storage_path, true, true]);
    if (e.source) fields.push(["Source", e.source, false]);
    if (s.container_image?.ref) fields.push(["Image", s.container_image.ref, true]);
    if (s.volumes?.exists && s.volumes?.path) fields.push(["Volumes", `${s.volumes.path} (${fmtBytes(s.volumes.size_bytes)})`, true]);
    if (s.database_data?.exists && s.database_data?.path) fields.push(["Database", `${s.database_data.path} (${fmtBytes(s.database_data.size_bytes)})`, true]);
    if (s.logs?.exists && s.logs?.path) fields.push(["Logs", `${s.logs.path} (${fmtBytes(s.logs.size_bytes)})`, true]);
    if (s.old_deployments?.count > 0) fields.push(["Old deployments", String(s.old_deployments.count), false]);

    const rows = fields.map(([label, val, isMono, canCopy]) => `
      <div class="app-dp-field">
        <div class="app-dp-label">${esc(label)}</div>
        <div class="app-dp-value ${isMono ? "mono" : ""}">
          <span class="app-dp-val-text">${esc(val)}</span>
          ${canCopy ? `<button type="button" class="btn btn-sm app-dp-copy" onclick="copyAppPath('${esc(val)}')">Copy</button>` : ""}
        </div>
      </div>
    `).join("");

    return `
      <aside class="app-dt-details" id="app-dt-details">
        <div class="app-dp-head">
          <div class="app-dp-head-title">
            <span class="file-icon">📁</span>
            <span>${esc(e.name)}</span>
          </div>
          <button type="button" class="explorer-icon-btn" title="Close" onclick="closeAppDetailsPane()">✕</button>
        </div>
        <div class="app-dp-meta mono cell-muted">${esc(e.type)} · ${esc(e.status)} · ${esc(e.size_human)}</div>
        ${e.is_leftover ? `<div class="app-dp-leftover-note">No app, container, or database record exists for this folder.</div>` : ""}
        <div class="app-dp-fields">${rows}</div>
        <div class="app-dp-actions">
          ${e.storage_path ? `<button type="button" class="btn btn-sm btn-primary" onclick="openAppFolderById('${esc(e.id)}')">Open</button>` : ""}
          ${e.storage_path ? `<button type="button" class="btn btn-sm" onclick="copyAppPath('${esc(e.storage_path)}')">Copy path</button>` : ""}
          ${e.is_leftover ? `<button type="button" class="btn btn-sm" onclick="cleanupAppLeftoverById('${esc(e.id)}')">Clean up</button>` : ""}
        </div>
      </aside>
    `;
  }

  window.onAppRowClick = function (_ev, id) {
    appStorageSelectedId = id;
    drawAppStorageTable();
  };

  window.closeAppDetailsPane = function () {
    appStorageSelectedId = null;
    drawAppStorageTable();
  };

  window.copyAppPath = function (pathText) {
    if (!pathText) return;
    navigator.clipboard?.writeText(pathText).catch(() => {});
  };

  window.openAppFolderById = function (id) {
    const item = appStorageItems.find(x => x.id === id);
    if (!item || !item.storage_path) return;
    browseAppFolderReadOnly(item.storage_path, item.name);
  };

  window.openAppContextMenu = function (ev, id) {
    ev.preventDefault();
    ev.stopPropagation();
    closeAppContextMenu();
    const item = appStorageItems.find(x => x.id === id);
    if (!item) return;
    appStorageSelectedId = id;
    const menu = document.createElement("div");
    menu.id = "app-dt-context-menu";
    menu.className = "app-dt-ctx-menu";
    menu.style.left = `${Math.min(ev.clientX, window.innerWidth - 170)}px`;
    menu.style.top = `${Math.min(ev.clientY, window.innerHeight - 140)}px`;
    menu.innerHTML = `
      ${item.storage_path ? `<button type="button" onclick="closeAppContextMenu(); openAppFolderById('${esc(item.id)}')">Open</button>` : ""}
      ${item.storage_path ? `<button type="button" onclick="closeAppContextMenu(); copyAppPath('${esc(item.storage_path)}')">Copy path</button>` : ""}
      ${item.is_leftover ? `<button type="button" onclick="closeAppContextMenu(); cleanupAppLeftoverById('${esc(item.id)}')">Clean up</button>` : ""}
    `;
    document.body.appendChild(menu);
    setTimeout(() => document.addEventListener("click", closeAppContextMenu, { once: true }), 0);
  };

  window.closeAppContextMenu = function () {
    document.getElementById("app-dt-context-menu")?.remove();
  };

  window._refreshAppStorage = function () {
    renderAppStorageView(true);
  };

  window.browseAppFolderReadOnly = async function (folderPath, appName = "") {
    const qaPanel = document.getElementById("storage-qa-panel");
    if (!qaPanel) return;
    const label = appName || folderPath.split("/").filter(Boolean).pop() || "Folder";
    setExplorerBreadcrumbs([
      { label: "App Storage", onclick: "openQuickAccess('apps')" },
      { label }
    ]);
    qaPanel.innerHTML = `<div class="cell-muted mono" style="padding:16px;">Loading folder...</div>`;
    try {
      const data = await apiFetch(`/storage/apps/browse?path=${encodeURIComponent(folderPath)}`);
      const items = data.items || [];
      const totalB = items.reduce((acc, it) => acc + (it.is_dir ? 0 : Number(it.size_bytes || 0)), 0);
      setExplorerStatusBar(`${items.length} item${items.length === 1 ? "" : "s"} · ${fmtBytes(totalB)}`, "Read-only");
      const rows = items.length ? items.map(it => {
        const nextPath = `${data.path.replace(/\/+$/, "")}/${it.name}`;
        return `
          <tr class="app-dt-row" ${it.is_dir ? `ondblclick="browseAppFolderReadOnly('${esc(nextPath)}', '${esc(it.name)}')" onclick="browseAppFolderReadOnly('${esc(nextPath)}', '${esc(it.name)}')"` : ""}>
            <td class="app-dt-name"><span class="file-icon">${it.is_dir ? "📁" : "📄"}</span><span class="app-dt-name-text">${esc(it.name)}</span></td>
            <td class="app-dt-muted">${it.is_dir ? "Folder" : "File"}</td>
            <td class="mono app-dt-size">${it.is_dir ? "—" : fmtBytes(it.size_bytes)}</td>
            <td class="mono app-dt-muted">${esc(fmtDate(it.modified ? it.modified * 1000 : null))}</td>
          </tr>
        `;
      }).join("") : `<tr><td colspan="4" class="cell-muted mono" style="padding:20px; text-align:center;">Empty folder.</td></tr>`;

      qaPanel.innerHTML = `
        <div class="app-dt-main">
          <div class="app-dt-toolbar">
            <div style="display:flex; align-items:center; gap:8px; min-width:0;">
              <button type="button" class="explorer-icon-btn" title="Back to App Storage" onclick="openQuickAccess('apps')">←</button>
              <span class="app-dt-title" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(label)}</span>
              <span class="app-leftover-tag">Read-only</span>
            </div>
          </div>
          <div class="app-dt-table-wrap">
            <table class="data-table app-dt-table">
              <thead><tr><th>Name</th><th>Type</th><th style="text-align:right;">Size</th><th>Date modified</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>
      `;
    } catch (err) {
      qaPanel.innerHTML = `<div class="qa-error mono">Cannot open folder: ${esc(err.message)} <button type="button" class="btn btn-sm" style="margin-left:8px;" onclick="openQuickAccess('apps')">Back</button></div>`;
    }
  };

  window.cleanupAppLeftoverById = function (id) {
    const item = appStorageItems.find(x => x.id === id);
    if (!item || !item.is_leftover) return;
    cleanupAppLeftover(item.id, item.name, item.storage_path, item.size_human);
  };

  window.cleanupAppLeftover = async function (id, name, path = "", sizeHuman = "") {
    const details = [
      `App: ${name}`,
      path ? `Path: ${path}` : "",
      sizeHuman ? `Size: ${sizeHuman}` : ""
    ].filter(Boolean).join("\n");
    const ok = await showCustomConfirm({
      title: "Clean Up Leftover Folder",
      message: `${details}\n\nThe server will re-check that no app or database record exists before deleting.`,
      confirmText: "Clean up",
      isDanger: true
    });
    if (!ok) return;
    try {
      await apiFetch("/storage/apps/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, confirmed: true })
      });
      appStorageSelectedId = null;
      renderAppStorageView(true);
    } catch (err) {
      showCustomAlert({ title: "Cleanup Blocked", message: err.message, isError: true });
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
    window.viewStorageProperties = function (itemRelPath, isDir) {
      origViewProps(itemRelPath, isDir);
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

      apiFetch(`/storage/replicas?path=${encodeURIComponent(itemRelPath)}`).then(res => {
        const holders = (res.holders || []).map(h => `${h.name || h.node_id}${h.replicated ? " (replica)" : ""}`).join(", ") || "Local node";
        const repOn = !!res.replicated;
        wrap.innerHTML = `
          <span class="detail-label">Held on node(s)</span>
          <span class="detail-value mono" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <span>${esc(holders)}</span>
            <button type="button" class="btn btn-sm" onclick="togglePinItem('${esc(itemRelPath)}', ${!!isDir}, ${isPinned})">${isPinned ? "★ Unpin" : "☆ Pin"}</button>
            ${isDir ? `<button type="button" class="btn btn-sm ${repOn ? "btn-primary" : ""}" onclick="toggleFolderReplication('${esc(itemRelPath)}', ${!repOn})">${repOn ? "2-Copy: ON" : "Keep 2 Copies"}</button>` : ""}
          </span>
        `;
      }).catch(() => {
        wrap.innerHTML = `<span class="detail-label">Quick Access</span><span class="detail-value"><button type="button" class="btn btn-sm" onclick="togglePinItem('${esc(itemRelPath)}', ${!!isDir}, ${isPinned})">${isPinned ? "★ Unpin" : "☆ Pin"}</button></span>`;
      });
    };
  }

  window.toggleFolderReplication = async function (relPath, enabled) {
    try {
      await apiFetch("/storage/replication", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath, enabled: !!enabled })
      });
      if (typeof window.viewStorageProperties === "function") {
        window.viewStorageProperties(relPath, true);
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
