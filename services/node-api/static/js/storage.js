let currentShareTokenUrl = "";
// PersonalServer UI Module: Storage Explorer & 90MB Chunked Uploader
// 4. Storage View (Windows File Explorer Subsystem)
let cachedStorageItems = [];
let storageFilterQuery = "";
let pathHistory = [""];
let historyIndex = 0;
let isNavigatingHistory = false;
let selectedItemName = null;

async function loadStorageNodes() {
  try {
    const data = await apiFetch("/storage/nodes").catch(() => null);
    if (data && data.nodes && data.nodes.length > 0) {
      cachedStorageNodes = data.nodes;
    } else {
      cachedStorageNodes = [{
        node_id: "server-5387a86bf36116b1",
        name: "vivo-y31",
        status: "ONLINE",
        is_local: true
      }];
    }
  } catch {
    cachedStorageNodes = [{
      node_id: "server-5387a86bf36116b1",
      name: "vivo-y31",
      status: "ONLINE",
      is_local: true
    }];
  }

  // Automatic placement mode: no node selector or sidebar node list.
  selectedStorageNode = null;
}

window.switchStorageNode = function () {
  selectedStorageNode = null;
  currentPath = "";
  pathHistory = [""];
  historyIndex = 0;
  loadStorageNodes().then(() => loadStorage("", null, true));
};

// Navigation Toolbar Buttons: Back, Forward, Up, Refresh
document.getElementById("storage-back-btn")?.addEventListener("click", () => {
  if (historyIndex > 0) {
    isNavigatingHistory = true;
    historyIndex--;
    loadStorage(pathHistory[historyIndex], selectedStorageNode, false);
    isNavigatingHistory = false;
  }
});

document.getElementById("storage-forward-btn")?.addEventListener("click", () => {
  if (historyIndex < pathHistory.length - 1) {
    isNavigatingHistory = true;
    historyIndex++;
    loadStorage(pathHistory[historyIndex], selectedStorageNode, false);
    isNavigatingHistory = false;
  }
});

document.getElementById("storage-up-btn")?.addEventListener("click", () => {
  if (!currentPath) return;
  const parts = currentPath.split("/").filter(Boolean);
  parts.pop();
  const parentPath = parts.join("/");
  loadStorage(parentPath, selectedStorageNode, true);
});

document.getElementById("storage-refresh-btn")?.addEventListener("click", () => {
  loadStorage(currentPath, selectedStorageNode, false);
});

// Search input listener
document.getElementById("storage-filter-input")?.addEventListener("input", (e) => {
  storageFilterQuery = (e.target.value || "").trim().toLowerCase();
  renderStorageTable();
});

// Quick access shortcut navigation
window.navigateToShortcut = function (navPath) {
  loadStorage(navPath, selectedStorageNode, true);
};

function updateNavButtonsAndShortcuts() {
  const backBtn = document.getElementById("storage-back-btn");
  const fwdBtn = document.getElementById("storage-forward-btn");
  const upBtn = document.getElementById("storage-up-btn");

  if (backBtn) backBtn.disabled = (historyIndex <= 0);
  if (fwdBtn) fwdBtn.disabled = (historyIndex >= pathHistory.length - 1);
  if (upBtn) upBtn.disabled = !currentPath;

  // Highlight active shortcut
  document.querySelectorAll(".explorer-shortcut").forEach(el => {
    const navPath = el.getAttribute("data-nav-path");
    if (navPath === currentPath) {
      el.classList.add("active");
    } else {
      el.classList.remove("active");
    }
  });
}

async function loadStorage(path = "", node = selectedStorageNode, pushHistory = true) {
  updateLastRefreshed();
  currentPath = path;

  // Manage History Stack
  if (pushHistory && !isNavigatingHistory) {
    if (pathHistory[historyIndex] !== path) {
      pathHistory = pathHistory.slice(0, historyIndex + 1);
      pathHistory.push(path);
      historyIndex = pathHistory.length - 1;
    }
  }

  updateNavButtonsAndShortcuts();
  renderBreadcrumbs(path);

  const isAutoCluster = (!node || node === "auto");
  let nodeObj = cachedStorageNodes.find(n => n.name === node || n.node_id === node);
  if (!nodeObj && cachedStorageNodes.length > 0) {
    nodeObj = cachedStorageNodes.find(n => n.is_local) || cachedStorageNodes[0];
    if (!isAutoCluster) {
      selectedStorageNode = nodeObj ? (nodeObj.name || nodeObj.node_id) : "vivo-y31";
      node = selectedStorageNode;
    } else {
      selectedStorageNode = null;
      node = null;
    }
  }
  const isLocal = !nodeObj || nodeObj.is_local;
  const isOnline = (nodeObj?.status || "").toUpperCase() === "ONLINE";
  const isStorageSupported = (nodeObj?.storage_supported !== false);

  const actionsContainer = document.getElementById("storage-actions-container");
  const tbody = document.getElementById("storage-tbody");

  if (!isStorageSupported) {
    if (actionsContainer) {
      actionsContainer.innerHTML = `<span class="storage-badge-ro">Storage Not Supported (Compute Node)</span>`;
    }
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="5" class="cell-muted" style="text-align: center; padding: 24px;">Storage browsing is not supported on this node (Compute / Build only).</td></tr>`;
    }
    return;
  }
  if (actionsContainer) {
    if (isOnline) {
      const currentFolderName = path ? (path.split("/").pop() || "Folder") : "";
      actionsContainer.innerHTML = `
        <input type="file" id="file-upload-input" style="display:none" multiple>
        <input type="file" id="folder-upload-input" style="display:none" webkitdirectory directory multiple>
        <button id="upload-file-btn" class="btn btn-sm btn-primary">Upload</button>
        <button id="upload-folder-btn" class="btn btn-sm">Upload Folder</button>
        ${path ? `<button id="download-current-zip-btn" class="btn btn-sm" onclick="downloadFolderZip(event, '${escapeHtml(path)}', '${escapeHtml(node)}', '${escapeHtml(currentFolderName)}')" title="Download current folder as ZIP">Download ZIP</button>` : ''}
        <button id="create-folder-btn" class="btn btn-sm">New Folder</button>
      `;
      document.getElementById("upload-file-btn")?.addEventListener("click", () => {
        document.getElementById("file-upload-input")?.click();
      });
      document.getElementById("upload-folder-btn")?.addEventListener("click", () => {
        const folderInput = document.getElementById("folder-upload-input");
        if (folderInput) {
          if (!("webkitdirectory" in folderInput)) {
            showCustomAlert({
              title: "Browser Compatibility",
              message: "Your browser does not support native folder selection. You can select multiple files or drag and drop a folder into the explorer.",
              isError: false
            });
          }
          folderInput.click();
        }
      });
      document.getElementById("file-upload-input")?.addEventListener("change", (e) => {
        if (e.target.files && e.target.files.length > 0) {
          uploadFiles(e.target.files);
          e.target.value = "";
        }
      });
      document.getElementById("folder-upload-input")?.addEventListener("change", (e) => {
        if (e.target.files && e.target.files.length > 0) {
          handleFolderUpload(e.target.files);
          e.target.value = "";
        }
      });
      document.getElementById("create-folder-btn")?.addEventListener("click", handleCreateFolder);
    } else {
      actionsContainer.innerHTML = `
        <span class="storage-badge-ro">Node Offline (Read Only)</span>
      `;
    }
  }

  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="5" class="cell-muted" style="text-align: center; padding: 24px;">Loading storage items...</td></tr>`;
  }

  try {
    const isAutoCluster = (!selectedStorageNode || selectedStorageNode === "auto");
    const listUrl = isAutoCluster
      ? `/storage/cluster/list?path=${encodeURIComponent(path)}`
      : (isLocal
          ? `/storage/list?path=${encodeURIComponent(path)}`
          : `/storage/list?node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`);

    const data = await apiFetch(listUrl);
    cachedStorageItems = data.items || [];
    renderStorageTable();

    const leftStats = document.getElementById("storage-footer-stats-left");
    const rightStats = document.getElementById("storage-footer-stats-right");
    const oldFooter = document.getElementById("storage-footer-stats");

    const itemCount = cachedStorageItems.length;
    if (leftStats) {
      leftStats.textContent = `${itemCount} item${itemCount === 1 ? '' : 's'}`;
    }

    if (isAutoCluster && data.total_free_human) {
      if (rightStats) {
        rightStats.textContent = `${data.total_free_human} free`;
      }
      if (oldFooter) {
        oldFooter.textContent = `${data.total_free_human} free · ${itemCount} items`;
      }
    } else {
      // Fallback: fetch usage statistics for footer status bar
      const usageUrl = isLocal ? `/storage/usage` : `/storage/usage?node=${encodeURIComponent(node)}`;
      const usage = await apiFetch(usageUrl).catch(() => null);
      if (usage && usage.disk) {
        const availStr = usage.disk.available || "—";
        if (rightStats) rightStats.textContent = `${availStr} free`;
        if (oldFooter) oldFooter.textContent = `${availStr} free · ${itemCount} items`;
      }
    }

  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="text-offline" style="text-align: center; padding: 20px;">
          Unable to load storage: ${err.message}
          <button class="btn btn-sm" style="margin-left: 10px;" onclick="loadStorage('${path}', '${node}', false)">Retry</button>
        </td>
      </tr>
    `;
  }
}

function renderStorageTable() {
  const tbody = document.getElementById("storage-tbody");
  if (!tbody) return;

  let items = cachedStorageItems;
  if (storageFilterQuery) {
    items = items.filter(i => (i.name || "").toLowerCase().includes(storageFilterQuery));
  }

  const leftStats = document.getElementById("storage-footer-stats-left");
  if (leftStats) {
    const itemCount = items.length;
    leftStats.textContent = `${itemCount} item${itemCount === 1 ? '' : 's'}`;
  }

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const isClusterMode = !selectedStorageNode || selectedStorageNode === "auto";
  const isOnline = isClusterMode
    ? cachedStorageNodes.some(n => (n.status || "").toUpperCase() === "ONLINE" && n.storage_supported !== false)
    : ((nodeObj?.status || "").toUpperCase() === "ONLINE");
  const node = selectedStorageNode;

  if (items.length === 0) {
    if (storageFilterQuery) {
      tbody.innerHTML = `<tr><td colspan="5" class="cell-muted" style="text-align: center; padding: 32px;">No items match "${escapeHtml(storageFilterQuery)}".</td></tr>`;
    } else {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="padding: 0;">
            <div class="storage-empty-state">
              <span class="storage-empty-icon">📁</span>
              <span class="storage-empty-title">This folder is empty.</span>
              <div class="storage-empty-actions">
                ${isOnline ? `<button class="btn btn-sm btn-primary" onclick="document.getElementById('file-upload-input')?.click()">Upload File</button>` : ''}
                ${isOnline ? `<button class="btn btn-sm" onclick="handleCreateFolder()">New Folder</button>` : ''}
              </div>
            </div>
          </td>
        </tr>
      `;
    }
    return;
  }

  // Sort folders first, then alphabetical
  items.sort((a, b) => {
    if (a.is_dir && !b.is_dir) return -1;
    if (!a.is_dir && b.is_dir) return 1;
    return a.name.localeCompare(b.name);
  });

  tbody.innerHTML = items.map(item => {
    const itemRelPath = currentPath ? `${currentPath}/${item.name}` : item.name;
    const isDir = item.is_dir;
    const typeCategory = getFileTypeCategory(item.name, isDir);
    const icon = getFileIcon(item.name, isDir);
    const modStr = item.modified ? formatDateIST(item.modified) : "-";
    const sizeStr = isDir ? "—" : formatBytes(item.size_bytes);

    const itemNodeId = item.node_id || node || "";
    const itemNodeObj = cachedStorageNodes.find(n => n.node_id === itemNodeId || n.name === itemNodeId);
    const isItemNodeOffline = itemNodeObj ? ((itemNodeObj.status || "").toUpperCase() !== "ONLINE") : false;
    const safeJsNode = encodeURIComponent(itemNodeId).replace(/'/g, "%27");
    const itemNodeLabel = item.nodes?.length ? item.nodes.join(", ") : (item.node_name || "");
    const itemNodeTag = itemNodeLabel
      ? `<span class="cell-muted mono" style="font-size:10px; margin-left:6px; border:1px solid var(--border-color); border-radius:4px; padding:0 5px;" title="Stored on ${escapeHtml(itemNodeLabel)}">${escapeHtml(itemNodeLabel)}</span>`
      : "";
    const unavailableTag = isItemNodeOffline
      ? `<span class="badge" style="font-size:10px; margin-left:6px; opacity:0.85;">Unavailable</span>`
      : "";
    const downloadUrl = itemNodeId
      ? `/storage/download?node=${encodeURIComponent(itemNodeId)}&path=${encodeURIComponent(itemRelPath)}`
      : `/storage/download?path=${encodeURIComponent(itemRelPath)}`;

    const escapedPath = itemRelPath.replace(/'/g, "\\'");
    const escapedName = item.name.replace(/'/g, "\\'");
    const safeJsPath = encodeURIComponent(itemRelPath).replace(/'/g, "%27");
    const safeJsName = encodeURIComponent(item.name).replace(/'/g, "%27");
    const isSelected = selectedItemName === item.name ? "selected" : "";
    const rowMutedStyle = isItemNodeOffline ? "opacity: 0.6;" : "";

    return `
      <tr class="explorer-row ${isSelected}" style="${rowMutedStyle}" onclick="selectStorageRow(event, decodeURIComponent('${safeJsName}'))" ondblclick="${isItemNodeOffline ? '' : (isDir ? `loadStorage(decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'), true)` : `openPreviewModal(decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'))`)}">
        <td>
          <div class="file-name-cell">
            <span class="file-icon">${icon}</span>
            ${isDir && !isItemNodeOffline
        ? `<a href="javascript:void(0)" class="mono" style="font-weight: 500;" onclick="event.stopPropagation(); loadStorage(decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'), true)">${escapeHtml(item.name)}</a>${itemNodeTag}${unavailableTag}`
        : `<span class="mono">${escapeHtml(item.name)}</span>${itemNodeTag}${unavailableTag}`
      }
          </div>
        </td>
        <td class="cell-muted">${isItemNodeOffline ? 'Unavailable' : typeCategory}</td>
        <td class="mono cell-muted">${sizeStr}</td>
        <td class="mono cell-muted">${modStr}</td>
        <td style="text-align: right;">
          <div class="explorer-row-actions">
            ${!isItemNodeOffline && !isDir ? `<button class="btn btn-sm btn-primary storage-btn-preview" data-action="preview" data-path="${encodeURIComponent(itemRelPath)}" onclick="event.stopPropagation(); openPreviewModal(decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'))" title="Preview file">Preview</button>` : ''}
            ${!isItemNodeOffline && !isDir ? `<a href="${downloadUrl}" class="btn btn-sm storage-btn-download" download title="Download file" onclick="event.stopPropagation()">Download</a>` : ''}
            ${!isItemNodeOffline && isDir ? `<button class="btn btn-sm storage-btn-zip" onclick="downloadFolderZip(event, decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'), decodeURIComponent('${safeJsName}'))" title="Download folder as ZIP">ZIP</button>` : ''}
            ${!isItemNodeOffline ? `<button class="btn btn-sm storage-btn-share" data-action="share" data-is-dir="${isDir}" data-path="${encodeURIComponent(itemRelPath)}" onclick="event.stopPropagation(); openShareModal(decodeURIComponent('${safeJsPath}'), ${isDir}, decodeURIComponent('${safeJsNode}'))" title="${isDir ? 'Share folder' : 'Share link'}">Share</button>` : ''}
            ${!isItemNodeOffline ? `<button class="btn btn-sm" onclick="event.stopPropagation(); moveItem(decodeURIComponent('${safeJsPath}'), ${isDir}, decodeURIComponent('${safeJsNode}'))" title="Move">Move</button>` : ''}
            ${!isItemNodeOffline ? `<button class="btn btn-sm" onclick="event.stopPropagation(); copyItem(decodeURIComponent('${safeJsPath}'), ${isDir}, decodeURIComponent('${safeJsNode}'))" title="Copy">Copy</button>` : ''}
            ${!isItemNodeOffline ? `<button class="btn btn-sm" onclick="event.stopPropagation(); renameItem(decodeURIComponent('${safeJsPath}'), decodeURIComponent('${safeJsNode}'))" title="Rename">Rename</button>` : ''}
            ${!isItemNodeOffline ? `<button class="btn btn-sm btn-danger" onclick="event.stopPropagation(); deleteItem(decodeURIComponent('${safeJsPath}'), ${isDir}, decodeURIComponent('${safeJsNode}'))" title="Delete">Delete</button>` : ''}
            <button class="btn btn-sm" onclick="event.stopPropagation(); viewStorageProperties(decodeURIComponent('${safeJsPath}'), ${isDir}, decodeURIComponent('${safeJsNode}'))" title="Item Properties">Props</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

window.selectStorageRow = function (event, itemName) {
  selectedItemName = itemName;
  document.querySelectorAll(".explorer-row").forEach(tr => tr.classList.remove("selected"));
  const row = event.currentTarget;
  if (row) row.classList.add("selected");
};

function renderBreadcrumbs(path) {
  const container = document.getElementById("storage-breadcrumbs");
  if (!container) return;

  const parts = path ? path.split("/").filter(Boolean) : [];
  let html = `<span class="crumb ${parts.length === 0 ? 'current' : ''}" onclick="loadStorage('', '${selectedStorageNode}', true)">Home</span>`;

  let accumulated = "";
  parts.forEach((p, index) => {
    accumulated += (accumulated ? "/" : "") + p;
    const isLast = index === parts.length - 1;
    const clickPath = accumulated;
    html += ` <span class="cell-muted">&gt;</span> <span class="crumb ${isLast ? 'current' : ''}" ${!isLast ? `onclick="loadStorage('${clickPath}', '${selectedStorageNode}', true)"` : ''}>${escapeHtml(p)}</span>`;
  });

  container.innerHTML = html;
}

// Download folder as ZIP handler
window.downloadFolderZip = async function (event, path, node, folderName) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const btn = event?.currentTarget;
  const originalText = btn ? btn.textContent : "";
  if (btn) {
    btn.textContent = "Zipping...";
    btn.disabled = true;
  }
  try {
    const nodeObj = cachedStorageNodes.find(n => n.name === node || n.node_id === node);
    const isLocal = !nodeObj || nodeObj.is_local;
    const url = isLocal
      ? `/storage/download?path=${encodeURIComponent(path)}&format=zip`
      : `/storage/download?node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}&format=zip`;

    const a = document.createElement("a");
    a.href = url;
    a.download = `${folderName || 'folder'}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (err) {
    showCustomAlert({ title: "ZIP Download Failed", message: err.message, isError: true });
  } finally {
    if (btn) {
      setTimeout(() => {
        btn.textContent = originalText;
        btn.disabled = false;
      }, 1500);
    }
  }
};

// Drag and Drop File Dropzone
const dropzone = document.getElementById("storage-dropzone");
if (dropzone) {
  ['dragenter', 'dragover'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.add('drag-active');
    }, false);
  });

  ['dragleave', 'dragend'].forEach(eventName => {
    dropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropzone.classList.remove('drag-active');
    }, false);
  });

  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.remove('drag-active');
    const dt = e.dataTransfer;
    if (dt && dt.items && dt.items.length > 0) {
      await handleDroppedEntries(dt.items);
    } else if (dt && dt.files && dt.files.length > 0) {
      uploadFiles(dt.files);
    }
  }, false);
}

// Handle dropped items with directory traversal support
async function handleDroppedEntries(dataTransferItems) {
  const entries = [];
  for (let i = 0; i < dataTransferItems.length; i++) {
    const item = dataTransferItems[i];
    if (typeof item.webkitGetAsEntry === "function") {
      const entry = item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
  }

  if (entries.length === 0) return;

  const fileEntries = [];
  async function readEntry(entry, path = "") {
    if (entry.isFile) {
      const file = await new Promise((resolve) => entry.file(resolve));
      Object.defineProperty(file, "webkitRelativePath", {
        value: path ? `${path}/${file.name}` : file.name,
        writable: true
      });
      fileEntries.push(file);
    } else if (entry.isDirectory) {
      const dirReader = entry.createReader();
      const subEntries = await new Promise((resolve) => {
        const results = [];
        function readBatch() {
          dirReader.readEntries((batch) => {
            if (!batch || batch.length === 0) {
              resolve(results);
            } else {
              results.push(...batch);
              readBatch();
            }
          }, () => resolve(results));
        }
        readBatch();
      });
      const newPath = path ? `${path}/${entry.name}` : entry.name;
      for (const sub of subEntries) {
        await readEntry(sub, newPath);
      }
    }
  }

  for (const entry of entries) {
    await readEntry(entry, "");
  }

  if (fileEntries.length > 0) {
    handleFolderUpload(fileEntries);
  }
}

// Upload file(s) helper (routes through unified chunked upload queue with 90 MB batching)
async function uploadFiles(fileList) {
  if (!fileList || fileList.length === 0) return;
  await window.handleFolderUpload(fileList, false);
}

// Folder Upload State and Orchestration
let folderUploadState = {
  active: false,
  cancelled: false,
  files: [],
  failedQueue: [],
  completedCount: 0,
  completedBytes: 0,
  totalBytes: 0,
  targetPath: "",
  targetNode: "",
  abortController: null
};

window.openFolderUploadModal = function () {
  const modal = document.getElementById("storage-upload-modal-backdrop");
  if (!modal) return;
  modal.style.display = "flex";
  const progContainer = document.getElementById("upload-progress-container");
  const summaryContainer = document.getElementById("upload-summary-container");
  if (progContainer) progContainer.style.display = "block";
  if (summaryContainer) summaryContainer.style.display = "none";
  document.getElementById("upload-cancel-btn").style.display = "inline-block";
  document.getElementById("upload-cancel-btn").disabled = false;
  document.getElementById("upload-done-btn").style.display = "none";
  document.getElementById("upload-retry-btn").style.display = "none";
  document.getElementById("upload-overwrite-retry-btn").style.display = "none";
};

window.closeFolderUploadModal = function () {
  if (folderUploadState.active && !folderUploadState.cancelled && folderUploadState.completedCount < folderUploadState.files.length) {
    if (confirm("Upload is currently in progress. Cancel remaining uploads?")) {
      cancelFolderUpload();
    } else {
      return;
    }
  }
  const modal = document.getElementById("storage-upload-modal-backdrop");
  if (modal) modal.style.display = "none";
  folderUploadState.active = false;
};

window.cancelFolderUpload = function () {
  folderUploadState.cancelled = true;
  document.getElementById("upload-cancel-btn").disabled = true;
  document.getElementById("upload-progress-status").textContent = "Cancelling remaining uploads...";
  if (folderUploadState.abortController) {
    try {
      folderUploadState.abortController.abort();
    } catch (e) { }
  }
};

window.handleFolderUpload = async function (fileList, overwrite = false) {
  if (!fileList || fileList.length === 0) return;
  const files = Array.from(fileList);

  folderUploadState.active = true;
  folderUploadState.cancelled = false;
  folderUploadState.files = files;
  folderUploadState.failedQueue = [];
  folderUploadState.completedCount = 0;
  folderUploadState.completedBytes = 0;
  folderUploadState.targetPath = currentPath;
  folderUploadState.targetNode = selectedStorageNode;
  folderUploadState.totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0);

  openFolderUploadModal();
  await executeFolderUploadQueue(overwrite);
};

window.retryFailedUploads = async function (overwrite = false) {
  const retryFiles = folderUploadState.failedQueue.map(item => item.file);
  if (retryFiles.length === 0) return;

  folderUploadState.active = true;
  folderUploadState.cancelled = false;
  folderUploadState.files = retryFiles;
  folderUploadState.failedQueue = [];
  folderUploadState.completedCount = 0;
  folderUploadState.completedBytes = 0;
  folderUploadState.totalBytes = retryFiles.reduce((acc, f) => acc + (f.size || 0), 0);

  const progContainer = document.getElementById("upload-progress-container");
  const summaryContainer = document.getElementById("upload-summary-container");
  if (progContainer) progContainer.style.display = "block";
  if (summaryContainer) summaryContainer.style.display = "none";
  document.getElementById("upload-cancel-btn").style.display = "inline-block";
  document.getElementById("upload-cancel-btn").disabled = false;
  document.getElementById("upload-done-btn").style.display = "none";
  document.getElementById("upload-retry-btn").style.display = "none";
  document.getElementById("upload-overwrite-retry-btn").style.display = "none";

  await executeFolderUploadQueue(overwrite);
};

const UPLOAD_CHUNK_SIZE = 90 * 1024 * 1024; // 90 MB per batch to stay under Cloudflare 100 MB limit

async function executeFolderUploadQueue(overwrite = false) {
  const uploadBtn = document.getElementById("upload-file-btn");
  const folderBtn = document.getElementById("upload-folder-btn");
  if (uploadBtn) uploadBtn.disabled = true;
  if (folderBtn) folderBtn.disabled = true;

  const files = Array.isArray(folderUploadState.files) ? folderUploadState.files : [];
  const totalFiles = files.length;

  try {
    const nodesList = Array.isArray(cachedStorageNodes) ? cachedStorageNodes : [];
    const nodeObj = nodesList.find(n => n.name === folderUploadState.targetNode || n.node_id === folderUploadState.targetNode);
    const isLocal = !nodeObj || nodeObj.is_local;
    const conflictMode = overwrite ? "overwrite" : "fail";

    for (let i = 0; i < totalFiles; i++) {
      if (folderUploadState.cancelled) break;

      const file = files[i];
      const relPath = file.webkitRelativePath || file.name;
      const totalChunks = file.size > UPLOAD_CHUNK_SIZE ? Math.ceil(file.size / UPLOAD_CHUNK_SIZE) : 1;
      const uploadId = totalChunks > 1 ? `${Date.now()}_${Math.random().toString(36).slice(2, 10)}` : "";

      let fileFailed = false;
      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        if (folderUploadState.cancelled) break;

        const start = chunkIdx * UPLOAD_CHUNK_SIZE;
        const end = Math.min(file.size, start + UPLOAD_CHUNK_SIZE);
        const chunkBlob = totalChunks > 1 ? file.slice(start, end) : file;

        const pct = folderUploadState.totalBytes > 0
          ? Math.round((folderUploadState.completedBytes / folderUploadState.totalBytes) * 100)
          : Math.round((i / Math.max(1, totalFiles)) * 100);

        const progStatus = document.getElementById("upload-progress-status");
        const progPct = document.getElementById("upload-progress-pct");
        const progBar = document.getElementById("upload-progress-bar");
        const currFile = document.getElementById("upload-current-file");
        const statsDetail = document.getElementById("upload-stats-detail");

        if (progStatus) {
          progStatus.textContent = totalChunks > 1
            ? `Uploading file ${i + 1} of ${totalFiles} (batch ${chunkIdx + 1}/${totalChunks}, 90 MB max)...`
            : `Uploading file ${i + 1} of ${totalFiles}...`;
        }
        if (progPct) progPct.textContent = `${pct}%`;
        if (progBar) progBar.style.width = `${pct}%`;
        if (currFile) currFile.textContent = relPath;
        if (statsDetail) {
          statsDetail.textContent = `${folderUploadState.completedCount} / ${totalFiles} completed (${formatBytes(folderUploadState.completedBytes)} / ${formatBytes(folderUploadState.totalBytes)})`;
        }

        folderUploadState.abortController = new AbortController();
        const formData = new FormData();
        formData.append("file", chunkBlob, file.name);

        const explicitNode = (folderUploadState.targetNode && folderUploadState.targetNode !== "auto") ? folderUploadState.targetNode : "";
        let uploadUrl = `/storage/upload?path=${encodeURIComponent(folderUploadState.targetPath)}` +
          `&relative_path=${encodeURIComponent(relPath)}` +
          (explicitNode ? `&node=${encodeURIComponent(explicitNode)}` : '') +
          `&conflict=${conflictMode}`;
        if (totalChunks > 1) {
          uploadUrl += `&upload_id=${encodeURIComponent(uploadId)}&chunk_index=${chunkIdx}&total_chunks=${totalChunks}`;
        }

        try {
          const res = await fetch(uploadUrl, {
            method: "POST",
            body: formData,
            signal: folderUploadState.abortController.signal
          });

          if (res.status === 409) {
            folderUploadState.failedQueue.push({
              file,
              relPath,
              error: "File already exists",
              isConflict: true
            });
            fileFailed = true;
            break;
          } else if (!res.ok) {
            const errJson = await res.json().catch(() => ({}));
            folderUploadState.failedQueue.push({
              file,
              relPath,
              error: errJson.error || res.statusText || `HTTP ${res.status}`,
              isConflict: false
            });
            fileFailed = true;
            break;
          } else {
            folderUploadState.completedBytes += (end - start);
          }
        } catch (err) {
          if (err.name === "AbortError" || folderUploadState.cancelled) {
            folderUploadState.failedQueue.push({
              file,
              relPath,
              error: "Upload cancelled by user",
              isConflict: false
            });
            fileFailed = true;
            break;
          } else {
            folderUploadState.failedQueue.push({
              file,
              relPath,
              error: err.message || "Network error",
              isConflict: false
            });
            fileFailed = true;
            break;
          }
        }
      }

      if (!fileFailed && !folderUploadState.cancelled) {
        folderUploadState.completedCount++;
      }
    }
  } finally {
    // Restore toolbar buttons
    if (uploadBtn) uploadBtn.disabled = false;
    if (folderBtn) folderBtn.disabled = false;
    folderUploadState.active = false;
  }

  // Render Completion Summary
  const progContainer = document.getElementById("upload-progress-container");
  const summaryContainer = document.getElementById("upload-summary-container");
  const summaryBadge = document.getElementById("upload-summary-badge");
  const resultsList = document.getElementById("upload-results-list");
  const resultsTitle = document.getElementById("upload-results-title");

  if (progContainer) progContainer.style.display = "none";
  if (summaryContainer) summaryContainer.style.display = "block";

  const cancelBtn = document.getElementById("upload-cancel-btn");
  const doneBtn = document.getElementById("upload-done-btn");
  const retryBtn = document.getElementById("upload-retry-btn");
  const overwriteRetryBtn = document.getElementById("upload-overwrite-retry-btn");

  if (cancelBtn) cancelBtn.style.display = "none";
  if (doneBtn) doneBtn.style.display = "inline-block";

  const hasConflicts = folderUploadState.failedQueue.some(item => item.isConflict);
  const hasOtherErrors = folderUploadState.failedQueue.some(item => !item.isConflict && item.error !== "Upload cancelled by user");

  if (folderUploadState.cancelled) {
    if (summaryBadge) {
      summaryBadge.style.background = "rgba(234, 179, 8, 0.15)";
      summaryBadge.style.color = "#eab308";
      summaryBadge.textContent = `Upload Cancelled: ${folderUploadState.completedCount} uploaded, ${folderUploadState.failedQueue.length} skipped.`;
    }
  } else if (folderUploadState.failedQueue.length === 0) {
    if (summaryBadge) {
      summaryBadge.style.background = "rgba(34, 197, 94, 0.15)";
      summaryBadge.style.color = "#22c55e";
      summaryBadge.textContent = `✓ Successfully uploaded all ${folderUploadState.completedCount} files (${formatBytes(folderUploadState.completedBytes)}).`;
    }
    if (resultsList) resultsList.innerHTML = `<div class="cell-muted" style="color: #22c55e;">All items uploaded cleanly.</div>`;
    if (resultsTitle) resultsTitle.style.display = "none";
  } else {
    if (summaryBadge) {
      summaryBadge.style.background = "rgba(239, 68, 68, 0.15)";
      summaryBadge.style.color = "#ef4444";
      summaryBadge.textContent = `Uploaded ${folderUploadState.completedCount} of ${totalFiles} files. ${folderUploadState.failedQueue.length} item(s) failed or conflicted.`;
    }
    if (resultsTitle) resultsTitle.style.display = "block";
    if (resultsList) {
      resultsList.innerHTML = folderUploadState.failedQueue.map(item => `
        <div style="padding: 4px 0; border-bottom: 1px solid var(--border-color, #333); display: flex; justify-content: space-between; gap: 8px;">
          <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(item.relPath)}</span>
          <span style="color: ${item.isConflict ? '#eab308' : '#ef4444'}; font-weight: 500; flex-shrink: 0;">${escapeHtml(item.error)}</span>
        </div>
      `).join("");
    }
    if (hasConflicts && overwriteRetryBtn) {
      overwriteRetryBtn.style.display = "inline-block";
    }
    if (hasOtherErrors && retryBtn) {
      retryBtn.style.display = "inline-block";
    }
  }

  // Refresh storage directory listing
  loadStorage(currentPath, selectedStorageNode, false);
}

// Create folder handler (using custom modal)
async function handleCreateFolder() {
  const name = await showCustomPrompt({
    title: "New folder",
    label: "Folder name",
    placeholder: "e.g. documents",
    confirmText: "Create",
    validate: (val) => {
      if (!val) return "Folder name cannot be empty.";
      if (/[\\/:\*\?"<>\|\x00]/.test(val) || val.includes("..")) return "Invalid directory name characters.";
      return "";
    }
  });
  if (!name) return;

  const mkdirUrl = `/storage/mkdir?path=${encodeURIComponent(currentPath)}`;

  try {
    await apiFetch(mkdirUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, path: currentPath })
    });
    loadStorage(currentPath, null, false);
  } catch (err) {
    showCustomAlert({ title: "Folder Creation Failed", message: err.message, isError: true });
  }
}

// Move item to another folder (never overwrites on name clash)
window.moveItem = async function (itemRelPath, isDir, nodeOverride = "") {
  const dest = await showCustomPrompt({
    title: `Move ${isDir ? 'Folder' : 'File'}`,
    label: "Destination folder (relative path, e.g. Docs/Archive)",
    initialValue: currentPath || "",
    confirmText: "Move",
    validate: (val) => {
      if (val && val.includes("..")) return "Invalid path.";
      return "";
    }
  });
  if (dest === null) return;
  const targetNode = nodeOverride || selectedStorageNode || "";
  const url = targetNode ? `/storage/move?node=${encodeURIComponent(targetNode)}` : `/storage/move`;
  const cleanDest = dest.trim().replace(/^\/+|\/+$/g, "");
  try {
    await apiFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: itemRelPath, dest: cleanDest ? `${cleanDest}/` : "", node: targetNode })
    });
    loadStorage(currentPath, selectedStorageNode, false);
  } catch (err) {
    showCustomAlert({ title: "Move Failed", message: err.message, isError: true });
  }
};

// Copy item to another folder (never overwrites on name clash)
window.copyItem = async function (itemRelPath, isDir, nodeOverride = "") {
  const dest = await showCustomPrompt({
    title: `Copy ${isDir ? 'Folder' : 'File'}`,
    label: "Destination folder (relative path, e.g. Docs/Backup)",
    initialValue: currentPath || "",
    confirmText: "Copy",
    validate: (val) => {
      if (val && val.includes("..")) return "Invalid path.";
      return "";
    }
  });
  if (dest === null) return;
  const targetNode = nodeOverride || selectedStorageNode || "";
  const url = targetNode ? `/storage/copy?node=${encodeURIComponent(targetNode)}` : `/storage/copy`;
  const cleanDest = dest.trim().replace(/^\/+|\/+$/g, "");
  try {
    await apiFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: itemRelPath, dest: cleanDest ? `${cleanDest}/` : "", node: targetNode })
    });
    loadStorage(currentPath, selectedStorageNode, false);
  } catch (err) {
    showCustomAlert({ title: "Copy Failed", message: err.message, isError: true });
  }
};

// Rename item (using custom modal)
window.renameItem = async function (itemRelPath, nodeOverride = "") {
  const oldName = itemRelPath.split("/").pop();
  const newName = await showCustomPrompt({
    title: "Rename item",
    label: "New name",
    initialValue: oldName,
    confirmText: "Rename",
    validate: (val) => {
      if (!val) return "Name cannot be empty.";
      if (val === oldName) return "New name must be different.";
      if (/[\\/:\*\?"<>\|\x00]/.test(val) || val.includes("..")) return "Invalid filename characters.";
      return "";
    }
  });
  if (!newName) return;

  const targetNode = nodeOverride || selectedStorageNode;
  let nodeObj = cachedStorageNodes.find(n => n.name === targetNode || n.node_id === targetNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const renameUrl = isLocal
    ? `/storage/rename`
    : `/storage/rename?node=${encodeURIComponent(targetNode)}`;

  try {
    await apiFetch(renameUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: itemRelPath,
        new_name: newName
      })
    });
    loadStorage(currentPath, selectedStorageNode, false);
  } catch (err) {
    showCustomAlert({ title: "Rename Failed", message: err.message, isError: true });
  }
};

// Delete item (using custom modal)
window.deleteItem = async function (itemRelPath, isDir, nodeOverride = "") {
  const itemName = itemRelPath.split("/").pop();
  const confirmed = await showCustomConfirm({
    title: `Delete ${isDir ? 'Folder' : 'File'}`,
    message: `Delete "${itemName}"?\n\nThis action cannot be undone.`,
    confirmText: "Delete",
    isDanger: true
  });
  if (!confirmed) return;

  const targetNode = nodeOverride || selectedStorageNode;
  let nodeObj = cachedStorageNodes.find(n => n.name === targetNode || n.node_id === targetNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const deleteUrl = isLocal
    ? `/storage?path=${encodeURIComponent(itemRelPath)}`
    : `/storage?node=${encodeURIComponent(targetNode)}&path=${encodeURIComponent(itemRelPath)}`;

  try {
    await apiFetch(deleteUrl, {
      method: "DELETE"
    });
    loadStorage(currentPath, selectedStorageNode, false);
  } catch (err) {
    showCustomAlert({ title: "Delete Failed", message: err.message, isError: true });
  }
};

// View Storage Item Properties (Windows Explorer Style)
window.viewStorageProperties = function (itemRelPath, isDir, nodeOverride = "") {
  const itemName = itemRelPath.split("/").pop();
  const item = cachedStorageItems.find(i => i.name === itemName && (!nodeOverride || !i.node_id || i.node_id === nodeOverride))
    || cachedStorageItems.find(i => i.name === itemName);

  const panel = document.getElementById("storage-properties-panel");
  const title = document.getElementById("storage-props-title");
  const grid = document.getElementById("storage-props-grid");

  if (title) title.textContent = `Properties: ${itemName}`;

  const targetNode = (nodeOverride && nodeOverride !== "auto")
    ? nodeOverride
    : (item?.node_id || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : ""));
  let nodeObj = cachedStorageNodes.find(n => n.name === targetNode || n.node_id === targetNode);
  const nodeName = nodeObj ? (nodeObj.name || nodeObj.node_id) : (item?.node_name || targetNode || "local");
  const status = (nodeObj?.status || "ONLINE").toUpperCase();
  const sizeStr = item ? (isDir ? "—" : formatBytes(item.size_bytes)) : "—";
  const modStr = item?.modified ? formatDateIST(item.modified) : "-";
  const typeStr = isDir ? "Folder" : getFileTypeCategory(itemName, false);
  const physPath = `~/PersonalServer/storage/${itemRelPath}`;

  grid.innerHTML = `
    <div class="detail-item"><span class="detail-label">Name</span><span class="detail-value mono">${escapeHtml(itemName)}</span></div>
    <div class="detail-item"><span class="detail-label">Type</span><span class="detail-value">${typeStr}</span></div>
    <div class="detail-item"><span class="detail-label">Logical Path</span><span class="detail-value mono">Home/${escapeHtml(itemRelPath)}</span></div>
    <div class="detail-item"><span class="detail-label">Size</span><span class="detail-value mono">${sizeStr}</span></div>
    <div class="detail-item"><span class="detail-label">Modified</span><span class="detail-value mono">${modStr}</span></div>
    <div class="detail-item"><span class="detail-label">Storage Node</span><span class="detail-value mono">${escapeHtml(nodeName)}</span></div>
    <div class="detail-item"><span class="detail-label">Physical Path</span><span class="detail-value mono">${physPath}</span></div>
    <div class="detail-item"><span class="detail-label">Status</span><span class="detail-value text-online">${status === 'ONLINE' ? 'Healthy' : status}</span></div>
  `;

  const propsPreviewBtn = document.getElementById("storage-props-preview-btn");
  if (propsPreviewBtn) {
    propsPreviewBtn.style.display = isDir ? "none" : "inline-flex";
    propsPreviewBtn.setAttribute("data-item-path", itemRelPath);
    propsPreviewBtn.setAttribute("data-item-node", targetNode);
  }

  const propsShareBtn = document.getElementById("storage-props-share-btn");
  if (propsShareBtn) {
    propsShareBtn.style.display = isDir ? "none" : "inline-flex";
    propsShareBtn.setAttribute("data-item-path", itemRelPath);
    propsShareBtn.setAttribute("data-item-node", targetNode);
  }

  panel.style.display = "block";
  panel.scrollIntoView({ behavior: "smooth" });
};

window.closeStorageProperties = function () {
  const panel = document.getElementById("storage-properties-panel");
  if (panel) panel.style.display = "none";
};

window.previewCurrentPropsItem = function () {
  const propsPreviewBtn = document.getElementById("storage-props-preview-btn");
  const path = propsPreviewBtn?.getAttribute("data-item-path");
  const node = propsPreviewBtn?.getAttribute("data-item-node") || "";
  if (path) openPreviewModal(path, node);
};

window.shareCurrentPropsItem = function () {
  const propsShareBtn = document.getElementById("storage-props-share-btn");
  const path = propsShareBtn?.getAttribute("data-item-path");
  const node = propsShareBtn?.getAttribute("data-item-node") || "";
  if (path) openShareModal(path, false, node);
};

// ==========================================
// 4b. Storage Link Sharing (Phase 2A)
// ==========================================

let currentSharingPath = null;
let currentSharingIsDir = false;
let currentSharingNode = "";

window.openShareModal = async function (itemRelPath, isDir = false, nodeOverride = "") {
  currentSharingPath = itemRelPath;
  currentSharingIsDir = Boolean(isDir);
  currentSharingNode = (nodeOverride && nodeOverride !== "auto") ? nodeOverride : ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
  const itemName = itemRelPath.split("/").pop();

  const backdrop = document.getElementById("storage-share-modal-backdrop");
  const modalTitle = document.getElementById("share-modal-title");
  const nameEl = document.getElementById("share-file-name");
  const pathEl = document.getElementById("share-file-path");
  const loadingEl = document.getElementById("share-modal-loading");
  const contentEl = document.getElementById("share-modal-content");
  const toggleInput = document.getElementById("share-toggle-input");
  const statusText = document.getElementById("share-toggle-status-text");
  const urlInput = document.getElementById("share-url-input");
  const linkSection = document.getElementById("share-link-section");
  const privateSection = document.getElementById("share-private-section");
  const errorEl = document.getElementById("share-modal-error");
  const copyBtn = document.getElementById("share-copy-btn");

  if (!backdrop) return;

  if (modalTitle) modalTitle.textContent = isDir ? "Share Folder" : "Share File";
  if (nameEl) nameEl.textContent = (isDir ? "📁 " : "📄 ") + itemName;
  if (pathEl) pathEl.textContent = `Logical Path: Home/${itemRelPath}`;
  if (errorEl) {
    errorEl.style.display = "none";
    errorEl.textContent = "";
  }
  if (copyBtn) copyBtn.textContent = "Copy Link";

  backdrop.style.display = "flex";
  if (loadingEl) loadingEl.style.display = "block";
  if (contentEl) contentEl.style.display = "none";

  try {
    const cleanNode = currentSharingNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
    const nodeParam = cleanNode ? `&node=${encodeURIComponent(cleanNode)}` : "";
    const res = await apiFetch(`/storage/share?path=${encodeURIComponent(itemRelPath)}${nodeParam}`);

    const uploadPermRow = document.getElementById("share-upload-perm-row");
    const uploadToggle = document.getElementById("share-upload-toggle-input");
    if (uploadPermRow) uploadPermRow.style.display = currentSharingIsDir ? "flex" : "none";

    if (res.shared && (res.share_url || res.url)) {
      if (toggleInput) toggleInput.checked = true;
      if (statusText) statusText.textContent = "ON";
      const canonicalUrl = res.share_url || res.url;
      if (urlInput) urlInput.value = canonicalUrl;
      currentShareTokenUrl = res.token_url || "";
      if (uploadToggle) uploadToggle.checked = !!res.allow_upload;
      _updateSharePinUI(!!res.pin_protected);
      if (linkSection) linkSection.style.display = "block";
      if (privateSection) privateSection.style.display = "none";
    } else {
      if (toggleInput) toggleInput.checked = false;
      if (statusText) statusText.textContent = "OFF";
      if (urlInput) urlInput.value = "";
      currentShareTokenUrl = "";
      if (uploadToggle) uploadToggle.checked = false;
      _updateSharePinUI(false);
      if (linkSection) linkSection.style.display = "none";
      if (privateSection) privateSection.style.display = "block";
    }
  } catch (err) {
    if (toggleInput) toggleInput.checked = false;
    if (statusText) statusText.textContent = "OFF";
    if (errorEl) {
      errorEl.textContent = `Failed to query share state: ${err.message}`;
      errorEl.style.display = "block";
    }
  } finally {
    if (loadingEl) loadingEl.style.display = "none";
    if (contentEl) contentEl.style.display = "block";
  }
};

window.closeShareModal = function () {
  const backdrop = document.getElementById("storage-share-modal-backdrop");
  if (backdrop) backdrop.style.display = "none";
  currentSharingPath = null;
  currentSharingIsDir = false;
};

window.toggleFileSharing = async function (event) {
  if (!currentSharingPath) return;

  const toggleInput = document.getElementById("share-toggle-input");
  const statusText = document.getElementById("share-toggle-status-text");
  const urlInput = document.getElementById("share-url-input");
  const linkSection = document.getElementById("share-link-section");
  const privateSection = document.getElementById("share-private-section");
  const errorEl = document.getElementById("share-modal-error");
  const copyBtn = document.getElementById("share-copy-btn");

  if (errorEl) {
    errorEl.style.display = "none";
    errorEl.textContent = "";
  }
  if (copyBtn) copyBtn.textContent = "Copy Link";

  const isEnabling = event.target.checked;
  if (statusText) statusText.textContent = isEnabling ? "ON" : "OFF";

  try {
    const cleanNode = currentSharingNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
    if (isEnabling) {
      const uploadToggle = document.getElementById("share-upload-toggle-input");
      const uploadPermRow = document.getElementById("share-upload-perm-row");
      const allowUpload = !!(currentSharingIsDir && uploadToggle && uploadToggle.checked);
      const res = await apiFetch("/storage/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: currentSharingPath,
          node: cleanNode,
          is_dir: currentSharingIsDir,
          allow_upload: allowUpload
        })
      });

      const canonicalUrl = res.share_url || res.url;
      if (!canonicalUrl) {
        throw new Error("Server did not return a canonical share URL");
      }
      if (urlInput) urlInput.value = canonicalUrl;
      currentShareTokenUrl = res.token_url || "";
      _updateSharePinUI(!!res.pin_protected);
      if (uploadPermRow) uploadPermRow.style.display = currentSharingIsDir ? "flex" : "none";
      if (linkSection) linkSection.style.display = "block";
      if (privateSection) privateSection.style.display = "none";
    } else {
      const nodeParam = cleanNode ? `&node=${encodeURIComponent(cleanNode)}` : "";
      await apiFetch(`/storage/share?path=${encodeURIComponent(currentSharingPath)}${nodeParam}`, {
        method: "DELETE"
      });

      if (urlInput) urlInput.value = "";
      if (linkSection) linkSection.style.display = "none";
      if (privateSection) privateSection.style.display = "block";
    }
  } catch (err) {
    if (toggleInput) toggleInput.checked = !isEnabling;
    if (statusText) statusText.textContent = !isEnabling ? "ON" : "OFF";
    if (errorEl) {
      errorEl.textContent = err.message || "Action failed";
      errorEl.style.display = "block";
    }
  }
};

window.toggleShareUploadPermission = async function (event) {
  if (!currentSharingPath || !currentSharingIsDir) return;
  const allowUpload = !!event.target.checked;
  const urlInput = document.getElementById("share-url-input");
  const errorEl = document.getElementById("share-modal-error");
  try {
    const cleanNode = currentSharingNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
    const res = await apiFetch("/storage/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: currentSharingPath,
        node: cleanNode,
        is_dir: true,
        allow_upload: allowUpload,
        update_only: true
      })
    });
    if (urlInput && (res.share_url || res.url)) {
      urlInput.value = res.share_url || res.url;
      currentShareTokenUrl = res.token_url || currentShareTokenUrl || "";
    }
  } catch (err) {
    event.target.checked = !allowUpload;
    if (errorEl) {
      errorEl.textContent = err.message || "Failed updating upload permission";
      errorEl.style.display = "block";
    }
  }
};

function _updateSharePinUI(pinProtected) {
  const badge = document.getElementById("share-pin-badge");
  const clearBtn = document.getElementById("share-pin-clear-btn");
  const pinInput = document.getElementById("share-pin-input");
  if (badge) {
    badge.textContent = pinProtected ? "🔒 PIN Protected" : "Open Link";
    badge.className = pinProtected ? "badge badge-success mono" : "badge badge-secondary mono";
  }
  if (clearBtn) clearBtn.style.display = pinProtected ? "inline-flex" : "none";
  if (pinInput && !pinProtected) pinInput.value = "";
}

window.toggleSharePinVisibility = function () {
  const pinInput = document.getElementById("share-pin-input");
  if (!pinInput) return;
  pinInput.type = pinInput.type === "password" ? "text" : "password";
};

window.saveSharePin = async function () {
  if (!currentSharingPath) return;
  const pinInput = document.getElementById("share-pin-input");
  const errorEl = document.getElementById("share-modal-error");
  const saveBtn = document.getElementById("share-pin-save-btn");
  const pin = pinInput ? pinInput.value : "";
  if (errorEl) { errorEl.style.display = "none"; errorEl.textContent = ""; }
  if (!pin || pin.length < 4 || pin.length > 18) {
    if (errorEl) {
      errorEl.textContent = "PIN or password must be 4 to 18 characters.";
      errorEl.style.display = "block";
    }
    return;
  }
  if (saveBtn) saveBtn.disabled = true;
  try {
    const cleanNode = currentSharingNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
    const res = await apiFetch("/storage/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: currentSharingPath,
        node: cleanNode,
        is_dir: currentSharingIsDir,
        pin: pin,
        update_only: true
      })
    });
    _updateSharePinUI(!!res.pin_protected);
    if (pinInput) pinInput.value = "";
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err.message || "Failed setting PIN";
      errorEl.style.display = "block";
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
};

window.clearSharePin = async function () {
  if (!currentSharingPath) return;
  const errorEl = document.getElementById("share-modal-error");
  if (errorEl) { errorEl.style.display = "none"; errorEl.textContent = ""; }
  try {
    const cleanNode = currentSharingNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
    const res = await apiFetch("/storage/share", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: currentSharingPath,
        node: cleanNode,
        is_dir: currentSharingIsDir,
        clear_pin: true,
        update_only: true
      })
    });
    _updateSharePinUI(!!res.pin_protected);
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err.message || "Failed removing PIN";
      errorEl.style.display = "block";
    }
  }
};

window.copyShareTokenUrl = function () {
  const urlInput = document.getElementById("share-url-input");
  const btn = document.getElementById("share-copy-token-btn");
  const tokenUrl = currentShareTokenUrl || urlInput?.value;
  if (!tokenUrl) return;
  navigator.clipboard?.writeText(tokenUrl).then(() => {
    if (btn) {
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = "Copy Token URL"; }, 1800);
    }
  }).catch(() => { });
};

window.copyShareUrl = async function () {
  const urlInput = document.getElementById("share-url-input");
  const copyBtn = document.getElementById("share-copy-btn");
  const errorEl = document.getElementById("share-modal-error");

  if (!urlInput || !urlInput.value) {
    if (errorEl) {
      errorEl.textContent = "No share link available to copy";
      errorEl.style.display = "block";
    }
    return;
  }

  const textToCopy = urlInput.value;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(textToCopy);
    } else {
      urlInput.select();
      document.execCommand("copy");
    }
    if (copyBtn) {
      const origText = copyBtn.textContent;
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.textContent = origText;
      }, 2000);
    }
  } catch (err) {
    urlInput.select();
  }
};

// ==========================================
// 4c. Storage Document & Media Preview (Phase 2B)
// ==========================================

let currentPreviewPath = null;
let currentPreviewNode = "";
let currentPreviewList = [];
let currentPreviewIndex = -1;

function _buildPreviewList() {
  const items = Array.isArray(cachedStorageItems) ? cachedStorageItems : [];
  return items
    .filter(it => !it.is_dir)
    .map(it => currentPath ? `${currentPath}/${it.name}` : it.name);
}

function _prefetchAdjacentImages(idx) {
  const imgExts = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"]);
  const cleanNode = currentPreviewNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
  const nodeParam = cleanNode ? `&node=${encodeURIComponent(cleanNode)}` : "";
  [-1, 1].forEach(offset => {
    const p = currentPreviewList[idx + offset];
    if (!p) return;
    const ext = (p.split(".").pop() || "").toLowerCase();
    if (imgExts.has(ext)) {
      const img = new Image();
      img.src = `/storage/preview?path=${encodeURIComponent(p)}${nodeParam}`;
    }
  });
}

window.navigatePreview = function (delta) {
  if (!currentPreviewList.length) return;
  const nextIdx = currentPreviewIndex + delta;
  if (nextIdx >= 0 && nextIdx < currentPreviewList.length) {
    const nextPath = currentPreviewList[nextIdx];
    const nextName = nextPath.split("/").pop();
    const nextItem = Array.isArray(cachedStorageItems)
      ? cachedStorageItems.find(it => !it.is_dir && it.name === nextName)
      : null;
    window.openPreviewModal(nextPath, nextItem?.node_id || currentPreviewNode);
  }
};

window.addEventListener("keydown", (e) => {
  const backdrop = document.getElementById("storage-preview-modal-backdrop");
  if (!backdrop || backdrop.style.display !== "flex") return;
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    window.navigatePreview(-1);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    window.navigatePreview(1);
  }
});

window.openPreviewModal = async function (itemRelPath, nodeOverride = "") {
  currentPreviewPath = itemRelPath;
  currentPreviewNode = (nodeOverride && nodeOverride !== "auto") ? nodeOverride : ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
  currentPreviewList = _buildPreviewList();
  currentPreviewIndex = currentPreviewList.indexOf(itemRelPath);

  const prevBtn = document.getElementById("preview-prev-btn");
  const nextBtn = document.getElementById("preview-next-btn");
  const stagePrev = document.getElementById("preview-stage-prev");
  const stageNext = document.getElementById("preview-stage-next");
  const counterEl = document.getElementById("preview-nav-counter");
  const hasMultiple = currentPreviewList.length > 1 && currentPreviewIndex !== -1;
  if (prevBtn) {
    prevBtn.style.display = hasMultiple ? "inline-flex" : "none";
    prevBtn.disabled = currentPreviewIndex <= 0;
  }
  if (nextBtn) {
    nextBtn.style.display = hasMultiple ? "inline-flex" : "none";
    nextBtn.disabled = currentPreviewIndex >= currentPreviewList.length - 1;
  }
  if (stagePrev) {
    stagePrev.style.display = hasMultiple ? "flex" : "none";
    stagePrev.disabled = currentPreviewIndex <= 0;
  }
  if (stageNext) {
    stageNext.style.display = hasMultiple ? "flex" : "none";
    stageNext.disabled = currentPreviewIndex >= currentPreviewList.length - 1;
  }
  if (counterEl) {
    counterEl.style.display = hasMultiple ? "inline-block" : "none";
    counterEl.textContent = `${currentPreviewIndex + 1} / ${currentPreviewList.length}`;
  }
  if (hasMultiple) _prefetchAdjacentImages(currentPreviewIndex);
  const fileName = itemRelPath.split("/").pop();
  const ext = (fileName.split(".").pop() || "").toLowerCase();

  const backdrop = document.getElementById("storage-preview-modal-backdrop");
  const titleEl = document.getElementById("preview-modal-title");
  const iconEl = document.getElementById("preview-modal-icon");
  const badgeEl = document.getElementById("preview-modal-badge");
  const metaEl = document.getElementById("preview-modal-meta");
  const loadingEl = document.getElementById("preview-modal-loading");
  const contentEl = document.getElementById("preview-modal-content");
  const openBtn = document.getElementById("preview-modal-open-btn");
  const downloadBtn = document.getElementById("preview-modal-download-btn");

  if (!backdrop) return;

  if (titleEl) titleEl.textContent = fileName;
  if (iconEl) iconEl.textContent = getFileIcon(fileName, false);
  if (badgeEl) badgeEl.textContent = ext ? `.${ext}` : "file";
  if (metaEl) metaEl.textContent = `Logical Path: Home/${itemRelPath}`;

  const cleanNode = currentPreviewNode || ((selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "");
  const nodeParam = cleanNode ? `&node=${encodeURIComponent(cleanNode)}` : "";
  const previewUrl = `/storage/preview?path=${encodeURIComponent(itemRelPath)}${nodeParam}`;
  const downloadUrl = `/storage/download?path=${encodeURIComponent(itemRelPath)}${nodeParam}`;

  if (openBtn) openBtn.href = previewUrl;
  if (downloadBtn) {
    downloadBtn.href = downloadUrl;
    downloadBtn.setAttribute("download", fileName);
  }

  backdrop.style.display = "flex";
  if (loadingEl) loadingEl.style.display = "flex";
  if (contentEl) contentEl.innerHTML = "";

  const imageExts = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"];
  const richDocExts = ["docx", "pptx", "xlsx", "csv", "tsv", "ipynb", "zip", "tar", "gz", "tgz", "md", "markdown"];
  const textExts = ["txt", "json", "yaml", "yml", "py", "js", "ts", "css", "sh", "log", "conf", "ini", "env", "sql", "toml"];
  const safeSourceExts = ["html", "htm", "svg", "xhtml", "xml"];
  const audioExts = ["mp3", "wav", "ogg", "m4a", "flac"];
  const videoExts = ["mp4", "webm", "ogv", "mov", "m4v"];

  try {
    if (richDocExts.includes(ext)) {
      const docUrl = `/storage/preview-doc?path=${encodeURIComponent(itemRelPath)}${nodeParam}`;
      const resp = await fetch(docUrl);
      if (!resp.ok) throw new Error(`Document preview returned HTTP ${resp.status}`);
      const docData = await resp.json();
      if (loadingEl) loadingEl.style.display = "none";
      _renderRichDocHtml(docData, contentEl);
    } else if (ext === "pdf") {
      // PDF Viewer via native browser PDF viewer inside iframe
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <iframe src="${previewUrl}#toolbar=0" class="preview-iframe" title="${escapeHtml(fileName)}"></iframe>
      `;
    } else if (imageExts.includes(ext)) {
      // Image Viewer
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-img-wrap">
          <img src="${previewUrl}" class="preview-img" alt="${escapeHtml(fileName)}" onload="document.getElementById('preview-modal-loading')?.style.setProperty('display', 'none');" onerror="this.parentElement.innerHTML='<div class=\\'cell-muted mono\\'>Failed to load image.</div>';" />
        </div>
      `;
    } else if (safeSourceExts.includes(ext)) {
      // Untrusted HTML & SVG: Display sanitized code source view to prevent XSS execution
      const resp = await fetch(previewUrl);
      if (!resp.ok) {
        throw new Error(`Server returned HTTP ${resp.status}`);
      }
      const rawText = await resp.text();
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-text-wrap">
          <div class="cell-muted mono" style="font-size:11px; margin-bottom:12px; padding:6px 10px; background:rgba(255,255,255,0.04); border-left: 3px solid var(--status-blue, #58a6ff); border-radius: 4px;">
            🛡️ Safe Source Preview — Active script execution is disabled for untrusted markup (${ext.toUpperCase()}).
          </div>
          <pre class="preview-code mono">${escapeHtml(rawText)}</pre>
        </div>
      `;
    } else if (textExts.includes(ext) || ext === "") {
      // Plain-text, Markdown, Code, Config files
      const resp = await fetch(previewUrl);
      if (!resp.ok) {
        throw new Error(`Server returned HTTP ${resp.status}`);
      }
      const textContent = await resp.text();
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-text-wrap">
          <pre class="preview-code mono">${escapeHtml(textContent)}</pre>
        </div>
      `;
    } else if (audioExts.includes(ext)) {
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-media-wrap">
          <audio controls autoplay src="${previewUrl}" class="preview-audio"></audio>
        </div>
      `;
    } else if (videoExts.includes(ext)) {
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-media-wrap" style="flex-direction: column; gap: 8px; width: 100%;">
          <div id="preview-video-codec-notice" class="mono" style="display: none; font-size: 11px; padding: 6px 10px; border-radius: 4px; background: rgba(210, 153, 34, 0.14); border: 1px solid rgba(210, 153, 34, 0.45); color: #e3b341;"></div>
          <video id="storage-preview-video" controls autoplay playsinline preload="metadata" src="${previewUrl}" class="preview-video"></video>
        </div>
      `;
      const vidEl = document.getElementById("storage-preview-video");
      const noticeEl = document.getElementById("preview-video-codec-notice");
      if (vidEl) {
        vidEl.addEventListener("loadedmetadata", () => {
          if (vidEl.videoWidth === 0 && !vidEl.dataset.triedTranscode) {
            vidEl.dataset.triedTranscode = "1";
            const transcodeUrl = `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}transcode=1`;
            if (noticeEl) {
              noticeEl.textContent = "Converting HEVC/H.265 video to H.264 stream...";
              noticeEl.style.display = "block";
            }
            vidEl.src = transcodeUrl;
            vidEl.load();
            vidEl.play().catch(() => {});
          } else if (vidEl.videoWidth > 0 && noticeEl) {
            noticeEl.style.display = "none";
          }
        });
        vidEl.addEventListener("error", () => {
          if (vidEl.dataset.triedTranscode && noticeEl) {
            noticeEl.textContent = "Browser cannot decode this video codec natively and live transcoding failed. Download the file to play locally.";
            noticeEl.style.display = "block";
          }
        });
      }
    } else {
      // Unsupported file format
      if (loadingEl) loadingEl.style.display = "none";
      contentEl.innerHTML = `
        <div class="preview-unsupported">
          <div class="preview-unsupported-icon">${getFileIcon(fileName, false)}</div>
          <div class="preview-unsupported-title">No preview available for .${escapeHtml(ext)} files</div>
          <p class="mono cell-muted" style="font-size: 12px; max-width: 360px;">
            This file type cannot be previewed directly in the browser. You can download the file to inspect it on your local device.
          </p>
          <a href="${downloadUrl}" download="${escapeHtml(fileName)}" class="btn btn-primary" style="margin-top: 8px;">Download File</a>
        </div>
      `;
    }
  } catch (err) {
    if (loadingEl) loadingEl.style.display = "none";
    contentEl.innerHTML = `
      <div class="preview-unsupported">
        <div class="preview-unsupported-icon" style="color: #f85149;">⚠️</div>
        <div class="preview-unsupported-title">Preview Unavailable</div>
        <p class="mono cell-muted" style="font-size: 12px; max-width: 400px;">
          ${escapeHtml(err.message || "Failed to load document preview.")}
        </p>
        <a href="${downloadUrl}" download="${escapeHtml(fileName)}" class="btn btn-sm btn-secondary" style="margin-top: 8px;">Download File Instead</a>
      </div>
    `;
  }
};

function _renderRichDocHtml(docData, container) {
  if (!container) return;
  const kind = docData?.kind || "";
  if (kind === "pptx") {
    const slides = docData.slides || [];
    if (!slides.length) {
      container.innerHTML = `<div class="cell-muted mono" style="padding:24px;">No slide text found in presentation.</div>`;
      return;
    }
    let idx = 0;
    const renderSlide = () => {
      const s = slides[idx];
      const bulletsHtml = (s.bullets || []).map(b => `<li style="margin-bottom:8px; line-height:1.5;">${escapeHtml(b)}</li>`).join("");
      const notesHtml = s.notes ? `<div class="mono cell-muted" style="margin-top:16px; padding:10px 12px; background:rgba(255,255,255,0.03); border-left:3px solid #58a6ff; border-radius:4px; font-size:11px;"><strong>Speaker Notes:</strong> ${escapeHtml(s.notes)}</div>` : "";
      container.innerHTML = `
        <div style="width:min(820px,95%); margin:0 auto; display:flex; flex-direction:column; gap:12px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span class="badge badge-secondary mono">Slide ${idx + 1} of ${slides.length}</span>
            <div style="display:flex; gap:6px;">
              <button type="button" class="btn btn-sm" id="slide-prev-btn" ${idx <= 0 ? "disabled" : ""}>← Prev Slide</button>
              <button type="button" class="btn btn-sm" id="slide-next-btn" ${idx >= slides.length - 1 ? "disabled" : ""}>Next Slide →</button>
            </div>
          </div>
          <div style="background:#161b22; border:1px solid #30363d; border-radius:8px; padding:28px 32px; min-height:320px; box-shadow:0 12px 32px rgba(0,0,0,0.4);">
            <h2 style="margin:0 0 18px; font-size:20px; color:#e6edf3; border-bottom:1px solid #21262d; padding-bottom:12px;">${escapeHtml(s.title || `Slide ${idx + 1}`)}</h2>
            <ul style="margin:0; padding-left:20px; color:#c9d1d9; font-size:14px;">${bulletsHtml || '<li class="cell-muted">(No body text)</li>'}</ul>
            ${notesHtml}
          </div>
        </div>
      `;
      document.getElementById("slide-prev-btn")?.addEventListener("click", () => { if (idx > 0) { idx--; renderSlide(); } });
      document.getElementById("slide-next-btn")?.addEventListener("click", () => { if (idx < slides.length - 1) { idx++; renderSlide(); } });
    };
    renderSlide();
    return;
  }

  if (kind === "docx") {
    const blocks = docData.blocks || [];
    const bodyHtml = blocks.map(b => {
      if (b.type === "heading") {
        const sz = b.level === 1 ? "20px" : b.level === 2 ? "17px" : "15px";
        return `<div style="font-size:${sz}; font-weight:700; color:#e6edf3; margin:16px 0 8px;">${escapeHtml(b.text)}</div>`;
      }
      if (b.type === "table") {
        const rowsHtml = (b.rows || []).map((r, ri) =>
          `<tr>${r.map(c => ri === 0
            ? `<th style="border:1px solid #30363d; padding:6px 10px; background:#161b22; text-align:left; font-size:12px;">${escapeHtml(c)}</th>`
            : `<td style="border:1px solid #21262d; padding:6px 10px; font-size:12px;">${escapeHtml(c)}</td>`).join("")}</tr>`
        ).join("");
        return `<div style="overflow-x:auto; margin:12px 0;"><table style="border-collapse:collapse; width:100%;">${rowsHtml}</table></div>`;
      }
      return `<p style="margin:0 0 10px; line-height:1.6; color:#c9d1d9; font-size:13.5px;">${escapeHtml(b.text)}</p>`;
    }).join("");
    container.innerHTML = `
      <div style="width:min(820px,95%); margin:0 auto; background:#161b22; border:1px solid #30363d; border-radius:8px; padding:26px 32px; max-height:74vh; overflow-y:auto;">
        <div class="mono cell-muted" style="font-size:11px; margin-bottom:14px; padding-bottom:8px; border-bottom:1px solid #21262d;">Word Document Reader · ${docData.word_count || 0} words</div>
        ${bodyHtml || '<div class="cell-muted mono">Empty document.</div>'}
      </div>
    `;
    return;
  }

  if (kind === "xlsx") {
    const sheets = docData.sheets || [];
    if (!sheets.length) {
      container.innerHTML = `<div class="cell-muted mono" style="padding:24px;">Empty spreadsheet.</div>`;
      return;
    }
    let sIdx = 0;
    const renderSheet = () => {
      const sh = sheets[sIdx];
      const tabsHtml = sheets.map((s, i) =>
        `<button type="button" class="btn btn-sm ${i === sIdx ? "btn-primary" : ""}" data-sheet-idx="${i}">${escapeHtml(s.name)}</button>`
      ).join("");
      const rowsHtml = (sh.rows || []).map((r, ri) =>
        `<tr>${r.map(c => ri === 0
          ? `<th style="border:1px solid #30363d; padding:6px 10px; background:#161b22; text-align:left; font-size:11px; white-space:nowrap;">${escapeHtml(c)}</th>`
          : `<td style="border:1px solid #21262d; padding:5px 10px; font-size:12px; white-space:nowrap;">${escapeHtml(c)}</td>`).join("")}</tr>`
      ).join("");
      container.innerHTML = `
        <div style="width:96%; margin:0 auto; display:flex; flex-direction:column; gap:10px;">
          <div style="display:flex; gap:6px; flex-wrap:wrap;">${tabsHtml}</div>
          <div style="overflow:auto; max-height:68vh; border:1px solid #30363d; border-radius:6px; background:#0d1117;">
            <table class="mono" style="border-collapse:collapse; width:100%;">${rowsHtml}</table>
          </div>
        </div>
      `;
      container.querySelectorAll("[data-sheet-idx]").forEach(btn => {
        btn.addEventListener("click", () => { sIdx = Number(btn.getAttribute("data-sheet-idx")); renderSheet(); });
      });
    };
    renderSheet();
    return;
  }

  if (kind === "archive") {
    const entries = docData.entries || [];
    const listHtml = entries.map(e =>
      `<tr><td class="mono" style="padding:6px 10px; border-bottom:1px solid #21262d;">${e.is_dir ? "📁" : "📄"} ${escapeHtml(e.name)}</td><td class="mono cell-muted" style="padding:6px 10px; border-bottom:1px solid #21262d; text-align:right;">${e.is_dir ? "-" : formatBytes(e.size_bytes || 0)}</td></tr>`
    ).join("");
    container.innerHTML = `
      <div style="width:min(760px,95%); margin:0 auto; background:#161b22; border:1px solid #30363d; border-radius:8px; padding:16px 20px; max-height:72vh; overflow-y:auto;">
        <div class="mono cell-muted" style="font-size:11px; margin-bottom:10px;">Archive Contents (${docData.total_entries || entries.length} items)</div>
        <table style="width:100%; border-collapse:collapse; font-size:12px;">${listHtml}</table>
      </div>
    `;
    return;
  }

  if (kind === "ipynb") {
    const cellsHtml = (docData.cells || []).map((c, i) => `
      <div style="margin-bottom:12px; border:1px solid #30363d; border-radius:6px; overflow:hidden; background:#0d1117;">
        <div class="mono cell-muted" style="font-size:10px; padding:4px 10px; background:#161b22; border-bottom:1px solid #21262d;">[${i + 1}] ${escapeHtml(c.cell_type)}</div>
        <pre class="mono" style="margin:0; padding:10px 12px; font-size:12px; white-space:pre-wrap;">${escapeHtml(c.source)}</pre>
      </div>
    `).join("");
    container.innerHTML = `<div style="width:min(860px,95%); margin:0 auto; max-height:74vh; overflow-y:auto;">${cellsHtml}</div>`;
    return;
  }

  container.innerHTML = `<div class="preview-text-wrap"><pre class="preview-code mono">${escapeHtml(docData.text || "")}</pre></div>`;
}

window.closePreviewModal = function () {
  const backdrop = document.getElementById("storage-preview-modal-backdrop");
  const contentEl = document.getElementById("preview-modal-content");
  if (backdrop) backdrop.style.display = "none";
  if (contentEl) contentEl.innerHTML = "";
  currentPreviewPath = null;
};

// ==========================================
