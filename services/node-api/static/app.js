// PersonalServer v1.1 - Client Application Logic

let currentPath = "";
let selectedStorageNode = null;
let cachedStorageNodes = [];
let cachedNodes = [];
let cachedJobs = [];
let cachedPlatformConfig = null;

async function loadPlatformConfig() {
  if (cachedPlatformConfig) return cachedPlatformConfig;
  try {
    cachedPlatformConfig = await apiFetch("/api/platform");
  } catch (err) {
    // Non-blocking fallback
  }
  return cachedPlatformConfig;
}

function getPublicAppUrl(routePath, app) {
  const clean = String(routePath || (app && app.name) || "").replace(/^\/+|\/+$/g, "");
  if (!clean || clean === "-") return "#";
  const slug = clean.startsWith("app/") ? clean.slice(4) : (clean.startsWith("apps/") ? clean.slice(5) : clean);
  let rootOrigin = "https://akshatsahay.in";
  try {
    const h = window.location.hostname || "";
    if (h === "localhost" || h === "127.0.0.1" || /^\d+\.\d+\.\d+\.\d+$/.test(h)) {
      rootOrigin = window.location.origin;
    } else if (h.includes(".")) {
      const parts = h.split(".");
      const rootDomain = parts.length > 2 ? parts.slice(-2).join(".") : h;
      rootOrigin = `${window.location.protocol}//${rootDomain}`;
    }
  } catch (_e) {}
  return `${rootOrigin}/app/${slug}/`;
}

function getPlatformBaseUrl() {
  try {
    if (window.location && window.location.origin && window.location.origin !== "null") {
      return window.location.origin;
    }
  } catch (e) {}
  if (cachedPlatformConfig?.application?.base_url) {
    return cachedPlatformConfig.application.base_url;
  }
  if (cachedPlatformConfig?.urls?.primary) {
    return cachedPlatformConfig.urls.primary;
  }
  return "https://server.akshatsahay.in";
}

// API Helper
async function apiFetch(endpoint, options = {}) {
  try {
    const res = await fetch(endpoint, options);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status} ${res.statusText}`);
    }
    return await res.json();
  } catch (err) {
    console.error(`API error on ${endpoint}:`, err);
    throw err;
  }
}

// Router
function navigate() {
  const hash = window.location.hash.replace("#", "") || "dashboard";
  document.querySelectorAll(".page-view").forEach(el => el.classList.remove("active"));
  document.querySelectorAll(".nav-link").forEach(el => el.classList.remove("active"));

  const targetView = document.getElementById(`view-${hash}`);
  const targetNav = document.querySelector(`.nav-link[data-page="${hash}"]`);
  const heading = document.getElementById("page-heading");
  const subHeading = document.getElementById("page-subheading");

  if (targetView) targetView.classList.add("active");
  if (targetNav) targetNav.classList.add("active");

  const titles = {
    dashboard: { main: "Dashboard", sub: "Cluster overview" },
    nodes: { main: "Nodes", sub: "Cluster inventory & telemetry" },
    jobs: { main: "Jobs", sub: "Workload execution & lifecycle" },
    storage: { main: "Storage", sub: "Personal file manager" },
    apps: { main: "Applications", sub: "Containerized application manager" },
    domains: { main: "Domains & Routes", sub: "Cloudflare & reverse-proxy routing" },
    maintenance: { main: "Maintenance & Logs", sub: "Staggered maintenance, benchmarks & error traces" },
    warnings: { main: "Warnings", sub: "Cluster alerts, recovery hints & login activity" },
    settings: { main: "Settings", sub: "Cluster configuration" },
    "live-call": { main: "Live Call", sub: "On-demand camera & two-way audio communication" },
    hardware: { main: "Hardware & Sensors", sub: "Dynamic node capabilities, telemetry & live sensors" }
  };

  const meta = titles[hash] || { main: "Dashboard", sub: "Cluster overview" };
  if (heading) heading.textContent = meta.main;
  if (subHeading) subHeading.textContent = meta.sub;

  loadSession();
  loadPlatformConfig();
  updateHAStatus();
  if (typeof window.refreshClusterStatusBadge === "function") window.refreshClusterStatusBadge();
  if (typeof window.refreshWarningsBadge === "function") window.refreshWarningsBadge();
  if (hash === "dashboard") loadDashboard();
  else if (hash === "nodes") loadNodes();
  else if (hash === "jobs") loadJobs();
  else if (hash === "storage") {
    loadStorageNodes().then(() => loadStorage(currentPath, selectedStorageNode));
  } else if (hash === "apps") {
    loadApps();
    if (typeof loadManagedServices === "function") loadManagedServices();
  } else if (hash === "domains") {
    if (typeof loadDomains === "function") loadDomains();
  } else if (hash === "maintenance") {
    if (typeof loadMaintenance === "function") loadMaintenance();
  } else if (hash === "warnings") {
    if (typeof window.loadWarnings === "function") window.loadWarnings();
  } else if (hash === "live-call") {
    loadLiveCall();
  } else if (hash === "hardware") {
    // Feature archived to conserve cluster resources; code preserved intact.
    if (typeof stopAllHardwareSensors === "function") stopAllHardwareSensors();
  } else if (typeof stopAllHardwareSensors === "function") {
    stopAllHardwareSensors();
  }
}

window.addEventListener("hashchange", navigate);

document.getElementById("refresh-btn")?.addEventListener("click", () => {
  navigate();
});

// Mobile Navigation Drawer Toggle & Escape Handling
const mobileToggle = document.getElementById("mobile-nav-toggle");
const sidebar = document.getElementById("sidebar");
const backdrop = document.getElementById("sidebar-backdrop");
const sidebarCloseBtn = document.getElementById("sidebar-close-btn");

function toggleMobileNav(force) {
  if (!sidebar) return;
  const isOpen = force !== undefined ? force : !sidebar.classList.contains("open");
  sidebar.classList.toggle("open", isOpen);
  if (backdrop) backdrop.classList.toggle("active", isOpen);
  document.body.classList.toggle("drawer-open", isOpen);
  if (mobileToggle) {
    mobileToggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
  }
}

mobileToggle?.addEventListener("click", () => toggleMobileNav());
sidebarCloseBtn?.addEventListener("click", () => toggleMobileNav(false));
backdrop?.addEventListener("click", () => toggleMobileNav(false));

// Close mobile sidebar on link click or Escape key
document.querySelectorAll(".sidebar .nav-link").forEach(link => {
  link.addEventListener("click", () => {
    if (window.innerWidth <= 768) toggleMobileNav(false);
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (sidebar?.classList.contains("open")) {
      toggleMobileNav(false);
    }
    const previewBackdrop = document.getElementById("storage-preview-modal-backdrop");
    if (previewBackdrop && previewBackdrop.style.display !== "none") {
      closePreviewModal();
    }
    const shareBackdrop = document.getElementById("storage-share-modal-backdrop");
    if (shareBackdrop && shareBackdrop.style.display !== "none") {
      closeShareModal();
    }
  }
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 768 && sidebar?.classList.contains("open")) {
    toggleMobileNav(false);
  }
});

// Formatters
function formatBytes(bytes) {
  if (bytes === 0 || bytes === "0") return "0 B";
  const num = parseInt(bytes, 10);
  if (isNaN(num)) return bytes || "-";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(num) / Math.log(k));
  return parseFloat((num / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

function formatDuration(sec) {
  if (sec === null || sec === undefined) return "-";
  if (sec < 1) return Math.round(sec * 1000) + "ms";
  return parseFloat(sec).toFixed(2) + "s";
}

function formatDateIST(val, includeSeconds = true) {
  if (!val) return "-";
  try {
    const d = (typeof val === "number") ? new Date(val * 1000) : new Date(val);
    if (isNaN(d.getTime())) return String(val);

    const fmt = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      ...(includeSeconds ? { second: "2-digit" } : {}),
      hour12: true
    });

    const parts = {};
    fmt.formatToParts(d).forEach(p => { parts[p.type] = p.value; });
    const day = parts.day || "";
    const month = parts.month || "";
    const year = parts.year || "";
    const hour = parts.hour || "";
    const minute = parts.minute || "";
    const second = parts.second ? `:${parts.second}` : "";
    const dayPeriod = (parts.dayPeriod || "").toUpperCase();

    return `${day} ${month} ${year}, ${hour}:${minute}${second} ${dayPeriod} IST`;
  } catch {
    return String(val);
  }
}

function timeAgo(isoStr) {
  if (!isoStr) return "-";
  try {
    const d = new Date(isoStr);
    const sec = Math.floor((Date.now() - d.getTime()) / 1000);
    if (sec < 5) return "just now";
    if (sec < 60) return sec + "s ago";
    if (sec < 3600) return Math.floor(sec / 60) + "m ago";
    if (sec < 86400) return Math.floor(sec / 3600) + "h ago";
    return Math.floor(sec / 86400) + "d ago";
  } catch {
    return "-";
  }
}

function getFileTypeCategory(filename, isDir) {
  if (isDir) return "Folder";
  const ext = (filename.split('.').pop() || "").toLowerCase();
  if (["zip", "tar", "gz", "tgz", "bz2", "7z", "rar"].includes(ext)) return "Archive";
  if (["jpg", "jpeg", "png", "gif", "svg", "webp", "ico"].includes(ext)) return "Image";
  if (["mp4", "mkv", "webm", "mov", "avi"].includes(ext)) return "Video";
  if (["mp3", "wav", "flac", "ogg"].includes(ext)) return "Audio";
  if (["pdf"].includes(ext)) return "PDF Document";
  if (["doc", "docx", "txt", "md", "csv", "json", "yml", "yaml", "xml"].includes(ext)) return "Document";
  if (["py", "sh", "js", "ts", "html", "css", "c", "cpp", "go", "rs"].includes(ext)) return "Code";
  return "File";
}

function getFileIcon(filename, isDir) {
  if (isDir) return "📁";
  const ext = (filename.split('.').pop() || "").toLowerCase();
  if (["zip", "tar", "gz", "tgz", "bz2", "7z", "rar"].includes(ext)) return "📦";
  if (["jpg", "jpeg", "png", "gif", "svg", "webp", "ico"].includes(ext)) return "🖼️";
  if (["mp4", "mkv", "webm", "mov", "avi"].includes(ext)) return "🎬";
  if (["mp3", "wav", "flac", "ogg"].includes(ext)) return "🎵";
  if (["py", "sh", "js", "ts", "html", "css", "c", "cpp", "go", "rs"].includes(ext)) return "💻";
  return "📄";
}

function renderStatusPill(state, waitingReason = null) {
  const s = (state || "").toUpperCase();
  const titleAttr = waitingReason ? ` title="${escapeHtml(waitingReason)}"` : "";
  if (s === "ONLINE" || s === "SUCCEEDED" || s === "RUNNING") {
    return `<span class="node-status-badge status-online"${titleAttr}><span class="status-dot"></span>${s}</span>`;
  } else if (s === "NEEDS_ATTENTION") {
    return `<span class="node-status-badge status-warning"${titleAttr}><span class="status-dot"></span>NEEDS ATTENTION</span>`;
  } else if (s === "WAITING_FOR_DEPENDENCY" || s === "WAITING") {
    return `<span class="node-status-badge status-waiting"${titleAttr}><span class="status-dot"></span>WAITING DEP</span>`;
  } else if (s === "DRAINING" || s === "DEBOARDING") {
    return `<span class="node-status-badge status-draining"${titleAttr}><span class="status-dot"></span>${s}</span>`;
  } else if (s === "QUEUED" || s === "CLAIMED" || s === "ASSIGNED" || s === "RECOVERING" || s === "RETRY_WAIT" || s === "DEPLOYING" || s === "REMOVING") {
    return `<span class="node-status-badge status-draining"${titleAttr}><span class="status-dot"></span>${s}</span>`;
  } else if (s === "CANCELLED") {
    return `<span class="node-status-badge status-cancelled"${titleAttr}><span class="status-dot"></span>CANCELLED</span>`;
  } else if (s === "STOPPED" || s === "CREATED" || s === "REMOVED") {
    return `<span class="cell-muted mono"${titleAttr}>${s}</span>`;
  } else if (s === "FAILED" || s === "TIMEOUT" || s === "TIMED_OUT" || s === "REJECTED" || s === "OFFLINE") {
    return `<span class="node-status-badge status-offline"${titleAttr}><span class="status-dot"></span>${s}</span>`;
  }
  return `<span class="cell-muted mono"${titleAttr}>${s || "UNKNOWN"}</span>`;
}

function updateLastRefreshed() {
  const el = document.getElementById("last-updated-text");
  if (el) el.textContent = formatDateIST(new Date());
}

// Shared Cluster Status Badge (fixes stuck "Cluster: — checking..." on direct deep links)
window.refreshClusterStatusBadge = async function () {
  const topbarStatus = document.getElementById("topbar-cluster-status");
  const sideStatus = document.getElementById("side-cluster-online");
  try {
    const c = await apiFetch("/api/cluster");
    const nodes = (c.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
    cachedNodes = nodes;
    const onlineCount = nodes.filter(n => (n.status || "").toUpperCase() === "ONLINE").length;
    const isDegraded = (typeof cachedHAStatus !== "undefined" && cachedHAStatus && (!cachedHAStatus.lease_valid || cachedHAStatus.role === "fenced"));
    let text = `${onlineCount} online`;
    let cls = "text-online";
    if (isDegraded) {
      text = "— degraded";
      cls = "text-warning";
    } else if (onlineCount === 0) {
      text = "— offline";
      cls = "text-offline";
    }
    if (topbarStatus) { topbarStatus.className = cls; topbarStatus.textContent = text; topbarStatus.onclick = null; topbarStatus.style.cursor = "default"; }
    if (sideStatus) { sideStatus.className = cls; sideStatus.textContent = text; }
  } catch (err) {
    const errText = "error (retry)";
    if (topbarStatus) {
      topbarStatus.className = "text-offline";
      topbarStatus.textContent = errText;
      topbarStatus.style.cursor = "pointer";
      topbarStatus.title = (err && err.message) ? err.message : "Cluster status unavailable. Click to retry.";
      topbarStatus.onclick = () => window.refreshClusterStatusBadge();
    }
    if (sideStatus) {
      sideStatus.className = "text-offline";
      sideStatus.textContent = errText;
      sideStatus.style.cursor = "pointer";
      sideStatus.onclick = () => window.refreshClusterStatusBadge();
    }
  }
};

// Session Info
async function loadSession() {
  try {
    const session = await apiFetch("/api/session").catch(() => null);
    const userEl = document.getElementById("side-session-user");
    const topUserEl = document.getElementById("topbar-user-email");
    const userText = (session && session.authenticated) ? (session.user || "Signed in") : "Local Admin";
    if (userEl) { userEl.textContent = userText; userEl.title = userText; }
    if (topUserEl) { topUserEl.textContent = userText; topUserEl.title = userText; }
  } catch {
    const userEl = document.getElementById("side-session-user");
    const topUserEl = document.getElementById("topbar-user-email");
    if (userEl) { userEl.textContent = "Local Admin"; userEl.title = "Local Admin"; }
    if (topUserEl) { topUserEl.textContent = "Local Admin"; topUserEl.title = "Local Admin"; }
  }
}

// 1. Dashboard
async function loadDashboard() {
  updateLastRefreshed();
  try {
    const [clusterData, jobsData, storageData, srvData, utilData] = await Promise.allSettled([
      apiFetch("/api/cluster"),
      apiFetch("/api/jobs"),
      apiFetch("/storage/usage"),
      apiFetch("/api/services"),
      apiFetch("/api/cluster/utilization")
    ]);

    // Populate Cluster Utilization Strip if available
    let nodesUtil = {};
    if (utilData.status === "fulfilled" && utilData.value?.cluster) {
      const u = utilData.value.cluster;
      nodesUtil = utilData.value.nodes || {};

      const cpuEl = document.getElementById("util-cluster-cpu");
      if (cpuEl) cpuEl.textContent = `${u.cpu_cores_total} Cores`;

      const memEl = document.getElementById("util-cluster-mem");
      if (memEl) {
        const memUsedGb = (u.memory_used_mb / 1024).toFixed(1);
        const memTotGb = (u.memory_total_mb / 1024).toFixed(1);
        memEl.textContent = `${memUsedGb} / ${memTotGb} GB`;
      }
      const memSub = document.getElementById("util-cluster-mem-sub");
      if (memSub) {
        const pct = u.memory_total_mb > 0 ? ((u.memory_used_mb / u.memory_total_mb) * 100).toFixed(0) : 0;
        const availGb = (u.memory_available_mb / 1024).toFixed(1);
        memSub.textContent = `${pct}% used · ${availGb} GB available`;
      }

      const stEl = document.getElementById("util-cluster-storage");
      if (stEl) {
        stEl.textContent = `${u.storage_used_gb} / ${u.storage_total_gb} GB`;
      }
      const stSub = document.getElementById("util-cluster-storage-sub");
      if (stSub) {
        const pct = u.storage_total_gb > 0 ? ((u.storage_used_gb / u.storage_total_gb) * 100).toFixed(0) : 0;
        stSub.textContent = `${pct}% used · ${u.storage_available_gb} GB available`;
      }

      const wlEl = document.getElementById("util-cluster-workloads");
      if (wlEl) {
        wlEl.textContent = `${u.active_jobs} jobs · ${u.running_containers} containers`;
      }
      const wlSub = document.getElementById("util-cluster-workloads-sub");
      if (wlSub) {
        wlSub.textContent = `${u.running_jobs} currently running jobs`;
      }
    }

    // Cluster Summary & Nodes Table
    let nodes = [];
    if (clusterData.status === "fulfilled") {
      const c = clusterData.value;
      nodes = (c.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
      cachedNodes = nodes;

      const onlineCount = nodes.filter(n => (n.status || "").toUpperCase() === "ONLINE").length;
      const offlineCount = nodes.length - onlineCount;

      document.getElementById("sum-card-cluster-main").textContent = `${onlineCount} online`;
      document.getElementById("sum-card-cluster-sub").textContent = `${offlineCount} offline`;
      document.getElementById("side-cluster-online").textContent = `${onlineCount} online`;
      const topbarStatus = document.getElementById("topbar-cluster-status");
      if (topbarStatus) topbarStatus.textContent = `${onlineCount} online`;

      const tbody = document.getElementById("dash-nodes-tbody");
      if (nodes.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="cell-muted">No cluster nodes registered.</td></tr>`;
      } else {
        tbody.innerHTML = nodes.map(n => {
          const uNode = nodesUtil[n.node_id];
          const isOnline = (n.status || "").toUpperCase() === "ONLINE";

          let coresStr = "-";
          if (uNode?.cpu?.cores) {
            coresStr = `${uNode.cpu.cores}c`;
            if (uNode.cpu.cpu_percent != null) coresStr += ` (${uNode.cpu.cpu_percent}%)`;
            else if (uNode.cpu.load_average?.length) coresStr += ` (L:${uNode.cpu.load_average[0]})`;
          } else {
            coresStr = `${n.last_heartbeat?.system?.cpu_cores || n.resources?.cpu_cores || "-"} cores`;
          }

          let memStr = "-";
          if (uNode?.memory?.total_mb) {
            memStr = `${(uNode.memory.used_mb/1024).toFixed(1)}/${(uNode.memory.total_mb/1024).toFixed(1)}G (${uNode.memory.used_percent}%)`;
          } else {
            memStr = n.last_heartbeat?.system?.memory || (n.resources?.ram_mb ? `${(n.resources.ram_mb/1024).toFixed(1)} GB` : "-");
          }

          let storageStr = "-";
          if (uNode?.storage?.total_gb) {
            storageStr = `${uNode.storage.used_gb}/${uNode.storage.total_gb}G (${uNode.storage.used_percent}%)`;
          } else {
            storageStr = n.last_heartbeat?.system?.storage || (n.resources?.storage_gb ? `${n.resources.storage_gb} GB` : "-");
          }

          let wlStr = "-";
          if (uNode?.workloads) {
            wlStr = `${uNode.workloads.active_jobs} jobs · ${uNode.workloads.running_containers} cnt`;
          } else {
            wlStr = "0 jobs · 0 cnt";
          }

          return `
            <tr style="cursor: pointer;" onclick="window.location.hash='#nodes'; setTimeout(() => viewNodeById('${n.node_id}'), 50);">
              <td><strong>${n.name || n.node_id}</strong></td>
              <td>${renderStatusPill(n.status)}</td>
              <td class="mono">${coresStr}</td>
              <td class="mono">${memStr}</td>
              <td class="mono">${storageStr}</td>
              <td class="mono cell-muted">${wlStr}</td>
            </tr>
          `;
        }).join("");

        // Populate System Panel with Primary Node details
        const primary = nodes[0];
        if (primary) {
          const sys = primary.last_heartbeat?.system || {};
          const sysNodeId = document.getElementById("dash-sys-node-id");
          if (sysNodeId) sysNodeId.textContent = primary.node_id ? primary.node_id.slice(0, 16) : "";
          if (document.getElementById("sys-metric-cpu")) document.getElementById("sys-metric-cpu").textContent = `${sys.cpu_cores || primary.resources?.cpu_cores || '8'} cores`;
          if (document.getElementById("sys-metric-mem")) document.getElementById("sys-metric-mem").textContent = sys.memory || (primary.resources?.ram_mb ? `${(primary.resources.ram_mb/1024).toFixed(1)} GB` : '5.7 GB');
          if (document.getElementById("sys-metric-storage")) document.getElementById("sys-metric-storage").textContent = sys.storage || (primary.resources?.storage_gb ? `${primary.resources.storage_gb} GB` : '106 GB');
          if (document.getElementById("sys-metric-arch")) document.getElementById("sys-metric-arch").textContent = primary.architecture || 'aarch64';
          if (document.getElementById("sys-metric-os")) document.getElementById("sys-metric-os").textContent = primary.os || 'Linux';
          if (document.getElementById("sys-metric-uptime")) document.getElementById("sys-metric-uptime").textContent = sys.uptime ? formatDuration(sys.uptime) : (primary.last_seen ? timeAgo(primary.last_seen) : 'active');
        }
      }
    } else {
      const tbody = document.getElementById("dash-nodes-tbody");
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" class="cell-muted" style="color: var(--status-red);">Failed to load cluster nodes: ${clusterData.reason?.message || "Endpoint unavailable"}</td></tr>`;
      }
      const sumClusterMain = document.getElementById("sum-card-cluster-main");
      if (sumClusterMain) sumClusterMain.textContent = "Unavailable";
      const sumClusterSub = document.getElementById("sum-card-cluster-sub");
      if (sumClusterSub) sumClusterSub.textContent = "Cluster API offline";
    }

    // Jobs Summary & Recent Jobs Table
    if (jobsData.status === "fulfilled") {
      const jData = jobsData.value;
      const allJobs = jData.jobs || [];
      cachedJobs = allJobs;

      const runningCount = allJobs.filter(j => j.status === "RUNNING" || j.status === "CLAIMED").length;
      const queuedCount = allJobs.filter(j => j.status === "QUEUED" || j.status === "RECOVERING").length;

      document.getElementById("sum-card-jobs-main").textContent = `${runningCount} running`;
      document.getElementById("sum-card-jobs-sub").textContent = `${queuedCount} queued · ${allJobs.length} total`;

      const jobsTbody = document.getElementById("dash-jobs-tbody");
      if (allJobs.length === 0) {
        jobsTbody.innerHTML = `<tr><td colspan="4" class="cell-muted">No workload jobs executed yet.</td></tr>`;
      } else {
        const recent = [...allJobs].reverse().slice(0, 6);
        jobsTbody.innerHTML = recent.map(j => {
          const jobId = j.job_id || j.id || "";
          const target = j.assigned_node || j.target_node || j.target || "auto";
          const duration = j.result?.duration_ms ? (j.result.duration_ms + "ms") : (j.execution_duration_sec ? formatDuration(j.execution_duration_sec) : "-");

          return `
            <tr>
              <td class="mono"><a href="#jobs" onclick="setTimeout(() => viewJobById('${jobId}'), 50)"><strong>${jobId}</strong></a></td>
              <td>${renderStatusPill(j.status || j.state)}</td>
              <td class="mono">${target}</td>
              <td class="mono cell-muted">${duration}</td>
            </tr>
          `;
        }).join("");
      }
    } else {
      const jobsTbody = document.getElementById("dash-jobs-tbody");
      if (jobsTbody) {
        jobsTbody.innerHTML = `<tr><td colspan="4" class="cell-muted" style="color: var(--status-red);">Failed to load recent jobs: ${jobsData.reason?.message || "Endpoint unavailable"}</td></tr>`;
      }
      const sumJobsMain = document.getElementById("sum-card-jobs-main");
      if (sumJobsMain) sumJobsMain.textContent = "Unavailable";
      const sumJobsSub = document.getElementById("sum-card-jobs-sub");
      if (sumJobsSub) sumJobsSub.textContent = "Jobs API offline";
    }

    // Storage Summary
    if (storageData.status === "fulfilled") {
      const s = storageData.value;
      const freeStr = s.disk?.available ? `${s.disk.available} free` : "Available";
      const usedPct = s.disk?.used_percent ? `${s.disk.used_percent} used` : "-";
      document.getElementById("sum-card-storage-main").textContent = freeStr;
      document.getElementById("sum-card-storage-sub").textContent = `${usedPct} · ${s.files_count || 0} files`;
    }

    // Services Status
    if (srvData.status === "fulfilled") {
      const srv = srvData.value;
      let activeCount = 0;
      if (srv.node_api === "running") activeCount++;
      if (srv.cloudflare === "connected") activeCount++;
      if (srv.controller === "connected") activeCount++;

      document.getElementById("sum-card-services-main").textContent = `${activeCount} active`;
      document.getElementById("sum-card-services-sub").textContent = `Node API, Tunnel, Controller`;
    }

    await updateHAStatus();
  } catch (err) {
    console.error("Dashboard render error:", err);
  }
}

// High Availability (HA) Status & Failover Controller
let cachedClusterState = null;
let cachedHAStatus = null;
let isUpdatingHA = false;
let lastHAUpdateTimestamp = 0;
let haUpdatePromise = null;

function resolveLeaderInfo(ha) {
  // If unified cluster state contract is available, strictly adhere to its authoritative leader
  if (typeof cachedClusterState !== "undefined" && cachedClusterState && cachedClusterState.leader) {
    const ldr = cachedClusterState.leader;
    const isLeaseValid = ldr.lease_valid === true;
    const hasLeader = !!ldr.node_id && isLeaseValid;
    const leaderName = ldr.name || (hasLeader ? ldr.node_id : "Electing...");
    const isLocal = ldr.is_local === true;

    if (!hasLeader) {
      return {
        rawLeaderId: null,
        leaderName: "Electing...",
        isRegistered: false,
        isOnline: false,
        isVerified: false,
        displayText: "Electing...",
        statusText: "Election",
        dotClass: "ha-dot-election",
        badgeClass: "ha-status-election"
      };
    }

    return {
      rawLeaderId: ldr.node_id,
      leaderName: leaderName,
      isRegistered: true,
      isOnline: true,
      isVerified: true,
      displayText: leaderName,
      statusText: isLocal ? "Active" : "Active (Mesh)",
      dotClass: "ha-dot-active",
      badgeClass: "ha-status-active"
    };
  }

  if (!ha || typeof ha !== "object") {
    return {
      rawLeaderId: null,
      leaderName: "Unknown",
      isRegistered: false,
      isOnline: false,
      isVerified: false,
      displayText: "Leader status unknown",
      statusText: "Unknown",
      dotClass: "ha-dot-unknown",
      badgeClass: "ha-status-unknown"
    };
  }

  const rawLeaderId = ha.role === "leader" 
    ? (ha.node_id || ha.leader_id) 
    : (ha.leader_id || ha.node_id);

  if (!rawLeaderId || rawLeaderId === "None" || rawLeaderId === "unknown" || rawLeaderId === "-") {
    const isElecting = ha.role === "candidate" || ha.role === "promoting" || ha.lease_valid === false;
    return {
      rawLeaderId: null,
      leaderName: isElecting ? "Electing..." : (ha.role === "fenced" ? "Fenced" : "None"),
      isRegistered: false,
      isOnline: false,
      isVerified: false,
      displayText: isElecting ? "Electing..." : (ha.role === "fenced" ? "Fenced" : "Leader status unknown"),
      statusText: isElecting ? "Election" : (ha.role === "fenced" ? "Fenced" : (ha.role || "Unknown")),
      dotClass: isElecting ? "ha-dot-election" : (ha.role === "fenced" ? "ha-dot-fenced" : "ha-dot-unknown"),
      badgeClass: isElecting ? "ha-status-election" : (ha.role === "fenced" ? "ha-status-fenced" : "ha-status-unknown")
    };
  }

  // Look up in cluster node registry
  let regNode = null;
  if (Array.isArray(cachedNodes) && cachedNodes.length > 0) {
    regNode = cachedNodes.find(n => n.node_id === rawLeaderId || n.id === rawLeaderId || n.name === rawLeaderId || n.hostname === rawLeaderId);
  }

  const backendName = ha.leader_name;
  let leaderName = rawLeaderId;
  let isRegistered = false;
  let isOnline = false;

  if (regNode) {
    isRegistered = true;
    leaderName = regNode.name || regNode.hostname || regNode.node_id;
    isOnline = (regNode.status || "").toUpperCase() === "ONLINE" || ha.leader_online === true || (ha.role === "leader" && ha.lease_valid !== false);
  } else if (backendName && backendName !== rawLeaderId) {
    leaderName = backendName;
    isRegistered = ha.leader_registered !== false;
    isOnline = ha.leader_online === true || (ha.role === "leader" && ha.lease_valid !== false);
  } else if (ha.leader_registered === true) {
    isRegistered = true;
    isOnline = ha.leader_online === true || (ha.role === "leader" && ha.lease_valid !== false);
    if (ha.leader_name) leaderName = ha.leader_name;
  }

  // Determine state & classes
  let statusText = "Unknown";
  let dotClass = "ha-dot-unknown";
  let badgeClass = "ha-status-unknown";
  let displayText = leaderName;
  let isVerified = false;

  if (ha.role === "fenced") {
    statusText = "Fenced";
    dotClass = "ha-dot-fenced";
    badgeClass = "ha-status-fenced";
    displayText = "Fenced";
  } else if (ha.role === "candidate" || ha.role === "promoting" || ha.role === "electing" || ha.lease_valid === false || ha.read_only_fallback) {
    statusText = ha.read_only_fallback ? "Read-Only (Electing)" : "Election";
    dotClass = "ha-dot-election";
    badgeClass = "ha-status-election";
    displayText = "Electing...";
  } else if (ha.role === "disabled") {
    statusText = "Standalone";
    dotClass = "ha-dot-unknown";
    badgeClass = "ha-status-unknown";
    displayText = leaderName || "Single Node";
  } else if (!isRegistered) {
    // Unregistered node ID (e.g. "node-pc" or unknown ID in state)
    statusText = "Unverified";
    dotClass = "ha-dot-unknown";
    badgeClass = "ha-status-unknown";
    displayText = `Leader status unknown (${rawLeaderId})`;
  } else if (!isOnline) {
    // Registered node in state, but currently offline (e.g. Windows PC is offline)
    statusText = "Unverified";
    dotClass = "ha-dot-unknown";
    badgeClass = "ha-status-unknown";
    displayText = `${leaderName} (Offline · Unverified)`;
  } else if (ha.role === "leader") {
    statusText = "Active";
    dotClass = "ha-dot-active";
    badgeClass = "ha-status-active";
    displayText = leaderName;
    isVerified = true;
  } else if (ha.role === "standby") {
    statusText = "Standby";
    dotClass = "ha-dot-standby";
    badgeClass = "ha-status-standby";
    displayText = leaderName;
    isVerified = true;
  } else {
    statusText = ha.role || "Unknown";
    displayText = leaderName;
  }

  return {
    rawLeaderId,
    leaderName,
    isRegistered,
    isOnline,
    isVerified,
    displayText,
    statusText,
    dotClass,
    badgeClass
  };
}

function resolveNodeDisplayName(nodeId) {
  if (!nodeId || nodeId === "None" || nodeId === "unknown" || nodeId === "-") return "None";
  if (Array.isArray(cachedNodes) && cachedNodes.length > 0) {
    const match = cachedNodes.find(n => n.node_id === nodeId || n.id === nodeId || n.hostname === nodeId || n.name === nodeId);
    if (match) {
      return match.name || match.hostname || match.node_id;
    }
  }
  return nodeId;
}

function renderHAHeader(ha) {
  const dotEl = document.getElementById("ha-header-dot");
  const leaderEl = document.getElementById("ha-header-leader");
  const termEl = document.getElementById("ha-header-term");
  const statusEl = document.getElementById("ha-header-status");
  const btnEl = document.getElementById("topbar-ha-btn");

  const info = resolveLeaderInfo(ha);

  if (dotEl) dotEl.className = `ha-status-dot ${info.dotClass}`;
  if (leaderEl) leaderEl.textContent = info.displayText;
  if (termEl) termEl.textContent = `Term: ${ha.term !== undefined ? ha.term : '-'}`;
  if (statusEl) {
    statusEl.className = `ha-header-status-badge ${info.badgeClass}`;
    statusEl.textContent = info.statusText;
  }

  if (btnEl) {
    const standbysCount = ha.standbys_count !== undefined ? ha.standbys_count : (ha.standbys ? ha.standbys.length : 0);
    const leaseRemaining = ha.lease_remaining_sec !== undefined ? `${ha.lease_remaining_sec}s remaining` : (ha.lease_valid ? "Valid" : "Expired");
    const verifiedDesc = info.isVerified ? "Verified Active" : (info.isRegistered ? (info.isOnline ? "Active" : "Unverified (Offline Node)") : "Unregistered Controller ID");
    btnEl.title = `High Availability Cluster Status\nLeader: ${info.leaderName} (${info.rawLeaderId || 'N/A'})\nLeadership State: ${verifiedDesc}\nTerm: ${ha.term || 1} · State Version: ${ha.state_version || 0}\nStatus: ${info.statusText} · Lease: ${leaseRemaining}\nStandbys: ${standbysCount} synced\nClick to view full cluster HA details`;
    btnEl.setAttribute("aria-label", `Leader: ${info.leaderName}, Term: ${ha.term || 1}, Status: ${info.statusText}`);
  }

  // Backward-compatible fallback element
  const legacyEl = document.getElementById("topbar-ha-status");
  if (legacyEl) {
    legacyEl.className = `ha-badge ${info.badgeClass}`;
    legacyEl.textContent = `Leader: ${info.displayText} · ${info.statusText}`;
    legacyEl.title = `Term: ${ha.term} · State Version: ${ha.state_version}`;
  }

  // Update banner in Nodes view (authoritative match)
  const bannerRole = document.getElementById("ha-banner-role");
  if (bannerRole) {
    let roleText = "Controller";
    let roleClass = "ha-badge ha-badge-standby";
    if (ha.role === "leader") {
      roleText = info.isVerified ? "Leader" : "Unverified Leader";
      roleClass = info.isVerified ? "ha-badge ha-badge-leader" : "ha-badge ha-badge-standby";
    } else if (ha.role === "standby") {
      roleText = "Standby Controller";
      roleClass = "ha-badge ha-badge-standby";
    } else if (ha.role === "candidate" || ha.role === "promoting") {
      roleText = "Election";
      roleClass = "ha-badge ha-badge-standby";
    } else if (ha.role === "fenced") {
      roleText = "Fenced";
      roleClass = "ha-badge ha-badge-standby";
    }
    bannerRole.textContent = roleText;
    bannerRole.className = roleClass;
  }

  const bannerLeader = document.getElementById("ha-banner-leader-id");
  if (bannerLeader) {
    bannerLeader.textContent = info.displayText;
  }

  const bannerTerm = document.getElementById("ha-banner-term");
  if (bannerTerm) bannerTerm.textContent = ha.term !== undefined ? ha.term : "-";

  const bannerDesc = document.getElementById("ha-banner-status-desc");
  const cnt = ha.standbys_count !== undefined ? ha.standbys_count : (ha.standbys ? ha.standbys.length : 0);
  if (bannerDesc) {
    if (info.isVerified) {
      if (cnt > 0) {
        bannerDesc.textContent = `${cnt} standby controller${cnt === 1 ? '' : 's'} synced`;
      } else {
        bannerDesc.textContent = "Active leader authoritative (no standbys registered)";
      }
    } else if (ha.role === "fenced") {
      bannerDesc.textContent = "Controller fenced";
    } else if (ha.lease_valid === false) {
      bannerDesc.textContent = "Lease expired";
    } else if (!info.isRegistered) {
      bannerDesc.textContent = "Unregistered leader ID";
    } else if (!info.isOnline) {
      bannerDesc.textContent = "Leader node is offline";
    } else {
      bannerDesc.textContent = "Leadership unverified";
    }
  }

  const bannerStandbys = document.getElementById("ha-banner-standbys");
  if (bannerStandbys) {
    bannerStandbys.textContent = cnt > 0 ? `${cnt} Standby${cnt === 1 ? '' : 's'} Synced` : "0 Standbys";
  }

  // Update Summary Card in Dashboard
  const sumHaMain = document.getElementById("sum-card-ha-main");
  if (sumHaMain) {
    if (ha.role === "leader" && ha.lease_valid !== false && info.isVerified) {
      sumHaMain.textContent = `Active Leader (${info.leaderName})`;
      sumHaMain.style.color = "#3fb950";
    } else if (ha.role === "standby" && info.isVerified) {
      sumHaMain.textContent = `Standby Controller (Leader: ${info.leaderName})`;
      sumHaMain.style.color = "#58a6ff";
    } else if (ha.role === "candidate" || ha.lease_valid === false) {
      sumHaMain.textContent = `Election in Progress`;
      sumHaMain.style.color = "#f0883e";
    } else if (ha.role === "fenced") {
      sumHaMain.textContent = `Fenced Controller`;
      sumHaMain.style.color = "#f85149";
    } else if (!info.isVerified) {
      sumHaMain.textContent = `Leader Unverified (${info.leaderName})`;
      sumHaMain.style.color = "#d29922";
    } else {
      sumHaMain.textContent = `HA: ${ha.role || "Standalone"}`;
      sumHaMain.style.color = "#8b949e";
    }
  }
  const sumHaSub = document.getElementById("sum-card-ha-sub");
  if (sumHaSub) {
    sumHaSub.textContent = `Term ${ha.term !== undefined ? ha.term : '-'} · Version ${ha.state_version !== undefined ? ha.state_version : '-'}`;
  }
}

function renderHAHeaderError(err) {
  const dotEl = document.getElementById("ha-header-dot");
  const leaderEl = document.getElementById("ha-header-leader");
  const termEl = document.getElementById("ha-header-term");
  const statusEl = document.getElementById("ha-header-status");
  const btnEl = document.getElementById("topbar-ha-btn");

  if (dotEl) dotEl.className = "ha-status-dot ha-dot-unknown";
  if (leaderEl) leaderEl.textContent = "Unknown";
  if (termEl) termEl.textContent = "Term: -";
  if (statusEl) {
    statusEl.className = "ha-header-status-badge ha-status-unknown";
    statusEl.textContent = "Unreachable";
  }

  const errMsg = err?.message || "Authoritative controller unreachable";
  if (btnEl) {
    btnEl.title = `High Availability Status: Unreachable (${errMsg})\nNever displaying stale leader information while API status is unknown.\nClick to view diagnostics.`;
    btnEl.setAttribute("aria-label", "High Availability Status: Unreachable");
  }

  const legacyEl = document.getElementById("topbar-ha-status");
  if (legacyEl) {
    legacyEl.className = "ha-badge ha-badge-standby";
    legacyEl.textContent = "HA: Unreachable";
  }

  // Update banner in Nodes view to explicit unreachable state (never showing stale node-pc)
  const bannerRole = document.getElementById("ha-banner-role");
  if (bannerRole) {
    bannerRole.textContent = "Unreachable";
    bannerRole.className = "ha-badge ha-badge-standby";
  }
  const bannerLeader = document.getElementById("ha-banner-leader-id");
  if (bannerLeader) {
    bannerLeader.textContent = "Leader status unknown";
  }
  const bannerTerm = document.getElementById("ha-banner-term");
  if (bannerTerm) {
    bannerTerm.textContent = "-";
  }
  const bannerDesc = document.getElementById("ha-banner-status-desc");
  if (bannerDesc) {
    bannerDesc.textContent = "Controller unreachable";
  }
  const bannerStandbys = document.getElementById("ha-banner-standbys");
  if (bannerStandbys) {
    bannerStandbys.textContent = "- Standbys";
  }

  const sumHaMain = document.getElementById("sum-card-ha-main");
  if (sumHaMain) {
    sumHaMain.textContent = "HA Unreachable";
    sumHaMain.style.color = "#8b949e";
  }
  const sumHaSub = document.getElementById("sum-card-ha-sub");
  if (sumHaSub) {
    sumHaSub.textContent = "Connection failed";
  }

  // Clear and mark stale all Leader Management UI indicators
  renderLeaderManagementError(err);
}

function renderLeaderManagementError(err) {
  const leaderNameEl = document.getElementById("leader-ui-name");
  const leaderIdEl = document.getElementById("leader-ui-id");
  const termEl = document.getElementById("leader-ui-term");
  const leaseEl = document.getElementById("leader-ui-lease-countdown");
  const tunnelEl = document.getElementById("leader-ui-tunnel");
  const ingressEl = document.getElementById("leader-ui-ingress");
  const transReasonEl = document.getElementById("leader-ui-last-transition-reason");
  const transTimeEl = document.getElementById("leader-ui-last-transition-time");
  const tbody = document.getElementById("leader-ranking-tbody");

  if (leaderNameEl) leaderNameEl.textContent = "— (Unreachable)";
  if (leaderIdEl) leaderIdEl.textContent = "Controller unreachable";
  if (termEl) {
    termEl.className = "mono cell-muted";
    termEl.innerHTML = `<span style="color: var(--status-red);">Term — · Unreachable</span>`;
  }
  if (leaseEl) {
    leaseEl.textContent = "Unavailable / Stale";
    leaseEl.style.color = "var(--status-red)";
  }
  if (tunnelEl) {
    // Keep Cloudflare Tunnel status distinct from Controller health
    tunnelEl.className = "mono cell-muted";
    tunnelEl.innerHTML = `<span style="color: #3fb950;">Tunnel Active</span> · <span style="color: var(--status-red);">Upstream 502</span>`;
  }
  if (ingressEl) {
    ingressEl.textContent = "Gateway connected; controller endpoint failed";
  }
  if (transReasonEl) {
    transReasonEl.textContent = "API query failed";
  }
  if (transTimeEl) {
    transTimeEl.textContent = lastHAUpdateTimestamp ? `Last OK: ${new Date(lastHAUpdateTimestamp).toLocaleTimeString()}` : "No successful sync";
  }
  if (tbody) {
    const msg = err?.message || "Authoritative controller unavailable (HTTP 502)";
    tbody.innerHTML = `<tr><td colspan="9" class="cell-muted" style="color: var(--status-red); text-align: center; padding: 18px;">Failed to load candidate ranking: ${escapeHtml(msg)}</td></tr>`;
  }
}

function renderHADetailsModalContent(ha) {
  const backdrop = document.getElementById("ha-details-modal-backdrop");
  if (!backdrop || backdrop.style.display === "none") return;

  const info = resolveLeaderInfo(ha);

  const dotEl = document.getElementById("ha-modal-dot");
  const textEl = document.getElementById("ha-modal-status-text");
  const subEl = document.getElementById("ha-modal-status-sub");
  const badgeEl = document.getElementById("ha-modal-badge");

  let statusText = "Active Leader";
  let dotClass = info.dotClass;
  let badgeClass = info.badgeClass;
  let subText = `Authoritative Leader Controller via /api/ha/status`;

  if (ha.role === "leader") {
    if (ha.lease_valid === false) {
      statusText = "Election / Promotion";
      subText = "Leadership lease is expired or election is resolving";
    } else if (!info.isVerified) {
      statusText = "Unverified Leader";
      subText = info.isRegistered ? "Leader registered node is currently offline" : "Leader node ID is not registered in cluster";
    } else {
      statusText = "Active Leader";
      subText = "Holding cluster write lease with active heartbeats";
    }
  } else if (ha.role === "standby") {
    statusText = "Standby Controller";
    subText = `Replicating state from active leader (${ha.leader_url || info.leaderName})`;
  } else if (ha.role === "candidate" || ha.role === "promoting") {
    statusText = "Election in Progress";
    subText = "Candidate gathering quorum / peer agreement";
  } else if (ha.role === "fenced") {
    statusText = "Fenced Controller";
    subText = "Controller partitioned or lease lost; safe from split-brain";
  } else {
    statusText = ha.role || "Standalone";
    subText = "Cluster running in standalone or unmonitored mode";
  }

  if (dotEl) dotEl.className = `ha-status-dot ${dotClass}`;
  if (textEl) textEl.textContent = statusText;
  if (subEl) subEl.textContent = subText;
  if (badgeEl) {
    badgeEl.className = `ha-header-status-badge ${badgeClass}`;
    badgeEl.textContent = statusText.toUpperCase();
  }

  const leaderIdEl = document.getElementById("ha-modal-leader-id");
  if (leaderIdEl) leaderIdEl.textContent = info.rawLeaderId || "None";
  const leaderNameEl = document.getElementById("ha-modal-leader-name");
  if (leaderNameEl) {
    const verifiedDesc = info.isVerified ? " (Verified Online)" : (info.isRegistered ? " (Offline Node)" : " (Unregistered)");
    leaderNameEl.textContent = `Node: ${info.leaderName}${verifiedDesc}`;
  }

  const termEl = document.getElementById("ha-modal-term");
  if (termEl) termEl.textContent = `Term ${ha.term !== undefined ? ha.term : 1}`;
  const versionEl = document.getElementById("ha-modal-version");
  if (versionEl) versionEl.textContent = `State Version ${ha.state_version !== undefined ? ha.state_version : 0}`;

  const leaseEl = document.getElementById("ha-modal-lease");
  if (leaseEl) {
    leaseEl.textContent = ha.lease_valid ? "Valid (Active)" : "Expired / Inactive";
    leaseEl.style.color = ha.lease_valid ? "#3fb950" : "#d29922";
  }
  const leaseTimeEl = document.getElementById("ha-modal-lease-time");
  if (leaseTimeEl) {
    const rem = ha.lease_remaining_sec !== undefined ? `${ha.lease_remaining_sec}s remaining` : "-";
    leaseTimeEl.textContent = `Lease: ${rem} (Missed checks: ${ha.missed_checks || 0})`;
  }

  const standbysEl = document.getElementById("ha-modal-standbys");
  const count = ha.standbys_count !== undefined ? ha.standbys_count : (ha.standbys ? ha.standbys.length : 0);
  if (standbysEl) standbysEl.textContent = `${count} Synchronized Standby${count === 1 ? '' : 's'}`;

  const partEl = document.getElementById("ha-modal-partition-safe");
  if (partEl) {
    const qSize = ha.quorum_size || 2;
    const vTotal = ha.total_voters || (ha.voters ? ha.voters.length : 3);
    partEl.textContent = `Consensus: Raft Quorum (${qSize}/${vTotal} votes) · Partition Safe: ${ha.partition_safe !== false ? "True" : "Partition Suspected"}`;
  }

  // Standbys list
  const listEl = document.getElementById("ha-modal-standbys-list");
  if (listEl) {
    const standbys = Array.isArray(ha.standbys) ? ha.standbys : [];
    if (standbys.length === 0) {
      listEl.innerHTML = `<span class="cell-muted">No synchronized standby controllers registered.</span>`;
    } else {
      listEl.innerHTML = standbys.map(s => {
        const sid = s.node_id || s.id || s.url || "standby";
        const sName = resolveNodeDisplayName(sid);
        const url = s.node_url || s.url || "-";
        const hb = s.last_heartbeat ? timeAgo(s.last_heartbeat) : "recent";
        return `<div style="display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px solid rgba(255,255,255,0.05);">
          <span><strong>${sName}</strong> <span class="cell-muted">(${sid})</span></span>
          <span class="cell-muted">${url} · ${hb}</span>
        </div>`;
      }).join("");
    }
  }

  // Leader node button
  const viewLeaderBtn = document.getElementById("ha-modal-view-node-btn");
  if (viewLeaderBtn) {
    if (info.rawLeaderId && info.rawLeaderId !== "None" && info.isRegistered) {
      viewLeaderBtn.disabled = false;
      viewLeaderBtn.textContent = `View Leader Node (${info.leaderName})`;
    } else {
      viewLeaderBtn.disabled = true;
      viewLeaderBtn.textContent = info.isRegistered ? "View Leader Node" : "Leader Unregistered";
    }
  }
}

function renderHADetailsModalError(err) {
  const backdrop = document.getElementById("ha-details-modal-backdrop");
  if (!backdrop || backdrop.style.display === "none") return;

  const dotEl = document.getElementById("ha-modal-dot");
  const textEl = document.getElementById("ha-modal-status-text");
  const subEl = document.getElementById("ha-modal-status-sub");
  const badgeEl = document.getElementById("ha-modal-badge");

  if (dotEl) dotEl.className = "ha-status-dot ha-dot-unknown";
  if (textEl) textEl.textContent = "HA Status Unreachable";
  if (subEl) subEl.textContent = err?.message || "Failed to communicate with HA controller endpoint";
  if (badgeEl) {
    badgeEl.className = "ha-header-status-badge ha-status-unknown";
    badgeEl.textContent = "UNREACHABLE";
  }

  const viewLeaderBtn = document.getElementById("ha-modal-view-node-btn");
  if (viewLeaderBtn) {
    viewLeaderBtn.disabled = true;
  }
}

async function updateHAStatus(force = false) {
  if (haUpdatePromise && !force) return await haUpdatePromise;
  const now = Date.now();
  if (!force && lastHAUpdateTimestamp && (now - lastHAUpdateTimestamp < 2500) && cachedHAStatus) {
    return cachedHAStatus;
  }

  isUpdatingHA = true;
  haUpdatePromise = (async () => {
    try {
      // 1. Authoritative Cluster State Contract
      try {
        const clusterState = await apiFetch("/api/cluster/state");
        if (clusterState && clusterState.leader) {
          cachedClusterState = clusterState;
          if (Array.isArray(clusterState.nodes) && clusterState.nodes.length > 0) {
            cachedNodes = clusterState.nodes.filter(n => n.status !== "REMOVED");
          }
        }
      } catch (_) {}

      if (!cachedNodes || cachedNodes.length === 0) {
        try {
          const clusterRes = await apiFetch("/api/cluster");
          if (clusterRes && Array.isArray(clusterRes.nodes)) {
            cachedNodes = clusterRes.nodes.filter(n => n.status !== "REMOVED");
          }
        } catch (_) {}
      }

      const ha = await apiFetch("/api/ha/status");
      cachedHAStatus = ha;
      lastHAUpdateTimestamp = Date.now();
      renderHAHeader(ha);
      renderHADetailsModalContent(ha);
      return ha;
    } catch (err) {
      cachedHAStatus = null;
      renderHAHeaderError(err);
      renderHADetailsModalError(err);
      return null;
    } finally {
      isUpdatingHA = false;
      haUpdatePromise = null;
    }
  })();
  return await haUpdatePromise;
}

function openHADetailsModal() {
  const backdrop = document.getElementById("ha-details-modal-backdrop");
  if (backdrop) {
    backdrop.style.display = "flex";
  }
  if (cachedHAStatus) {
    renderHADetailsModalContent(cachedHAStatus);
  }
  updateHAStatus(true);
}

function closeHADetailsModal() {
  const backdrop = document.getElementById("ha-details-modal-backdrop");
  if (backdrop) {
    backdrop.style.display = "none";
  }
}

function viewLeaderNodeFromModal() {
  closeHADetailsModal();
  const rawLeaderId = cachedHAStatus?.role === "leader" 
    ? (cachedHAStatus?.node_id || cachedHAStatus?.leader_id) 
    : (cachedHAStatus?.leader_id || cachedHAStatus?.node_id);
  if (rawLeaderId) {
    window.location.hash = "#nodes";
    setTimeout(() => {
      if (typeof viewNodeById === "function") {
        viewNodeById(rawLeaderId);
      }
    }, 80);
  }
}

function triggerFailoverFromModal() {
  triggerManualHAFailover();
}

async function triggerManualHAFailover() {
  const confirmed = await showCustomConfirm({
    title: "High Availability Failover",
    message: "Trigger simulated failover to a standby controller in the cluster?\n\n• Leadership will transfer to an eligible synchronized standby\n• If running on the active leader, this controller will step down\n• Cluster roles, telemetry, and actions will refresh immediately"
  });
  if (!confirmed) return;

  const btn = document.getElementById("ha-failover-btn");
  const modalBtn = document.getElementById("ha-modal-failover-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Switching...";
  }
  if (modalBtn) {
    modalBtn.disabled = true;
    modalBtn.textContent = "Switching...";
  }

  try {
    const res = await apiFetch("/api/ha/failover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (res.status === "failed") {
      showToast(`Failover notice: ${res.error || 'No standby controller available'}`, "warning");
    } else {
      const targetTxt = res.target ? ` -> ${res.target}` : '';
      showToast(`Failover triggered: ${res.action || 'Transitioned'}${targetTxt} (Term ${res.term})`, "success");
    }
  } catch (e) {
    showToast("Failover request failed: " + e.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Simulate Failover";
    }
    if (modalBtn) {
      modalBtn.disabled = false;
      modalBtn.textContent = "Simulate Failover";
    }
    await updateHAStatus(true);
    await loadNodes();
  }
}

function toggleLeaderManagementSection() {
  const card = document.getElementById("leader-management-card");
  const toggleBtn = document.getElementById("leader-management-toggle");
  const body = document.getElementById("leader-management-body");
  const headerLeft = document.querySelector(".leader-header-left");
  if (!card || !toggleBtn || !body) return;

  const isExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
  const nextExpanded = !isExpanded;

  toggleBtn.setAttribute("aria-expanded", String(nextExpanded));
  const label = nextExpanded ? "Collapse Leader Management panel" : "Expand Leader Management panel";
  toggleBtn.title = label;
  toggleBtn.setAttribute("aria-label", label);
  if (headerLeft) headerLeft.title = label;

  if (nextExpanded) {
    card.classList.remove("is-collapsed");
    body.style.display = "";
    requestAnimationFrame(() => {
      body.style.opacity = "1";
    });
  } else {
    body.style.opacity = "0";
    setTimeout(() => {
      if (toggleBtn.getAttribute("aria-expanded") === "false") {
        card.classList.add("is-collapsed");
        body.style.display = "none";
      }
    }, 150);
  }
}
window.toggleLeaderManagementSection = toggleLeaderManagementSection;

async function refreshLeaderManagementUI() {
  await updateHAStatus(true);
  await loadNodes();
}

function renderLeaderManagementUI(haStatus, nodes) {
  const modeSelect = document.getElementById("cluster-mode-select");
  const prefWrap = document.getElementById("preferred-leader-wrap");
  const prefSelect = document.getElementById("preferred-leader-select");

  const clusterMode = haStatus?.cluster_mode || "automatic";
  if (modeSelect) {
    modeSelect.value = clusterMode;
  }
  if (prefWrap) {
    prefWrap.style.display = (clusterMode === "manual_preference") ? "flex" : "none";
  }

  // Preferred leader dropdown options
  if (prefSelect && Array.isArray(nodes)) {
    const currentPref = haStatus?.preferred_leader_id || "";
    const eligibleNodes = nodes.filter(n => n.leader_eligible !== false);
    prefSelect.innerHTML = `<option value="">-- None --</option>` + eligibleNodes.map(n => {
      const selected = (n.node_id === currentPref) ? "selected" : "";
      return `<option value="${escapeHtml(n.node_id)}" ${selected}>${escapeHtml(n.name || n.node_id)}</option>`;
    }).join("");
  }

  // Summary Banner
  const leaderNameEl = document.getElementById("leader-ui-name");
  const leaderIdEl = document.getElementById("leader-ui-id");
  const termEl = document.getElementById("leader-ui-term");
  const leaseEl = document.getElementById("leader-ui-lease-countdown");
  const transReasonEl = document.getElementById("leader-ui-last-transition-reason");
  const transTimeEl = document.getElementById("leader-ui-last-transition-time");

  const authLeader = cachedClusterState?.leader;
  const isLeaseValid = (authLeader?.lease_valid !== undefined) ? authLeader.lease_valid : !!haStatus?.lease_valid;
  const leaderId = authLeader?.node_id || haStatus?.leader_id || "";
  const leaderNode = (nodes || []).find(n => n.node_id === leaderId);
  const leaderName = authLeader?.name || haStatus?.leader_name || (leaderNode ? leaderNode.name : (leaderId || (isLeaseValid ? "Leader" : "Electing...")));

  if (leaderNameEl) leaderNameEl.textContent = leaderName;
  if (leaderIdEl) leaderIdEl.textContent = leaderId ? `ID: ${leaderId}` : (isLeaseValid ? "Authoritative Leader Lease" : "No active leader lease");
  if (termEl) {
    const termVal = authLeader?.term !== undefined ? authLeader.term : (haStatus?.term !== undefined ? haStatus.term : "-");
    termEl.className = "mono";
    termEl.innerHTML = `Term ${termVal} · <span style="color: ${isLeaseValid ? '#3fb950' : '#f85149'};">${isLeaseValid ? 'Valid Lease' : 'Fenced / Expired'}</span>`;
  }
  if (leaseEl) {
    const rem = haStatus?.lease_remaining_sec ?? 0;
    leaseEl.textContent = `Expires in: ${rem > 0 ? rem.toFixed(1) + 's' : 'Expired'}`;
    leaseEl.style.color = (haStatus?.lease_valid && rem > 0) ? "" : "var(--status-red)";
  }
  const tunnelEl = document.getElementById("leader-ui-tunnel");
  if (tunnelEl) {
    tunnelEl.className = "mono";
    tunnelEl.style.color = "#3fb950";
    tunnelEl.textContent = "Unified Dual-Connector";
  }
  const ingressEl = document.getElementById("leader-ui-ingress");
  if (ingressEl) {
    ingressEl.className = "mono cell-muted";
    ingressEl.textContent = "Leader-Aware Routing Active";
  }
  if (transReasonEl) {
    transReasonEl.textContent = haStatus?.last_transition?.reason || "Cluster initialization";
  }
  if (transTimeEl) {
    const ts = haStatus?.last_transition?.timestamp;
    transTimeEl.textContent = ts ? new Date(ts).toLocaleTimeString() : "-";
  }

  // Ranking Table
  const tbody = document.getElementById("leader-ranking-tbody");
  if (!tbody) return;

  if (!nodes || nodes.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="cell-muted">No cluster nodes registered.</td></tr>`;
    return;
  }

  const sortedNodes = [...nodes].sort((a, b) => {
    const aIsLeader = (a.node_id === leaderId);
    const bIsLeader = (b.node_id === leaderId);
    if (aIsLeader && !bIsLeader) return -1;
    if (!aIsLeader && bIsLeader) return 1;
    const aPri = (typeof a.priority === "number") ? a.priority : 50;
    const bPri = (typeof b.priority === "number") ? b.priority : 50;
    if (bPri !== aPri) return bPri - aPri;
    return (b.performance_score || 0) - (a.performance_score || 0);
  });

  tbody.innerHTML = sortedNodes.map(n => {
    const isLeader = (n.node_id === leaderId);
    const isOnline = ((n.status || "").toUpperCase() === "ONLINE");
    const isEligible = (n.leader_eligible !== false);
    const isPref = (n.node_id === haStatus?.preferred_leader_id);
    const priority = (typeof n.priority === "number") ? n.priority : 50;
    const perfScore = (typeof n.performance_score === "number") ? n.performance_score.toFixed(1) : "0.0";
    const isWorker = (n.worker_enabled !== false);
    const isBuildWorker = (n.build_worker_enabled === true);

    const leaderBadge = isLeader 
      ? `<span class="badge badge-success mono" style="margin-left: 6px; font-size: 0.7rem; background: #238636;">LEADER</span>` 
      : "";
    const prefBadge = isPref 
      ? `<span class="badge badge-primary mono" style="margin-left: 6px; font-size: 0.7rem; background: #1f6feb;">PREFERRED</span>` 
      : "";

    let handoverBtn;
    if (isLeader) {
      handoverBtn = `<button class="btn btn-xs btn-secondary" disabled style="opacity: 0.6;">Current</button>`;
    } else if (!isEligible) {
      handoverBtn = `<button class="btn btn-xs btn-secondary" disabled style="opacity: 0.4;" title="Node is not marked leader eligible">Ineligible</button>`;
    } else if (!isOnline) {
      handoverBtn = `<button class="btn btn-xs btn-secondary" disabled style="opacity: 0.4;" title="Node is offline">Offline</button>`;
    } else {
      handoverBtn = `<button class="btn btn-xs btn-outline-warning" onclick="triggerControlledHandover('${escapeHtml(n.node_id)}', '${escapeHtml(n.name || n.node_id)}')">Handover</button>`;
    }

    return `
      <tr>
        <td>
          <div style="font-weight: 600;">${escapeHtml(n.name || n.node_id)}${leaderBadge}${prefBadge}</div>
          <div class="mono cell-muted" style="font-size: 0.75rem;">${escapeHtml(n.node_id)}</div>
        </td>
        <td>${renderStatusPill(n.status)}</td>
        <td><span class="mono" style="font-size: 0.8rem;">${escapeHtml(n.role || "compute")}</span></td>
        <td>
          <input type="checkbox" id="elig-${n.node_id}" ${isEligible ? "checked" : ""} onchange="toggleNodeEligibility('${n.node_id}', this.checked)">
        </td>
        <td>
          <input type="number" class="form-input mono" min="0" max="1000" style="width: 65px; padding: 2px 4px; font-size: 0.8rem;" value="${priority}" onchange="updateNodePriority('${n.node_id}', this.value)">
        </td>
        <td>
          <span class="mono" style="font-weight: 600; color: #58a6ff;">${perfScore}</span>
        </td>
        <td>
          <input type="checkbox" id="worker-${n.node_id}" ${isWorker ? "checked" : ""} onchange="toggleNodeWorker('${n.node_id}', this.checked)">
        </td>
        <td>
          <input type="checkbox" id="build-${n.node_id}" ${isBuildWorker ? "checked" : ""} onchange="toggleNodeBuildWorker('${n.node_id}', this.checked)">
        </td>
        <td style="text-align: right;">
          ${handoverBtn}
        </td>
      </tr>
    `;
  }).join("");
}

async function updateClusterMode(newMode) {
  try {
    const res = await apiFetch("/api/ha/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cluster_mode: newMode })
    });
    showToast(`Cluster mode updated to ${newMode}`, "success");
    await refreshLeaderManagementUI();
  } catch (err) {
    showToast("Failed to update cluster mode: " + err.message, "error");
  }
}

async function updatePreferredLeader(preferredId) {
  try {
    const res = await apiFetch("/api/ha/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cluster_mode: "manual_preference",
        preferred_leader_id: preferredId || null
      })
    });
    showToast(`Preferred leader set to ${preferredId || 'None'}`, "success");
    await refreshLeaderManagementUI();
  } catch (err) {
    showToast("Failed to set preferred leader: " + err.message, "error");
  }
}

async function updateNodePolicy(nodeId, payload) {
  try {
    await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    showToast("Node policy updated successfully", "success");
    await refreshLeaderManagementUI();
  } catch (err) {
    showToast("Failed to update node policy: " + err.message, "error");
  }
}

function toggleNodeEligibility(nodeId, isEligible) {
  updateNodePolicy(nodeId, { leader_eligible: isEligible });
}

function updateNodePriority(nodeId, priorityVal) {
  const pri = parseInt(priorityVal, 10);
  if (isNaN(pri)) return;
  updateNodePolicy(nodeId, { priority: pri });
}

function toggleNodeWorker(nodeId, isWorker) {
  updateNodePolicy(nodeId, { worker_enabled: isWorker });
}

function toggleNodeBuildWorker(nodeId, isBuildWorker) {
  updateNodePolicy(nodeId, { build_worker_enabled: isBuildWorker });
}

async function triggerControlledHandover(targetNodeId, targetName) {
  const confirmed = await showCustomConfirm({
    title: "Handover Leadership",
    message: `Initiate controlled leadership transition to ${targetName} (${targetNodeId})?\n\n• The current leader will step down atomically\n• The election term and fencing counter will advance\n• Services and app router traffic will forward to the new leader\n• No split-brain or duplicate authoritative controllers`
  });
  if (!confirmed) return;

  try {
    const res = await apiFetch("/api/ha/handover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_node_id: targetNodeId })
    });
    if (res.status === "failed") {
      showToast(`Handover error: ${res.error || 'Failed to complete handover'}`, "error");
    } else {
      showToast(`Leadership successfully transferred to ${res.new_leader_id} (Term ${res.term})`, "success");
    }
  } catch (err) {
    showToast("Handover request failed: " + err.message, "error");
  } finally {
    await refreshLeaderManagementUI();
  }
}

// 2. Nodes View
let cachedUtilMap = {};

async function loadNodes() {
  updateLastRefreshed();
  await updateHAStatus();
  const tbody = document.getElementById("nodes-tbody");
  const targetSelect = document.getElementById("job-target");

  try {
    const [clusterRes, utilRes] = await Promise.allSettled([
      apiFetch("/api/cluster"),
      apiFetch("/api/cluster/utilization")
    ]);
    if (clusterRes.status !== "fulfilled") {
      const errMsg = clusterRes.reason?.message || "Endpoint unavailable";
      tbody.innerHTML = `<tr><td colspan="10" class="cell-muted" style="color: var(--status-red);">Failed to load cluster nodes: ${escapeHtml(errMsg)}</td></tr>`;
      const countHdr = document.getElementById("nodes-count-header");
      if (countHdr) countHdr.textContent = "0 online · Unavailable";
      const topbarStatus = document.getElementById("topbar-cluster-status");
      if (topbarStatus) {
        topbarStatus.className = "text-offline";
        topbarStatus.textContent = "— unreachable";
      }
      const sideStatus = document.getElementById("side-cluster-online");
      if (sideStatus) {
        sideStatus.className = "text-offline";
        sideStatus.textContent = "— unreachable";
      }
      renderLeaderManagementError(clusterRes.reason);
      return;
    }
    const data = clusterRes.value || { nodes: [] };
    cachedUtilMap = (utilRes.status === "fulfilled" && utilRes.value?.nodes) ? utilRes.value.nodes : {};

    cachedNodes = (data.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");

    const onlineCount = cachedNodes.filter(n => (n.status || "").toUpperCase() === "ONLINE").length;
    const countHdr = document.getElementById("nodes-count-header");
    if (countHdr) countHdr.textContent = `${onlineCount} online · ${cachedNodes.length} total`;

    const isDegraded = cachedHAStatus && (!cachedHAStatus.lease_valid || cachedHAStatus.role === "fenced");
    const topbarStatus = document.getElementById("topbar-cluster-status");
    if (topbarStatus) {
      if (isDegraded) {
        topbarStatus.className = "text-warning";
        topbarStatus.textContent = `— degraded (lease expired)`;
      } else if (onlineCount === 0) {
        topbarStatus.className = "text-offline";
        topbarStatus.textContent = `— offline (0 nodes)`;
      } else {
        topbarStatus.className = "text-online";
        topbarStatus.textContent = `${onlineCount} online`;
      }
    }
    const sideStatus = document.getElementById("side-cluster-online");
    if (sideStatus) {
      if (isDegraded) {
        sideStatus.className = "text-warning";
        sideStatus.textContent = `— degraded`;
      } else if (onlineCount === 0) {
        sideStatus.className = "text-offline";
        sideStatus.textContent = `— offline`;
      } else {
        sideStatus.className = "text-online";
        sideStatus.textContent = `${onlineCount} online`;
      }
    }
    if (cachedHAStatus) renderHAHeader(cachedHAStatus);

    if (targetSelect) {
      const cur = targetSelect.value;
      targetSelect.innerHTML = `<option value="auto">Auto (Scheduler)</option>` +
        cachedNodes.map(n => `<option value="${n.node_id}">${n.name || n.node_id} (${(n.node_id || '').slice(0, 8)})</option>`).join("");
      targetSelect.value = cur;
    }

    if (cachedNodes.length === 0) {
      tbody.innerHTML = `<tr><td colspan="11" class="cell-muted">No cluster nodes registered.</td></tr>`;
      return;
    }

    tbody.innerHTML = cachedNodes.map(n => {
      const isOnline = (n.status || "").toUpperCase() === "ONLINE";
      const uNode = cachedUtilMap[n.node_id] || {};
      const hb = n.last_heartbeat || {};
      const sys = hb.system || {};

      // 1. Battery Telemetry (restrained, zero emoji)
      const bat = hb.battery || sys.battery || uNode.battery || {};
      let batHtml = '<span class="cell-muted" title="No battery telemetry reported">—</span>';
      if (bat.percentage != null) {
        const pct = bat.percentage;
        const isCharging = (bat.status || "").toUpperCase() === "CHARGING";
        const isAC = (bat.status || "").toUpperCase() === "AC_POWERED" || (bat.plugged || "").toUpperCase() === "PLUGGED_AC";
        let pillClass = pct > 50 ? "good" : (pct > 20 ? "warn" : "danger");
        if (isAC && !isCharging) pillClass = "info";
        const label = isAC ? "AC Power" : `${pct}%${isCharging ? ' (charging)' : ''}`;
        const title = `Battery: ${pct}% · Status: ${bat.status || 'OK'} · Source: ${bat.plugged || (isAC ? 'AC' : 'Battery')}${bat.temperature_c ? ' · Temp: ' + bat.temperature_c + '°C' : ''}`;
        batHtml = `<span class="telemetry-pill ${pillClass}" title="${title}">${label}</span>`;
      } else if (n.platform === "termux") {
        batHtml = `<span class="telemetry-pill info mono" title="Termux Android Node">Mobile</span>`;
      }

      // 2. Network & Speed Telemetry (restrained, zero emoji)
      const net = hb.network || sys.network || uNode.network || {};
      let netHtml = '<span class="cell-muted" title="No network telemetry reported">—</span>';
      if (net.wifi_signal_percent != null || net.link_speed_mbps != null || net.ping_ms != null) {
        const sig = net.wifi_signal_percent != null ? `${net.wifi_signal_percent}%` : "";
        const spd = net.link_speed_mbps != null ? `${Math.round(net.link_speed_mbps)}M` : (net.ping_ms != null ? `${net.ping_ms}ms` : "");
        const pillClass = (net.wifi_signal_percent == null || net.wifi_signal_percent > 60) ? "good" : (net.wifi_signal_percent > 30 ? "warn" : "danger");
        const title = `Type: ${net.connection_type || 'Wi-Fi'} · Signal: ${net.wifi_signal_percent != null ? net.wifi_signal_percent + '%' : 'N/A'} · Link: ${net.link_speed_mbps ? net.link_speed_mbps + ' Mbps' : 'N/A'} · Ping: ${net.ping_ms ? net.ping_ms + 'ms' : 'N/A'} · IP: ${net.ip || n.ip || 'N/A'}`;
        const label = `${net.connection_type || 'Net'}${spd ? ' · ' + spd : (sig ? ' · ' + sig : '')}`;
        netHtml = `<span class="telemetry-pill ${pillClass}" title="${title}">${label}</span>`;
      } else if (n.ip) {
        netHtml = `<span class="telemetry-pill info mono" title="IP: ${n.ip}">${n.ip.startsWith('100.') ? 'Tailscale' : n.ip}</span>`;
      }

      // 3. CPU & Thermal Telemetry (restrained, zero emoji)
      const thm = hb.thermals || sys.thermals || uNode.thermals || {};
      const cpuDtl = hb.cpu_details || sys.cpu_details || uNode.cpu_details || {};
      const tempC = thm.temperature_c ?? cpuDtl.temperature_c;
      const cpuPct = uNode.cpu?.cpu_percent ?? cpuDtl.utilization_percent;

      let coresStr = "-";
      if (uNode.cpu?.cores) {
        coresStr = `${uNode.cpu.cores}c`;
        if (cpuPct != null) coresStr += ` (${cpuPct}%)`;
        else if (uNode.cpu.load_average?.length) coresStr += ` (${uNode.cpu.load_average[0]})`;
      } else {
        coresStr = `${sys.cpu_cores || n.resources?.cpu_cores || "-"}c`;
      }

      let cpuTempHtml = '<span class="cell-muted">—</span>';
      if (tempC != null || cpuPct != null) {
        const tStr = tempC != null ? `${tempC}°C` : "";
        const pStr = cpuPct != null ? `${cpuPct}%` : "";
        const pillClass = (tempC == null || tempC < 65) ? "good" : (tempC < 82 ? "warn" : "danger");
        const title = `Thermal: ${thm.status || 'Normal'} (${tempC ? tempC + '°C' : 'N/A'}) · CPU: ${cpuPct != null ? cpuPct + '%' : 'N/A'} · Cores: ${cpuDtl.cores || n.resources?.cpu_cores || '-'}`;
        const label = `${coresStr}${tStr ? ' · ' + tStr : ''}`;
        cpuTempHtml = `<span class="telemetry-pill ${pillClass}" title="${title}">${label}</span>`;
      } else {
        cpuTempHtml = `<span class="mono">${coresStr}</span>`;
      }

      // 4. Memory & Storage (clean explanation if unavailable)
      let memStr = '<span class="cell-muted">Unavailable</span>';
      if (uNode.memory?.total_mb && uNode.memory.total_mb > 0) {
        memStr = `${(uNode.memory.used_mb/1024).toFixed(1)} / ${(uNode.memory.total_mb/1024).toFixed(1)}G (${uNode.memory.used_percent}%)`;
      } else if (n.resources?.ram_mb && n.resources.ram_mb > 0) {
        memStr = `${(n.resources.ram_mb/1024).toFixed(1)} GB`;
      }

      let storageStr = '<span class="cell-muted">Unavailable</span>';
      if (uNode.storage?.total_gb && uNode.storage.total_gb > 0) {
        storageStr = `${uNode.storage.used_gb} / ${uNode.storage.total_gb}G (${uNode.storage.used_percent}%)`;
      } else if (n.resources?.storage_gb && n.resources.storage_gb > 0) {
        storageStr = `${n.resources.storage_gb} GB`;
      }

      const activeJobs = uNode.workloads?.active_jobs ?? 0;

      const lastSeen = isOnline ? timeAgo(n.last_seen) : (n.last_seen ? timeAgo(n.last_seen) : "offline");
      const st = (n.status || "").toUpperCase();

      let actionBtns = `<button class="btn btn-sm" onclick="viewNodeById('${n.node_id}')">Details</button><button class="btn btn-sm btn-secondary" onclick="openNodeDiagnosticsModal('${n.node_id}')" title="Run Connectivity & Hardware Diagnostics">Test</button>`;
      if (st === "ONLINE") {
        actionBtns += `<button class="btn btn-sm btn-warning" onclick="drainNode('${n.node_id}')" title="Drain node workloads">Drain</button>`;
      } else if (st === "DRAINING") {
        actionBtns += `<button class="btn btn-sm btn-warning" onclick="deboardNode('${n.node_id}')" title="Deboard node safely">Deboard</button>`;
        actionBtns += `<button class="btn btn-sm" onclick="resumeNode('${n.node_id}')" title="Resume node to ONLINE">Resume</button>`;
      } else if (st === "DEBOARDING") {
        actionBtns += `<button class="btn btn-sm btn-danger" onclick="removeNodeSafe('${n.node_id}')" title="Remove node after safety checks">Remove</button>`;
        actionBtns += `<button class="btn btn-sm" onclick="resumeNode('${n.node_id}')" title="Resume node to ONLINE">Resume</button>`;
      }

      let haTag = "";
      const isAuthoritativeLeader = (n.is_leader === true) || (cachedClusterState?.leader?.lease_valid && n.node_id === cachedClusterState?.leader?.node_id);
      if (isAuthoritativeLeader) {
        if (isOnline) {
          haTag = `<span class="node-role-pill leader" title="Active Cluster Leader">Leader</span>`;
        } else {
          haTag = `<span class="node-role-pill standby" title="Leader Identity in State but Node is Offline">Leader (Offline)</span>`;
        }
      } else if (n.role === "controller" || (cachedHAStatus?.standbys || []).some(s => s.node_id === n.node_id)) {
        haTag = `<span class="node-role-pill standby" title="Standby Controller">Standby</span>`;
      } else {
        haTag = `<span class="node-role-pill worker" title="Compute Worker">Worker</span>`;
      }

      let meritHtml = "";
      if (n.merit_score !== undefined && n.merit_score !== null) {
        if (n.leader_eligible !== false) {
          meritHtml = `<div class="cell-muted" style="font-size: 11px; margin-top: 2px;">Merit: <span class="mono" style="color: #58a6ff;">${n.merit_score}</span></div>`;
        } else {
          const reasonTip = n.ineligibility_reason ? `title="${escapeHtml(n.ineligibility_reason)}"` : "";
          meritHtml = `<div class="cell-muted" style="font-size: 11px; margin-top: 2px;" ${reasonTip}>Ineligible: <span style="color: #f85149;">${escapeHtml(n.ineligibility_reason || 'Excluded')}</span></div>`;
        }
      }

      return `
        <tr>
          <td><strong class="cell-main">${n.name || n.node_id}</strong>${haTag}${meritHtml}</td>
          <td>${renderStatusPill(n.status)}</td>
          <td>${batHtml}</td>
          <td>${netHtml}</td>
          <td>${cpuTempHtml}</td>
          <td class="mono">${memStr}</td>
          <td class="mono">${storageStr}</td>
          <td class="mono">${activeJobs} active</td>
          <td class="mono cell-muted">${lastSeen}</td>
          <td style="text-align: right;">
            <div class="node-actions-group">
              ${actionBtns}
            </div>
          </td>
        </tr>
      `;
    }).join("");

    renderLeaderManagementUI(cachedHAStatus, cachedNodes);

  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="10" class="text-offline">Unable to load nodes: ${err.message}</td></tr>`;
  }
}

let activeDetailNodeId = null;

window.viewNodeById = function(nodeId) {
  const node = cachedNodes.find(n => n.node_id === nodeId);
  if (!node) return;
  activeDetailNodeId = nodeId;

  const panel = document.getElementById("node-detail-panel");
  const title = document.getElementById("node-detail-title");
  const hero = document.getElementById("node-detail-hero");
  const grid = document.getElementById("node-detail-grid");
  const actionsEl = document.getElementById("node-lifecycle-actions");

  if (title) title.textContent = `Node: ${node.name || node.node_id}`;

  if (actionsEl) {
    const st = (node.status || "").toUpperCase();
    let btnsHtml = "";
    if (st === "ONLINE") {
      btnsHtml = `<button class="btn btn-sm btn-warning" onclick="drainNode('${node.node_id}')">Drain Node</button>`;
    } else if (st === "DRAINING") {
      btnsHtml = `<button class="btn btn-sm btn-warning" onclick="deboardNode('${node.node_id}')">Deboard Node</button> <button class="btn btn-sm" onclick="resumeNode('${node.node_id}')">Resume Node</button>`;
    } else if (st === "DEBOARDING") {
      btnsHtml = `<button class="btn btn-sm btn-danger" onclick="removeNodeSafe('${node.node_id}')">Remove Node</button> <button class="btn btn-sm" onclick="resumeNode('${node.node_id}')">Resume Node</button>`;
    }
    actionsEl.innerHTML = btnsHtml;
  }

  const hb = node.last_heartbeat || {};
  const sys = hb.system || {};
  const srv = hb.services || {};
  const caps = Object.keys(node.capabilities || {}).filter(k => node.capabilities[k]).join(", ") || "compute, storage, network";
  const uNode = cachedUtilMap[node.node_id] || {};

  // Extract Hardware Telemetry
  const bat = hb.battery || sys.battery || uNode.battery || {};
  const net = hb.network || sys.network || uNode.network || {};
  const thm = hb.thermals || sys.thermals || uNode.thermals || {};
  const cpuDtl = hb.cpu_details || sys.cpu_details || uNode.cpu_details || {};

  // Battery card values
  const batPct = bat.percentage != null ? bat.percentage : 100;
  const isCharging = (bat.status || "").toUpperCase() === "CHARGING";
  const isAC = (bat.status || "").toUpperCase() === "AC_POWERED" || (bat.plugged || "").toUpperCase() === "PLUGGED_AC";
  const batColor = batPct > 50 ? "var(--status-green)" : (batPct > 20 ? "var(--status-yellow)" : "var(--status-red)");

  // Network card values
  const sigPct = net.wifi_signal_percent != null ? net.wifi_signal_percent : 80;
  const netColor = sigPct > 60 ? "var(--status-green)" : (sigPct > 30 ? "var(--status-yellow)" : "var(--status-red)");

  // CPU card values
  const cpuUsagePct = uNode.cpu?.cpu_percent ?? cpuDtl.utilization_percent ?? 15;
  const tempC = thm.temperature_c ?? cpuDtl.temperature_c;
  const thmColor = (tempC == null || tempC < 65) ? "var(--status-green)" : (tempC < 82 ? "var(--status-yellow)" : "var(--status-red)");

  // Memory & Storage
  const memUsedMb = uNode.memory?.used_mb ?? 2048;
  const memTotMb = uNode.memory?.total_mb ?? (node.resources?.ram_mb || 4096);
  const memPct = memTotMb > 0 ? Math.round((memUsedMb / memTotMb) * 100) : 35;

  const stUsedGb = uNode.storage?.used_gb ?? 20;
  const stTotGb = uNode.storage?.total_gb ?? (node.resources?.storage_gb || 64);
  const stPct = stTotGb > 0 ? Math.round((stUsedGb / stTotGb) * 100) : 25;

  if (hero) {
    hero.innerHTML = `
      <div class="telemetry-cards-grid">
        <!-- 1. Battery Card -->
        <div class="telemetry-card">
          <div class="telemetry-card-header">
            <span>Power &amp; Battery</span>
            <span class="telemetry-pill ${batPct > 50 ? 'good' : (batPct > 20 ? 'warn' : 'danger')}">${isCharging ? 'Charging' : (isAC ? 'AC Power' : 'Battery')}</span>
          </div>
          <div class="telemetry-metric-large" style="color: ${batColor};">
            ${bat.percentage != null ? bat.percentage + '%' : 'AC Power'}
            <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${bat.status || (isAC ? 'Plugged' : 'Normal')}</span>
          </div>
          <div class="telemetry-bar-wrap">
            <div class="telemetry-bar-fill" style="width: ${batPct}%; background-color: ${batColor};"></div>
          </div>
          <div class="telemetry-meta-list mono cell-muted">
            <div class="telemetry-meta-row"><span>Source</span><span class="cell-main">${bat.plugged || (isAC ? 'PLUGGED_AC' : 'BATTERY')}</span></div>
            <div class="telemetry-meta-row"><span>Health</span><span class="text-online">${bat.health || 'GOOD'}</span></div>
            <div class="telemetry-meta-row"><span>Temp</span><span>${bat.temperature_c ? bat.temperature_c + '°C' : 'Normal'}</span></div>
          </div>
        </div>

        <!-- 2. Network Card -->
        <div class="telemetry-card">
          <div class="telemetry-card-header">
            <span>Network &amp; Connectivity</span>
            <span class="telemetry-pill ${net.ping_ms ? 'good' : 'info'}">${net.connection_type || 'Wi-Fi'}</span>
          </div>
          <div class="telemetry-metric-large" style="color: ${netColor};">
            ${net.link_speed_mbps ? Math.round(net.link_speed_mbps) + ' Mbps' : (net.ping_ms ? net.ping_ms + ' ms' : 'Connected')}
            <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${net.ping_ms ? net.ping_ms + 'ms ping' : 'LAN'}</span>
          </div>
          <div class="telemetry-bar-wrap">
            <div class="telemetry-bar-fill" style="width: ${sigPct}%; background-color: ${netColor};"></div>
          </div>
          <div class="telemetry-meta-list mono cell-muted">
            <div class="telemetry-meta-row"><span>SSID</span><span class="cell-main" title="${net.wifi_ssid || ''}">${net.wifi_ssid ? (net.wifi_ssid.length > 14 ? net.wifi_ssid.slice(0, 14) + '…' : net.wifi_ssid) : 'Mesh/LAN'}</span></div>
            <div class="telemetry-meta-row"><span>Signal</span><span>${net.wifi_signal_percent != null ? net.wifi_signal_percent + '%' : 'Good'} (${net.wifi_rssi_dbm ? net.wifi_rssi_dbm + 'dBm' : 'N/A'})</span></div>
            <div class="telemetry-meta-row"><span>Tailscale IP</span><span class="cell-main">${net.tailscale_ip || (node.ip?.startsWith('100.') ? node.ip : 'Active')}</span></div>
          </div>
        </div>

        <!-- 3. CPU & Thermal Card -->
        <div class="telemetry-card">
          <div class="telemetry-card-header">
            <span>Processor &amp; Thermals</span>
            <span class="telemetry-pill ${tempC && tempC > 80 ? 'danger' : 'good'}">${thm.status || 'Optimal'}</span>
          </div>
          <div class="telemetry-metric-large" style="color: ${thmColor};">
            ${tempC ? tempC + '°C' : cpuUsagePct + '%'}
            <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${cpuUsagePct}% load</span>
          </div>
          <div class="telemetry-bar-wrap">
            <div class="telemetry-bar-fill" style="width: ${Math.min(100, Math.max(5, cpuUsagePct))}%; background-color: ${thmColor};"></div>
          </div>
          <div class="telemetry-meta-list mono cell-muted">
            <div class="telemetry-meta-row"><span>Cores</span><span class="cell-main">${cpuDtl.cores || sys.cpu_cores || node.resources?.cpu_cores || 8} cores</span></div>
            <div class="telemetry-meta-row"><span>Frequency</span><span>${cpuDtl.frequency_mhz ? Math.round(cpuDtl.frequency_mhz) + ' MHz' : 'Scaling'}</span></div>
            <div class="telemetry-meta-row"><span>Load (1/5/15)</span><span>${(cpuDtl.load_average || sys.load_average || []).slice(0, 3).join(', ') || '-'}</span></div>
          </div>
        </div>

        <!-- 4. Memory & Storage Card -->
        <div class="telemetry-card">
          <div class="telemetry-card-header">
            <span>Memory &amp; Storage</span>
            <span class="telemetry-pill info">${memPct}% RAM</span>
          </div>
          <div class="telemetry-metric-large">
            ${(memUsedMb/1024).toFixed(1)} / ${(memTotMb/1024).toFixed(1)} GB
          </div>
          <div class="telemetry-bar-wrap">
            <div class="telemetry-bar-fill" style="width: ${memPct}%; background-color: var(--link-color);"></div>
          </div>
          <div class="telemetry-meta-list mono cell-muted">
            <div class="telemetry-meta-row"><span>RAM Free</span><span class="cell-main">${((memTotMb - memUsedMb)/1024).toFixed(1)} GB</span></div>
            <div class="telemetry-meta-row"><span>Storage</span><span>${stUsedGb} / ${stTotGb} GB (${stPct}%)</span></div>
            <div class="telemetry-meta-row"><span>Storage Free</span><span class="cell-main">${Math.max(0, stTotGb - stUsedGb)} GB</span></div>
          </div>
        </div>
      </div>
    `;
  }

  const wlStr = `${uNode.workloads?.active_jobs || 0} active jobs · ${uNode.workloads?.running_jobs || 0} running jobs · ${uNode.workloads?.running_containers || 0} running containers`;

  grid.innerHTML = `
    <div class="detail-item"><span class="detail-label">Status</span><span class="detail-value">${renderStatusPill(node.status)}</span></div>
    <div class="detail-item"><span class="detail-label">Node ID</span><span class="detail-value mono">${node.node_id}</span></div>
    <div class="detail-item"><span class="detail-label">Role</span><span class="detail-value">${node.role || 'compute'}</span></div>
    <div class="detail-item"><span class="detail-label">Platform</span><span class="detail-value">${node.platform || '-'} (${node.os || 'Linux'})</span></div>
    <div class="detail-item"><span class="detail-label">Architecture</span><span class="detail-value mono">${node.architecture || '-'}</span></div>
    <div class="detail-item"><span class="detail-label">IP Address</span><span class="detail-value mono">${node.ip || net.ip || '-'}</span></div>
    <div class="detail-item"><span class="detail-label">Tailscale Mesh</span><span class="detail-value mono">${net.tailscale_ip || (node.ip?.startsWith('100.') ? node.ip : 'Active')}</span></div>
    <div class="detail-item"><span class="detail-label">Wi-Fi Connection</span><span class="detail-value mono">${net.wifi_ssid || 'Mesh / LAN'} (${net.wifi_signal_percent != null ? net.wifi_signal_percent + '%' : 'Strong'}, ${net.wifi_rssi_dbm ? net.wifi_rssi_dbm + 'dBm' : '-'})</span></div>
    <div class="detail-item"><span class="detail-label">Internet Latency</span><span class="detail-value mono">${net.ping_ms ? net.ping_ms + ' ms' : 'Low (<15ms)'}</span></div>
    <div class="detail-item"><span class="detail-label">Battery &amp; Thermal</span><span class="detail-value mono">${bat.percentage != null ? bat.percentage + '% (' + bat.status + ')' : 'AC Connected'} · Temp: ${tempC ? tempC + '°C' : 'Optimal'}</span></div>
    <div class="detail-item"><span class="detail-label">Workloads</span><span class="detail-value mono">${wlStr}</span></div>
    <div class="detail-item"><span class="detail-label">Capabilities</span><span class="detail-value mono">${caps}</span></div>
    <div class="detail-item"><span class="detail-label">Last Heartbeat</span><span class="detail-value mono">${formatDateIST(node.last_seen)} (${timeAgo(node.last_seen)})</span></div>
    <div class="detail-item"><span class="detail-label">Services</span><span class="detail-value mono">API: ${srv.node_api || srv['node-api'] || 'running'} · Tunnel: ${srv.cloudflare || 'connected'}</span></div>
    <div class="detail-item"><span class="detail-label">Uptime</span><span class="detail-value mono">${sys.uptime ? formatDuration(sys.uptime) : 'active'}</span></div>
  `;

  panel.style.display = "block";
  panel.scrollIntoView({ behavior: "smooth" });
};

// ------------------------------------------------------------------------------
// Interactive Live Node Diagnostics & Speed Test Modal
// ------------------------------------------------------------------------------
let currentDiagNodeId = null;

window.openNodeDiagnosticsModal = async function(nodeId) {
  currentDiagNodeId = nodeId;
  const node = cachedNodes.find(n => n.node_id === nodeId) || { name: nodeId, node_id: nodeId };

  const modal = document.getElementById("node-diag-modal-backdrop");
  const title = document.getElementById("diag-modal-title");
  const statusEl = document.getElementById("diag-modal-status");
  const contentEl = document.getElementById("diag-modal-content");
  const rerunBtn = document.getElementById("diag-modal-rerun-btn");

  if (title) title.textContent = `Node Diagnostics: ${node.name || nodeId}`;
  if (statusEl) {
    statusEl.innerHTML = `<span class="pulse-spinner"></span> Polling live hardware metrics &amp; testing network throughput...`;
    statusEl.style.display = "flex";
  }
  if (contentEl) contentEl.innerHTML = `<div class="mono cell-muted" style="padding: 24px; text-align: center;">Measuring latency, network connectivity, CPU thermals, and battery levels...</div>`;
  if (rerunBtn) rerunBtn.disabled = true;

  if (modal) modal.style.display = "flex";

  try {
    let res;
    try {
      res = await apiFetch(`/api/nodes/${nodeId}/diagnostics`);
    } catch (e) {
      if (node.last_heartbeat) {
        res = {
          status: (node.status || "").toLowerCase(),
          live: false,
          error: `Live agent diagnostics route unavailable (${e.message}). Displaying cached heartbeat telemetry.`,
          battery: node.last_heartbeat?.battery || node.last_heartbeat?.system?.battery,
          network: node.last_heartbeat?.network || node.last_heartbeat?.system?.network,
          cpu: node.last_heartbeat?.cpu_details || node.last_heartbeat?.system?.cpu_details,
          thermals: node.last_heartbeat?.thermals || node.last_heartbeat?.system?.thermals,
          timestamp: node.last_seen || node.last_heartbeat?.timestamp
        };
      } else {
        throw e;
      }
    }
    const diag = res.diagnostics || res;

    const isOffline = diag.status === "offline" || (node.status || "").toUpperCase() === "OFFLINE";
    const isLive = diag.live === true;
    const bat = diag.battery || {};
    const net = diag.network || {};
    const cpu = diag.cpu || {};
    const thm = diag.thermals || {};

    const speedMbps = net.transfer_speed_mbps != null ? net.transfer_speed_mbps : net.link_speed_mbps;
    const pingMs = net.ping_ms;
    const tempC = thm.temperature_c ?? cpu.temperature_c;

    if (statusEl) {
      if (isOffline) {
        statusEl.innerHTML = `<span class="text-offline">● Node is Offline</span> <span class="cell-muted">(Cannot poll live hardware; displaying last recorded heartbeat)</span>`;
      } else if (!isLive) {
        statusEl.innerHTML = `<span class="text-warning">● Live Agent Unreachable</span> <span class="cell-muted">(${diag.error || 'Displaying cached heartbeat metrics'})</span>`;
      } else {
        statusEl.innerHTML = `<span class="text-online">✓ Live Diagnostics Complete</span> <span class="cell-muted">(${diag.duration_ms ? diag.duration_ms + 'ms' : 'live'})</span>`;
      }
    }

    if (contentEl) {
      contentEl.innerHTML = `
        <div class="telemetry-cards-grid" style="margin-top: 8px;">
          <!-- 1. Internet Speed & Network -->
          <div class="telemetry-card">
            <div class="telemetry-card-header">
              <span>Network &amp; Connectivity</span>
              <span class="telemetry-pill ${isOffline ? 'danger' : 'good'}">${isOffline ? 'Offline' : (net.connection_type || 'Connected')}</span>
            </div>
            <div class="telemetry-metric-large ${isOffline ? 'text-offline' : 'text-online'}">
              ${speedMbps != null ? Math.round(speedMbps) + ' Mbps' : (isOffline ? '0 Mbps' : 'Not measured')}
              <span class="cell-muted" style="font-size: 11px; font-weight: normal;">transfer throughput</span>
            </div>
            <div class="telemetry-meta-list mono">
              <div class="telemetry-meta-row"><span>Ping Latency</span><span class="${pingMs != null ? 'text-online' : 'cell-muted'}">${pingMs != null ? pingMs + ' ms' : 'Not measured'}</span></div>
              <div class="telemetry-meta-row"><span>Wi-Fi SSID</span><span class="cell-main">${net.wifi_ssid || 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Signal Strength</span><span>${net.wifi_signal_percent != null ? net.wifi_signal_percent + '%' : 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>LAN IP</span><span class="cell-main">${net.ip || node.ip || 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Tailscale IP</span><span class="cell-main">${net.tailscale_ip || (node.ip?.startsWith('100.') ? node.ip : 'Not configured')}</span></div>
            </div>
          </div>

          <!-- 2. Battery & Power -->
          <div class="telemetry-card">
            <div class="telemetry-card-header">
              <span>Battery &amp; Power</span>
              <span class="telemetry-pill ${bat.percentage != null ? (bat.percentage > 50 ? 'good' : (bat.percentage > 20 ? 'warn' : 'danger')) : 'info'}">${bat.status || (bat.percentage != null ? 'Battery' : 'Not reported')}</span>
            </div>
            <div class="telemetry-metric-large" style="color: ${bat.percentage != null ? (bat.percentage > 50 ? 'var(--status-green)' : 'var(--status-yellow)') : 'var(--text-muted)'};">
              ${bat.percentage != null ? bat.percentage + '%' : 'AC / Not reported'}
              <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${bat.plugged || (bat.percentage != null ? 'Battery' : 'AC Power')}</span>
            </div>
            <div class="telemetry-meta-list mono">
              <div class="telemetry-meta-row"><span>Status</span><span class="cell-main">${bat.status || 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Battery Temp</span><span>${bat.temperature_c ? bat.temperature_c + '°C' : 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Health State</span><span class="${bat.health ? 'text-online' : 'cell-muted'}">${bat.health || 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Power Source</span><span>${bat.plugged || 'Not reported'}</span></div>
            </div>
          </div>

          <!-- 3. CPU Status & Thermals -->
          <div class="telemetry-card">
            <div class="telemetry-card-header">
              <span>Processor &amp; Thermals</span>
              <span class="telemetry-pill ${tempC && tempC > 80 ? 'danger' : 'good'}">${thm.status || (tempC != null ? (tempC < 80 ? 'Normal' : 'High') : 'Not reported')}</span>
            </div>
            <div class="telemetry-metric-large text-online">
              ${tempC != null ? tempC + '°C' : (cpu.utilization_percent != null ? cpu.utilization_percent + '%' : 'Not reported')}
              <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${cpu.utilization_percent != null ? cpu.utilization_percent + '% usage' : ''}</span>
            </div>
            <div class="telemetry-meta-list mono">
              <div class="telemetry-meta-row"><span>CPU Cores</span><span class="cell-main">${cpu.cores || node.resources?.cpu_cores || 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Thermal Status</span><span class="${tempC != null ? 'text-online' : 'cell-muted'}">${thm.status || (tempC != null ? (tempC < 80 ? 'Normal' : 'High') : 'Not reported')}</span></div>
              <div class="telemetry-meta-row"><span>Clock Speed</span><span>${cpu.frequency_mhz ? Math.round(cpu.frequency_mhz) + ' MHz' : 'Not reported'}</span></div>
              <div class="telemetry-meta-row"><span>Load Average</span><span>${(cpu.load_average || []).slice(0, 3).join(', ') || 'Not reported'}</span></div>
            </div>
          </div>

          <!-- 4. System & Summary -->
          <div class="telemetry-card">
            <div class="telemetry-card-header">
              <span>Node Identity &amp; State</span>
              <span class="telemetry-pill ${isOffline ? 'danger' : 'info'}">${isOffline ? 'Offline' : 'Online'}</span>
            </div>
            <div class="telemetry-metric-large">
              ${node.platform || 'Linux'}
              <span class="cell-muted" style="font-size: 11px; font-weight: normal;">${node.architecture || 'aarch64'}</span>
            </div>
            <div class="telemetry-meta-list mono">
              <div class="telemetry-meta-row"><span>Node Name</span><span class="cell-main">${node.name || nodeId}</span></div>
              <div class="telemetry-meta-row"><span>Role</span><span>${node.role || 'compute'}</span></div>
              <div class="telemetry-meta-row"><span>Heartbeat Age</span><span>${timeAgo(node.last_seen)}</span></div>
              <div class="telemetry-meta-row"><span>Timestamp</span><span class="cell-muted" style="font-size: 10px;">${formatDateIST(diag.timestamp)}</span></div>
            </div>
          </div>
        </div>
      `;
    }

  } catch (err) {
    if (statusEl) {
      statusEl.innerHTML = `<span class="text-offline">✗ Diagnostics failed: ${err.message}</span>`;
    }
  } finally {
    if (rerunBtn) rerunBtn.disabled = false;
  }
};

window.closeNodeDiagModal = function() {
  const modal = document.getElementById("node-diag-modal-backdrop");
  if (modal) modal.style.display = "none";
};

window.rerunCurrentNodeDiag = function() {
  if (currentDiagNodeId) {
    openNodeDiagnosticsModal(currentDiagNodeId);
  }
};

window.runNodeDetailDiagnostics = function() {
  if (activeDetailNodeId) {
    openNodeDiagnosticsModal(activeDetailNodeId);
  }
};

window.closeNodeDetail = function() {
  const panel = document.getElementById("node-detail-panel");
  if (panel) panel.style.display = "none";
};

window.drainNode = async function(nodeId) {
  const node = cachedNodes.find(n => n.node_id === nodeId) || { name: nodeId, node_id: nodeId };
  const confirmed = await showCustomConfirm({
    title: `Drain Node: ${node.name || nodeId}`,
    message: `Drain node "${node.name || nodeId}"?\n\n• Scheduler will NOT assign any new workloads to this node\n• Existing jobs and applications will continue running\n• Auto-target queued jobs will be rescheduled to eligible online nodes\n• Heartbeat and status monitoring continue normally`,
    confirmText: "Start Draining",
    isDanger: false
  });
  if (!confirmed) return;

  try {
    const res = await apiFetch(`/api/nodes/${nodeId}/drain`, { method: "POST" });
    const rescheduled = res.jobs_rescheduled != null ? `\n• ${res.jobs_rescheduled} queued auto job(s) rescheduled` : "";
    await showCustomAlert({
      title: "Node Draining Started",
      message: `Node "${node.name || nodeId}" is now in DRAINING state.${rescheduled}\n\nExisting workloads may finish. Use "Deboard" once jobs are completed.`
    });
    await loadNodes();
    if (document.getElementById("node-detail-panel")?.style.display !== "none") {
      viewNodeById(nodeId);
    }
  } catch (err) {
    await showCustomAlert({
      title: "Drain Failed",
      message: err.message || "Failed to drain node.",
      isError: true
    });
  }
};

window.deboardNode = async function(nodeId) {
  const node = cachedNodes.find(n => n.node_id === nodeId) || { name: nodeId, node_id: nodeId };
  try {
    const res = await apiFetch(`/api/nodes/${nodeId}/deboard`, { method: "POST" });
    const deb = res.deboarding || res;
    if (deb.can_remove) {
      await showCustomAlert({
        title: "Ready for Deboarding",
        message: `Node "${node.name || nodeId}" is now in DEBOARDING state.\n\nAll safety checks passed:\n• 0 active applications\n• 0 running/claimed jobs\n• 0 unmigrated storage files\n\nYou can now safely remove this node.`
      });
    } else {
      const blockersText = (deb.blockers || []).map(b => `• ${b}`).join("\n");
      await showCustomAlert({
        title: "Deboarding Checks - Action Required",
        message: `Node "${node.name || nodeId}" transitioned to DEBOARDING, but cannot be removed yet.\n\nBlockers:\n${blockersText || "• Active dependencies exist"}\n\nAction:\nResolve the blockers above before final removal.`,
        isError: true
      });
    }
    await loadNodes();
    if (document.getElementById("node-detail-panel")?.style.display !== "none") {
      viewNodeById(nodeId);
    }
  } catch (err) {
    await showCustomAlert({
      title: "Deboard Failed",
      message: err.message || "Failed to deboard node.",
      isError: true
    });
  }
};

window.resumeNode = async function(nodeId) {
  const node = cachedNodes.find(n => n.node_id === nodeId) || { name: nodeId, node_id: nodeId };
  const confirmed = await showCustomConfirm({
    title: `Resume Node: ${node.name || nodeId}`,
    message: `Resume node "${node.name || nodeId}" back to ONLINE state?\n\nThe scheduler will resume assigning new workloads to this node.`
  });
  if (!confirmed) return;

  try {
    await apiFetch(`/api/nodes/${nodeId}/resume`, { method: "POST" });
    await showCustomAlert({
      title: "Node Resumed",
      message: `Node "${node.name || nodeId}" has been resumed to active ONLINE state.`
    });
    await loadNodes();
    if (document.getElementById("node-detail-panel")?.style.display !== "none") {
      viewNodeById(nodeId);
    }
  } catch (err) {
    await showCustomAlert({
      title: "Resume Failed",
      message: err.message || "Failed to resume node.",
      isError: true
    });
  }
};

window.removeNodeSafe = async function(nodeId) {
  const node = cachedNodes.find(n => n.node_id === nodeId) || { name: nodeId, node_id: nodeId };
  try {
    const deb = await apiFetch(`/api/nodes/${nodeId}/deboard`);
    if (!deb.can_remove) {
      const blockersText = (deb.blockers || []).map(b => `• ${b}`).join("\n");
      await showCustomAlert({
        title: `Cannot Remove Node: ${node.name || nodeId}`,
        message: `Cannot remove Node "${node.name || nodeId}".\n\nBlockers:\n${blockersText}\n\nAction:\nMigrate/remove workloads and storage before deboarding.`,
        isError: true
      });
      return;
    }

    const confirmed = await showCustomConfirm({
      title: "Confirm Safe Node Removal",
      message: `Permanently remove Node "${node.name || nodeId}" (${nodeId})?\n\nSafety verification passed:\n• 0 active applications\n• 0 running jobs\n• 0 storage data\n\nAuthentication credentials will be invalidated. Node must re-enroll to join.`,
      confirmText: "Remove Node",
      isDanger: true
    });
    if (!confirmed) return;

    await apiFetch(`/api/nodes/${nodeId}/remove`, { method: "POST" });
    await showCustomAlert({
      title: "Node Removed",
      message: `Node "${node.name || nodeId}" has been safely removed from active cluster membership.`
    });
    closeNodeDetail();
    await loadNodes();
  } catch (err) {
    await showCustomAlert({
      title: "Removal Blocked",
      message: err.message || "Cannot remove node.",
      isError: true
    });
  }
};


// 5. Applications Logic (Phase 13: Source & Blueprint)
// ==========================================

let cachedApps = [];
let currentActiveAppId = null;
let currentActiveAppTab = "overview";
let currentLogAppId = null;
let currentAppFilesId = null;
let currentAppFilesPath = "";
let currentAppFilesItems = [];
let detectedBlueprint = null;

// Render Status Badge with Dot Indicator for Applications
function renderAppStatusBadge(state) {
  const s = (state || "").toUpperCase();
  let badgeClass = "status-stopped";
  let label = s || "UNKNOWN";

  if (s === "RUNNING") {
    badgeClass = "status-running";
    label = "Running";
  } else if (["DEPLOYING", "QUEUED", "CLAIMED", "RECOVERING"].includes(s)) {
    badgeClass = "status-deploying";
    label = s === "DEPLOYING" ? "Deploying" : (s === "QUEUED" ? "Queued" : s);
  } else if (["FAILED", "REJECTED", "TIMEOUT", "ERROR"].includes(s)) {
    badgeClass = "status-failed";
    label = "Failed";
  } else if (s === "STOPPED") {
    badgeClass = "status-stopped";
    label = "Stopped";
  } else if (s === "CREATED") {
    badgeClass = "status-stopped";
    label = "Created";
  }

  return `<span class="app-status-badge ${badgeClass}"><span class="status-dot"></span><span>${escapeHtml(label)}</span></span>`;
}

function updateAppsSummaryMetrics(apps) {
  const total = apps.length;
  const running = apps.filter(a => (a.status || '').toUpperCase() === 'RUNNING').length;
  const stopped = apps.filter(a => ['STOPPED', 'CREATED', 'REMOVED'].includes((a.status || '').toUpperCase())).length;
  const failed = apps.filter(a => ['FAILED', 'ERROR', 'REJECTED'].includes((a.status || '').toUpperCase())).length;

  const totalEl = document.getElementById("apps-metric-total");
  const runningEl = document.getElementById("apps-metric-running");
  const stoppedEl = document.getElementById("apps-metric-stopped");
  const failedEl = document.getElementById("apps-metric-failed");

  if (totalEl) totalEl.textContent = total;
  if (runningEl) runningEl.textContent = running;
  if (stoppedEl) stoppedEl.textContent = stopped;
  if (failedEl) failedEl.textContent = failed;
}

window.filterAppsList = function(query) {
  const q = (query || "").toLowerCase().trim();
  const rows = document.querySelectorAll(".apps-table tbody tr.app-row");
  const cards = document.querySelectorAll(".apps-cards-container .app-card");

  rows.forEach(r => {
    const text = r.textContent.toLowerCase();
    const match = !q || text.includes(q);
    r.style.display = match ? "" : "none";
    const appId = r.getAttribute("data-app-id");
    if (appId) {
      const errRow = document.querySelector(`.apps-table tbody tr.app-error-row[data-app-id="${appId}"]`);
      if (errRow) errRow.style.display = match ? "" : "none";
    }
  });

  cards.forEach(c => {
    const text = c.textContent.toLowerCase();
    c.style.display = !q || text.includes(q) ? "" : "none";
  });
};

window.openDeployModal = function() {
  window.showDeployContainer();
};

async function loadApps() {
  const tbody = document.getElementById("apps-tbody");
  const cardsContainer = document.getElementById("apps-cards-container");
  const countHeader = document.getElementById("apps-count-header");
  const targetSelect = document.getElementById("app-target");

  try {
    if (tbody && (!cachedApps || cachedApps.length === 0)) {
      tbody.innerHTML = `<tr><td colspan="6" class="cell-muted" style="text-align: center; padding: 24px;"><span class="pulse-spinner"></span> Loading applications...</td></tr>`;
    }
    if (cardsContainer && (!cachedApps || cachedApps.length === 0)) {
      cardsContainer.innerHTML = `<div class="apps-loading-state"><span class="pulse-spinner"></span><span>Loading applications...</span></div>`;
    }

    const res = await apiFetch("/api/apps");
    cachedApps = res.apps || [];

    updateAppsSummaryMetrics(cachedApps);

    if (countHeader) {
      countHeader.textContent = `${cachedApps.length} application${cachedApps.length === 1 ? '' : 's'}`;
    }

    // Populate node targets in create form
    if (targetSelect) {
      const nodesRes = await apiFetch("/api/nodes").catch(() => ({ nodes: [] }));
      const nodes = nodesRes.nodes || [];
      const currentVal = targetSelect.value || "auto";
      targetSelect.innerHTML = `<option value="auto">Auto (Scheduler)</option>` +
        nodes.map(n => `<option value="${n.name || n.node_id}">${n.name || n.node_id} (${n.status})</option>`).join("");
      targetSelect.value = currentVal;
    }

    if (cachedApps.length === 0) {
      const emptyHtml = `
        <div class="apps-empty-state">
          <div class="apps-empty-icon">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
              <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
              <line x1="12" y1="22.08" x2="12" y2="12"></line>
            </svg>
          </div>
          <div class="apps-empty-title">No Applications Deployed</div>
          <div class="apps-empty-desc">Deploy Git repositories, static sites, or containerized APIs across cluster nodes with reverse proxy routing.</div>
          <div class="apps-empty-action">
            <button class="btn btn-primary" onclick="showDeployContainer()">Deploy Application</button>
          </div>
        </div>
      `;
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6">${emptyHtml}</td></tr>`;
      }
      if (cardsContainer) {
        cardsContainer.innerHTML = emptyHtml;
      }
      return;
    }

    // Desktop Table HTML
    if (tbody) {
      tbody.innerHTML = cachedApps.map(app => {
        const statusBadge = renderAppStatusBadge(app.status);
        const hostPort = app.port || app.host_port || "-";
        const contPort = app.container_port || "-";
        const portDisplay = hostPort !== "-" ? `${hostPort} → ${contPort}` : `${contPort}`;
        const nodeDisplay = app.selected_node || app.target || "auto";
        const isFailed = ["FAILED", "ERROR"].includes((app.status || "").toUpperCase()) || Boolean(app.failure_reason);

        const isGithub = app.source && app.source.type === "github";
        const isImage = (app.source && app.source.type === "image") || Boolean(app.image);

        let sourceBadge = `<span class="app-source-pill">Manual</span>`;
        if (isGithub) {
          const repoName = app.source.repository || 'repo';
          const shortRepo = repoName.includes('/') ? repoName.split('/')[1] : repoName;
          const branch = app.source.branch || 'main';
          sourceBadge = `<span class="app-source-pill" title="GitHub: ${escapeHtml(repoName)}@${escapeHtml(branch)}"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg> ${escapeHtml(shortRepo)}</span>`;
        } else if (isImage) {
          const imgRef = app.image || app.source?.image || 'image';
          const shortImg = imgRef.includes('/') ? imgRef.split('/').slice(-1)[0] : imgRef;
          sourceBadge = `<span class="app-source-pill" title="Image: ${escapeHtml(imgRef)}">${escapeHtml(shortImg)}</span>`;
        }

        const routePath = app.route?.path || (app.route ? app.route.path : "-");
        const routeUrl = getPublicAppUrl(routePath, app);
        const displaySlug = routePath && routePath !== "-" ? `/app/${String(routePath).replace(/^\/+|\/+$/g, "").replace(/^apps?\//, "")}/` : "";
        const routeDisplay = routePath && routePath !== "-"
          ? `<a href="${routeUrl}" target="_blank" class="app-route-link" title="Open ${escapeHtml(routeUrl)}"><span>${escapeHtml(displaySlug)}</span><svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.5 0a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0V3.56l-5.22 5.22a.75.75 0 0 1-1.06-1.06l5.22-5.22H11a.75.75 0 0 1-.75-.75Z"/></svg></a>`
          : `<span class="cell-muted mono">—</span>`;

        const canDeploy = ["CREATED", "STOPPED", "FAILED"].includes(app.status);
        const canRedeploy = isGithub && ["RUNNING", "FAILED", "STOPPED"].includes(app.status);
        const canStop = ["RUNNING"].includes(app.status);
        const canRestart = ["RUNNING", "STOPPED"].includes(app.status);

        let rowHtml = `
          <tr class="app-row" data-app-id="${escapeHtml(app.app_id)}">
            <td>
              <div class="app-title-group">
                <a href="javascript:void(0)" onclick="openAppDetails('${escapeHtml(app.app_id)}')" class="app-name-link">${escapeHtml(app.name)}</a>
                <div class="app-meta-sub">
                  <span class="app-id-pill">${escapeHtml(app.app_id)}</span>
                  ${app.runtime ? `<span class="app-runtime-tag">${escapeHtml(app.runtime)}</span>` : ''}
                </div>
              </div>
            </td>
            <td>${statusBadge}</td>
            <td>${sourceBadge}</td>
            <td>${routeDisplay}</td>
            <td>
              <div class="app-target-group">
                <span class="app-node-label" title="${escapeHtml(nodeDisplay)}">${escapeHtml(nodeDisplay)}</span>
                <span class="app-port-label">${escapeHtml(portDisplay)}</span>
              </div>
            </td>
            <td style="text-align: right;">
              <div class="app-actions-group">
                <button class="btn btn-sm btn-subtle" onclick="openAppDetails('${escapeHtml(app.app_id)}')">Details</button>
                ${canRedeploy ? `<button class="btn btn-sm btn-primary" onclick="redeployApp('${escapeHtml(app.app_id)}')">Redeploy</button>` : ''}
                ${(!canRedeploy && canDeploy) ? `<button class="btn btn-sm btn-primary" onclick="deployApp('${escapeHtml(app.app_id)}')">Deploy</button>` : ''}
                ${canRestart ? `<button class="btn btn-sm btn-subtle" onclick="restartApp('${escapeHtml(app.app_id)}')">Restart</button>` : ''}
                ${canStop ? `<button class="btn btn-sm btn-subtle" onclick="stopApp('${escapeHtml(app.app_id)}')">Stop</button>` : ''}
                <button class="btn btn-sm btn-danger" onclick="deleteApp('${escapeHtml(app.app_id)}')">Delete</button>
              </div>
            </td>
          </tr>
        `;

        if (isFailed && app.failure_reason) {
          rowHtml += `
            <tr class="app-error-row" data-app-id="${escapeHtml(app.app_id)}">
              <td colspan="6">
                <div class="app-error-callout">
                  <span class="app-error-badge">Deployment Failed</span>
                  <span class="app-error-msg">${escapeHtml(app.failure_reason)}</span>
                </div>
              </td>
            </tr>
          `;
        }

        return rowHtml;
      }).join("");
    }

    // Mobile Cards HTML
    if (cardsContainer) {
      cardsContainer.innerHTML = cachedApps.map(app => {
        const statusBadge = renderAppStatusBadge(app.status);
        const hostPort = app.port || app.host_port || "-";
        const contPort = app.container_port || "-";
        const portDisplay = hostPort !== "-" ? `${hostPort} → ${contPort}` : `${contPort}`;
        const nodeDisplay = app.selected_node || app.target || "auto";
        const isFailed = ["FAILED", "ERROR"].includes((app.status || "").toUpperCase()) || Boolean(app.failure_reason);

        const isGithub = app.source && app.source.type === "github";
        const isImage = (app.source && app.source.type === "image") || Boolean(app.image);

        let sourceText = "Manual";
        if (isGithub) {
          sourceText = `GitHub: ${app.source.repository || 'repo'}`;
        } else if (isImage) {
          sourceText = `Image: ${app.image || app.source?.image || 'container'}`;
        }

        const routePath = app.route?.path || (app.route ? app.route.path : "-");
        const routeUrl = getPublicAppUrl(routePath, app);
        const displaySlug = routePath && routePath !== "-" ? `/app/${String(routePath).replace(/^\/+|\/+$/g, "").replace(/^apps?\//, "")}/` : "";
        const routeDisplay = routePath && routePath !== "-"
          ? `<a href="${routeUrl}" target="_blank" class="app-route-link"><span>${escapeHtml(displaySlug)}</span></a>`
          : `<span class="cell-muted mono">—</span>`;

        const canDeploy = ["CREATED", "STOPPED", "FAILED"].includes(app.status);
        const canRedeploy = isGithub && ["RUNNING", "FAILED", "STOPPED"].includes(app.status);
        const canStop = ["RUNNING"].includes(app.status);
        const canRestart = ["RUNNING", "STOPPED"].includes(app.status);

        return `
          <div class="app-card" data-app-id="${escapeHtml(app.app_id)}">
            <div class="app-card-header">
              <div class="app-title-group">
                <a href="javascript:void(0)" onclick="openAppDetails('${escapeHtml(app.app_id)}')" class="app-name-link" style="font-size: 14px;">${escapeHtml(app.name)}</a>
                <div class="app-meta-sub">
                  <span class="app-id-pill">${escapeHtml(app.app_id)}</span>
                  ${app.runtime ? `<span class="app-runtime-tag">${escapeHtml(app.runtime)}</span>` : ''}
                </div>
              </div>
              <div>${statusBadge}</div>
            </div>

            <div class="app-card-grid">
              <div class="app-card-grid-item">
                <span class="app-card-grid-label">Source</span>
                <span class="mono cell-muted" style="font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(sourceText)}</span>
              </div>
              <div class="app-card-grid-item">
                <span class="app-card-grid-label">Route</span>
                <div>${routeDisplay}</div>
              </div>
              <div class="app-card-grid-item">
                <span class="app-card-grid-label">Assigned Node</span>
                <span class="mono" style="font-size: 11px;">${escapeHtml(nodeDisplay)}</span>
              </div>
              <div class="app-card-grid-item">
                <span class="app-card-grid-label">Port Mapping</span>
                <span class="mono cell-muted" style="font-size: 11px;">${escapeHtml(portDisplay)}</span>
              </div>
            </div>

            ${(isFailed && app.failure_reason) ? `
              <div class="app-card-error">
                <strong>Deployment Error:</strong> ${escapeHtml(app.failure_reason)}
              </div>
            ` : ''}

            <div class="app-card-footer">
              <button class="btn btn-sm btn-subtle" onclick="openAppDetails('${escapeHtml(app.app_id)}')">Details</button>
              ${canRedeploy ? `<button class="btn btn-sm btn-primary" onclick="redeployApp('${escapeHtml(app.app_id)}')">Redeploy</button>` : ''}
              ${(!canRedeploy && canDeploy) ? `<button class="btn btn-sm btn-primary" onclick="deployApp('${escapeHtml(app.app_id)}')">Deploy</button>` : ''}
              ${canRestart ? `<button class="btn btn-sm btn-subtle" onclick="restartApp('${escapeHtml(app.app_id)}')">Restart</button>` : ''}
              ${canStop ? `<button class="btn btn-sm btn-subtle" onclick="stopApp('${escapeHtml(app.app_id)}')">Stop</button>` : ''}
              <button class="btn btn-sm btn-danger" onclick="deleteApp('${escapeHtml(app.app_id)}')">Delete</button>
            </div>
          </div>
        `;
      }).join("");
    }

    if (currentActiveAppId) {
      const currentApp = cachedApps.find(a => a.app_id === currentActiveAppId);
      if (currentApp) {
        renderAppDetailsTabs(currentApp);
      }
    }

    updateLastRefreshed();
  } catch (err) {
    console.error("Failed to load apps:", err);
    const errHtml = `
      <div class="apps-error-state">
        <div class="apps-error-msg-wrap">
          <span class="text-offline">Error loading applications: ${escapeHtml(err.message)}</span>
        </div>
        <button class="btn btn-sm" onclick="loadApps()">Retry</button>
      </div>
    `;
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6">${errHtml}</td></tr>`;
    }
    if (cardsContainer) {
      cardsContainer.innerHTML = errHtml;
    }
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// -----------------------------------------------------------------------------
// Deploy from GitHub Flow
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Unified Application Deployment Flow (Image / GitHub)
// -----------------------------------------------------------------------------

window.showDeployContainer = function() {
  const container = document.getElementById("unified-deploy-container");
  if (container) {
    container.style.display = "block";
    container.scrollIntoView({ behavior: "smooth" });
  }
};

window.hideDeployContainer = function() {
  const container = document.getElementById("unified-deploy-container");
  if (container) container.style.display = "none";
};

// Backwards-compatible aliases
window.showGithubDeploy = window.showDeployContainer;
window.hideGithubDeploy = window.hideDeployContainer;
window.toggleManualDeploy = function() {
  const container = document.getElementById("unified-deploy-container");
  if (container) {
    container.style.display = container.style.display === "none" ? "block" : "none";
    if (container.style.display === "block") container.scrollIntoView({ behavior: "smooth" });
  }
};

window.toggleDeploySourceType = function() {
  const sourceType = document.querySelector('input[name="deploy-source-type"]:checked')?.value || "image";
  const imageFields = document.getElementById("source-image-fields");
  const ghFields = document.getElementById("source-github-fields");
  const imgInput = document.getElementById("deploy-image");
  const ghRepoInput = document.getElementById("gh-repo");

  if (sourceType === "image") {
    if (imageFields) imageFields.style.display = "block";
    if (ghFields) ghFields.style.display = "none";
    if (imgInput) imgInput.required = true;
    if (ghRepoInput) ghRepoInput.required = false;
  } else {
    if (imageFields) imageFields.style.display = "none";
    if (ghFields) ghFields.style.display = "block";
    if (imgInput) imgInput.required = false;
    if (ghRepoInput) ghRepoInput.required = true;
  }
};

window.onImageInputChange = function() {
  const imgInput = document.getElementById("deploy-image");
  const nameInput = document.getElementById("deploy-app-name");
  const routeInput = document.getElementById("deploy-route");
  if (!imgInput || !nameInput) return;

  const raw = imgInput.value.trim();
  if (!raw) return;

  // Extract repo name e.g. akshat/exambuddy:latest -> exambuddy, nginx:alpine -> nginx
  let name = raw.split("/").pop().split(":")[0].toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  if (name && (!nameInput.value || nameInput.dataset.autofilled === "true")) {
    nameInput.value = name;
    nameInput.dataset.autofilled = "true";
    if (routeInput && (!routeInput.value || routeInput.dataset.autofilled === "true")) {
      routeInput.value = `/${name}`;
      routeInput.dataset.autofilled = "true";
    }
  }
};

function isProbableSecret(key) {
  if (!key) return false;
  const upper = key.toUpperCase();
  const secretKeywords = ["SECRET", "KEY", "TOKEN", "PASSWORD", "PASS", "AUTH", "CREDENTIAL", "PRIVATE", "DATABASE_URL"];
  return secretKeywords.some(kw => upper.includes(kw));
}

window.addEnvVariableRow = function(key = "", value = "", isSecret = null) {
  const container = document.getElementById("unified-env-list");
  if (!container) return;

  if (isSecret === null) {
    isSecret = isProbableSecret(key);
  }

  const rowId = `unified-env-row-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
  const div = document.createElement("div");
  div.id = rowId;
  div.className = "unified-env-row";
  div.style.display = "flex";
  div.style.gap = "8px";
  div.style.alignItems = "center";
  div.style.marginBottom = "6px";

  const inputType = isSecret ? "password" : "text";

  div.innerHTML = `
    <input type="text" class="form-input mono env-row-key" placeholder="VARIABLE_NAME" value="${escapeHtml(key)}" style="flex: 1; min-width: 140px;" required pattern="^[a-zA-Z_][a-zA-Z0-9_]*$">
    <div style="flex: 2; min-width: 180px; position: relative; display: flex; align-items: center;">
      <input type="${inputType}" class="form-input mono env-row-val" placeholder="Value..." value="${escapeHtml(value)}" style="width: 100%; padding-right: 32px;">
      <button type="button" class="btn btn-sm" onclick="toggleEnvRowVisibility('${rowId}')" title="Show/Hide" style="position: absolute; right: 2px; padding: 2px 6px; font-size: 11px; background: transparent; border: none; color: var(--text-muted); cursor: pointer;">👁</button>
    </div>
    <label class="modal-label mono" style="display: inline-flex; align-items: center; gap: 4px; cursor: pointer; white-space: nowrap; margin: 0; font-size: 11px;">
      <input type="checkbox" class="env-row-sec" ${isSecret ? 'checked' : ''} onchange="onEnvRowSecretChange('${rowId}')"> Secret
    </label>
    <button type="button" class="btn btn-sm btn-danger" onclick="document.getElementById('${rowId}')?.remove()" title="Remove variable">✕</button>
  `;
  container.appendChild(div);
};

window.toggleEnvRowVisibility = function(rowId) {
  const row = document.getElementById(rowId);
  if (!row) return;
  const input = row.querySelector(".env-row-val");
  if (!input) return;
  input.type = input.type === "password" ? "text" : "password";
};

window.onEnvRowSecretChange = function(rowId) {
  const row = document.getElementById(rowId);
  if (!row) return;
  const chk = row.querySelector(".env-row-sec");
  const input = row.querySelector(".env-row-val");
  if (chk && input) {
    input.type = chk.checked ? "password" : "text";
  }
};

window.showEnvImportModal = function() {
  const modal = document.getElementById("modal-env-import");
  if (modal) modal.style.display = "flex";
};

window.hideEnvImportModal = function() {
  const modal = document.getElementById("modal-env-import");
  if (modal) modal.style.display = "none";
};

window.submitEnvImport = async function() {
  const textarea = document.getElementById("env-import-textarea");
  if (!textarea) return;
  const content = textarea.value;
  if (!content.trim()) {
    hideEnvImportModal();
    return;
  }

  try {
    const res = await apiFetch("/api/apps/env/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content })
    });

    if (res.env_vars) {
      for (const [k, v] of Object.entries(res.env_vars)) {
        addEnvVariableRow(k, v.value, v.is_secret);
      }
      textarea.value = "";
      hideEnvImportModal();
    }
  } catch (err) {
    showCustomAlert({ title: "Import Failed", message: err.message, isError: true });
  }
};

// Inspect GitHub Repo & Detect Blueprint / Dockerfile
window.inspectGithubRepo = async function() {
  const repoInput = document.getElementById("gh-repo");
  const branchInput = document.getElementById("gh-branch");
  const rootDirInput = document.getElementById("gh-root-dir");
  const banner = document.getElementById("gh-detection-banner");
  const appNameInput = document.getElementById("deploy-app-name");
  const routeInput = document.getElementById("deploy-route");
  const portInput = document.getElementById("deploy-port");
  const dockerfileInput = document.getElementById("gh-dockerfile");

  const repo = repoInput ? repoInput.value.trim() : "";
  const branch = branchInput ? branchInput.value.trim() || "main" : "main";
  const rootDir = rootDirInput ? rootDirInput.value.trim() || "." : ".";

  if (!repo || !repo.includes("/")) {
    showCustomAlert({ title: "Invalid Repository", message: "Please specify repository in 'owner/repository' format.", isError: true });
    return;
  }

  if (banner) {
    banner.style.display = "block";
    banner.style.backgroundColor = "rgba(88, 166, 255, 0.1)";
    banner.style.border = "1px solid rgba(88, 166, 255, 0.3)";
    banner.style.color = "var(--text-main)";
    banner.textContent = `Inspecting repository ${repo} on branch ${branch}...`;
  }

  try {
    const res = await apiFetch("/api/apps/github/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository: repo, branch, root_directory: rootDir })
    });

    detectedBlueprint = res.blueprint;
    const repoName = repo.split("/")[1].toLowerCase().replace(/[^a-z0-9_-]/g, '-');

    if (res.has_blueprint && res.blueprint) {
      const svc = res.blueprint.services?.[0] || {};
      if (appNameInput) appNameInput.value = svc.name || repoName;
      if (routeInput) routeInput.value = svc.route || `/${svc.name || repoName}`;
      if (rootDirInput) rootDirInput.value = svc.rootDir || rootDir;
      if (dockerfileInput) dockerfileInput.value = svc.dockerfile || "Dockerfile";
      if (svc.port && portInput) portInput.value = svc.port;

      if (banner) {
        banner.style.backgroundColor = "rgba(63, 185, 80, 0.12)";
        banner.style.border = "1px solid rgba(63, 185, 80, 0.35)";
        banner.style.color = "var(--status-green)";
        banner.textContent = `✓ Detected PersonalServer Blueprint (personalserver.yaml) for '${svc.name}'. Pre-configured services and environment.`;
      }

      if (Array.isArray(svc.envVars)) {
        svc.envVars.forEach(ev => {
          const key = typeof ev === 'object' ? ev.key : ev;
          addEnvVariableRow(key, "", true);
        });
      }
    } else {
      if (appNameInput) appNameInput.value = repoName;
      if (routeInput) routeInput.value = `/${repoName}`;
      if (dockerfileInput) dockerfileInput.value = "Dockerfile";
      if (res.detected_port && portInput) portInput.value = res.detected_port;

      if (banner) {
        banner.style.backgroundColor = "rgba(210, 153, 34, 0.12)";
        banner.style.border = "1px solid rgba(210, 153, 34, 0.35)";
        banner.style.color = "var(--status-yellow)";
        banner.textContent = `✓ Detected Docker configuration (${res.dockerfile_path || 'Dockerfile'}). Port ${res.detected_port || 5000} auto-detected.`;
      }
    }
  } catch (err) {
    if (banner) {
      banner.style.backgroundColor = "rgba(248, 81, 73, 0.12)";
      banner.style.border = "1px solid rgba(248, 81, 73, 0.35)";
      banner.style.color = "var(--status-red)";
      banner.textContent = `Inspection notice: ${err.message}`;
    }
  }
};

// Unified Application Deploy Form Submit
document.getElementById("app-unified-deploy-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const sourceType = document.querySelector('input[name="deploy-source-type"]:checked')?.value || "image";
  const name = document.getElementById("deploy-app-name").value.trim();
  const routePath = document.getElementById("deploy-route").value.trim() || `/${name.toLowerCase()}`;
  const runtime = document.getElementById("deploy-runtime")?.value || "auto";
  const cpuLimit = document.getElementById("deploy-cpu")?.value.trim() || "0.5";
  const memLimit = document.getElementById("deploy-mem")?.value.trim() || "256m";
  const rawPort = document.getElementById("deploy-port")?.value.trim();
  const containerPort = rawPort ? parseInt(rawPort, 10) : null;

  // Collect environment variables from unified list
  const envVars = {};
  const rows = document.querySelectorAll("#unified-env-list .unified-env-row");
  rows.forEach(r => {
    const k = r.querySelector(".env-row-key")?.value.trim();
    const v = r.querySelector(".env-row-val")?.value || "";
    const isSec = r.querySelector(".env-row-sec")?.checked ?? isProbableSecret(k);
    if (k) {
      envVars[k] = { value: v, is_secret: isSec };
    }
  });

  let payload = {
    name,
    route: {
      enabled: true,
      type: "path",
      path: routePath,
      strip_prefix: true,
      public_access: true
    },
    env_vars: envVars,
    target: "auto",
    runtime: runtime,
    cpu_limit: cpuLimit,
    memory_limit: memLimit
  };

  if (containerPort) {
    payload.container_port = containerPort;
  }

  if (sourceType === "image") {
    const image = document.getElementById("deploy-image").value.trim();
    if (!image) {
      showCustomAlert({ title: "Image Required", message: "Please enter a container image reference.", isError: true });
      return;
    }
    payload.image = image;
    payload.source = { type: "image", image };
  } else {
    const repo = document.getElementById("gh-repo").value.trim();
    const branch = document.getElementById("gh-branch").value.trim() || "main";
    const rootDir = document.getElementById("gh-root-dir").value.trim() || ".";
    payload.source = {
      type: "github",
      repository: repo,
      branch,
      root_directory: rootDir
    };
    payload.blueprint = detectedBlueprint;
  }

  try {
    const submitBtn = document.getElementById("btn-submit-unified-deploy");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Deploying...";
    }

    const createRes = await apiFetch("/api/apps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    hideDeployContainer();
    loadApps();

    if (createRes.app_id) {
      deployApp(createRes.app_id);
    }
  } catch (err) {
    showCustomAlert({ title: "Deployment Error", message: err.message, isError: true });
  } finally {
    const submitBtn = document.getElementById("btn-submit-unified-deploy");
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Deploy Application";
    }
  }
});

// -----------------------------------------------------------------------------
// Multi-Tab Application Details Management Drawer
// -----------------------------------------------------------------------------

window.openAppDetails = function(appId, tab = "overview") {
  currentActiveAppId = appId;
  currentActiveAppTab = tab;

  const panel = document.getElementById("app-details-panel");
  const app = cachedApps.find(a => a.app_id === appId);
  if (!app) return;

  const titleEl = document.getElementById("app-panel-title");
  const statusPill = document.getElementById("app-panel-status-pill");
  const redeployBtn = document.getElementById("app-panel-redeploy-btn");

  if (titleEl) titleEl.textContent = `Application: ${app.name} (${app.app_id})`;
  if (statusPill) statusPill.innerHTML = renderStatusPill(app.status);

  if (redeployBtn) {
    const isGithub = app.source && app.source.type === "github";
    redeployBtn.style.display = isGithub ? "inline-flex" : "none";
    redeployBtn.onclick = () => redeployApp(appId);
  }

  panel.style.display = "block";
  switchAppTab(tab);
  panel.scrollIntoView({ behavior: "smooth" });
};

window.closeAppDetails = function() {
  currentActiveAppId = null;
  const panel = document.getElementById("app-details-panel");
  if (panel) panel.style.display = "none";
};

window.switchAppTab = function(tabName) {
  currentActiveAppTab = tabName;

  document.querySelectorAll(".app-tabs-header .tab-btn").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === tabName);
  });

  document.querySelectorAll("#app-details-panel .tab-pane").forEach(pane => {
    pane.classList.toggle("active", pane.id === `app-tab-${tabName}`);
  });

  if (!currentActiveAppId) return;
  const app = cachedApps.find(a => a.app_id === currentActiveAppId);
  if (!app) return;

  if (tabName === "overview") renderAppOverview(app);
  else if (tabName === "deployments") renderAppDeployments(app);
  else if (tabName === "logs") viewAppLogs(app.app_id);
  else if (tabName === "files") viewAppFiles(app.app_id, "");
  else if (tabName === "env") renderAppEnv(app);
};

function renderAppDetailsTabs(app) {
  if (currentActiveAppTab === "overview") renderAppOverview(app);
  else if (currentActiveAppTab === "deployments") renderAppDeployments(app);
  else if (currentActiveAppTab === "env") renderAppEnv(app);
}

function renderAppOverview(app) {
  const container = document.getElementById("app-overview-kv");
  if (!container) return;

  const isGithub = app.source && app.source.type === "github";
  const sourceStr = isGithub 
    ? `GitHub: ${escapeHtml(app.source.repository)} (branch: ${escapeHtml(app.source.branch || 'main')}, dir: ${escapeHtml(app.source.root_directory || '.')})`
    : `Manual Docker Image (${escapeHtml(app.image)})`;

  const routePath = app.route?.path || "-";
  const publicUrl = routePath !== "-" ? getPublicAppUrl(routePath, app) : (app.public_url || "-");

  container.innerHTML = `
    <div class="sys-kv-row"><span class="sys-kv-k">Application ID</span><span class="sys-kv-v">${escapeHtml(app.app_id)}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Name</span><span class="sys-kv-v">${escapeHtml(app.name)}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Source</span><span class="sys-kv-v">${sourceStr}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Status</span><span class="sys-kv-v">${renderStatusPill(app.status)}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Assigned Node</span><span class="sys-kv-v">${escapeHtml(app.selected_node || 'Pending scheduler')}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Host / Container Port</span><span class="sys-kv-v">${app.host_port || app.port || '-'}:${app.container_port || 8000}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Public Route</span><span class="sys-kv-v">${routePath !== '-' ? `<a href="${publicUrl}" target="_blank" class="text-online">${publicUrl}</a>` : 'Disabled'}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Container ID</span><span class="sys-kv-v">${escapeHtml(app.container_id || `ps-${app.name}`)}</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Resource Limits</span><span class="sys-kv-v">${escapeHtml(app.cpu_limit || '0.5')} CPU · ${escapeHtml(app.memory_limit || '256m')} RAM</span></div>
    <div class="sys-kv-row"><span class="sys-kv-k">Created At</span><span class="sys-kv-v cell-muted">${formatDateIST(app.created_at)}</span></div>
  `;

  renderAppWebhookCard(app);
}

function renderAppWebhookCard(app) {
  const card = document.getElementById("app-webhook-card");
  if (!card) return;

  const wh = app.webhook || {};
  const isEnabled = Boolean(wh.enabled);
  const toggle = document.getElementById("app-webhook-enable-toggle");
  const details = document.getElementById("app-webhook-details");
  const badge = document.getElementById("app-webhook-status-badge");
  const urlInput = document.getElementById("app-webhook-url-input");
  const secretInput = document.getElementById("app-webhook-secret-input");
  const policySelect = document.getElementById("app-webhook-policy-select");
  const branchInput = document.getElementById("app-webhook-branch-input");
  const nodeSelect = document.getElementById("app-webhook-node-select");
  const lastStatus = document.getElementById("app-webhook-last-status");
  const lastMeta = document.getElementById("app-webhook-last-meta");

  if (toggle) toggle.checked = isEnabled;
  if (details) details.style.display = isEnabled ? "block" : "none";
  if (badge) {
    badge.innerHTML = isEnabled 
      ? `<span class="source-badge source-badge-manual" style="color: var(--status-green);">ACTIVE</span>`
      : `<span class="source-badge source-badge-manual" style="color: var(--text-muted);">DISABLED</span>`;
  }

  const webhookUrl = `${window.location.origin}/api/apps/github/webhook?app_id=${encodeURIComponent(app.app_id)}`;
  if (urlInput) urlInput.value = webhookUrl;
  if (secretInput) secretInput.value = wh.secret || "••••••••";

  if (policySelect) policySelect.value = wh.auto_deploy_policy || "automatic";
  if (branchInput) branchInput.value = wh.branch || app.source?.branch || "main";

  if (nodeSelect) {
    nodeSelect.innerHTML = `<option value="auto">Auto (Scheduler)</option>`;
    if (Array.isArray(cachedNodes)) {
      cachedNodes.forEach(n => {
        const caps = Array.isArray(n.capabilities) ? n.capabilities.join(", ") : (n.role || "");
        const isSel = wh.target_node === n.node_id ? "selected" : "";
        nodeSelect.innerHTML += `<option value="${escapeHtml(n.node_id)}" ${isSel}>${escapeHtml(n.hostname || n.node_id)} (${escapeHtml(caps || 'online')})</option>`;
      });
    }
  }

  if (wh.last_delivery_id) {
    if (lastStatus) lastStatus.innerHTML = renderStatusPill(wh.last_status || "UNKNOWN");
    if (lastMeta) {
      const ts = wh.last_delivery_at ? formatDateIST(wh.last_delivery_at) : "-";
      const c = wh.last_commit ? `commit ${wh.last_commit.slice(0, 8)}` : "";
      const msg = wh.last_message || wh.last_error || "Processed";
      lastMeta.textContent = `Delivery: ${wh.last_delivery_id.slice(0, 8)}… · ${ts} · ${c} · ${msg}`;
    }
  } else {
    if (lastStatus) lastStatus.innerHTML = `<span class="cell-muted">None</span>`;
    if (lastMeta) lastMeta.textContent = "No webhook push received yet.";
  }
}

window.toggleAppWebhookEnabled = function() {
  const details = document.getElementById("app-webhook-details");
  const toggle = document.getElementById("app-webhook-enable-toggle");
  if (details && toggle) {
    details.style.display = toggle.checked ? "block" : "none";
  }
};

window.copyWebhookUrl = function() {
  const urlInput = document.getElementById("app-webhook-url-input");
  if (urlInput) {
    navigator.clipboard.writeText(urlInput.value).then(() => {
      showCustomAlert({ title: "Copied", message: "Webhook Payload URL copied to clipboard!" });
    }).catch(() => {
      urlInput.select();
      document.execCommand("copy");
    });
  }
};

window.revealWebhookSecret = async function() {
  if (!currentActiveAppId) return;
  try {
    const res = await apiFetch(`/api/apps/${currentActiveAppId}/webhook/reveal-secret`, { method: "POST" });
    const secretInput = document.getElementById("app-webhook-secret-input");
    const btn = document.getElementById("app-webhook-reveal-btn");
    if (secretInput && res.secret) {
      secretInput.value = res.secret;
      if (btn) btn.style.display = "none";
    }
  } catch (err) {
    showCustomAlert({ title: "Reveal Error", message: err.message, isError: true });
  }
};

window.generateNewWebhookSecret = async function() {
  if (!currentActiveAppId) return;
  const confirmed = await showCustomConfirm({
    title: "Generate Webhook Secret",
    message: "Generate a new webhook secret?\n\nYou must update the secret in your GitHub repository's Webhook settings.",
    confirmText: "Generate",
    isDanger: true
  });
  if (!confirmed) return;

  try {
    const res = await apiFetch(`/api/apps/${currentActiveAppId}/webhook/generate-secret`, { method: "POST" });
    const secretInput = document.getElementById("app-webhook-secret-input");
    if (secretInput && res.secret) {
      secretInput.value = res.secret;
    }
    showCustomAlert({ title: "Secret Generated", message: "New webhook secret generated. Please update GitHub Webhook settings." });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Generation Error", message: err.message, isError: true });
  }
};

window.saveWebhookSettings = async function() {
  if (!currentActiveAppId) return;
  const isEnabled = document.getElementById("app-webhook-enable-toggle")?.checked ?? false;
  const policy = document.getElementById("app-webhook-policy-select")?.value || "automatic";
  const branch = document.getElementById("app-webhook-branch-input")?.value.trim() || "main";
  const targetNode = document.getElementById("app-webhook-node-select")?.value || "auto";

  const payload = {
    enabled: isEnabled,
    auto_deploy_policy: policy,
    branch: branch,
    target_node: targetNode
  };

  try {
    await apiFetch(`/api/apps/${currentActiveAppId}/webhook/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    showCustomAlert({ title: "Settings Saved", message: "Webhook and auto-deploy settings saved successfully." });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Save Error", message: err.message, isError: true });
  }
};

function renderAppDeployments(app) {
  const tbody = document.getElementById("app-deployments-tbody");
  if (!tbody) return;

  const deps = app.deployments || [];
  if (deps.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="cell-muted" style="text-align: center; padding: 20px;">No deployment history recorded for this application.</td></tr>`;
    return;
  }

  tbody.innerHTML = deps.slice().reverse().map(d => {
    const statusPill = renderStatusPill(d.status);
    const durStr = d.duration_ms ? `${(d.duration_ms / 1000).toFixed(1)}s` : "-";
    let stageBreakdown = "";
    if (d.stage_timings && typeof d.stage_timings === 'object') {
      const parts = Object.entries(d.stage_timings)
        .filter(([_, v]) => typeof v === 'number' && v > 0)
        .map(([k, v]) => `${k.replace(/_ms$/, '')}: ${v}ms`);
      if (parts.length > 0) {
        stageBreakdown = `<div style="font-size: 10px; color: var(--text-muted); margin-top: 3px; font-family: var(--font-mono);">${parts.join(" · ")}</div>`;
      }
    }

    const isActive = d.deployment_id && d.deployment_id === app.active_deployment_id;
    let actionsHtml = `<span class="cell-muted">—</span>`;
    if (isActive) {
      actionsHtml = `<span class="source-badge source-badge-manual" style="color: var(--status-green); font-size: 10px; font-weight: 600;">ACTIVE</span>`;
    } else if (d.status === "SUCCESS") {
      actionsHtml = `<button class="btn btn-sm btn-outline-warning" style="font-size: 11px; padding: 2px 8px;" onclick="rollbackApp('${app.app_id}', '${d.deployment_id}')" title="Rollback to this release">Rollback</button>`;
    }

    return `
      <tr>
        <td class="mono" style="font-weight: 600;">#${d.number || 1}</td>
        <td class="mono cell-muted" title="${escapeHtml(d.commit || 'latest')}">${escapeHtml((d.commit || 'latest').slice(0, 10))}</td>
        <td class="mono">${escapeHtml(d.branch || 'main')}</td>
        <td class="mono cell-muted">${escapeHtml(d.trigger || 'manual')}</td>
        <td>${statusPill}</td>
        <td class="mono">${durStr}${stageBreakdown}</td>
        <td class="cell-muted">${formatDateIST(d.started_at)}</td>
        <td style="text-align: right;">${actionsHtml}</td>
      </tr>
    `;
  }).join("");
}

function renderAppEnv(app) {
  const tbody = document.getElementById("app-env-tbody");
  if (!tbody) return;

  const envVars = app.env_vars || {};
  const keys = Object.keys(envVars);

  if (keys.length === 0) {
    tbody.innerHTML = `<tr><td colspan="3" class="cell-muted" style="text-align: center; padding: 20px;">No environment variables configured.</td></tr>`;
    return;
  }

  tbody.innerHTML = keys.map(k => {
    const item = envVars[k];
    const isSecret = typeof item === 'object' ? Boolean(item.is_secret) : false;
    const valDisplay = typeof item === 'object' ? item.value : String(item);
    const escapedKey = k.replace(/'/g, "\\'");

    return `
      <tr id="env-row-${k}">
        <td class="mono" style="font-weight: 600;">${escapeHtml(k)}</td>
        <td class="mono">
          <span id="env-val-${k}" class="cell-muted">${escapeHtml(valDisplay)}</span>
          ${isSecret ? '<span class="source-badge source-badge-manual" style="margin-left: 6px; font-size: 9px;">SECRET</span>' : ''}
        </td>
        <td style="text-align: right;">
          <div style="display: inline-flex; gap: 4px;">
            <button class="btn btn-sm" onclick="editAppEnvRow('${app.app_id}', '${escapedKey}', ${isSecret})" title="Edit variable">Edit</button>
            ${isSecret ? `<button class="btn btn-sm" onclick="revealAppEnv('${app.app_id}', '${escapedKey}')" title="Reveal secret value">Reveal</button>` : ''}
            <button class="btn btn-sm btn-danger" onclick="deleteAppEnv('${app.app_id}', '${escapedKey}')" title="Delete variable">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

// Add Environment Variable
document.getElementById("app-env-add-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentActiveAppId) return;

  const keyInput = document.getElementById("env-new-key");
  const valInput = document.getElementById("env-new-value");
  const secInput = document.getElementById("env-new-is-secret");

  const key = keyInput.value.trim();
  const value = valInput.value;
  const is_secret = secInput.checked;

  try {
    await apiFetch(`/api/apps/${currentActiveAppId}/env`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, value, is_secret })
    });
    keyInput.value = "";
    valInput.value = "";
    secInput.checked = true;
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Failed to Save Variable", message: err.message, isError: true });
  }
});

window.revealAppEnv = async function(appId, key) {
  try {
    const res = await apiFetch(`/api/apps/${appId}/env/reveal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key })
    });
    const valEl = document.getElementById(`env-val-${key}`);
    if (valEl) {
      valEl.textContent = res.value;
      valEl.className = "mono text-online";
    }
  } catch (err) {
    showCustomAlert({ title: "Reveal Error", message: err.message, isError: true });
  }
};

window.deleteAppEnv = async function(appId, key) {
  const confirmed = await showCustomConfirm({
    title: "Delete Variable",
    message: `Remove environment variable "${key}" from this application?`,
    confirmText: "Delete",
    isDanger: true
  });
  if (!confirmed) return;

  try {
    await apiFetch(`/api/apps/${appId}/env/${encodeURIComponent(key)}`, { method: "DELETE" });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Delete Error", message: err.message, isError: true });
  }
};

window.editAppEnvRow = async function(appId, key, isSecret) {
  const keyInput = document.getElementById("env-new-key");
  const valInput = document.getElementById("env-new-value");
  const secInput = document.getElementById("env-new-is-secret");
  if (!keyInput || !valInput || !secInput) return;
  keyInput.value = key;
  secInput.checked = Boolean(isSecret);
  if (isSecret) {
    try {
      const res = await apiFetch(`/api/apps/${appId}/env/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key })
      });
      valInput.value = res.value || "";
    } catch (_) {
      valInput.value = "";
    }
  } else {
    const valEl = document.getElementById(`env-val-${key}`);
    valInput.value = valEl ? valEl.textContent : "";
  }
  valInput.focus();
};

function _parseDotEnvText(rawText) {
  const entries = [];
  const lines = String(rawText || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
    let value = cleaned.slice(eqIdx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    const is_secret = /(KEY|SECRET|TOKEN|PASS|PWD|DATABASE_URL|DSN|PRIVATE|CREDENTIAL)/i.test(key);
    entries.push({ key, value, is_secret });
  }
  return entries;
}

window.loadCurrentAppEnvText = async function() {
  if (!currentActiveAppId) return;
  const textarea = document.getElementById("app-env-bulk-text");
  const statusEl = document.getElementById("app-env-bulk-status");
  if (!textarea) return;
  const app = (cachedApps || []).find(a => a.app_id === currentActiveAppId);
  const envVars = (app && app.env_vars) || {};
  const keys = Object.keys(envVars);
  if (keys.length === 0) {
    textarea.value = "";
    if (statusEl) statusEl.textContent = "No variables currently set.";
    return;
  }
  if (statusEl) statusEl.textContent = "Loading current environment variables...";
  const lines = [];
  for (const k of keys) {
    const item = envVars[k];
    const isSecret = typeof item === "object" ? Boolean(item.is_secret) : false;
    let val = typeof item === "object" ? String(item.value ?? "") : String(item ?? "");
    if (isSecret) {
      try {
        const res = await apiFetch(`/api/apps/${currentActiveAppId}/env/reveal`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: k })
        });
        if (res && typeof res.value === "string") val = res.value;
      } catch (_) {}
    }
    lines.push(`${k}=${val}`);
  }
  textarea.value = lines.join("\n");
  if (statusEl) statusEl.textContent = `Loaded ${lines.length} variable(s). Edit and click "Save .env".`;
};

window.saveBulkAppEnv = async function() {
  if (!currentActiveAppId) return;
  const textarea = document.getElementById("app-env-bulk-text");
  const statusEl = document.getElementById("app-env-bulk-status");
  const btn = document.getElementById("app-env-bulk-save-btn");
  if (!textarea) return;
  const entries = _parseDotEnvText(textarea.value);
  if (entries.length === 0) {
    showCustomAlert({ title: "No Valid Entries", message: "Paste at least one KEY=value line.", isError: true });
    return;
  }
  if (btn) btn.disabled = true;
  if (statusEl) statusEl.textContent = `Saving ${entries.length} variable(s)...`;
  let saved = 0;
  const failed = [];
  for (const entry of entries) {
    try {
      await apiFetch(`/api/apps/${currentActiveAppId}/env`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry)
      });
      saved += 1;
    } catch (err) {
      failed.push(`${entry.key}: ${err.message}`);
    }
  }
  if (btn) btn.disabled = false;
  if (failed.length > 0) {
    if (statusEl) statusEl.textContent = `Saved ${saved}, failed ${failed.length}.`;
    showCustomAlert({ title: "Partial .env Save", message: failed.join("\n"), isError: true });
  } else {
    if (statusEl) statusEl.textContent = `Saved ${saved} variable(s). Redeploy the app for changes to take effect.`;
  }
  loadApps();
};

document.getElementById("app-env-file-input")?.addEventListener("change", (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const textarea = document.getElementById("app-env-bulk-text");
    const statusEl = document.getElementById("app-env-bulk-status");
    if (textarea) textarea.value = String(reader.result || "");
    if (statusEl) statusEl.textContent = `Loaded ${file.name}. Review and click "Save .env".`;
  };
  reader.readAsText(file);
  e.target.value = "";
});

// -----------------------------------------------------------------------------
// Lifecycle Deployment Actions
// -----------------------------------------------------------------------------

window.deployApp = async function(appId) {
  try {
    const res = await apiFetch(`/api/apps/${appId}/deploy`, { method: "POST" });
    if (res.app && res.app.status === "FAILED") {
      showCustomAlert({ title: "Deployment Rejected", message: res.app.failure_reason, isError: true });
    }
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Deploy Error", message: err.message, isError: true });
    loadApps();
  }
};

window.redeployApp = async function(appId) {
  try {
    const res = await apiFetch(`/api/apps/${appId}/redeploy`, { method: "POST" });
    if (res.app && res.app.status === "FAILED") {
      showCustomAlert({ title: "Redeploy Rejected", message: res.app.failure_reason, isError: true });
    }
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Redeploy Error", message: err.message, isError: true });
    loadApps();
  }
};

window.rollbackApp = async function(appId, depId) {
  const confirmed = await showCustomConfirm({
    title: "Rollback Application",
    message: `Roll back application to deployment release ${depId}?\n\nThis will safely switch to the selected release and probe health.`,
    confirmText: "Rollback",
    isDanger: false
  });
  if (!confirmed) return;

  try {
    const res = await apiFetch(`/api/apps/${appId}/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deployment_id: depId })
    });
    showCustomAlert({ title: "Rollback Succeeded", message: `Successfully rolled back to release ${res.active_deployment_id || res.restored_deployment_id || depId}. Health probe: ${res.health_probe || 'OK'}` });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Rollback Failed", message: err.message, isError: true });
    loadApps();
  }
};

let manualDeployActiveAppId = null;
let manualDeployPollTimer = null;

window.openManualDeployModal = function(appId) {
  manualDeployActiveAppId = appId;
  const app = cachedApps.find(a => a.app_id === appId);
  const titleEl = document.getElementById("manual-deploy-modal-title");
  const descEl = document.getElementById("manual-deploy-app-desc");
  const branchInput = document.getElementById("manual-deploy-branch");
  const commitInput = document.getElementById("manual-deploy-commit");
  const nodeSelect = document.getElementById("manual-deploy-node");
  const formWrap = document.getElementById("manual-deploy-form-container");
  const statusWrap = document.getElementById("manual-deploy-status-container");
  const submitBtn = document.getElementById("manual-deploy-submit-btn");
  const cancelBtn = document.getElementById("manual-deploy-cancel-btn");

  if (titleEl) titleEl.textContent = `Deploy Release: ${app?.name || appId}`;
  if (descEl) {
    const srcType = app?.source?.type || "manual";
    const repo = app?.source?.repository ? ` (${app.source.repository})` : "";
    const rt = app?.runtime || "auto";
    descEl.textContent = `Source: ${srcType}${repo} · Runtime: ${rt} · Target Port: ${app?.port || app?.host_port || 8090}`;
  }

  if (branchInput) branchInput.value = app?.source?.branch || "main";
  if (commitInput) commitInput.value = "";

  if (nodeSelect) {
    nodeSelect.innerHTML = `<option value="">Auto (ResourceScheduler & Capabilities)</option>`;
    if (Array.isArray(cachedNodes)) {
      cachedNodes.forEach(n => {
        const caps = Array.isArray(n.capabilities) ? n.capabilities.join(", ") : (n.role || "");
        nodeSelect.innerHTML += `<option value="${escapeHtml(n.node_id)}">${escapeHtml(n.hostname || n.node_id)} (${escapeHtml(caps || 'online')})</option>`;
      });
    }
  }

  if (formWrap) formWrap.style.display = "block";
  if (statusWrap) statusWrap.style.display = "none";
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = "Trigger Deployment";
    submitBtn.style.display = "inline-flex";
  }
  if (cancelBtn) cancelBtn.textContent = "Cancel";

  const backdrop = document.getElementById("manual-deploy-modal-backdrop");
  if (backdrop) backdrop.style.display = "flex";
};

window.closeManualDeployModal = function() {
  if (manualDeployPollTimer) {
    clearInterval(manualDeployPollTimer);
    manualDeployPollTimer = null;
  }
  const backdrop = document.getElementById("manual-deploy-modal-backdrop");
  if (backdrop) backdrop.style.display = "none";
  manualDeployActiveAppId = null;
};

window.submitManualDeploy = async function() {
  if (!manualDeployActiveAppId) return;
  const appId = manualDeployActiveAppId;
  const branch = document.getElementById("manual-deploy-branch")?.value.trim() || "main";
  const commit = document.getElementById("manual-deploy-commit")?.value.trim() || "";
  const targetNode = document.getElementById("manual-deploy-node")?.value.trim() || "";

  const submitBtn = document.getElementById("manual-deploy-submit-btn");
  const cancelBtn = document.getElementById("manual-deploy-cancel-btn");
  const formWrap = document.getElementById("manual-deploy-form-container");
  const statusWrap = document.getElementById("manual-deploy-status-container");
  const stageText = document.getElementById("manual-deploy-stage-text");
  const pillWrap = document.getElementById("manual-deploy-status-pill");
  const metaCommit = document.getElementById("manual-deploy-meta-commit");
  const metaChecksum = document.getElementById("manual-deploy-meta-checksum");
  const metaNode = document.getElementById("manual-deploy-meta-node");
  const metaHealth = document.getElementById("manual-deploy-meta-health");
  const logsPre = document.getElementById("manual-deploy-logs");

  if (formWrap) formWrap.style.display = "none";
  if (statusWrap) statusWrap.style.display = "block";
  if (stageText) stageText.textContent = "Initiating deployment...";
  if (pillWrap) pillWrap.innerHTML = renderStatusPill("DEPLOYING");
  if (logsPre) logsPre.textContent = `[DEPLOY] Triggering deployment for ${appId} (branch: ${branch}, commit: ${commit || 'latest'})...\n`;
  if (submitBtn) submitBtn.style.display = "none";
  if (cancelBtn) cancelBtn.textContent = "Close";

  const payload = {
    branch,
    commit: commit || undefined,
    target_node: targetNode || undefined,
    trigger: "manual_ui"
  };

  try {
    const res = await apiFetch(`/api/apps/${appId}/deploy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (res.job_id) {
      // Async Background Job (e.g. image-build or docker-deploy)
      if (stageText) stageText.textContent = "Build Job Queued";
      if (logsPre) logsPre.textContent += `[JOB] Enqueued background job ${res.job_id} on ${res.node || 'worker'}\n`;
      if (metaNode) metaNode.textContent = `Assigned Node: ${res.node || 'Auto'}`;

      let pollAttempts = 0;
      manualDeployPollTimer = setInterval(async () => {
        pollAttempts++;
        try {
          const job = await apiFetch(`/api/jobs/${res.job_id}`);
          if (pillWrap) pillWrap.innerHTML = renderStatusPill(job.status || "RUNNING");
          if (stageText) stageText.textContent = `Job Status: ${job.status}`;
          if (job.stdout && logsPre) logsPre.textContent = job.stdout + (job.stderr ? "\n" + job.stderr : "");

          if (["SUCCEEDED", "FAILED", "TIMED_OUT", "CANCELLED"].includes(job.status) || pollAttempts > 60) {
            clearInterval(manualDeployPollTimer);
            manualDeployPollTimer = null;
            loadApps();
            if (job.status === "SUCCEEDED") {
              if (stageText) stageText.textContent = "Deployment Succeeded!";
              if (metaHealth) metaHealth.textContent = "Health Probe: Verified healthy (200 OK)";
            } else {
              if (stageText) stageText.textContent = `Deployment ${job.status}: ${job.stderr || job.retry_reason || ''}`;
            }
          }
        } catch (pollErr) {
          if (logsPre) logsPre.textContent += `[POLL ERR] ${pollErr.message}\n`;
        }
      }, 1500);

    } else if (res.status === "SUCCESS") {
      // Direct/Native Synchronous Deployment
      if (stageText) stageText.textContent = "Deployment Succeeded!";
      if (pillWrap) pillWrap.innerHTML = renderStatusPill("RUNNING");
      if (metaCommit) metaCommit.textContent = `Deployed Commit: ${res.commit || commit || 'latest'}`;
      if (metaChecksum) metaChecksum.textContent = `Artifact SHA-256: ${res.artifact_sha256 || 'Verified local package'}`;
      if (metaNode) metaNode.textContent = `Deployed Node: ${res.node || 'local'} (PID: ${res.pid || '-'}, Port: ${res.port})`;
      if (metaHealth) metaHealth.textContent = `Health Probe: ${res.health_probe || '200 OK'}`;
      if (logsPre) {
        logsPre.textContent += `[VERIFY] Release package verified.\n` +
          `[NODE] Activated on node ${res.node} (PID: ${res.pid}, Port: ${res.port}).\n` +
          `[HEALTH] ${res.health_probe}\n` +
          `[RESULT] Application is RUNNING.\n`;
      }
      loadApps();
    } else if (res.status === "ROLLED_BACK") {
      if (stageText) stageText.textContent = "Deployment Failed — Auto Rolled Back";
      if (pillWrap) pillWrap.innerHTML = renderStatusPill("ROLLED_BACK");
      if (logsPre) logsPre.textContent += `[HEALTH FAILED] ${res.error}\n[ROLLBACK] Restored prior healthy release ${res.active_deployment_id}.\n`;
      loadApps();
    } else {
      if (stageText) stageText.textContent = `Deployment State: ${res.status || 'FAILED'}`;
      if (pillWrap) pillWrap.innerHTML = renderStatusPill(res.status || "FAILED");
      if (logsPre) logsPre.textContent += `[FAIL] ${res.error || res.failure_reason || 'Unknown error'}\n`;
      loadApps();
    }
  } catch (deployErr) {
    if (stageText) stageText.textContent = "Deployment Error";
    if (pillWrap) pillWrap.innerHTML = renderStatusPill("FAILED");
    if (logsPre) logsPre.textContent += `[ERROR] ${deployErr.message}\n`;
    loadApps();
  }
};

window.stopApp = async function(appId) {
  try {
    await apiFetch(`/api/apps/${appId}/stop`, { method: "POST" });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Stop Error", message: err.message, isError: true });
    loadApps();
  }
};

window.restartApp = async function(appId) {
  try {
    await apiFetch(`/api/apps/${appId}/restart`, { method: "POST" });
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Restart Error", message: err.message, isError: true });
    loadApps();
  }
};

window.deleteApp = async function(appId) {
  const app = cachedApps.find(a => a.app_id === appId);
  const name = app ? app.name : appId;
  const confirmed = await showCustomConfirm({
    title: "Delete Application",
    message: `Permanently delete application "${name}" (${appId})?\n\nThis will remove the container and release host port ${app?.port || app?.host_port || ''}.`,
    confirmText: "Delete",
    isDanger: true
  });
  if (!confirmed) return;

  try {
    await apiFetch(`/api/apps/${appId}`, { method: "DELETE" });
    if (currentActiveAppId === appId) closeAppDetails();
    if (currentLogAppId === appId) closeAppLogs();
    if (currentAppFilesId === appId) closeAppFiles();
    loadApps();
  } catch (err) {
    showCustomAlert({ title: "Delete Error", message: err.message, isError: true });
    loadApps();
  }
};

window.viewAppLogs = async function(appId) {
  currentLogAppId = appId;
  const stdout = document.getElementById("app-logs-stdout");
  if (stdout) stdout.textContent = "Loading logs...";

  try {
    const res = await apiFetch(`/api/apps/${appId}/logs`);
    if (stdout) stdout.textContent = res.logs || "(No log output recorded)";
  } catch (err) {
    if (stdout) stdout.textContent = `Error fetching logs: ${err.message}`;
  }
};

document.getElementById("app-logs-refresh-btn")?.addEventListener("click", () => {
  if (currentActiveAppId) viewAppLogs(currentActiveAppId);
  else if (currentLogAppId) viewAppLogs(currentLogAppId);
});

window.closeAppLogs = function() {
  currentLogAppId = null;
};

// ==========================================
// Application Files Explorer View
// ==========================================

window.viewAppFiles = async function(appId, path = "") {
  currentAppFilesId = appId;
  currentAppFilesPath = path;

  const tbody = document.getElementById("app-files-tbody");
  const rootCrumb = document.getElementById("app-files-root-crumb");
  const upBtn = document.getElementById("app-files-up-btn");

  const app = cachedApps.find(a => a.app_id === appId);
  const appName = app ? app.name : appId;

  if (rootCrumb) {
    rootCrumb.textContent = appName;
    rootCrumb.onclick = () => viewAppFiles(appId, "");
  }

  if (upBtn) {
    upBtn.disabled = !path;
    upBtn.onclick = () => {
      if (!currentAppFilesPath) return;
      const parts = currentAppFilesPath.split("/").filter(Boolean);
      parts.pop();
      viewAppFiles(currentAppFilesId, parts.join("/"));
    };
  }

  renderAppFilesBreadcrumbs(appName, path);

  if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="cell-muted" style="text-align: center; padding: 24px;">Loading project files...</td></tr>`;

  try {
    const res = await apiFetch(`/api/apps/${appId}/files?path=${encodeURIComponent(path)}`);
    currentAppFilesItems = res.items || [];
    renderAppFilesTable();

    const leftStats = document.getElementById("app-files-stats-left");
    const filesCount = currentAppFilesItems.filter(i => !i.is_dir).length;
    const foldersCount = currentAppFilesItems.filter(i => i.is_dir).length;
    if (leftStats) {
      leftStats.textContent = `${filesCount} file${filesCount === 1 ? '' : 's'} · ${foldersCount} folder${foldersCount === 1 ? '' : 's'}`;
    }
  } catch (err) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="4" class="text-offline" style="text-align: center; padding: 20px;">Unable to load files: ${err.message}</td></tr>`;
  }
};

function renderAppFilesBreadcrumbs(appName, path) {
  const container = document.getElementById("app-files-breadcrumbs");
  if (!container) return;

  const parts = path ? path.split("/").filter(Boolean) : [];
  let html = `<span class="crumb ${parts.length === 0 ? 'current' : ''}" onclick="viewAppFiles('${currentAppFilesId}', '')">${escapeHtml(appName)}</span>`;

  let accumulated = "";
  parts.forEach((p, index) => {
    accumulated += (accumulated ? "/" : "") + p;
    const isLast = index === parts.length - 1;
    const clickPath = accumulated;
    html += ` <span class="cell-muted">&gt;</span> <span class="crumb ${isLast ? 'current' : ''}" ${!isLast ? `onclick="viewAppFiles('${currentAppFilesId}', '${clickPath}')"` : ''}>${escapeHtml(p)}</span>`;
  });

  container.innerHTML = html;
}

function renderAppFilesTable() {
  const tbody = document.getElementById("app-files-tbody");
  if (!tbody) return;

  if (currentAppFilesItems.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="cell-muted" style="text-align: center; padding: 28px;">
          This application directory is empty.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = currentAppFilesItems.map(item => {
    const itemRelPath = currentAppFilesPath ? `${currentAppFilesPath}/${item.name}` : item.name;
    const isDir = item.is_dir;
    const typeCategory = getFileTypeCategory(item.name, isDir);
    const icon = getFileIcon(item.name, isDir);
    const sizeStr = isDir ? "—" : formatBytes(item.size_bytes);
    const downloadUrl = `/api/apps/${currentAppFilesId}/files/download?path=${encodeURIComponent(itemRelPath)}`;
    const escapedPath = itemRelPath.replace(/'/g, "\\'");

    return `
      <tr class="explorer-row" ondblclick="${isDir ? `viewAppFiles('${currentAppFilesId}', '${escapedPath}')` : ''}">
        <td>
          <div class="file-name-cell">
            <span class="file-icon">${icon}</span>
            ${isDir 
              ? `<a href="javascript:void(0)" class="mono" style="font-weight: 500;" onclick="viewAppFiles('${currentAppFilesId}', '${escapedPath}')">${escapeHtml(item.name)}</a>`
              : `<span class="mono">${escapeHtml(item.name)}</span>`
            }
          </div>
        </td>
        <td class="cell-muted">${typeCategory}</td>
        <td class="mono cell-muted">${sizeStr}</td>
        <td style="text-align: right;">
          <div class="explorer-row-actions">
            ${!isDir ? `<a href="${downloadUrl}" class="btn btn-sm" download title="Download file">Download</a>` : ''}
            <button class="btn btn-sm btn-danger" onclick="deleteAppFile('${escapedPath}', ${isDir})" title="Delete">Delete</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

window.closeAppFiles = function() {
  currentAppFilesId = null;
};

window.handleAppCreateFolder = async function() {
  if (!currentAppFilesId) return;
  const name = await showCustomPrompt({
    title: "New folder",
    label: "Folder name",
    placeholder: "e.g. src",
    confirmText: "Create",
    validate: (val) => {
      if (!val) return "Folder name cannot be empty.";
      if (/[\\/:\*\?"<>\|\x00]/.test(val) || val.includes("..")) return "Invalid directory name characters.";
      return "";
    }
  });
  if (!name) return;

  try {
    await apiFetch(`/api/apps/${currentAppFilesId}/files/mkdir`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, path: currentAppFilesPath })
    });
    viewAppFiles(currentAppFilesId, currentAppFilesPath);
  } catch (err) {
    showCustomAlert({ title: "Folder Creation Failed", message: err.message, isError: true });
  }
};

window.handleAppUpload = async function(fileList) {
  if (!fileList || fileList.length === 0 || !currentAppFilesId) return;
  const uploadUrl = `/api/apps/${currentAppFilesId}/files/upload?path=${encodeURIComponent(currentAppFilesPath)}`;

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const formData = new FormData();
    formData.append("file", file);

    try {
      const res = await fetch(uploadUrl, {
        method: "POST",
        body: formData
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText);
      }
    } catch (err) {
      showCustomAlert({ title: "Upload Failed", message: `Upload failed for "${file.name}": ${err.message}`, isError: true });
      break;
    }
  }

  viewAppFiles(currentAppFilesId, currentAppFilesPath);
};

window.deleteAppFile = async function(itemRelPath, isDir) {
  if (!currentAppFilesId) return;
  const itemName = itemRelPath.split("/").pop();
  const confirmed = await showCustomConfirm({
    title: `Delete ${isDir ? 'Folder' : 'File'}`,
    message: `Delete "${itemName}" from application storage?\n\nThis action cannot be undone.`,
    confirmText: "Delete",
    isDanger: true
  });
  if (!confirmed) return;

  try {
    await apiFetch(`/api/apps/${currentAppFilesId}/files?path=${encodeURIComponent(itemRelPath)}`, {
      method: "DELETE"
    });
    viewAppFiles(currentAppFilesId, currentAppFilesPath);
  } catch (err) {
    showCustomAlert({ title: "Delete Failed", message: err.message, isError: true });
  }
};

document.getElementById("app-files-refresh-btn")?.addEventListener("click", () => {
  if (currentAppFilesId) viewAppFiles(currentAppFilesId, currentAppFilesPath);
});

document.getElementById("app-create-folder-btn")?.addEventListener("click", handleAppCreateFolder);

document.getElementById("app-upload-file-btn")?.addEventListener("click", () => {
  document.getElementById("app-file-upload-input")?.click();
});

document.getElementById("app-file-upload-input")?.addEventListener("change", (e) => {
  if (e.target.files && e.target.files.length > 0) {
    handleAppUpload(e.target.files);
    e.target.value = "";
  }
});

// ==========================================
// Custom PersonalServer Modal System
// ==========================================
let activeModalResolve = null;
let activeModalValidate = null;

function closeModal(result = null) {
  const backdrop = document.getElementById("ps-modal-backdrop");
  if (backdrop) backdrop.style.display = "none";
  if (activeModalResolve) {
    const res = activeModalResolve;
    activeModalResolve = null;
    activeModalValidate = null;
    res(result);
  }
}

function showCustomPrompt({ title = "Input", label = "Name", initialValue = "", placeholder = "", confirmText = "Confirm", validate = null }) {
  return new Promise((resolve) => {
    activeModalResolve = resolve;
    activeModalValidate = validate;

    const backdrop = document.getElementById("ps-modal-backdrop");
    const titleEl = document.getElementById("ps-modal-title");
    const msgEl = document.getElementById("ps-modal-message");
    const inputWrap = document.getElementById("ps-modal-input-wrap");
    const labelEl = document.getElementById("ps-modal-label");
    const inputEl = document.getElementById("ps-modal-input");
    const errorEl = document.getElementById("ps-modal-error");
    const cancelBtn = document.getElementById("ps-modal-cancel-btn");
    const confirmBtn = document.getElementById("ps-modal-confirm-btn");

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.style.display = "none";
    if (inputWrap) inputWrap.style.display = "flex";
    if (labelEl) labelEl.textContent = label;
    if (inputEl) {
      inputEl.value = initialValue;
      inputEl.placeholder = placeholder;
    }
    if (errorEl) {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }

    if (confirmBtn) {
      confirmBtn.textContent = confirmText;
      confirmBtn.className = "btn btn-sm btn-primary";
    }
    if (cancelBtn) cancelBtn.style.display = "inline-flex";

    if (backdrop) backdrop.style.display = "flex";
    setTimeout(() => {
      inputEl?.focus();
      inputEl?.select();
    }, 50);
  });
}

function showCustomConfirm({ title = "Confirm", message = "", confirmText = "Confirm", isDanger = false }) {
  return new Promise((resolve) => {
    activeModalResolve = resolve;
    activeModalValidate = null;

    const backdrop = document.getElementById("ps-modal-backdrop");
    const titleEl = document.getElementById("ps-modal-title");
    const msgEl = document.getElementById("ps-modal-message");
    const inputWrap = document.getElementById("ps-modal-input-wrap");
    const errorEl = document.getElementById("ps-modal-error");
    const cancelBtn = document.getElementById("ps-modal-cancel-btn");
    const confirmBtn = document.getElementById("ps-modal-confirm-btn");

    if (titleEl) titleEl.textContent = title;
    if (msgEl) {
      msgEl.textContent = message;
      msgEl.style.display = "block";
    }
    if (inputWrap) inputWrap.style.display = "none";
    if (errorEl) {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }

    if (confirmBtn) {
      confirmBtn.textContent = confirmText;
      confirmBtn.className = isDanger ? "btn btn-sm btn-danger" : "btn btn-sm btn-primary";
    }
    if (cancelBtn) cancelBtn.style.display = "inline-flex";

    if (backdrop) backdrop.style.display = "flex";
    setTimeout(() => confirmBtn?.focus(), 50);
  });
}

function showCustomAlert({ title = "Notice", message = "", isError = false }) {
  return new Promise((resolve) => {
    activeModalResolve = resolve;
    activeModalValidate = null;

    const backdrop = document.getElementById("ps-modal-backdrop");
    const titleEl = document.getElementById("ps-modal-title");
    const msgEl = document.getElementById("ps-modal-message");
    const inputWrap = document.getElementById("ps-modal-input-wrap");
    const errorEl = document.getElementById("ps-modal-error");
    const cancelBtn = document.getElementById("ps-modal-cancel-btn");
    const confirmBtn = document.getElementById("ps-modal-confirm-btn");

    if (titleEl) titleEl.textContent = title;
    if (msgEl) {
      msgEl.textContent = message;
      msgEl.style.display = "block";
    }
    if (inputWrap) inputWrap.style.display = "none";
    if (errorEl) {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }

    if (confirmBtn) {
      confirmBtn.textContent = "OK";
      confirmBtn.className = isError ? "btn btn-sm btn-danger" : "btn btn-sm btn-primary";
    }
    if (cancelBtn) cancelBtn.style.display = "none";

    if (backdrop) backdrop.style.display = "flex";
    setTimeout(() => confirmBtn?.focus(), 50);
  });
}

// Modal event listeners setup
document.getElementById("ps-modal-cancel-btn")?.addEventListener("click", () => closeModal(null));
document.getElementById("ps-modal-close")?.addEventListener("click", () => closeModal(null));
document.getElementById("ps-modal-backdrop")?.addEventListener("click", (e) => {
  if (e.target.id === "ps-modal-backdrop") closeModal(null);
});

document.getElementById("ps-modal-confirm-btn")?.addEventListener("click", () => {
  const inputWrap = document.getElementById("ps-modal-input-wrap");
  const isPrompt = inputWrap && inputWrap.style.display !== "none";
  if (isPrompt) {
    const inputEl = document.getElementById("ps-modal-input");
    const val = inputEl ? inputEl.value.trim() : "";
    if (activeModalValidate) {
      const err = activeModalValidate(val);
      if (err) {
        const errorEl = document.getElementById("ps-modal-error");
        if (errorEl) {
          errorEl.textContent = err;
          errorEl.style.display = "block";
        }
        inputEl?.focus();
        return;
      }
    }
    closeModal(val);
  } else {
    closeModal(true);
  }
});

document.addEventListener("keydown", (e) => {
  const shareBackdrop = document.getElementById("storage-share-modal-backdrop");
  if (shareBackdrop && shareBackdrop.style.display !== "none") {
    if (e.key === "Escape") {
      e.preventDefault();
      closeShareModal();
      return;
    }
  }

  const haBackdrop = document.getElementById("ha-details-modal-backdrop");
  if (haBackdrop && haBackdrop.style.display !== "none") {
    if (e.key === "Escape") {
      e.preventDefault();
      closeHADetailsModal();
      return;
    }
  }

  const psBackdrop = document.getElementById("ps-modal-backdrop");
  if (!psBackdrop || psBackdrop.style.display === "none") return;

  if (e.key === "Escape") {
    e.preventDefault();
    closeModal(null);
  } else if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("ps-modal-confirm-btn")?.click();
  }
});

document.getElementById("storage-share-modal-backdrop")?.addEventListener("click", (e) => {
  if (e.target.id === "storage-share-modal-backdrop") {
    closeShareModal();
  }
});

document.getElementById("ha-details-modal-backdrop")?.addEventListener("click", (e) => {
  if (e.target.id === "ha-details-modal-backdrop") {
    closeHADetailsModal();
  }
});

// Periodic background polling for cluster HA telemetry (15-second interval)
setInterval(() => {
  updateHAStatus(false);
}, 15000);

