// PersonalServer UI Module: Jobs View & Lifecycle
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

