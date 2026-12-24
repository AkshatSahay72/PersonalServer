// PersonalServer UI Module: On-Demand Live Call & Media Controller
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
let liveCallFallbackStarted = false;
let liveCallConsecutiveInactivePolls = 0;
let liveCallSwitchingCamera = false;
let liveCallAudioGainNode = null;
let liveCallListenGain = 2.5;
let liveCallSpeakerVolume = 1.0;
let liveCallWebSocket = null;
let liveCallWsPingTimer = null;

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
    const allNodes = (data.nodes || []).filter(n => n && n.node_id && n.status !== "REMOVED");
    // Dynamically filter to nodes capable of Live Call / Camera streaming
    const nodes = allNodes.filter(n => {
      const caps = n.capabilities || {};
      const vcaps = n.verified_capabilities || {};
      const hasCamCap = Boolean(
        caps.camera === true || caps.live_call === true ||
        vcaps.camera?.is_available === true || vcaps.live_call?.is_available === true ||
        vcaps.camera === true || vcaps.live_call === true
      );
      const plat = `${n.platform || ""} ${n.os || ""} ${n.hostname || ""} ${n.node_id || ""}`.toLowerCase();
      const isAndroid = plat.includes("android") || plat.includes("termux") || plat.includes("v2334");
      return hasCamCap || isAndroid;
    });
    
    select.innerHTML = '<option value="">Select Camera / Android Node...</option>';
    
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

    if (!defaultSelected) {
      const anyOnline = nodes.find(n => (n.status || "").toUpperCase() === "ONLINE");
      if (anyOnline) defaultSelected = anyOnline.node_id;
    }

    if (currentVal && Array.from(select.options).some(o => o.value === currentVal)) {
      select.value = currentVal;
    } else if (defaultSelected) {
      select.value = defaultSelected;
    }

    updateCallTargetNodeText();
    renderCallNodePills(nodes);
  } catch (err) {
    console.error("Failed to populate call devices:", err);
    showCallError(`Failed to load devices: ${err.message}`);
  }
}

function renderCallNodePills(nodes) {
  const pillsWrap = document.getElementById("call-node-pills");
  if (!pillsWrap) return;
  if (!nodes || nodes.length === 0) {
    pillsWrap.innerHTML = `<span class="mono cell-muted" style="font-size: 11px;">No camera nodes registered.</span>`;
    return;
  }
  const select = document.getElementById("call-device-select");
  const activeId = activeLiveCallSession?.nodeId || select?.value || "";
  pillsWrap.innerHTML = nodes.map(n => {
    const isOnline = (n.status || "").toUpperCase() === "ONLINE";
    const isSelected = n.node_id === activeId;
    const isStreaming = activeLiveCallSession && activeLiveCallSession.nodeId === n.node_id;
    const label = n.name || n.hostname || n.node_id;
    const dot = isStreaming ? "🔴" : isOnline ? "🟢" : "⚪";
    const cls = isSelected ? "btn btn-sm btn-primary" : "btn btn-sm";
    return `<button type="button" class="${cls}" data-cctv-node="${n.node_id}" ${!isOnline ? "disabled" : ""}>${dot} ${label}</button>`;
  }).join("");
  pillsWrap.querySelectorAll("[data-cctv-node]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const targetId = btn.getAttribute("data-cctv-node");
      if (!targetId) return;
      if (select) select.value = targetId;
      updateCallTargetNodeText();
      if (activeLiveCallSession && activeLiveCallSession.nodeId !== targetId) {
        await endLiveCallSession();
        await startLiveCallSession();
      } else {
        renderCallNodePills(nodes);
      }
    });
  });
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
  const flashBtn = document.getElementById("call-flash-btn");
  const nightBtn = document.getElementById("call-night-btn");
  const rotateBtn = document.getElementById("call-rotate-btn");
  const toggleMicBtn = document.getElementById("call-toggle-mic-btn");
  const talkBtn = document.getElementById("call-talk-btn");
  const deviceSelect = document.getElementById("call-device-select");
  const placeholder = document.getElementById("call-placeholder");
  const videoStream = document.getElementById("call-video-stream");
  const telemetry = document.getElementById("call-telemetry-overlay");
  const hwPills = document.getElementById("call-hardware-pills");
  const volControls = document.getElementById("call-volume-controls");

  if (isActive) {
    if (badge) {
      badge.textContent = "ACTIVE";
      badge.className = "badge badge-success mono";
    }
    if (startBtn) startBtn.style.display = "none";
    if (endBtn) endBtn.style.display = "inline-flex";
    if (switchCamBtn) switchCamBtn.style.display = "inline-flex";
    if (flashBtn) flashBtn.style.display = "inline-flex";
    if (nightBtn) nightBtn.style.display = "inline-flex";
    if (rotateBtn) rotateBtn.style.display = "inline-flex";
    applyLiveCallRotation();
    if (toggleMicBtn) toggleMicBtn.style.display = "inline-flex";
    if (talkBtn) talkBtn.style.display = "inline-flex";
    if (volControls) volControls.style.display = "inline-flex";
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
    if (flashBtn) flashBtn.style.display = "none";
    if (nightBtn) nightBtn.style.display = "none";
    if (rotateBtn) rotateBtn.style.display = "none";
    liveCallFlashEnabled = false;
    liveCallNightVisionEnabled = false;
    liveCallRotationDeg = 0;
    const flashLbl = document.getElementById("call-flash-label");
    if (flashLbl) flashLbl.textContent = "🔦 Flash Off";
    const nightLbl = document.getElementById("call-night-label");
    if (nightLbl) nightLbl.textContent = "🌙 Night Vision";
    const rotLbl = document.getElementById("call-rotate-label");
    if (rotLbl) rotLbl.textContent = "↻ Rotate";
    if (toggleMicBtn) toggleMicBtn.style.display = "none";
    if (talkBtn) talkBtn.style.display = "none";
    if (volControls) volControls.style.display = "none";
    if (deviceSelect) deviceSelect.disabled = false;
    if (placeholder) placeholder.style.display = "flex";
    if (videoStream) {
      videoStream.style.display = "none";
      videoStream.style.filter = "";
      videoStream.style.transform = "";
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
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (AudioContextClass) {
    if (!liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed") {
      liveCallAudioPlayContext = new AudioContextClass();
    }
    if (liveCallAudioPlayContext.state === "suspended") {
      liveCallAudioPlayContext.resume().catch(() => {});
    }
  }
  liveCallAudioNextPlayTime = 0;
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
      with_speaker: true,
      timeout_sec: 86400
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

    try {
      const savedRot = Number(localStorage.getItem(`ps_livecall_rot_${nodeId}`) || 0);
      liveCallRotationDeg = [0, 90, 180, 270].includes(savedRot) ? savedRot : 0;
    } catch (_) {
      liveCallRotationDeg = 0;
    }

    updateCallControlsUI(true);
    startLiveCallDurationTimer();
    startLiveCallWebSocket(nodeId);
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
  liveCallFallbackStarted = false;
  liveCallConsecutiveInactivePolls = 0;
  liveCallSwitchingCamera = false;
  if (liveCallWsPingTimer) {
    clearInterval(liveCallWsPingTimer);
    liveCallWsPingTimer = null;
  }
  if (liveCallWebSocket) {
    try { liveCallWebSocket.close(); } catch (e) {}
    liveCallWebSocket = null;
  }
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
  if (liveCallAudioRingNode) {
    try { liveCallAudioRingNode.disconnect(); } catch (e) {}
    liveCallAudioRingNode = null;
  }
  liveCallAudioRingBuf = null;
  liveCallAudioRingRead = 0;
  liveCallAudioRingWrite = 0;
  liveCallAudioRingCount = 0;
  liveCallAudioPrebuffering = true;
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

function startLiveCallWebSocket(nodeId) {
  if (typeof WebSocket === "undefined") {
    startLiveCallStreamOrLoop(nodeId);
    startLiveCallAudioReceiver(nodeId);
    startLiveCallStatusPolling(nodeId);
    return;
  }
  liveCallFrameLoopActive = true;
  liveCallAudioReceiverActive = true;
  liveCallFpsCounter = 0;

  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (AudioContextClass && (!liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed")) {
    liveCallAudioPlayContext = new AudioContextClass();
  }
  if (liveCallAudioPlayContext && liveCallAudioPlayContext.state === "suspended") {
    liveCallAudioPlayContext.resume().catch(() => {});
  }

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const camId = liveCallCurrentFacing === "front" ? "1" : "0";
  const wsUrl = `${proto}//${window.location.host}/api/nodes/${encodeURIComponent(nodeId)}/live-call/ws?camera_id=${camId}&quality=480p&fps=10&audio=${liveCallMicEnabled ? "true" : "false"}`;

  let wsOpened = false;
  let fellBack = false;
  const engageHttpFallback = () => {
    if (fellBack || !activeLiveCallSession || activeLiveCallSession.nodeId !== nodeId) return;
    fellBack = true;
    console.info("Live Call WS fallback -> engaging MJPEG + HTTP audio");
    startLiveCallStreamOrLoop(nodeId);
    startLiveCallAudioReceiver(nodeId);
    startLiveCallStatusPolling(nodeId);
  };

  const ws = new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";
  liveCallWebSocket = ws;

  const connectTimeout = setTimeout(() => {
    if (!wsOpened && liveCallWebSocket === ws) {
      try { ws.close(); } catch (_) {}
      engageHttpFallback();
    }
  }, 3000);

  ws.onopen = () => {
    wsOpened = true;
    clearTimeout(connectTimeout);
    if (liveCallFpsTimer) clearInterval(liveCallFpsTimer);
    liveCallFpsTimer = setInterval(() => {
      const fpsBadge = document.getElementById("call-fps-badge");
      if (fpsBadge && liveCallFpsCounter > 0) fpsBadge.textContent = `${liveCallFpsCounter} FPS`;
      liveCallFpsCounter = 0;
    }, 1000);
    if (liveCallWsPingTimer) clearInterval(liveCallWsPingTimer);
    liveCallWsPingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, 5000);
  };

  ws.onmessage = (ev) => {
    if (!activeLiveCallSession || activeLiveCallSession.nodeId !== nodeId) return;
    if (typeof ev.data === "string") {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "status" && msg.status) {
          _applyLiveCallStatusData(msg.status);
        } else if (msg.type === "terminated") {
          handleRemoteSessionTermination(msg.reason);
        }
      } catch (_) {}
      return;
    }

    const bytes = new Uint8Array(ev.data);
    if (bytes.length < 2) return;
    const pktType = bytes[0];
    if (pktType === 0x01) {
      const blob = new Blob([bytes.subarray(1)], { type: "image/jpeg" });
      const objUrl = URL.createObjectURL(blob);
      const img = document.getElementById("call-video-stream");
      if (img) {
        const old = img.src;
        img.src = objUrl;
        img.style.display = "block";
        if (old && old.startsWith("blob:")) URL.revokeObjectURL(old);
      }
      liveCallFpsCounter++;
    } else if (pktType === 0x02 && bytes.length > 4 && liveCallMicEnabled) {
      const sr = (bytes[1] << 8) | bytes[2];
      const ch = bytes[3] || 1;
      playRawPcmBytes(bytes.subarray(4), sr || 16000, ch);
    }
  };

  ws.onerror = () => {
    clearTimeout(connectTimeout);
    engageHttpFallback();
  };

  ws.onclose = () => {
    clearTimeout(connectTimeout);
    if (liveCallWsPingTimer) {
      clearInterval(liveCallWsPingTimer);
      liveCallWsPingTimer = null;
    }
    const wasCurrent = (liveCallWebSocket === ws);
    if (wasCurrent) liveCallWebSocket = null;
    if (!wsOpened) {
      engageHttpFallback();
    } else if (wasCurrent && activeLiveCallSession && activeLiveCallSession.nodeId === nodeId) {
      setTimeout(() => {
        if (activeLiveCallSession && activeLiveCallSession.nodeId === nodeId && !liveCallWebSocket) {
          startLiveCallWebSocket(nodeId);
        }
      }, 400);
    }
  };
}

let liveCallAudioRingNode = null;
let liveCallAudioRingBuf = null;
let liveCallAudioRingRead = 0;
let liveCallAudioRingWrite = 0;
let liveCallAudioRingCount = 0;
let liveCallAudioPrebuffering = true;
let liveCallAudioBufferSec = 5.0;

try {
  const savedDelay = Number(localStorage.getItem("ps_livecall_audio_buf") || 5.0);
  if (savedDelay >= 1.0 && savedDelay <= 6.0) liveCallAudioBufferSec = savedDelay;
} catch (_) {}

window.updateAudioBufferDelay = function(secVal) {
  const val = Math.max(1.0, Math.min(6.0, Number(secVal) || 5.0));
  liveCallAudioBufferSec = val;
  try { localStorage.setItem("ps_livecall_audio_buf", String(val)); } catch (_) {}
  const lbl = document.getElementById("call-audio-delay-val");
  if (lbl) lbl.textContent = `${val.toFixed(1)}s`;
};

function _ensureAudioRingPlayer() {
  if (!liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed") return false;
  if (liveCallAudioRingNode && liveCallAudioRingNode.context === liveCallAudioPlayContext) return true;

  const ctxSr = liveCallAudioPlayContext.sampleRate || 48000;
  const cap = Math.max(ctxSr * 12, 96000);
  liveCallAudioRingBuf = new Float32Array(cap);
  liveCallAudioRingRead = 0;
  liveCallAudioRingWrite = 0;
  liveCallAudioRingCount = 0;
  liveCallAudioPrebuffering = true;

  liveCallAudioGainNode = liveCallAudioPlayContext.createGain();
  liveCallAudioGainNode.gain.value = liveCallListenGain;
  const compressor = liveCallAudioPlayContext.createDynamicsCompressor();
  liveCallAudioGainNode.connect(compressor);
  compressor.connect(liveCallAudioPlayContext.destination);

  liveCallAudioRingNode = liveCallAudioPlayContext.createScriptProcessor(2048, 1, 1);
  liveCallAudioRingNode.onaudioprocess = (ev) => {
    const out = ev.outputBuffer.getChannelData(0);
    const targetPrebuf = Math.round(ctxSr * liveCallAudioBufferSec);
    if (liveCallAudioPrebuffering) {
      if (liveCallAudioRingCount < targetPrebuf) {
        out.fill(0);
        return;
      }
      liveCallAudioPrebuffering = false;
    }
    for (let i = 0; i < out.length; i++) {
      if (liveCallAudioRingCount > 0) {
        out[i] = liveCallAudioRingBuf[liveCallAudioRingRead];
        liveCallAudioRingRead = (liveCallAudioRingRead + 1) % liveCallAudioRingBuf.length;
        liveCallAudioRingCount--;
      } else {
        out[i] = 0;
        liveCallAudioPrebuffering = true;
      }
    }
  };
  liveCallAudioRingNode.connect(liveCallAudioGainNode);
  return true;
}

function playRawPcmBytes(bytes, sampleRate, channels) {
  try {
    const alignedLen = bytes.byteLength - (bytes.byteLength % 2);
    if (alignedLen <= 0) return;
    const copy = bytes.slice(0, alignedLen);
    const int16 = new Int16Array(copy.buffer);
    const numSamples = Math.floor(int16.length / channels);
    if (numSamples <= 0 || !liveCallAudioPlayContext || liveCallAudioPlayContext.state === "closed") return;
    if (liveCallAudioPlayContext.state === "suspended") {
      liveCallAudioPlayContext.resume().catch(() => {});
      return;
    }
    if (!_ensureAudioRingPlayer()) return;

    const ctxSr = liveCallAudioPlayContext.sampleRate || sampleRate;
    const ratio = sampleRate / ctxSr;
    const outCount = Math.max(1, Math.round(numSamples / ratio));
    const cap = liveCallAudioRingBuf.length;
    const maxLead = Math.round(ctxSr * Math.max(8.0, liveCallAudioBufferSec + 3.0));
    if (liveCallAudioRingCount > maxLead) {
      const drop = liveCallAudioRingCount - Math.round(ctxSr * liveCallAudioBufferSec);
      liveCallAudioRingRead = (liveCallAudioRingRead + drop) % cap;
      liveCallAudioRingCount -= drop;
    }

    // Linear interpolation resampling for smooth 16kHz -> 48kHz voice
    for (let i = 0; i < outCount; i++) {
      const pos = i * ratio;
      const idx0 = Math.min(numSamples - 1, Math.floor(pos));
      const idx1 = Math.min(numSamples - 1, idx0 + 1);
      const frac = pos - idx0;
      const s0 = int16[idx0 * channels] / 32768.0;
      const s1 = int16[idx1 * channels] / 32768.0;
      const sample = s0 + (s1 - s0) * frac;
      liveCallAudioRingBuf[liveCallAudioRingWrite] = sample;
      liveCallAudioRingWrite = (liveCallAudioRingWrite + 1) % cap;
      if (liveCallAudioRingCount < cap) {
        liveCallAudioRingCount++;
      } else {
        liveCallAudioRingRead = (liveCallAudioRingRead + 1) % cap;
      }
    }
  } catch (err) {
    console.debug("Error playing PCM bytes:", err);
  }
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

    // Watchdog fallback: only engage frame loop if MJPEG stream failed to render any width after 3.5s
    setTimeout(() => {
      const hasRenderedMjpeg = videoStream.naturalWidth > 0 || liveCallFpsCounter > 0;
      if (liveCallFrameLoopActive && !hasRenderedMjpeg) {
        console.info("MJPEG stream watchdog: No frames rendered in 3.5s; engaging throttled frame loop fallback");
        startLiveCallFrameLoopFallback(nodeId);
      }
    }, 3500);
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
  if (!liveCallFrameLoopActive || !activeLiveCallSession || liveCallFallbackStarted) return;
  liveCallFallbackStarted = true;
  let isFetching = false;
  let nextDelayMs = 200;
  const loop = async () => {
    if (!liveCallFrameLoopActive || !activeLiveCallSession) return;
    nextDelayMs = 200;
    if (!isFetching) {
      isFetching = true;
      const startT = performance.now();
      try {
        liveCallFetchAbortController = new AbortController();
        const url = `/api/nodes/${encodeURIComponent(nodeId)}/live-call/frame?t=${Date.now()}`;
        const res = await fetch(url, { signal: liveCallFetchAbortController.signal });
        if (res.status === 429) {
          nextDelayMs = 1200;
        } else if (res.ok) {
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
      setTimeout(loop, nextDelayMs);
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
  let audioPollDelay = 220;
  const pollAudio = async () => {
    if (!liveCallAudioReceiverActive || !activeLiveCallSession) return;
    audioPollDelay = 220;
    if (!isFetchingAudio && liveCallMicEnabled) {
      isFetchingAudio = true;
      try {
        const res = await fetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/audio`);
        if (res.status === 429) {
          audioPollDelay = 1200;
        } else if (res.ok) {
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
      setTimeout(pollAudio, audioPollDelay);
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
    playRawPcmBytes(bytes, sampleRate, channels);
  } catch (err) {
    console.debug("Error playing raw PCM chunk:", err);
  }
}

function _applyLiveCallStatusData(statusData) {
  if (!statusData) return;
  if (statusData.session_active === false) {
    if (!liveCallSwitchingCamera) {
      liveCallConsecutiveInactivePolls++;
      if (liveCallConsecutiveInactivePolls >= 3) {
        handleRemoteSessionTermination();
      }
    }
    return;
  }
  liveCallConsecutiveInactivePolls = 0;
  const sess = statusData.session || {};
  const frames = sess.frames_received || statusData.captured_frames || 0;
  const now = performance.now();
  const dt = (now - liveCallLastStatusTime) / 1000.0;
  if (dt > 0.5 && liveCallLastFramesReceived > 0) {
    const deltaFrames = frames - liveCallLastFramesReceived;
    const measuredFps = Math.max(0, Math.round(deltaFrames / dt));
    const fpsBadge = document.getElementById("call-fps-badge");
    if (fpsBadge && measuredFps > 0) fpsBadge.textContent = `${measuredFps} FPS`;
  }
  liveCallLastFramesReceived = frames;
  liveCallLastStatusTime = now;
  const resBadge = document.getElementById("call-res-badge");
  if (resBadge && (statusData.resolution || (sess.quality && sess.quality.width))) {
    resBadge.textContent = statusData.resolution || `${sess.quality.width}x${sess.quality.height}`;
  }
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
        if (!liveCallSwitchingCamera) {
          liveCallConsecutiveInactivePolls++;
          if (liveCallConsecutiveInactivePolls >= 3) {
            handleRemoteSessionTermination();
            return;
          }
        }
      } else {
        liveCallConsecutiveInactivePolls = 0;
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
  }, 2000);
}

async function _liveCallUpdateWithRetry(nodeId, payload) {
  if (liveCallWebSocket && liveCallWebSocket.readyState === WebSocket.OPEN) {
    try {
      liveCallWebSocket.send(JSON.stringify({ type: "update", params: payload }));
      return { success: true };
    } catch (_) {}
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await apiFetch(`/api/nodes/${encodeURIComponent(nodeId)}/live-call/update`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      if (attempt === 0 && (String(err.message || "").includes("429") || String(err.message || "").includes("Failed to fetch"))) {
        await new Promise(r => setTimeout(r, 450));
        continue;
      }
      throw err;
    }
  }
}

window.updateListenGain = function(pctVal) {
  const pct = Math.max(0, Math.min(400, Number(pctVal) || 0));
  liveCallListenGain = pct / 100.0;
  const label = document.getElementById("call-listen-gain-val");
  if (label) label.textContent = `${pct}%`;
  if (liveCallAudioGainNode) {
    liveCallAudioGainNode.gain.value = liveCallListenGain;
  }
};

window.updateNodeSpeakerVolume = async function(pctVal) {
  const pct = Math.max(0, Math.min(100, Number(pctVal) || 0));
  liveCallSpeakerVolume = pct / 100.0;
  const label = document.getElementById("call-speaker-vol-val");
  if (label) label.textContent = `${pct}%`;
  if (!activeLiveCallSession) return;
  try {
    await _liveCallUpdateWithRetry(activeLiveCallSession.nodeId, { speaker_volume: liveCallSpeakerVolume });
  } catch (err) {
    console.warn("Speaker volume update error:", err);
  }
};

function handleRemoteSessionTermination(reason) {
  stopLiveCallLoops();
  stopPushToTalk();
  activeLiveCallSession = null;
  updateCallControlsUI(false);
  showCallError(reason || "Live call session was terminated by remote device or timeout.");
}

let liveCallFlashEnabled = false;
let liveCallNightVisionEnabled = false;
let liveCallRotationDeg = 0;

function applyLiveCallRotation() {
  const img = document.getElementById("call-video-stream");
  const lbl = document.getElementById("call-rotate-label");
  if (lbl) {
    lbl.textContent = liveCallRotationDeg ? `↻ Rotate (${liveCallRotationDeg}°)` : "↻ Rotate";
  }
  if (!img) return;
  if (liveCallRotationDeg === 90 || liveCallRotationDeg === 270) {
    const vp = img.parentElement;
    const vw = (vp && vp.clientWidth) ? vp.clientWidth : 640;
    const vh = (vp && vp.clientHeight) ? vp.clientHeight : 360;
    const iw = img.offsetWidth || vw;
    const ih = img.offsetHeight || vh;
    const scale = Math.min(vw / Math.max(1, ih), vh / Math.max(1, iw), 1);
    img.style.transform = `rotate(${liveCallRotationDeg}deg) scale(${scale.toFixed(3)})`;
  } else if (liveCallRotationDeg === 180) {
    img.style.transform = "rotate(180deg)";
  } else {
    img.style.transform = "";
  }
}

window.rotateLiveCallVideo = function() {
  liveCallRotationDeg = (liveCallRotationDeg + 90) % 360;
  if (activeLiveCallSession && activeLiveCallSession.nodeId) {
    try {
      localStorage.setItem(`ps_livecall_rot_${activeLiveCallSession.nodeId}`, String(liveCallRotationDeg));
    } catch (_) {}
  }
  applyLiveCallRotation();
};

window.toggleCallFlash = async function() {
  if (!activeLiveCallSession) return;
  const nodeId = activeLiveCallSession.nodeId;
  const nextFlash = !liveCallFlashEnabled;
  const btn = document.getElementById("call-flash-btn");
  const lbl = document.getElementById("call-flash-label");
  if (btn) btn.disabled = true;
  try {
    const res = await _liveCallUpdateWithRetry(nodeId, { flash: nextFlash, torch: nextFlash });
    if (res && res.success) {
      liveCallFlashEnabled = nextFlash;
      if (lbl) lbl.textContent = nextFlash ? "🔦 Flash On" : "🔦 Flash Off";
    }
  } catch (err) {
    showCallError(`Flash toggle failed: ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.toggleNightVision = function() {
  liveCallNightVisionEnabled = !liveCallNightVisionEnabled;
  const videoStream = document.getElementById("call-video-stream");
  const lbl = document.getElementById("call-night-label");
  if (videoStream) {
    videoStream.style.filter = liveCallNightVisionEnabled
      ? "brightness(1.85) contrast(1.45) saturate(0.25) sepia(0.85) hue-rotate(70deg)"
      : "";
  }
  if (lbl) {
    lbl.textContent = liveCallNightVisionEnabled ? "🌙 Night Vision: ON" : "🌙 Night Vision";
  }
};

async function switchCallCamera() {
  if (!activeLiveCallSession) return;
  const nodeId = activeLiveCallSession.nodeId;
  const newFacing = (liveCallCurrentFacing === "front") ? "back" : "front";
  const switchBtn = document.getElementById("call-switch-cam-btn");
  if (switchBtn) switchBtn.disabled = true;
  liveCallSwitchingCamera = true;
  liveCallConsecutiveInactivePolls = 0;

  try {
    const res = await _liveCallUpdateWithRetry(nodeId, { camera: newFacing, camera_id: newFacing === "front" ? "1" : "0" });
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
    setTimeout(() => { liveCallSwitchingCamera = false; }, 1500);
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
    const res = await _liveCallUpdateWithRetry(nodeId, { with_mic: newMicState });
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

window.toggleTalkToPhone = async function() {
  if (!activeLiveCallSession) return;
  if (liveCallIsPushToTalkActive) {
    stopPushToTalk();
  } else {
    await startPushToTalk();
  }
};

async function startPushToTalk() {
  if (!activeLiveCallSession) return;
  if (liveCallIsPushToTalkActive) return;
  liveCallIsPushToTalkActive = true;

  const talkBtn = document.getElementById("call-talk-btn");
  const talkLabel = document.getElementById("call-talk-label");
  if (talkBtn) {
    talkBtn.classList.add("talk-active");
    talkBtn.classList.add("btn-primary");
    talkBtn.classList.remove("btn-secondary");
  }
  if (talkLabel) talkLabel.textContent = "🎙️ Talk: ON";

  // Ensure remote phone speaker is unmuted at configured volume
  try {
    _liveCallUpdateWithRetry(activeLiveCallSession.nodeId, {
      with_speaker: true,
      mute_speaker: false,
      speaker_volume: liveCallSpeakerVolume
    });
  } catch (_) {}

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Microphone capture requires HTTPS (open https://server.akshatsahay.in)");
    }
    liveCallAudioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true
      }
    });

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    liveCallAudioContext = new AudioContextClass({ sampleRate: 16000 });
    if (liveCallAudioContext.state === "suspended") {
      await liveCallAudioContext.resume();
    }
    const source = liveCallAudioContext.createMediaStreamSource(liveCallAudioStream);
    const actualSr = liveCallAudioContext.sampleRate || 16000;
    const targetSr = 16000;

    // Buffer size 2048 (~42-128ms depending on hardware sample rate)
    liveCallAudioProcessor = liveCallAudioContext.createScriptProcessor(2048, 1, 1);

    liveCallAudioProcessor.onaudioprocess = (event) => {
      if (!liveCallIsPushToTalkActive || !activeLiveCallSession) return;
      const inputBuffer = event.inputBuffer.getChannelData(0);

      // Resample to 16000 Hz if browser ignored sampleRate: 16000
      let samples = inputBuffer;
      if (actualSr !== targetSr) {
        const ratio = actualSr / targetSr;
        const outLen = Math.max(1, Math.floor(inputBuffer.length / ratio));
        const resampled = new Float32Array(outLen);
        for (let i = 0; i < outLen; i++) {
          resampled[i] = inputBuffer[Math.min(inputBuffer.length - 1, Math.floor(i * ratio))];
        }
        samples = resampled;
      }

      // Convert Float32 [-1.0, 1.0] to 16-bit Signed PCM [-32768, 32767]
      const pcm16 = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }

      const bytes = new Uint8Array(pcm16.buffer);
      if (liveCallWebSocket && liveCallWebSocket.readyState === WebSocket.OPEN) {
        const pkt = new Uint8Array(4 + bytes.byteLength);
        pkt[0] = 0x03;
        pkt[1] = (targetSr >> 8) & 0xff;
        pkt[2] = targetSr & 0xff;
        pkt[3] = 1;
        pkt.set(bytes, 4);
        liveCallWebSocket.send(pkt.buffer);
        return;
      }
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);

      if (speakSendQueue.length > 2) {
        speakSendQueue.shift();
      }
      speakSendQueue.push(b64);

      if (!isSendingSpeak) {
        sendNextSpeakChunk();
      }
    };

    const silentGain = liveCallAudioContext.createGain();
    silentGain.gain.value = 0;
    source.connect(liveCallAudioProcessor);
    liveCallAudioProcessor.connect(silentGain);
    silentGain.connect(liveCallAudioContext.destination);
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
  if (talkBtn) {
    talkBtn.classList.remove("talk-active");
    talkBtn.classList.remove("btn-primary");
    talkBtn.classList.add("btn-secondary");
  }
  if (talkLabel) talkLabel.textContent = "🎙️ Talk: OFF";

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

