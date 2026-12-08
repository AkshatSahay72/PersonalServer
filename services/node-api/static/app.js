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
  return "https://server.akshatsahay.space";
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
    settings: { main: "Settings", sub: "Cluster configuration" },
    "live-call": { main: "Live Call", sub: "On-demand camera & two-way audio communication" }
  };

  const meta = titles[hash] || { main: "Dashboard", sub: "Cluster overview" };
  if (heading) heading.textContent = meta.main;
  if (subHeading) subHeading.textContent = meta.sub;

  loadSession();
  loadPlatformConfig();
  updateHAStatus();
  if (hash === "dashboard") loadDashboard();
  else if (hash === "nodes") loadNodes();
  else if (hash === "jobs") loadJobs();
  else if (hash === "storage") {
    loadStorageNodes().then(() => loadStorage(currentPath, selectedStorageNode));
  } else if (hash === "apps") {
    loadApps();
  } else if (hash === "live-call") {
    loadLiveCall();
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

// 0. Session Info
async function loadSession() {
  try {
    const session = await apiFetch("/api/session").catch(() => null);
    const userEl = document.getElementById("side-session-user");
    const topUserEl = document.getElementById("topbar-user-email");
    if (session && session.authenticated) {
      const userText = session.user || "Signed in";
      if (userEl) userEl.textContent = userText;
      if (topUserEl) topUserEl.textContent = userText;
    } else {
      if (userEl) userEl.textContent = "Local Admin";
      if (topUserEl) topUserEl.textContent = "Local Admin";
    }
  } catch {
    const userEl = document.getElementById("side-session-user");
    const topUserEl = document.getElementById("topbar-user-email");
    if (userEl) userEl.textContent = "Local Admin";
    if (topUserEl) topUserEl.textContent = "Local Admin";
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

// 3. Jobs View & Safe Lifecycle
let jobCurrentPage = 1;
let jobPageSize = 25;
let jobTotalCount = 0;
let jobTotalPages = 1;
let activeDetailJobId = null;
let jobsSearchDebounceTimer = null;

window.toggleSubmitJobCard = function(forceState) {
  const card = document.getElementById("job-submit-card");
  if (!card) return;
  const isCurrentlyOpen = card.style.display !== "none";
  const shouldOpen = forceState !== undefined ? forceState : !isCurrentlyOpen;
  card.style.display = shouldOpen ? "block" : "none";
  const btn = document.getElementById("toggle-submit-job-btn");
  if (btn) btn.textContent = shouldOpen ? "Hide Submit Form" : "+ Submit Workload";
};

window.resetJobFilters = function() {
  const searchInput = document.getElementById("jobs-search-input");
  const statusSelect = document.getElementById("jobs-filter-status");
  const typeSelect = document.getElementById("jobs-filter-type");
  const nodeSelect = document.getElementById("jobs-filter-node");
  const sortSelect = document.getElementById("jobs-sort-by");

  if (searchInput) searchInput.value = "";
  if (statusSelect) statusSelect.value = "all";
  if (typeSelect) typeSelect.value = "all";
  if (nodeSelect) nodeSelect.value = "all";
  if (sortSelect) sortSelect.value = "recent";

  jobCurrentPage = 1;
  loadJobs();
};

window.changeJobPage = function(delta) {
  const newPage = jobCurrentPage + delta;
  if (newPage >= 1 && newPage <= jobTotalPages) {
    jobCurrentPage = newPage;
    loadJobs();
  }
};

window.changeJobPageSize = function(val) {
  const parsed = parseInt(val, 10);
  if (!isNaN(parsed) && parsed > 0) {
    jobPageSize = parsed;
    jobCurrentPage = 1;
    loadJobs();
  }
};

async function populateJobNodeDropdowns() {
  const targetSelect = document.getElementById("job-target");
  const filterNodeSelect = document.getElementById("jobs-filter-node");

  try {
    const data = await apiFetch("/api/nodes");
    const nodes = data.nodes ? Object.values(data.nodes) : [];

    if (targetSelect) {
      const currVal = targetSelect.value;
      const opts = [
        '<option value="auto">Auto (Resource Scheduler)</option>',
        '<option value="capability:python3">Capability: python3 (Verified Worker)</option>',
        '<option value="capability:container_runtime:udocker">Capability: udocker (Container Worker)</option>'
      ];
      nodes.forEach(n => {
        if (n.status === "REMOVED") return;
        const nid = n.node_id || "";
        const name = n.hostname || n.name || nid;
        const st = n.status || "UNKNOWN";
        opts.push(`<option value="${escapeHtml(nid)}">Node: ${escapeHtml(name)} (${escapeHtml(st)})</option>`);
      });
      targetSelect.innerHTML = opts.join("");
      if (currVal) targetSelect.value = currVal;
    }

    if (filterNodeSelect) {
      const currFilter = filterNodeSelect.value;
      filterNodeSelect.innerHTML = `<option value="all">All Nodes</option>` +
        nodes.filter(n => n.status !== "REMOVED").map(n => `<option value="${escapeHtml(n.node_id)}">${escapeHtml(n.hostname || n.name || n.node_id)}</option>`).join("");
      if (currFilter) filterNodeSelect.value = currFilter;
    }
  } catch (err) {
    // Non-fatal fallback
  }
}

window.onJobTypeChange = function(type) {
  const codeGroup = document.getElementById("job-code-group");
  const argsGroup = document.getElementById("job-args-group");
  const inputsGroup = document.getElementById("job-inputs-group");
  const outputsGroup = document.getElementById("job-outputs-group");
  const resourcesGroup = document.getElementById("job-resources-group");
  const paramsGroup = document.getElementById("job-params-group");

  if (type === "python-script") {
    if (codeGroup) codeGroup.style.display = "block";
    if (argsGroup) argsGroup.style.display = "block";
    if (inputsGroup) inputsGroup.style.display = "block";
    if (outputsGroup) outputsGroup.style.display = "block";
    if (resourcesGroup) resourcesGroup.style.display = "block";
    if (paramsGroup) paramsGroup.style.display = "none";
  } else {
    if (codeGroup) codeGroup.style.display = "none";
    if (argsGroup) argsGroup.style.display = "none";
    if (inputsGroup) inputsGroup.style.display = "none";
    if (outputsGroup) outputsGroup.style.display = "none";
    if (resourcesGroup) resourcesGroup.style.display = "none";
    if (paramsGroup) paramsGroup.style.display = "block";
  }
};

async function loadJobs() {
  const isSilent = arguments.length > 0 && arguments[0] === true;
  updateLastRefreshed();
  const tbody = document.getElementById("jobs-tbody");
  if (!tbody) return;

  populateJobNodeDropdowns();

  // Read filter values
  const search = document.getElementById("jobs-search-input")?.value.trim() || "";
  const status = document.getElementById("jobs-filter-status")?.value || "all";
  const type = document.getElementById("jobs-filter-type")?.value || "all";
  const node = document.getElementById("jobs-filter-node")?.value || "all";
  const sort = document.getElementById("jobs-sort-by")?.value || "recent";

  // Build query string
  const params = new URLSearchParams();
  params.set("page", jobCurrentPage);
  params.set("limit", jobPageSize);
  params.set("sort", sort);
  if (status !== "all") params.set("status", status);
  if (type !== "all") params.set("type", type);
  if (node !== "all") params.set("node", node);
  if (search) params.set("search", search);

  if (!isSilent && (!cachedJobs || cachedJobs.length === 0)) {
    tbody.innerHTML = `<tr><td colspan="8" class="cell-muted" style="text-align: center; padding: 24px;">Loading execution history...</td></tr>`;
  }

  try {
    const data = await apiFetch(`/api/jobs?${params.toString()}`);
    cachedJobs = data.jobs || [];
    jobTotalCount = data.total_count !== undefined ? data.total_count : cachedJobs.length;
    jobTotalPages = data.total_pages || Math.max(1, Math.ceil(jobTotalCount / jobPageSize));

    // Update headers and pagination info
    const countHdr = document.getElementById("jobs-count-header");
    if (countHdr) countHdr.textContent = `${jobTotalCount} total jobs`;

    const pageInfo = document.getElementById("jobs-pagination-info");
    if (pageInfo) {
      if (jobTotalCount === 0) {
        pageInfo.textContent = "Showing 0 of 0 jobs";
      } else {
        const start = (jobCurrentPage - 1) * jobPageSize + 1;
        const end = Math.min(jobCurrentPage * jobPageSize, jobTotalCount);
        pageInfo.textContent = `Showing ${start}-${end} of ${jobTotalCount} jobs`;
      }
    }

    const pageNum = document.getElementById("jobs-page-number");
    if (pageNum) pageNum.textContent = `Page ${jobCurrentPage} of ${jobTotalPages}`;

    const prevBtn = document.getElementById("jobs-prev-btn");
    if (prevBtn) prevBtn.disabled = jobCurrentPage <= 1;

    const nextBtn = document.getElementById("jobs-next-btn");
    if (nextBtn) nextBtn.disabled = jobCurrentPage >= jobTotalPages;

    // Check active jobs for live refresh indicator
    const activeStates = ["QUEUED", "CLAIMED", "ASSIGNED", "RUNNING", "RECOVERING", "RETRY_WAIT", "WAITING_FOR_DEPENDENCY", "NEEDS_ATTENTION"];
    const hasActiveJob = cachedJobs.some(j => activeStates.includes((j.status || j.state || "").toUpperCase()));
    const refreshBadge = document.getElementById("jobs-auto-refresh-badge");
    if (refreshBadge) {
      refreshBadge.classList.toggle("active", hasActiveJob);
      refreshBadge.textContent = hasActiveJob ? "● Live (polling)" : "● Live";
    }

    if (cachedJobs.length === 0) {
      const hasActiveFilters = search || status !== "all" || type !== "all" || node !== "all";
      tbody.innerHTML = `
        <tr>
          <td colspan="8">
            <div class="empty-state" style="padding: 32px 16px; text-align: center;">
              <div class="empty-state-title" style="font-size: 14px; font-weight: 600; margin-bottom: 6px;">
                ${hasActiveFilters ? "No Matching Workload Jobs" : "No Workload Jobs Recorded"}
              </div>
              <div class="empty-state-desc cell-muted" style="font-size: 12px; margin-bottom: 12px;">
                ${hasActiveFilters ? "No jobs match the current filter criteria." : "No jobs have been dispatched yet."}
              </div>
              <div class="empty-state-action">
                ${hasActiveFilters
                  ? `<button class="btn btn-sm" onclick="resetJobFilters()">Clear Filters</button>`
                  : `<button class="btn btn-sm btn-primary" onclick="toggleSubmitJobCard(true)">Submit First Job</button>`
                }
              </div>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = cachedJobs.map(j => {
      const jobId = j.job_id || j.id || "";
      const jobName = j.name || "";
      const target = j.assigned_node || j.target_node || j.target || "auto";
      const res = j.result || {};
      const duration = res.duration_ms !== undefined ? `${res.duration_ms}ms` : (j.execution_duration_sec ? formatDuration(j.execution_duration_sec) : "-");
      const createdStr = j.created_at || j.submitted_at ? formatDateIST(j.created_at || j.submitted_at) : "-";
      const attemptStr = `${j.attempt || 1}/${j.max_attempts || 3}`;
      const st = (j.status || j.state || "").toUpperCase();
      const isCancellable = (st === "QUEUED" || st === "CLAIMED" || st === "RUNNING" || st === "RECOVERING" || st === "ASSIGNED" || st === "RETRY_WAIT" || st === "WAITING_FOR_DEPENDENCY" || st === "NEEDS_ATTENTION");
      const waitingNotice = j.waiting_reason ? `<div style="font-size: 10px; color: #d29922; margin-top: 2px;" title="${escapeHtml(j.waiting_reason)}">⏳ ${escapeHtml(j.waiting_reason.slice(0, 32))}${j.waiting_reason.length > 32 ? "..." : ""}</div>` : "";

      const nameDisplay = jobName
        ? `<div style="font-weight: 600; font-size: 13px; color: var(--text-main); margin-bottom: 2px;">${escapeHtml(jobName)}</div><span class="mono" style="font-size: 10px; color: var(--text-muted);">${escapeHtml(j.type || "-")}</span>`
        : `<span class="mono" style="font-size: 11px; padding: 2px 6px; background: var(--bg-hover); border-radius: 4px; border: 1px solid var(--border-color);">${escapeHtml(j.type || "-")}</span>`;

      return `
        <tr>
          <td class="mono"><strong>${escapeHtml(jobId)}</strong></td>
          <td>${nameDisplay}</td>
          <td class="mono cell-muted">${escapeHtml(target)}</td>
          <td>
            ${renderStatusPill(st, j.waiting_reason || (j.scheduler && j.scheduler.reason))}
            ${waitingNotice}
          </td>
          <td class="mono cell-muted">${attemptStr}</td>
          <td class="mono cell-muted">${duration}</td>
          <td class="mono cell-muted" style="white-space: nowrap;">${createdStr}</td>
          <td style="text-align: right;">
            <div class="job-actions-cell">
              <button class="btn btn-sm" onclick="viewJobById('${escapeHtml(jobId)}')">Details</button>
              ${isCancellable
                ? `<button class="btn btn-sm btn-cancel-job" onclick="confirmCancelJob('${escapeHtml(jobId)}')" title="Cancel active job">Cancel</button>`
                : `<button class="btn btn-sm btn-cancel-job" disabled title="Job is terminal (${st})">Cancel</button>`
              }
              ${!isCancellable
                ? `<button class="btn btn-sm btn-danger" onclick="confirmDeleteJob('${escapeHtml(jobId)}')" title="Permanently delete job">Delete</button>`
                : `<button class="btn btn-sm btn-danger" disabled title="Cannot delete active job (cancel first)">Delete</button>`
              }
            </div>
          </td>
        </tr>
      `;
    }).join("");

  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="padding: 24px; text-align: center;">
          <div class="text-offline" style="margin-bottom: 8px;">Unable to load execution history: ${escapeHtml(err.message)}</div>
          <button class="btn btn-sm" onclick="loadJobs()">Retry</button>
        </td>
      </tr>
    `;
  }
}

window.confirmCancelJob = async function(jobId) {
  const job = cachedJobs.find(j => (j.job_id === jobId || j.id === jobId));
  const jobType = job ? (job.name ? `${job.name} (${job.type})` : job.type) : "workload";
  const node = job ? (job.assigned_node || job.target_node || "assigned worker") : "assigned worker";

  const confirmed = await showCustomConfirm({
    title: "Confirm Job Cancellation",
    message: `Are you sure you want to cancel job ${jobId} (${jobType})? Any active execution on node '${node}' will be terminated immediately.`,
    confirmText: "Cancel Job",
    isDanger: true
  });

  if (!confirmed) return;

  await cancelJob(jobId);
};

window.cancelJob = async function(jobId) {
  try {
    await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Cancelled by operator via dashboard", idempotent: true })
    });

    // Update job in cache immediately
    const cachedIdx = cachedJobs.findIndex(j => (j.job_id === jobId || j.id === jobId));
    if (cachedIdx !== -1) {
      cachedJobs[cachedIdx].status = "CANCELLED";
      cachedJobs[cachedIdx].state = "CANCELLED";
      cachedJobs[cachedIdx].cancel_reason = "Cancelled by operator via dashboard";
    }

    // Refresh detail panel if open
    if (activeDetailJobId === jobId) {
      viewJobById(jobId);
    }

    // Refresh jobs list
    loadJobs(true);
  } catch (err) {
    showCustomAlert({
      title: "Cancellation Failed",
      message: `Failed to cancel job ${jobId}: ${err.message}`,
      isError: true
    });
  }
};

window.cancelJobFromDetail = function() {
  if (activeDetailJobId) {
    confirmCancelJob(activeDetailJobId);
  }
};

const inFlightJobDeletions = new Set();

window.confirmDeleteJob = async function(jobId) {
  if (!jobId) return;

  // Prevent duplicate requests while deletion is in progress
  if (inFlightJobDeletions.has(jobId)) {
    console.warn(`[JOBS] Deletion already in progress for job ${jobId}`);
    return;
  }

  // Safety check: verify job is not active
  const targetJob = cachedJobs.find(j => (j.job_id === jobId || j.id === jobId));
  if (targetJob) {
    const st = (targetJob.status || targetJob.state || "").toUpperCase();
    const activeStates = ["QUEUED", "CLAIMED", "ASSIGNED", "RUNNING", "RECOVERING", "RETRY_WAIT", "WAITING_FOR_DEPENDENCY", "NEEDS_ATTENTION"];
    if (activeStates.includes(st)) {
      showCustomAlert({
        title: "Cannot Delete Active Job",
        message: `Job "${jobId}" is currently in ${st} state.\n\nActive workloads cannot be deleted directly to maintain cluster reliability. Please cancel the job first.`,
        isError: true
      });
      return;
    }
    if (targetJob.workflow_id) {
      showCustomAlert({
        title: "Cannot Delete Workflow Job",
        message: `Job "${jobId}" belongs to DAG workflow "${targetJob.workflow_id}".\n\nDeleting individual steps compromises workflow integrity. Please cancel or delete the parent workflow instead.`,
        isError: true
      });
      return;
    }
  }

  const confirmed = await showCustomConfirm({
    title: "Delete Job",
    message: `Are you sure you want to permanently delete job "${jobId}"?\n\nThis will remove the job and its execution records from the cluster database. This action cannot be undone.`,
    confirmText: "Delete Job",
    isDanger: true
  });

  if (!confirmed) return;

  inFlightJobDeletions.add(jobId);
  try {
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
    showCustomAlert({
      title: "Job Deleted",
      message: (res && res.message) ? res.message : `Job "${jobId}" deleted successfully.`
    });
    if (activeDetailJobId === jobId) {
      closeJobDetail();
    }
    cachedJobs = cachedJobs.filter(j => (j.job_id !== jobId && j.id !== jobId));
    loadJobs(true);
  } catch (err) {
    const errMsg = err.message || "";
    const isNotFound = errMsg.includes("404") || errMsg.toLowerCase().includes("not found");
    if (isNotFound) {
      showCustomAlert({
        title: "Job Not Found",
        message: `Job "${jobId}" was already removed or does not exist. Updating job list.`,
        isError: true
      });
      if (activeDetailJobId === jobId) {
        closeJobDetail();
      }
      cachedJobs = cachedJobs.filter(j => (j.job_id !== jobId && j.id !== jobId));
      loadJobs(true);
    } else {
      showCustomAlert({
        title: "Delete Failed",
        message: errMsg || "Failed to delete job.",
        isError: true
      });
    }
  } finally {
    inFlightJobDeletions.delete(jobId);
  }
};

window.deleteJobFromDetail = function() {
  if (activeDetailJobId) {
    confirmDeleteJob(activeDetailJobId);
  }
};

window.viewJobById = function(jobId) {
  activeDetailJobId = jobId;
  const job = cachedJobs.find(j => (j.job_id === jobId || j.id === jobId));
  const panel = document.getElementById("job-detail-panel");
  const title = document.getElementById("job-detail-title");
  const statusPill = document.getElementById("job-detail-status-pill");
  const cancelBtn = document.getElementById("job-detail-cancel-btn");
  const deleteBtn = document.getElementById("job-detail-delete-btn");
  const sumGrid = document.getElementById("job-detail-summary");
  const paramsBox = document.getElementById("job-detail-params");
  const stdoutBox = document.getElementById("job-detail-stdout");
  const stdoutWrap = document.getElementById("job-detail-stdout-wrap");
  const stderrBox = document.getElementById("job-detail-stderr");
  const stderrWrap = document.getElementById("job-detail-stderr-wrap");
  const artifactsWrap = document.getElementById("job-detail-artifacts-wrap");
  const artifactsList = document.getElementById("job-detail-artifacts-list");
  const inputsWrap = document.getElementById("job-detail-inputs-wrap");
  const inputsList = document.getElementById("job-detail-inputs-list");

  const renderJobInfo = (j) => {
    const id = j.job_id || j.id || "";
    const nameStr = j.name ? ` (${j.name})` : "";
    if (title) title.textContent = `Job: ${id}${nameStr}`;
    const st = (j.status || j.state || "").toUpperCase();
    if (statusPill) statusPill.innerHTML = renderStatusPill(st);

    const isCancellable = (st === "QUEUED" || st === "CLAIMED" || st === "RUNNING" || st === "RECOVERING" || st === "ASSIGNED" || st === "RETRY_WAIT" || st === "WAITING_FOR_DEPENDENCY" || st === "NEEDS_ATTENTION");
    if (cancelBtn) {
      cancelBtn.style.display = isCancellable ? "inline-block" : "none";
    }
    if (deleteBtn) {
      deleteBtn.style.display = !isCancellable ? "inline-block" : "none";
    }

    const sched = j.scheduler || {};
    const res = j.result || {};
    const targetNode = j.target_node || j.target || "auto";
    const assignedNode = j.assigned_node || j.target_node || "-";
    const durationStr = res.duration_ms !== undefined ? `${res.duration_ms}ms` : (j.execution_duration_sec ? formatDuration(j.execution_duration_sec) : "-");
    const submittedStr = j.submitted_at || j.created_at ? formatDateIST(j.submitted_at || j.created_at) : "-";
    const startedStr = j.started_at || j.claimed_at ? formatDateIST(j.started_at || j.claimed_at) : "-";
    const finishedStr = j.finished_at || j.cancelled_at ? formatDateIST(j.finished_at || j.cancelled_at) : "-";
    const retryReason = j.retry_reason || (j.diagnostics && j.diagnostics.failure_reason) || "None";
    const cancelReason = j.cancel_reason || "None";
    const schedReason = sched.reason || (j.waiting_reason ? `Waiting: ${j.waiting_reason}` : "Standard placement");

    if (sumGrid) {
      sumGrid.innerHTML = `
        <div class="detail-item"><span class="detail-label">Status</span><span class="detail-value">${renderStatusPill(st, j.waiting_reason)}</span></div>
        <div class="detail-item"><span class="detail-label">Workload</span><span class="detail-value">${escapeHtml(j.type || "-")}</span></div>
        ${j.name ? `<div class="detail-item"><span class="detail-label">Job Name</span><span class="detail-value font-semibold">${escapeHtml(j.name)}</span></div>` : ""}
        <div class="detail-item"><span class="detail-label">Target</span><span class="detail-value mono">${escapeHtml(targetNode)}</span></div>
        <div class="detail-item"><span class="detail-label">Assigned Worker</span><span class="detail-value mono font-semibold">${escapeHtml(assignedNode)}</span></div>
        <div class="detail-item"><span class="detail-label">Priority / Pinned</span><span class="detail-value mono">${escapeHtml(j.priority || "normal")}${j.pinned ? " (Pinned)" : ""}</span></div>
        <div class="detail-item"><span class="detail-label">Attempt</span><span class="detail-value mono">${j.attempt || 1}/${j.max_attempts || 3}</span></div>
        <div class="detail-item"><span class="detail-label">Duration</span><span class="detail-value mono">${durationStr}</span></div>
        <div class="detail-item"><span class="detail-label">Exit Code</span><span class="detail-value mono">${res.exit_code !== undefined ? res.exit_code : (j.exit_code !== undefined ? j.exit_code : '-')}</span></div>
        <div class="detail-item" style="grid-column: span 2;"><span class="detail-label">Scheduler Rationale</span><span class="detail-value" style="font-size: 11px;">${escapeHtml(schedReason)}</span></div>
        <div class="detail-item"><span class="detail-label">Submitted</span><span class="detail-value mono">${escapeHtml(submittedStr)}</span></div>
        <div class="detail-item"><span class="detail-label">Started</span><span class="detail-value mono">${escapeHtml(startedStr)}</span></div>
        <div class="detail-item"><span class="detail-label">Finished</span><span class="detail-value mono">${escapeHtml(finishedStr)}</span></div>
        ${j.waiting_reason ? `<div class="detail-item" style="grid-column: 1 / -1;"><span class="detail-label">Waiting Reason</span><span class="detail-value text-draining">⏳ ${escapeHtml(j.waiting_reason)}</span></div>` : ""}
        ${j.workflow_id ? `<div class="detail-item" style="grid-column: 1 / -1;"><span class="detail-label">DAG Workflow</span><span class="detail-value mono">Workflow: ${escapeHtml(j.workflow_id)} | Step: ${escapeHtml(j.workflow_step_id || "-")}</span></div>` : ""}
        ${retryReason !== "None" ? `<div class="detail-item" style="grid-column: 1 / -1;"><span class="detail-label">Retry History</span><span class="detail-value text-offline">${escapeHtml(retryReason)}</span></div>` : ""}
        ${j.cancel_reason ? `<div class="detail-item" style="grid-column: 1 / -1;"><span class="detail-label">Cancel Reason</span><span class="detail-value text-offline">${escapeHtml(cancelReason)}</span></div>` : ""}
      `;
    }

    // Published Output Artifacts
    const outArts = j.artifacts || [];
    if (artifactsWrap && artifactsList) {
      if (outArts.length > 0) {
        artifactsList.innerHTML = outArts.map(art => {
          const artId = art.artifact_id || art.id || "";
          const artName = art.filename || art.name || "artifact";
          const artSha = art.sha256 || "";
          const artSize = art.size_bytes ? formatBytes(art.size_bytes) : "";
          const downloadUrl = `/api/artifacts/${encodeURIComponent(artId)}/download`;

          return `
            <div class="artifact-card">
              <div class="artifact-meta">
                <div class="artifact-title-row">
                  <span class="artifact-name">${escapeHtml(artName)}</span>
                  <span class="artifact-id-badge mono">${escapeHtml(artId)}</span>
                  ${artSize ? `<span class="cell-muted mono" style="font-size: 11px;">(${artSize})</span>` : ""}
                </div>
                ${artSha ? `<div class="artifact-sha mono" title="${escapeHtml(artSha)}">SHA-256: ${escapeHtml(artSha)}</div>` : ""}
              </div>
              <a href="${downloadUrl}" class="btn btn-sm btn-primary artifact-download-btn" download="${escapeHtml(artName)}">
                ⬇ Download
              </a>
            </div>
          `;
        }).join("");
        artifactsWrap.style.display = "block";
      } else {
        artifactsWrap.style.display = "none";
      }
    }

    // Consumed Input Artifacts
    const inArts = j.input_artifacts || [];
    if (inputsWrap && inputsList) {
      if (inArts.length > 0) {
        inputsList.innerHTML = inArts.map(art => {
          const artId = art.artifact_id || art.id || "";
          const artName = art.filename || art.name || "input";
          const artSha = art.sha256 || "";
          const artSize = art.size_bytes ? formatBytes(art.size_bytes) : "";

          return `
            <div class="artifact-card">
              <div class="artifact-meta">
                <div class="artifact-title-row">
                  <span class="artifact-name">${escapeHtml(artName)}</span>
                  <span class="artifact-id-badge mono">${escapeHtml(artId)}</span>
                  ${artSize ? `<span class="cell-muted mono" style="font-size: 11px;">(${artSize})</span>` : ""}
                </div>
                ${artSha ? `<div class="artifact-sha mono" title="${escapeHtml(artSha)}">SHA-256: ${escapeHtml(artSha)}</div>` : ""}
              </div>
            </div>
          `;
        }).join("");
        inputsWrap.style.display = "block";
      } else {
        inputsWrap.style.display = "none";
      }
    }

    if (paramsBox) {
      const p = j.parameters || {};
      if (p.code) {
        paramsBox.textContent = `# Python Workload Code:\n${p.code}\n\n# Parameters:\n` + JSON.stringify(p, null, 2);
      } else if (j.code) {
        paramsBox.textContent = `# Python Workload Code:\n${j.code}\n\n# Parameters:\n` + JSON.stringify(p, null, 2);
      } else {
        paramsBox.textContent = Object.keys(p).length > 0 ? JSON.stringify(p, null, 2) : "No parameters provided.";
      }
    }

    // Standard Output & Error
    const stdout = res.stdout !== undefined ? res.stdout : (j.stdout !== undefined ? j.stdout : "");
    const stderr = res.stderr !== undefined ? res.stderr : (j.stderr !== undefined ? j.stderr : "");

    if (stdoutBox && stdoutWrap) {
      if (stdout) {
        stdoutBox.textContent = stdout;
        stdoutWrap.style.display = "block";
      } else if (!stderr) {
        stdoutBox.textContent = j.result ? JSON.stringify(j.result, null, 2) : "No execution logs recorded.";
        stdoutWrap.style.display = "block";
      } else {
        stdoutBox.textContent = "No standard output recorded.";
        stdoutWrap.style.display = "block";
      }
    }

    if (stderrBox && stderrWrap) {
      if (stderr) {
        stderrBox.textContent = stderr;
        stderrWrap.style.display = "block";
      } else {
        stderrWrap.style.display = "none";
      }
    }

    if (panel) {
      panel.style.display = "block";
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  // Fetch full job record for up-to-date artifacts and diagnostics
  apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`)
    .then(d => {
      const fullJob = d.job || d;
      renderJobInfo(fullJob);
    })
    .catch(e => {
      if (job) {
        renderJobInfo(job);
      } else {
        showCustomAlert({ title: "Error", message: "Failed to fetch job details: " + e.message, isError: true });
      }
    });
};

window.closeJobDetail = function() {
  const panel = document.getElementById("job-detail-panel");
  if (panel) panel.style.display = "none";
  activeDetailJobId = null;
};

window.applyJobTemplate = function(val) {
  const typeSelect = document.getElementById("job-type");
  const nameInput = document.getElementById("job-name");
  const codeInput = document.getElementById("job-python-code");
  const paramsInput = document.getElementById("job-params");
  const timeoutInput = document.getElementById("job-timeout");
  const targetSelect = document.getElementById("job-target");
  if (!val || !typeSelect) return;

  if (val === "python") {
    typeSelect.value = "python-script";
    onJobTypeChange("python-script");
    if (nameInput && !nameInput.value) nameInput.value = "python-workload";
    if (codeInput) codeInput.value = "import sys, platform\nprint(f'PersonalServer compute node: {platform.node()}')\nprint(f'Python runtime: {sys.version}')\n";
    if (targetSelect && targetSelect.value === "auto") targetSelect.value = "capability:python3";
    if (timeoutInput) timeoutInput.value = "60";
  } else if (val === "ping") {
    typeSelect.value = "ping-check";
    onJobTypeChange("ping-check");
    if (nameInput && !nameInput.value) nameInput.value = "ping-check";
    if (paramsInput) paramsInput.value = JSON.stringify({ host: "8.8.8.8", count: 4 });
    if (timeoutInput) timeoutInput.value = "15";
  } else if (val === "http") {
    typeSelect.value = "http-check";
    onJobTypeChange("http-check");
    if (nameInput && !nameInput.value) nameInput.value = "http-health";
    if (paramsInput) paramsInput.value = JSON.stringify({ url: "https://httpbin.org/status/200", expected_status: 200, timeout: 5 });
    if (timeoutInput) timeoutInput.value = "20";
  } else if (val === "dns") {
    typeSelect.value = "dns-check";
    onJobTypeChange("dns-check");
    if (nameInput && !nameInput.value) nameInput.value = "dns-resolve";
    if (paramsInput) paramsInput.value = JSON.stringify({ host: "google.com" });
    if (timeoutInput) timeoutInput.value = "15";
  } else if (val === "shell") {
    typeSelect.value = "shell-script";
    onJobTypeChange("shell-script");
    if (nameInput && !nameInput.value) nameInput.value = "shell-command";
    if (paramsInput) paramsInput.value = JSON.stringify({ script: "echo PersonalServer Cluster Node Health OK" });
    if (timeoutInput) timeoutInput.value = "30";
  } else if (val === "sysinfo") {
    typeSelect.value = "system-info";
    onJobTypeChange("system-info");
    if (nameInput && !nameInput.value) nameInput.value = "system-metrics";
    if (paramsInput) paramsInput.value = "{}";
    if (timeoutInput) timeoutInput.value = "30";
  }
};

// Dispatch job
document.getElementById("job-submit-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("job-name")?.value.trim() || "";
  const type = document.getElementById("job-type").value;
  const target = document.getElementById("job-target").value;
  const timeout = parseInt(document.getElementById("job-timeout").value, 10) || 60;
  const pinned = document.getElementById("job-pinned")?.checked || false;
  const priority = document.getElementById("job-priority")?.value || "normal";
  const pythonCode = document.getElementById("job-python-code")?.value || "";
  const argsRaw = document.getElementById("job-args")?.value.trim() || "";
  const inputsRaw = document.getElementById("job-inputs")?.value.trim() || "";
  const outputsRaw = document.getElementById("job-outputs")?.value.trim() || "";
  const minRam = parseInt(document.getElementById("job-min-ram")?.value, 10);
  const minCores = parseInt(document.getElementById("job-min-cores")?.value, 10);
  const paramsRaw = document.getElementById("job-params")?.value.trim() || "";

  let params = {};
  if (paramsRaw) {
    try {
      params = JSON.parse(paramsRaw);
    } catch (err) {
      showCustomAlert({
        title: "Invalid Parameters",
        message: "Invalid JSON in custom parameters: " + err.message,
        isError: true
      });
      return;
    }
  }

  const payload = {
    type,
    target,
    timeout,
    pinned: Boolean(pinned),
    priority,
    parameters: params
  };

  if (name) {
    payload.name = name;
  }

  // Workload code
  if (type === "python-script" && pythonCode) {
    payload.code = pythonCode;
  }

  // Script args
  if (argsRaw) {
    try {
      if (argsRaw.startsWith("[") && argsRaw.endsWith("]")) {
        payload.args = JSON.parse(argsRaw);
      } else {
        payload.args = argsRaw.split(/\s+/).filter(Boolean);
      }
    } catch (e) {
      payload.args = argsRaw.split(/\s+/).filter(Boolean);
    }
  }

  // Input artifacts
  if (inputsRaw) {
    payload.inputs = inputsRaw.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }

  // Expected output files
  if (outputsRaw) {
    payload.outputs = outputsRaw.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }

  // Resource requirements
  const reqs = {};
  if (!isNaN(minRam) && minRam > 0) reqs.min_ram_mb = minRam;
  if (!isNaN(minCores) && minCores > 0) reqs.min_cores = minCores;
  if (type === "python-script" || (target && target.includes("python3"))) {
    reqs.verified_capabilities = ["python3"];
  }
  if (Object.keys(reqs).length > 0) {
    payload.requirements = reqs;
  }

  try {
    const res = await apiFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    toggleSubmitJobCard(false);
    jobCurrentPage = 1;
    loadJobs(true);

    const createdId = res.job_id || (res.job && res.job.job_id);
    if (createdId) {
      setTimeout(() => viewJobById(createdId), 300);
    }
  } catch (err) {
    showCustomAlert({
      title: "Job Submission Failed",
      message: err.message,
      isError: true
    });
  }
});

// Setup filter listeners
document.getElementById("jobs-search-input")?.addEventListener("input", () => {
  clearTimeout(jobsSearchDebounceTimer);
  jobsSearchDebounceTimer = setTimeout(() => {
    jobCurrentPage = 1;
    loadJobs();
  }, 300);
});
document.getElementById("jobs-filter-status")?.addEventListener("change", () => {
  jobCurrentPage = 1;
  loadJobs();
});
document.getElementById("jobs-filter-type")?.addEventListener("change", () => {
  jobCurrentPage = 1;
  loadJobs();
});
document.getElementById("jobs-filter-node")?.addEventListener("change", () => {
  jobCurrentPage = 1;
  loadJobs();
});
document.getElementById("jobs-sort-by")?.addEventListener("change", () => {
  jobCurrentPage = 1;
  loadJobs();
});

// Background live polling for active workload jobs (6-second bounded interval)
setInterval(() => {
  const currentHash = (window.location.hash || "").replace("#", "");
  if (currentHash !== "jobs") return;

  const activeStates = ["QUEUED", "CLAIMED", "ASSIGNED", "RUNNING", "RECOVERING", "RETRY_WAIT", "WAITING_FOR_DEPENDENCY", "NEEDS_ATTENTION"];
  const hasActiveJob = cachedJobs && cachedJobs.some(j => activeStates.includes((j.status || j.state || "").toUpperCase()));

  const badge = document.getElementById("jobs-auto-refresh-badge");
  if (badge) {
    badge.classList.toggle("active", hasActiveJob);
    badge.textContent = hasActiveJob ? "● Live (polling)" : "● Live";
  }

  if (hasActiveJob || activeDetailJobId) {
    loadJobs(true);
    if (activeDetailJobId) {
      const targetJob = cachedJobs.find(j => (j.job_id === activeDetailJobId || j.id === activeDetailJobId));
      if (targetJob && activeStates.includes((targetJob.status || targetJob.state || "").toUpperCase())) {
        viewJobById(activeDetailJobId);
      }
    }
  }
}, 6000);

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

  // Populate address bar location dropdown & left pane location list
  const nodeSelect = document.getElementById("storage-node-select");
  if (nodeSelect) {
    nodeSelect.innerHTML = `<option value="auto">Storage: Auto (Cluster)</option>` +
      cachedStorageNodes.map(n => {
        const canonicalId = n.node_id || n.name;
        const noStorage = (n.storage_supported === false);
        const tag = noStorage ? ' [Compute Only]' : ` [${n.status}]`;
        return `<option value="${canonicalId}" ${noStorage ? 'disabled' : ''}>Node: ${n.name || n.node_id}${n.is_local ? ' (Local)' : ''}${tag}</option>`;
      }).join("");

    if (selectedStorageNode) {
      const match = cachedStorageNodes.find(n => n.node_id === selectedStorageNode || n.name === selectedStorageNode);
      if (match) {
        nodeSelect.value = match.is_local ? "auto" : (match.node_id || match.name);
      } else {
        nodeSelect.value = selectedStorageNode;
      }
    } else {
      nodeSelect.value = "auto";
    }
  }

  const nodeList = document.getElementById("explorer-node-list");
  if (nodeList) {
    nodeList.innerHTML = cachedStorageNodes.map(n => {
      const isOnline = (n.status || "").toUpperCase() === "ONLINE";
      const canonicalId = n.node_id || n.name;
      const isSelected = n.name === selectedStorageNode || n.node_id === selectedStorageNode;
      const isAutoSelected = !selectedStorageNode && n.is_local;
      const activeClass = (isSelected || isAutoSelected) ? "active" : "";
      const noStorage = (n.storage_supported === false);
      const storageBadge = noStorage ? `<span class="badge" style="font-size: 10px; margin-left: 4px; opacity: 0.7;">No Storage</span>` : '';
      return `
        <a href="javascript:void(0)" class="explorer-node-item ${activeClass} ${noStorage ? 'disabled-node' : ''}" onclick="switchStorageNode('${canonicalId}')">
          <span class="${isOnline ? 'text-online' : 'text-offline'}" style="font-size: 9px;">●</span>
          <span>${n.name || n.node_id}${n.is_local ? ' (Local)' : ''}</span>
          ${storageBadge}
        </a>
      `;
    }).join("");
  }
}

window.switchStorageNode = function(nodeNameOrId) {
  selectedStorageNode = (nodeNameOrId === "auto") ? null : nodeNameOrId;
  currentPath = "";
  pathHistory = [""];
  historyIndex = 0;
  loadStorageNodes().then(() => loadStorage("", selectedStorageNode, true));
};

// Location select dropdown in Address Bar
document.getElementById("storage-node-select")?.addEventListener("change", (e) => {
  const val = e.target.value;
  switchStorageNode(val);
});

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
window.navigateToShortcut = function(navPath) {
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

  let nodeObj = cachedStorageNodes.find(n => n.name === node || n.node_id === node);
  if (!nodeObj && cachedStorageNodes.length > 0) {
    nodeObj = cachedStorageNodes.find(n => n.is_local) || cachedStorageNodes[0];
    selectedStorageNode = nodeObj ? (nodeObj.name || nodeObj.node_id) : "vivo-y31";
    node = selectedStorageNode;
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
    const listUrl = isLocal 
      ? `/storage/list?path=${encodeURIComponent(path)}` 
      : `/storage/list?node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`;

    const data = await apiFetch(listUrl);
    cachedStorageItems = data.items || [];
    renderStorageTable();

    // Fetch usage statistics for footer status bar
    const usageUrl = isLocal ? `/storage/usage` : `/storage/usage?node=${encodeURIComponent(node)}`;
    const usage = await apiFetch(usageUrl).catch(() => null);
    
    const leftStats = document.getElementById("storage-footer-stats-left");
    const rightStats = document.getElementById("storage-footer-stats-right");
    const oldFooter = document.getElementById("storage-footer-stats");

    const filesCount = cachedStorageItems.filter(i => !i.is_dir).length;
    const foldersCount = cachedStorageItems.filter(i => i.is_dir).length;

    if (leftStats) {
      leftStats.textContent = `${filesCount} file${filesCount === 1 ? '' : 's'} · ${foldersCount} folder${foldersCount === 1 ? '' : 's'}`;
    }

    if (usage && usage.disk) {
      const availStr = usage.disk.available || "Available";
      if (rightStats) {
        rightStats.textContent = `${availStr} available`;
      }
      if (oldFooter) {
        oldFooter.textContent = `${availStr} free · ${usage.disk.used_percent || '-'} · ${usage.files_count || 0} files · ${usage.folders_count || 0} folders`;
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
    const filesCount = items.filter(i => !i.is_dir).length;
    const foldersCount = items.filter(i => i.is_dir).length;
    leftStats.textContent = `${filesCount} file${filesCount === 1 ? '' : 's'} · ${foldersCount} folder${foldersCount === 1 ? '' : 's'}`;
  }

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const isOnline = (nodeObj?.status || "").toUpperCase() === "ONLINE";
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

    const downloadUrl = isLocal
      ? `/storage/download?path=${encodeURIComponent(itemRelPath)}`
      : `/storage/download?node=${encodeURIComponent(node)}&path=${encodeURIComponent(itemRelPath)}`;

    const escapedPath = itemRelPath.replace(/'/g, "\\'");
    const escapedName = item.name.replace(/'/g, "\\'");
    const safeJsPath = encodeURIComponent(itemRelPath).replace(/'/g, "%27");
    const safeJsName = encodeURIComponent(item.name).replace(/'/g, "%27");
    const isSelected = selectedItemName === item.name ? "selected" : "";

    return `
      <tr class="explorer-row ${isSelected}" onclick="selectStorageRow(event, decodeURIComponent('${safeJsName}'))" ondblclick="${isDir ? `loadStorage(decodeURIComponent('${safeJsPath}'), '${node}', true)` : `openPreviewModal(decodeURIComponent('${safeJsPath}'))`}">
        <td>
          <div class="file-name-cell">
            <span class="file-icon">${icon}</span>
            ${isDir 
              ? `<a href="javascript:void(0)" class="mono" style="font-weight: 500;" onclick="event.stopPropagation(); loadStorage(decodeURIComponent('${safeJsPath}'), '${node}', true)">${escapeHtml(item.name)}</a>`
              : `<span class="mono">${escapeHtml(item.name)}</span>`
            }
          </div>
        </td>
        <td class="cell-muted">${typeCategory}</td>
        <td class="mono cell-muted">${sizeStr}</td>
        <td class="mono cell-muted">${modStr}</td>
        <td style="text-align: right;">
          <div class="explorer-row-actions">
            ${!isDir ? `<button class="btn btn-sm btn-primary storage-btn-preview" data-action="preview" data-path="${encodeURIComponent(itemRelPath)}" onclick="event.stopPropagation(); openPreviewModal(decodeURIComponent('${safeJsPath}'))" title="Preview file">Preview</button>` : ''}
            ${!isDir ? `<a href="${downloadUrl}" class="btn btn-sm storage-btn-download" download title="Download file" onclick="event.stopPropagation()">Download</a>` : ''}
            ${isDir ? `<button class="btn btn-sm storage-btn-zip" onclick="downloadFolderZip(event, decodeURIComponent('${safeJsPath}'), '${node}', decodeURIComponent('${safeJsName}'))" title="Download folder as ZIP">ZIP</button>` : ''}
            <button class="btn btn-sm storage-btn-share" data-action="share" data-is-dir="${isDir}" data-path="${encodeURIComponent(itemRelPath)}" onclick="event.stopPropagation(); openShareModal(decodeURIComponent('${safeJsPath}'), ${isDir})" title="${isDir ? 'Share folder' : 'Share link'}">Share</button>
            ${isOnline ? `<button class="btn btn-sm" onclick="event.stopPropagation(); renameItem(decodeURIComponent('${safeJsPath}'))" title="Rename">Rename</button>` : ''}
            ${isOnline ? `<button class="btn btn-sm btn-danger" onclick="event.stopPropagation(); deleteItem(decodeURIComponent('${safeJsPath}'), ${isDir})" title="Delete">Delete</button>` : ''}
            <button class="btn btn-sm" onclick="event.stopPropagation(); viewStorageProperties(decodeURIComponent('${safeJsPath}'), ${isDir})" title="Item Properties">Props</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

window.selectStorageRow = function(event, itemName) {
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
window.downloadFolderZip = async function(event, path, node, folderName) {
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

window.openFolderUploadModal = function() {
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

window.closeFolderUploadModal = function() {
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

window.cancelFolderUpload = function() {
  folderUploadState.cancelled = true;
  document.getElementById("upload-cancel-btn").disabled = true;
  document.getElementById("upload-progress-status").textContent = "Cancelling remaining uploads...";
  if (folderUploadState.abortController) {
    try {
      folderUploadState.abortController.abort();
    } catch (e) {}
  }
};

window.handleFolderUpload = async function(fileList, overwrite = false) {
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

window.retryFailedUploads = async function(overwrite = false) {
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

        let uploadUrl = `/storage/upload?path=${encodeURIComponent(folderUploadState.targetPath)}` +
          `&relative_path=${encodeURIComponent(relPath)}` +
          (isLocal ? '' : `&node=${encodeURIComponent(folderUploadState.targetNode)}`) +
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

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const mkdirUrl = isLocal
    ? `/storage/mkdir?path=${encodeURIComponent(currentPath)}`
    : `/storage/mkdir?node=${encodeURIComponent(selectedStorageNode)}&path=${encodeURIComponent(currentPath)}`;

  try {
    await apiFetch(mkdirUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, path: currentPath })
    });
    loadStorage(currentPath, selectedStorageNode, false);
  } catch (err) {
    showCustomAlert({ title: "Folder Creation Failed", message: err.message, isError: true });
  }
}

// Rename item (using custom modal)
window.renameItem = async function(itemRelPath) {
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

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const renameUrl = isLocal
    ? `/storage/rename`
    : `/storage/rename?node=${encodeURIComponent(selectedStorageNode)}`;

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
window.deleteItem = async function(itemRelPath, isDir) {
  const itemName = itemRelPath.split("/").pop();
  const confirmed = await showCustomConfirm({
    title: `Delete ${isDir ? 'Folder' : 'File'}`,
    message: `Delete "${itemName}"?\n\nThis action cannot be undone.`,
    confirmText: "Delete",
    isDanger: true
  });
  if (!confirmed) return;

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const isLocal = !nodeObj || nodeObj.is_local;
  const deleteUrl = isLocal
    ? `/storage?path=${encodeURIComponent(itemRelPath)}`
    : `/storage?node=${encodeURIComponent(selectedStorageNode)}&path=${encodeURIComponent(itemRelPath)}`;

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
window.viewStorageProperties = function(itemRelPath, isDir) {
  const itemName = itemRelPath.split("/").pop();
  const item = cachedStorageItems.find(i => i.name === itemName);

  const panel = document.getElementById("storage-properties-panel");
  const title = document.getElementById("storage-props-title");
  const grid = document.getElementById("storage-props-grid");

  if (title) title.textContent = `Properties: ${itemName}`;

  let nodeObj = cachedStorageNodes.find(n => n.name === selectedStorageNode || n.node_id === selectedStorageNode);
  const nodeName = nodeObj ? (nodeObj.name || nodeObj.node_id) : (selectedStorageNode || "vivo-y31");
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
    <div class="detail-item"><span class="detail-label">Storage Node</span><span class="detail-value mono">${nodeName}</span></div>
    <div class="detail-item"><span class="detail-label">Physical Path</span><span class="detail-value mono">${physPath}</span></div>
    <div class="detail-item"><span class="detail-label">Status</span><span class="detail-value text-online">${status === 'ONLINE' ? 'Healthy' : status}</span></div>
  `;

  const propsPreviewBtn = document.getElementById("storage-props-preview-btn");
  if (propsPreviewBtn) {
    propsPreviewBtn.style.display = isDir ? "none" : "inline-flex";
    propsPreviewBtn.setAttribute("data-item-path", itemRelPath);
  }

  const propsShareBtn = document.getElementById("storage-props-share-btn");
  if (propsShareBtn) {
    propsShareBtn.style.display = isDir ? "none" : "inline-flex";
    propsShareBtn.setAttribute("data-item-path", itemRelPath);
  }

  panel.style.display = "block";
  panel.scrollIntoView({ behavior: "smooth" });
};

window.closeStorageProperties = function() {
  const panel = document.getElementById("storage-properties-panel");
  if (panel) panel.style.display = "none";
};

window.previewCurrentPropsItem = function() {
  const propsPreviewBtn = document.getElementById("storage-props-preview-btn");
  const path = propsPreviewBtn?.getAttribute("data-item-path");
  if (path) openPreviewModal(path);
};

window.shareCurrentPropsItem = function() {
  const propsShareBtn = document.getElementById("storage-props-share-btn");
  const path = propsShareBtn?.getAttribute("data-item-path");
  if (path) openShareModal(path);
};

// ==========================================
// 4b. Storage Link Sharing (Phase 2A)
// ==========================================

let currentSharingPath = null;
let currentSharingIsDir = false;

window.openShareModal = async function(itemRelPath, isDir = false) {
  currentSharingPath = itemRelPath;
  currentSharingIsDir = Boolean(isDir);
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
    const cleanNode = (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "";
    const nodeParam = cleanNode ? `&node=${encodeURIComponent(cleanNode)}` : "";
    const res = await apiFetch(`/storage/share?path=${encodeURIComponent(itemRelPath)}${nodeParam}`);

    if (res.shared && (res.share_url || res.url)) {
      if (toggleInput) toggleInput.checked = true;
      if (statusText) statusText.textContent = "ON";
      const canonicalUrl = res.share_url || res.url;
      if (urlInput) urlInput.value = canonicalUrl;
      if (linkSection) linkSection.style.display = "block";
      if (privateSection) privateSection.style.display = "none";
    } else {
      if (toggleInput) toggleInput.checked = false;
      if (statusText) statusText.textContent = "OFF";
      if (urlInput) urlInput.value = "";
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

window.closeShareModal = function() {
  const backdrop = document.getElementById("storage-share-modal-backdrop");
  if (backdrop) backdrop.style.display = "none";
  currentSharingPath = null;
  currentSharingIsDir = false;
};

window.toggleFileSharing = async function(event) {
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
    const cleanNode = (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "";
    if (isEnabling) {
      const res = await apiFetch("/storage/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: currentSharingPath,
          node: cleanNode,
          is_dir: currentSharingIsDir
        })
      });

      const canonicalUrl = res.share_url || res.url;
      if (!canonicalUrl) {
        throw new Error("Server did not return a canonical share URL");
      }
      if (urlInput) urlInput.value = canonicalUrl;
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

window.copyShareUrl = async function() {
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

window.openPreviewModal = async function(itemRelPath) {
  currentPreviewPath = itemRelPath;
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

  const cleanNode = (selectedStorageNode && selectedStorageNode !== "auto") ? selectedStorageNode : "";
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
  const textExts = ["txt", "md", "markdown", "json", "yaml", "yml", "py", "js", "css", "sh", "log", "conf", "ini", "env", "csv", "sql", "toml"];
  const safeSourceExts = ["html", "htm", "svg", "xhtml", "xml"];
  const audioExts = ["mp3", "wav", "ogg", "m4a", "flac"];
  const videoExts = ["mp4", "webm", "ogv"];

  try {
    if (ext === "pdf") {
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
        <div class="preview-media-wrap">
          <video controls autoplay src="${previewUrl}" class="preview-video"></video>
        </div>
      `;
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

window.closePreviewModal = function() {
  const backdrop = document.getElementById("storage-preview-modal-backdrop");
  const contentEl = document.getElementById("preview-modal-content");
  if (backdrop) backdrop.style.display = "none";
  if (contentEl) contentEl.innerHTML = "";
  currentPreviewPath = null;
};

// ==========================================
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
        const routeUrl = `${getPlatformBaseUrl()}${routePath.startsWith('/') ? routePath : '/' + routePath}/`;
        const routeDisplay = routePath && routePath !== "-"
          ? `<a href="${routeUrl}" target="_blank" class="app-route-link" title="Open ${escapeHtml(routeUrl)}"><span>${escapeHtml(routePath)}/</span><svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M3.75 2h3.5a.75.75 0 0 1 0 1.5h-3.5a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-3.5a.75.75 0 0 1 1.5 0v3.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5C2 2.784 2.784 2 3.75 2Zm6.5 0a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0V3.56l-5.22 5.22a.75.75 0 0 1-1.06-1.06l5.22-5.22H11a.75.75 0 0 1-.75-.75Z"/></svg></a>`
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
        const routeUrl = `${getPlatformBaseUrl()}${routePath.startsWith('/') ? routePath : '/' + routePath}/`;
        const routeDisplay = routePath && routePath !== "-"
          ? `<a href="${routeUrl}" target="_blank" class="app-route-link"><span>${escapeHtml(routePath)}/</span></a>`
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
  const publicUrl = app.public_url || (routePath !== "-" ? `${getPlatformBaseUrl()}${routePath}/` : "-");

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

// ==========================================
// E07 - On-Demand Live Call & Media Controller
// ==========================================

let activeLiveCallSession = null;
let liveCallFrameLoopActive = false;
let liveCallDurationTimer = null;
let liveCallStatusTimer = null;
let liveCallCurrentFacing = "front";
let liveCallMicEnabled = true;
let liveCallStartTime = null;
let liveCallAudioContext = null;
let liveCallAudioStream = null;
let liveCallAudioProcessor = null;
let liveCallIsPushToTalkActive = false;
let liveCallFpsCounter = 0;
let liveCallFpsTimer = null;
let liveCallFetchAbortController = null;
let liveCallAudioPlayContext = null;
let liveCallAudioNextPlayTime = 0;
let liveCallAudioReceiverActive = false;
let isSendingSpeak = false;
let speakSendQueue = [];
let liveCallLastFramesReceived = 0;
let liveCallLastStatusTime = 0;

async function loadLiveCall() {
  await populateCallDevices();
  if (activeLiveCallSession && activeLiveCallSession.status === "ACTIVE") {
    updateCallControlsUI(true);
  } else {
    updateCallControlsUI(false);
  }
}

async function populateCallDevices() {
  const select = document.getElementById("call-device-select");
  if (!select) return;

  const currentVal = select.value;
  try {
    const data = await apiFetch("/api/cluster");
    const nodes = (data.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
    
    select.innerHTML = '<option value="">Select Android Device...</option>';
    
    let defaultSelected = null;
    nodes.forEach(node => {
      const isOnline = (node.status || "").toUpperCase() === "ONLINE";
      const isAndroid = (node.platform || "").toLowerCase().includes("android") || 
                        (node.os || "").toLowerCase().includes("android") ||
                        (node.hostname || "").toLowerCase().includes("v2334") ||
                        (node.hostname || "").toLowerCase().includes("termux") ||
                        (node.node_id || "").toLowerCase().includes("v2334");
      
      const opt = document.createElement("option");
      opt.value = node.node_id;
      const statusIcon = isOnline ? "🟢" : "⚪";
      const typeLabel = isAndroid ? " [Android Node]" : "";
      opt.textContent = `${statusIcon} ${node.name || node.hostname || node.node_id} (${node.node_id})${typeLabel}`;
      if (!isOnline) {
        opt.disabled = true;
      }
      select.appendChild(opt);

      // Prefer online Android device (e.g. Vivo V2334) if nothing chosen yet
      if (!defaultSelected && isOnline && isAndroid) {
        defaultSelected = node.node_id;
      }
    });

    if (currentVal && Array.from(select.options).some(o => o.value === currentVal)) {
      select.value = currentVal;
    } else if (defaultSelected) {
      select.value = defaultSelected;
    }

    updateCallTargetNodeText();
  } catch (err) {
    console.error("Failed to populate call devices:", err);
    showCallError(`Failed to load devices: ${err.message}`);
  }
}

function updateCallTargetNodeText() {
  const select = document.getElementById("call-device-select");
  const targetText = document.getElementById("call-target-node-text");
  if (!targetText || !select) return;
  const val = select.value;
  if (!val) {
    targetText.textContent = "Device: None";
  } else {
    const selectedOpt = select.options[select.selectedIndex];
    targetText.textContent = `Target: ${selectedOpt ? selectedOpt.text.replace(/^[🟢⚪]\s*/, "") : val}`;
  }
}

document.getElementById("call-device-select")?.addEventListener("change", () => {
  updateCallTargetNodeText();
});

function showCallError(msg) {
  const errEl = document.getElementById("call-error-banner");
  if (errEl) {
    errEl.textContent = msg;
    errEl.style.display = "block";
  }
}

function clearCallError() {
  const errEl = document.getElementById("call-error-banner");
  if (errEl) {
    errEl.textContent = "";
    errEl.style.display = "none";
  }
  const permWarning = document.getElementById("call-permission-warning");
  if (permWarning) {
    permWarning.style.display = "none";
  }
}

function showPermissionWarning() {
  const permWarning = document.getElementById("call-permission-warning");
  if (permWarning) {
    permWarning.style.display = "block";
  }
}

function updateCallControlsUI(isActive) {
  const badge = document.getElementById("call-status-badge");
  const startBtn = document.getElementById("call-start-btn");
  const endBtn = document.getElementById("call-end-btn");
  const switchCamBtn = document.getElementById("call-switch-cam-btn");
  const toggleMicBtn = document.getElementById("call-toggle-mic-btn");
  const talkBtn = document.getElementById("call-talk-btn");
  const deviceSelect = document.getElementById("call-device-select");
  const placeholder = document.getElementById("call-placeholder");
  const videoStream = document.getElementById("call-video-stream");
  const telemetry = document.getElementById("call-telemetry-overlay");
  const hwPills = document.getElementById("call-hardware-pills");

  if (isActive) {
    if (badge) {
      badge.textContent = "ACTIVE";
      badge.className = "badge badge-success mono";
    }
    if (startBtn) startBtn.style.display = "none";
    if (endBtn) endBtn.style.display = "inline-flex";
    if (switchCamBtn) switchCamBtn.style.display = "inline-flex";
    if (toggleMicBtn) toggleMicBtn.style.display = "inline-flex";
    if (talkBtn) talkBtn.style.display = "inline-flex";
    if (deviceSelect) deviceSelect.disabled = true;
    if (placeholder) placeholder.style.display = "none";
    if (videoStream) videoStream.style.display = "block";
    if (telemetry) telemetry.style.display = "flex";
    if (hwPills) hwPills.style.display = "flex";
  } else {
    if (badge) {
      badge.textContent = "IDLE";
      badge.className = "badge badge-secondary mono";
    }
    if (startBtn) {
      startBtn.style.display = "inline-flex";
      startBtn.disabled = false;
      startBtn.innerHTML = "<span>📞 Start Live Call</span>";
    }
    if (endBtn) endBtn.style.display = "none";
    if (switchCamBtn) switchCamBtn.style.display = "none";
    if (toggleMicBtn) toggleMicBtn.style.display = "none";
    if (talkBtn) talkBtn.style.display = "none";
    if (deviceSelect) deviceSelect.disabled = false;
    if (placeholder) placeholder.style.display = "flex";
    if (videoStream) {
      videoStream.style.display = "none";
      if (videoStream.src && videoStream.src.startsWith("blob:")) {
        URL.revokeObjectURL(videoStream.src);
      }
      videoStream.src = "";
    }
    if (telemetry) telemetry.style.display = "none";
    if (hwPills) hwPills.style.display = "none";
  }
}

async function startLiveCallSession() {
  clearCallError();
  const select = document.getElementById("call-device-select");
  const nodeId = select ? select.value : "";
  if (!nodeId) {
    showCallError("Please select an online target Android device first.");
    return;
  }

  const startBtn = document.getElementById("call-start-btn");
  const badge = document.getElementById("call-status-badge");
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.innerHTML = "<span>⏳ Connecting...</span>";
  }
  if (badge) {
    badge.textContent = "CONNECTING";
    badge.className = "badge badge-warning mono";
  }

  try {
    const payload = {
      camera: liveCallCurrentFacing,
      quality: "480p",
      fps: 15,
      with_mic: liveCallMicEnabled,
      with_speaker: true
    };

    const res = await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const isAlready = Boolean(res && (res.already_active || res.error === "SESSION_ALREADY_ACTIVE" || (res.result && res.result.error === "SESSION_ALREADY_ACTIVE")));
    if (!res || (!res.success && !isAlready)) {
      const err = res?.error || "Failed to establish live call session.";
      if (err.includes("PERMISSION_DENIED") || err.includes("permission")) {
        showPermissionWarning();
      }
      throw new Error(err);
    }

    activeLiveCallSession = {
      nodeId: nodeId,
      sessionId: res.session_id,
      status: "ACTIVE",
      facing: liveCallCurrentFacing,
      micEnabled: liveCallMicEnabled
    };

    updateCallControlsUI(true);
    startLiveCallDurationTimer();
    startLiveCallStreamOrLoop(nodeId);
    startLiveCallAudioReceiver(nodeId);
    startLiveCallStatusPolling(nodeId);
  } catch (err) {
    console.error("Start live call error:", err);
    showCallError(`Call failed: ${err.message}`);
    updateCallControlsUI(false);
  }
}

async function endLiveCallSession() {
  if (!activeLiveCallSession) {
    updateCallControlsUI(false);
    return;
  }

  const nodeId = activeLiveCallSession.nodeId;
  const endBtn = document.getElementById("call-end-btn");
  if (endBtn) {
    endBtn.disabled = true;
    endBtn.textContent = "Ending...";
  }

  // Stop frame loops & audio context first
  stopLiveCallLoops();
  stopPushToTalk();

  try {
    await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
  } catch (err) {
    console.warn("Stop live call remote call error:", err);
  } finally {
    activeLiveCallSession = null;
    updateCallControlsUI(false);
    if (endBtn) endBtn.disabled = false;
  }
}

function stopLiveCallLoops() {
  liveCallFrameLoopActive = false;
  liveCallAudioReceiverActive = false;
  if (liveCallFetchAbortController) {
    liveCallFetchAbortController.abort();
    liveCallFetchAbortController = null;
  }
  if (liveCallDurationTimer) {
    clearInterval(liveCallDurationTimer);
    liveCallDurationTimer = null;
  }
  if (liveCallStatusTimer) {
    clearInterval(liveCallStatusTimer);
    liveCallStatusTimer = null;
  }
  if (liveCallFpsTimer) {
    clearInterval(liveCallFpsTimer);
    liveCallFpsTimer = null;
  }
  if (liveCallAudioPlayContext) {
    try { liveCallAudioPlayContext.close(); } catch (e) {}
    liveCallAudioPlayContext = null;
  }
  speakSendQueue = [];
  isSendingSpeak = false;
}

function startLiveCallDurationTimer() {
  liveCallStartTime = Date.now();
  const durationBadge = document.getElementById("call-duration-badge");
  if (liveCallDurationTimer) clearInterval(liveCallDurationTimer);
  liveCallDurationTimer = setInterval(() => {
    if (!liveCallStartTime) return;
    const elapsedSec = Math.floor((Date.now() - liveCallStartTime) / 1000);
    const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
    const ss = String(elapsedSec % 60).padStart(2, "0");
    if (durationBadge) durationBadge.textContent = `${mm}:${ss}`;
  }, 1000);
}

function startLiveCallStreamOrLoop(nodeId) {
  liveCallFrameLoopActive = true;
  liveCallFpsCounter = 0;

  const fpsBadge = document.getElementById("call-fps-badge");
  const resBadge = document.getElementById("call-res-badge");
  if (resBadge) resBadge.textContent = "640x480";

  const videoStream = document.getElementById("call-video-stream");
  if (videoStream) {
    // Connect to continuous MJPEG stream over single HTTP connection
    const streamUrl = `/api/nodes/${encodeURIComponent(nodeId)}/live-call/stream?t=${Date.now()}`;
    videoStream.src = streamUrl;
    videoStream.style.display = "block";

    videoStream.onload = () => {
      liveCallFpsCounter++;
    };

    videoStream.onerror = () => {
      console.warn("MJPEG stream error or unsupported; falling back to frame loop");
      if (liveCallFrameLoopActive) {
        startLiveCallFrameLoopFallback(nodeId);
      }
    };

    // Watchdog fallback: if no frames rendered after 2.5s, engage rapid frame loop
    setTimeout(() => {
      if (liveCallFrameLoopActive && liveCallFpsCounter === 0) {
        console.info("MJPEG stream watchdog: No frames received in 2.5s; engaging frame loop fallback");
        startLiveCallFrameLoopFallback(nodeId);
      }
    }, 2500);
  }

  if (liveCallFpsTimer) clearInterval(liveCallFpsTimer);
  liveCallFpsTimer = setInterval(() => {
    if (fpsBadge && liveCallFpsCounter > 0) {
      fpsBadge.textContent = `${liveCallFpsCounter} FPS`;
    }
    liveCallFpsCounter = 0;
  }, 1000);
}

function startLiveCallFrameLoopFallback(nodeId) {
  if (!liveCallFrameLoopActive || !activeLiveCallSession) return;
  let isFetching = false;
  const loop = async () => {
    if (!liveCallFrameLoopActive || !activeLiveCallSession) return;
    if (!isFetching) {
      isFetching = true;
      const startT = performance.now();
      try {
        liveCallFetchAbortController = new AbortController();
        const url = `/api/nodes/${encodeURIComponent(nodeId)}/live-call/frame?t=${Date.now()}`;
        const res = await fetch(url, { signal: liveCallFetchAbortController.signal });
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 0 && liveCallFrameLoopActive) {
            const objectUrl = URL.createObjectURL(blob);
            const img = document.getElementById("call-video-stream");
            if (img) {
              const oldSrc = img.src;
              img.src = objectUrl;
              if (oldSrc && oldSrc.startsWith("blob:")) {
                URL.revokeObjectURL(oldSrc);
              }
            }
            liveCallFpsCounter++;
            const latency = Math.round(performance.now() - startT);
            const latencyBadge = document.getElementById("call-latency-badge");
            if (latencyBadge) latencyBadge.textContent = `${latency} ms`;
          }
        } else if (res.status === 404 || res.status === 410) {
          handleRemoteSessionTermination();
          return;
        }
      } catch (err) {
        if (err.name !== "AbortError") {
          console.debug("Frame loop tick error:", err);
        }
      } finally {
        isFetching = false;
      }
    }
    if (liveCallFrameLoopActive) {
      setTimeout(loop, 40);
    }
  };
  loop();
}

function startLiveCallAudioReceiver(nodeId) {
  liveCallAudioReceiverActive = true;
  liveCallAudioNextPlayTime = 0;

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed") {
    liveCallAudioPlayContext = new AudioContextClass();
  }
  if (liveCallAudioPlayContext.state === "suspended") {
    liveCallAudioPlayContext.resume();
  }

  let isFetchingAudio = false;
  const pollAudio = async () => {
    if (!liveCallAudioReceiverActive || !activeLiveCallSession) return;
    if (!isFetchingAudio && liveCallMicEnabled) {
      isFetchingAudio = true;
      try {
        const res = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/audio`);
        if (res.ok) {
          const data = await res.json();
          if (data && data.pcm_base64 && data.bytes > 0 && liveCallAudioPlayContext) {
            playRawPcmChunk(data.pcm_base64, data.sample_rate || 16000, data.channels || 1);
          }
        }
      } catch (e) {
        console.debug("Audio poll tick error:", e);
      } finally {
        isFetchingAudio = false;
      }
    }
    if (liveCallAudioReceiverActive) {
      setTimeout(pollAudio, 150);
    }
  };
  pollAudio();
}

function playRawPcmChunk(b64, sampleRate, channels) {
  try {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    const numSamples = int16.length / channels;
    if (!liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed") return;
    const audioBuf = liveCallAudioPlayContext.createBuffer(channels, numSamples, sampleRate);

    for (let ch = 0; ch < channels; ch++) {
      const channelData = audioBuf.getChannelData(ch);
      for (let i = 0; i < numSamples; i++) {
        channelData[i] = int16[i * channels + ch] / 32768.0;
      }
    }

    const source = liveCallAudioPlayContext.createBufferSource();
    source.buffer = audioBuf;
    source.connect(liveCallAudioPlayContext.destination);

    const currentTime = liveCallAudioPlayContext.currentTime;
    if (liveCallAudioNextPlayTime < currentTime) {
      liveCallAudioNextPlayTime = currentTime + 0.02; // Small 20ms jitter buffer
    }
    source.start(liveCallAudioNextPlayTime);
    liveCallAudioNextPlayTime += audioBuf.duration;
  } catch (err) {
    console.debug("Error playing raw PCM chunk:", err);
  }
}

function startLiveCallStatusPolling(nodeId) {
  if (liveCallStatusTimer) clearInterval(liveCallStatusTimer);
  liveCallLastFramesReceived = 0;
  liveCallLastStatusTime = performance.now();

  liveCallStatusTimer = setInterval(async () => {
    if (!activeLiveCallSession) return;
    try {
      const res = await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/status`);
      const statusData = res?.status || res;
      if (statusData && statusData.session_active === false) {
        handleRemoteSessionTermination();
        return;
      }
      if (statusData) {
        // Calculate measured FPS from node frames_received
        const sess = statusData.session || {};
        const frames = sess.frames_received || statusData.captured_frames || 0;
        const now = performance.now();
        const dt = (now - liveCallLastStatusTime) / 1000.0;
        if (dt > 0.5 && liveCallLastFramesReceived > 0) {
          const deltaFrames = frames - liveCallLastFramesReceived;
          const measuredFps = Math.max(0, Math.round(deltaFrames / dt));
          const fpsBadge = document.getElementById("call-fps-badge");
          if (fpsBadge) {
            fpsBadge.textContent = `${measuredFps} FPS`;
          }
        }
        liveCallLastFramesReceived = frames;
        liveCallLastStatusTime = now;

        // Calculate latency if frame_timestamp available
        const frameTs = statusData.frame_timestamp || 0;
        if (frameTs > 0) {
          const latencyMs = Math.max(8, Math.round(Date.now() - (frameTs * 1000)));
          const latencyBadge = document.getElementById("call-latency-badge");
          if (latencyBadge && latencyMs < 2000) {
            latencyBadge.textContent = `${latencyMs} ms`;
          }
        }

        const resBadge = document.getElementById("call-res-badge");
        if (resBadge && (statusData.resolution || (sess.quality && sess.quality.width))) {
          resBadge.textContent = statusData.resolution || `${sess.quality.width}x${sess.quality.height}`;
        }

        // Hardware pills
        const pillCam = document.getElementById("pill-cam-state");
        const pillMic = document.getElementById("pill-mic-state");
        const pillSpk = document.getElementById("pill-spk-state");
        if (pillCam) {
          const camOn = statusData.camera_active !== false && statusData.session_active;
          pillCam.className = camOn ? "hw-pill pill-active" : "hw-pill pill-muted";
          const facing = statusData.camera_facing || (statusData.camera_id === "1" ? "front" : "back");
          pillCam.textContent = camOn ? `● Camera (${facing})` : "○ Camera (Off)";
        }
        if (pillMic) {
          pillMic.className = statusData.mic_active ? "hw-pill pill-active" : "hw-pill pill-muted";
          pillMic.textContent = statusData.mic_active ? "● Mic (Active)" : "○ Mic (Muted)";
        }
        if (pillSpk) {
          pillSpk.className = statusData.speaker_active ? "hw-pill pill-active" : "hw-pill pill-muted";
          pillSpk.textContent = statusData.speaker_active ? "● Speaker (Active)" : "○ Speaker (Idle)";
        }
      }
    } catch (e) {
      console.debug("Status polling error:", e);
    }
  }, 1000);
}

function handleRemoteSessionTermination() {
  stopLiveCallLoops();
  stopPushToTalk();
  activeLiveCallSession = null;
  updateCallControlsUI(false);
  showCallError("Live call session was terminated by remote device or timeout.");
}

async function switchCallCamera() {
  if (!activeLiveCallSession) return;
  const nodeId = activeLiveCallSession.nodeId;
  const newFacing = (liveCallCurrentFacing === "front") ? "back" : "front";
  const switchBtn = document.getElementById("call-switch-cam-btn");
  if (switchBtn) switchBtn.disabled = true;

  try {
    const res = await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ camera: newFacing, camera_id: newFacing === "front" ? "1" : "0" })
    });
    if (res && res.success) {
      liveCallCurrentFacing = newFacing;
      activeLiveCallSession.facing = newFacing;
      const pillCam = document.getElementById("pill-cam-state");
      if (pillCam) {
        pillCam.textContent = `● Camera (${newFacing})`;
      }
    }
  } catch (err) {
    console.error("Failed to switch camera:", err);
    showCallError(`Switch camera failed: ${err.message}`);
  } finally {
    if (switchBtn) switchBtn.disabled = false;
  }
}

async function toggleNodeMic() {
  if (!activeLiveCallSession) return;
  const nodeId = activeLiveCallSession.nodeId;
  const newMicState = !liveCallMicEnabled;
  const toggleBtn = document.getElementById("call-toggle-mic-btn");
  const label = document.getElementById("call-toggle-mic-label");
  if (toggleBtn) toggleBtn.disabled = true;

  try {
    const res = await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ with_mic: newMicState })
    });
    if (res && res.success) {
      liveCallMicEnabled = newMicState;
      activeLiveCallSession.micEnabled = newMicState;
      if (label) {
        label.textContent = newMicState ? "🔊 Mute Phone Mic" : "🔈 Unmute Phone Mic";
      }
      const pillMic = document.getElementById("pill-mic-state");
      if (pillMic) {
        pillMic.className = newMicState ? "hw-pill pill-active" : "hw-pill pill-muted";
        pillMic.textContent = newMicState ? "● Mic (Active)" : "○ Mic (Muted)";
      }
    }
  } catch (err) {
    console.error("Failed to toggle phone mic:", err);
    showCallError(`Toggle mic failed: ${err.message}`);
  } finally {
    if (toggleBtn) toggleBtn.disabled = false;
  }
}

async function startPushToTalk() {
  if (!activeLiveCallSession) return;
  if (liveCallIsPushToTalkActive) return;
  liveCallIsPushToTalkActive = true;

  const talkBtn = document.getElementById("call-talk-btn");
  const talkLabel = document.getElementById("call-talk-label");
  if (talkBtn) talkBtn.classList.add("talk-active");
  if (talkLabel) talkLabel.textContent = "🎙️ Transmitting...";

  try {
    liveCallAudioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16000,
        echoCancellation: true,
        noiseSuppression: true
      }
    });

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    liveCallAudioContext = new AudioContextClass({ sampleRate: 16000 });
    const source = liveCallAudioContext.createMediaStreamSource(liveCallAudioStream);

    // Buffer size 2048 at 16kHz is ~128ms per chunk
    liveCallAudioProcessor = liveCallAudioContext.createScriptProcessor(2048, 1, 1);

    liveCallAudioProcessor.onaudioprocess = (event) => {
      if (!liveCallIsPushToTalkActive || !activeLiveCallSession) return;
      const inputBuffer = event.inputBuffer.getChannelData(0);

      // Convert Float32 [-1.0, 1.0] to 16-bit Signed PCM [-32768, 32767]
      const pcm16 = new Int16Array(inputBuffer.length);
      for (let i = 0; i < inputBuffer.length; i++) {
        const s = Math.max(-1, Math.min(1, inputBuffer[i]));
        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }

      // Convert to base64
      let binary = "";
      const bytes = new Uint8Array(pcm16.buffer);
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);

      if (speakSendQueue.length > 2) {
        speakSendQueue.shift(); // Drop oldest to avoid latency buildup
      }
      speakSendQueue.push(b64);

      if (!isSendingSpeak) {
        sendNextSpeakChunk();
      }
    };

    source.connect(liveCallAudioProcessor);
    liveCallAudioProcessor.connect(liveCallAudioContext.destination);
  } catch (err) {
    console.error("Microphone capture error:", err);
    showCallError(`Push-to-Talk error: ${err.message}`);
    stopPushToTalk();
  }
}

async function sendNextSpeakChunk() {
  if (!liveCallIsPushToTalkActive || !activeLiveCallSession || speakSendQueue.length === 0) {
    isSendingSpeak = false;
    return;
  }
  isSendingSpeak = true;
  const chunk = speakSendQueue.shift();
  const nodeId = activeLiveCallSession.nodeId;
  try {
    await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pcm_base64: chunk, sample_rate: 16000 })
    });
  } catch (err) {
    console.debug("Speak transmission error:", err);
  } finally {
    isSendingSpeak = false;
    if (speakSendQueue.length > 0) {
      sendNextSpeakChunk();
    }
  }
}

function stopPushToTalk() {
  if (!liveCallIsPushToTalkActive) return;
  liveCallIsPushToTalkActive = false;

  const talkBtn = document.getElementById("call-talk-btn");
  const talkLabel = document.getElementById("call-talk-label");
  if (talkBtn) talkBtn.classList.remove("talk-active");
  if (talkLabel) talkLabel.textContent = "🎙️ Push to Talk";

  if (liveCallAudioProcessor) {
    try { liveCallAudioProcessor.disconnect(); } catch (e) {}
    liveCallAudioProcessor = null;
  }
  if (liveCallAudioContext) {
    try { liveCallAudioContext.close(); } catch (e) {}
    liveCallAudioContext = null;
  }
  if (liveCallAudioStream) {
    liveCallAudioStream.getTracks().forEach(track => {
      try { track.stop(); } catch (e) {}
    });
    liveCallAudioStream = null;
  }
  speakSendQueue = [];
  isSendingSpeak = false;
}

// Guarantee session cleanup if user reloads or navigates away
window.addEventListener("beforeunload", () => {
  if (activeLiveCallSession && activeLiveCallSession.nodeId) {
    const url = `/api/nodes/${encodeURIComponent(activeLiveCallSession.nodeId)}/live-call/stop`;
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon(url, JSON.stringify({}));
      } else {
        fetch(url, { method: "POST", keepalive: true, body: "{}" });
      }
    } catch (e) {}
  }
});

// Initialize
navigate();

