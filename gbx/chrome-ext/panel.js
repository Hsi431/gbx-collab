(() => {
  const API = window.location.protocol.startsWith("http")
    ? window.location.origin
    : "http://127.0.0.1:18789";

  const el = (id) => document.getElementById(id);
  let uiToken = "";
  try { uiToken = localStorage.getItem("gbx_ui_token") || ""; } catch {}
  let stateData = null;
  let currentProject = "";
  let selectedTicketId = "";
  let detailData = null;
  let activeTab = "response";
  let liveSteps = [];
  let browseDirs = [];
  let seenApprovalIds = new Set();
  let approvalsInitialized = false;
  let es = null;
  let toastTimer = null;
  let refreshDebounce = null;

  function showAuthNeeded() {
    el("authBanner").classList.remove("hidden");
    el("connDot").className = "dot dot-off";
    if (es) {
      es.close();
      es = null;
    }
  }

  function apiFetch(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (uiToken) headers["Authorization"] = `Bearer ${uiToken}`;
    return fetch(`${API}${path}`, Object.assign({}, opts, { headers }));
  }

  function scheduleRefresh() {
    if (refreshDebounce) return;
    refreshDebounce = setTimeout(() => {
      refreshDebounce = null;
      refreshState();
    }, 250);
  }

  function shQuote(s) {
    return "'" + String(s).replace(/'/g, "'\\''") + "'";
  }

  function showToast(msg) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 2500);
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label || "已複製");
    } catch {
      showToast("剪貼簿權限受限，請手動複製");
    }
  }

  function updateBadge(count) {
    if (typeof chrome === "undefined" || !chrome.action || !chrome.action.setBadgeText) return;
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" }).catch(() => {});
    if (count > 0 && chrome.action.setBadgeBackgroundColor) {
      chrome.action.setBadgeBackgroundColor({ color: "#e37400" }).catch(() => {});
    }
  }

  function notifyApproval(item) {
    if (typeof chrome === "undefined" || !chrome.notifications || !chrome.notifications.create) return;
    chrome.notifications.create(`apr-${item.id}`, {
      type: "basic",
      title: `AGY 請求唯讀權限（${item.project}）`,
      message: `${item.target}\n${item.reason || "請在側邊欄核准或拒絕"}`,
    }).catch(() => {});
  }

  function renderApprovals() {
    const card = el("approvalsCard");
    const list = el("approvalsList");
    const items = (stateData && stateData.approvals) || [];
    updateBadge(items.length);

    const currentIds = new Set(items.map((x) => x.id));
    if (approvalsInitialized) {
      for (const item of items) {
        if (!seenApprovalIds.has(item.id)) notifyApproval(item);
      }
    }
    seenApprovalIds = currentIds;
    approvalsInitialized = true;

    if (!items.length) {
      card.classList.add("hidden");
      list.textContent = "";
      return;
    }

    card.classList.remove("hidden");
    el("approvalsCount").textContent = String(items.length);
    list.textContent = "";
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "approval-item";

      const meta = document.createElement("div");
      meta.className = "approval-meta mono";
      const projSpan = document.createElement("span");
      projSpan.textContent = item.project || "-";
      const tidSpan = document.createElement("span");
      tidSpan.textContent = item.ticket_id || "-";
      meta.append(projSpan, tidSpan);

      const target = document.createElement("div");
      target.className = "approval-target mono";
      target.textContent = item.target || "";

      const reason = document.createElement("div");
      reason.className = "approval-reason";
      reason.textContent = item.reason || "請求唯讀外部目錄";

      const actions = document.createElement("div");
      actions.className = "approval-actions";

      const btnRetry = document.createElement("button");
      btnRetry.type = "button";
      btnRetry.className = "btn btn-xs btn-amber";
      btnRetry.textContent = "開放並重跑";
      btnRetry.addEventListener("click", () => handleApproval(item.id, "approve", true));

      const btnAllow = document.createElement("button");
      btnAllow.type = "button";
      btnAllow.className = "btn btn-xs btn-primary";
      btnAllow.textContent = "僅開放";
      btnAllow.addEventListener("click", () => handleApproval(item.id, "approve", false));

      const btnDeny = document.createElement("button");
      btnDeny.type = "button";
      btnDeny.className = "btn btn-xs btn-danger-ghost";
      btnDeny.textContent = "拒絕";
      btnDeny.addEventListener("click", () => handleApproval(item.id, "deny", false));

      actions.append(btnRetry, btnAllow, btnDeny);
      row.append(meta, target, reason, actions);
      list.appendChild(row);
    }
  }

  async function handleApproval(id, action, retry) {
    const res = await apiFetch("/api/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action, retry }),
    });
    if (res.status === 401) { showAuthNeeded(); return; }
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "處理核准失敗");
      return;
    }
    showToast(action === "approve" ? (retry ? "已開放並排入重跑" : "已開放唯讀權限") : "已拒絕請求");
    await refreshState();
    if (el("dirPickerBox").open) await loadBrowseDirs();
  }

  async function toggleReadDir(projName, dirPath, add) {
    const res = await apiFetch("/api/read-dirs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: projName, action: add ? "add" : "remove", path: dirPath }),
    });
    if (res.status === 401) { showAuthNeeded(); return; }
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "更新目錄失敗");
      return;
    }
    showToast(add ? "已開放唯讀目錄" : "已移除唯讀目錄");
    await refreshState();
    if (el("dirPickerBox").open) await loadBrowseDirs();
  }

  function renderDirPicker() {
    const list = el("dirPickerList");
    const proj = getProject();
    const filter = (el("dirFilterInput").value || "").trim().toLowerCase();
    list.textContent = "";
    const filtered = browseDirs.filter((d) => !filter || d.name.toLowerCase().includes(filter) || d.path.toLowerCase().includes(filter));
    if (!filtered.length) {
      const hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.textContent = browseDirs.length ? "沒有符合篩選的資料夾" : "無可勾選資料夾";
      list.appendChild(hint);
      return;
    }
    for (const d of filtered) {
      const label = document.createElement("label");
      label.className = "dir-row";
      const left = document.createElement("span");
      left.className = "dir-row-left";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!d.enabled;
      cb.addEventListener("change", () => proj && toggleReadDir(proj.name, d.path, cb.checked));
      const name = document.createElement("span");
      name.className = "dir-name mono";
      name.textContent = d.name;
      name.title = d.path;
      left.append(cb, name);
      const stateTag = document.createElement("span");
      stateTag.className = "muted mono";
      stateTag.textContent = d.enabled ? "已開放" : "";
      label.append(left, stateTag);
      list.appendChild(label);
    }
  }

  async function loadBrowseDirs() {
    const proj = getProject();
    if (!proj) return;
    try {
      const res = await apiFetch(`/api/browse?project=${encodeURIComponent(proj.name)}`, { cache: "no-store" });
      if (res.status === 401) { showAuthNeeded(); return; }
      if (!res.ok) return;
      const data = await res.json();
      browseDirs = data.dirs || [];
      renderDirPicker();
    } catch {
      // handled by offline banner
    }
  }

  function formatElapsed(isoStart, isoEnd) {
    if (!isoStart) return "00:00";
    const s = Date.parse(isoStart);
    if (Number.isNaN(s)) return "00:00";
    const e = isoEnd ? Date.parse(isoEnd) : Date.now();
    const sec = Math.max(0, Math.floor((e - s) / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const r = String(sec % 60).padStart(2, "0");
    return `${m}:${r}`;
  }

  function pillClass(state) {
    const valid = ["idle", "pending", "deferred", "running", "done", "denied", "failed", "rejected"];
    return "pill pill-" + (valid.includes(state) ? state : "idle");
  }

  function getProject() {
    if (!stateData || !stateData.projects.length) return null;
    return stateData.projects.find((p) => p.name === currentProject) || stateData.projects[0];
  }

  function renderSteps(steps) {
    const feed = el("stepFeed");
    feed.textContent = "";
    if (!steps || !steps.length) {
      const hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.textContent = "尚無工具步驟紀錄";
      feed.appendChild(hint);
      return;
    }
    for (const s of steps.slice(-25)) {
      const row = document.createElement("div");
      row.className = "step-row mono" + (s.denied ? " step-denied" : "");
      const main = document.createElement("span");
      main.className = "step-main";
      const icon = s.denied ? "⚠️" : "⚙️";
      const idx = s.step_index != null ? `#${s.step_index} ` : "";
      const tgt = s.target ? ` ${s.target}` : "";
      main.textContent = `${icon} ${idx}${s.tool_name || s.step_type || "step"}${tgt}`;
      main.title = main.textContent;
      const dur = document.createElement("span");
      dur.className = "step-dur";
      dur.textContent = typeof s.duration_seconds === "number" ? `${s.duration_seconds.toFixed(1)}s` : "";
      row.append(main, dur);
      feed.appendChild(row);
    }
    feed.scrollTop = feed.scrollHeight;
  }

  function renderDetail() {
    const pane = el("detailPane");
    if (!detailData) {
      pane.classList.add("hidden");
      return;
    }
    pane.classList.remove("hidden");
    const badges = el("changedBadges");
    badges.textContent = "";
    const changed = (detailData.status && detailData.status.changed_files) || [];
    for (const f of changed) {
      const b = document.createElement("span");
      b.className = "badge mono";
      b.textContent = f;
      badges.appendChild(b);
    }
    const pre = el("detailContent");
    if (activeTab === "response") {
      pre.textContent = detailData.response || "(尚無回覆)";
    } else if (activeTab === "request") {
      pre.textContent = detailData.request || "(無工單內容)";
    } else {
      const lines = (detailData.steps || []).map((s) =>
        `${s.denied ? "[DENIED]" : "[STEP]"} #${s.step_index ?? "-"} ${s.tool_name || ""} ${s.target || ""}`
      );
      pre.textContent = lines.length ? lines.join("\n") : "(無步驟紀錄)";
    }
  }

  async function selectTicket(projName, tid) {
    selectedTicketId = tid;
    try {
      const res = await apiFetch(`/api/ticket?project=${encodeURIComponent(projName)}&id=${encodeURIComponent(tid)}`);
      if (res.status === 401) { showAuthNeeded(); return; }
      if (!res.ok) return;
      detailData = await res.json();
      liveSteps = detailData.steps || [];
      renderSteps(liveSteps);
      renderState();
      renderDetail();
    } catch {
      // offline handled by banner
    }
  }

  function renderState() {
    if (!stateData) return;
    el("offlineBanner").classList.add("hidden");
    el("authBanner").classList.add("hidden");
    el("connDot").className = "dot dot-on";
    renderApprovals();

    const pauseBtn = el("pauseBtn");
    pauseBtn.textContent = stateData.paused ? "恢復接單" : "暫停";
    pauseBtn.className = stateData.paused ? "btn btn-sm btn-primary" : "btn btn-sm";

    const sel = el("projectSelect");
    const names = stateData.projects.map((p) => p.name);
    if (!names.includes(currentProject)) currentProject = names[0] || "";
    sel.textContent = "";
    for (const n of names) {
      const opt = document.createElement("option");
      opt.value = n;
      opt.textContent = n;
      if (n === currentProject) opt.selected = true;
      sel.appendChild(opt);
    }

    const proj = getProject();
    if (!proj) return;

    const latest = proj.tickets.find((t) => t.state === "running") || proj.tickets[0] || null;
    const activeTicket = (selectedTicketId && proj.tickets.find((t) => t.id === selectedTicketId)) || latest;

    if (activeTicket) {
      el("activePill").className = pillClass(activeTicket.state);
      el("activePill").textContent = activeTicket.state;
      el("activeTicketId").textContent = activeTicket.id;
      el("activeMode").textContent = activeTicket.mode || "-";
      el("activeTimer").textContent = formatElapsed(activeTicket.started_at, activeTicket.finished_at);
      const tok = activeTicket.usage && activeTicket.usage.total_tokens;
      el("activeTokens").textContent = tok ? `${tok} tok` : "-";
      if (activeTicket.recent_steps && activeTicket.recent_steps.length && !liveSteps.length) {
        liveSteps = activeTicket.recent_steps;
      }
    } else {
      el("activePill").className = pillClass("idle");
      el("activePill").textContent = "idle";
      el("activeTicketId").textContent = "尚無工單";
      el("activeMode").textContent = "-";
      el("activeTimer").textContent = "00:00";
      el("activeTokens").textContent = "-";
    }

    const cid = (proj.session && proj.session.conversation_id) || (activeTicket && activeTicket.conversation_id) || "";
    el("sessionCid").textContent = cid || "尚未建立";
    el("copyAttachBtn").disabled = !cid;
    el("resetSessionBtn").disabled = !cid;

    const listEl = el("ticketList");
    listEl.textContent = "";
    if (!proj.tickets.length) {
      const hint = document.createElement("div");
      hint.className = "empty-hint";
      hint.textContent = "此專案尚無工單";
      listEl.appendChild(hint);
    } else {
      for (const t of proj.tickets) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ticket-item" + (t.id === selectedTicketId ? " selected" : "");
        const left = document.createElement("span");
        left.className = "ticket-item-left";
        const pill = document.createElement("span");
        pill.className = pillClass(t.state);
        pill.textContent = t.state;
        const name = document.createElement("span");
        name.className = "ticket-id mono";
        name.textContent = t.id;
        left.append(pill, name);
        const mode = document.createElement("span");
        mode.className = "muted mono";
        mode.textContent = `${t.to || "-"}:${t.mode || "-"}`;
        btn.append(left, mode);
        btn.addEventListener("click", () => selectTicket(proj.name, t.id));
        listEl.appendChild(btn);
      }
    }

    const rlist = el("readDirsList");
    rlist.textContent = "";
    if (proj.read_dirs && proj.read_dirs.length) {
      for (const dir of proj.read_dirs) {
        const b = document.createElement("span");
        b.className = "badge badge-removable";
        const txt = document.createElement("span");
        txt.className = "badge-text";
        txt.textContent = dir;
        txt.title = dir;
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "badge-x";
        rm.title = "移除唯讀權限";
        rm.textContent = "×";
        rm.addEventListener("click", () => toggleReadDir(proj.name, dir, false));
        b.append(txt, rm);
        rlist.appendChild(b);
      }
    } else {
      rlist.textContent = "尚未設定（點下方勾選資料夾即可開放）";
    }

    renderSteps(liveSteps);
  }

  async function refreshState() {
    try {
      const res = await apiFetch("/api/state", { cache: "no-store" });
      if (res.status === 401) {
        el("offlineBanner").classList.add("hidden");
        showAuthNeeded();
        return;
      }
      if (!res.ok) throw new Error("bad status");
      stateData = await res.json();
      renderState();
    } catch {
      el("connDot").className = "dot dot-off";
      el("offlineBanner").classList.remove("hidden");
    }
  }

  function connectSSE() {
    if (es) {
      es.close();
      es = null;
    }
    if (!uiToken) return;
    es = new EventSource(`${API}/api/stream?token=${encodeURIComponent(uiToken)}`);
    es.onopen = () => {
      el("connDot").className = "dot dot-on";
      el("offlineBanner").classList.add("hidden");
      el("authBanner").classList.add("hidden");
    };
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (ev.replay) return;
        if (ev.project && ev.project === currentProject && (ev.event === "agy_step" || ev.event === "agy_denied")) {
          liveSteps.push(ev);
          if (liveSteps.length > 40) liveSteps = liveSteps.slice(-40);
          renderSteps(liveSteps);
        }
        if (ev.event === "ticket_claimed") {
          liveSteps = [];
          selectedTicketId = ev.id || "";
        }
        if (["ticket_claimed", "agy_init", "ticket_done", "ticket_rejected", "ticket_deferred", "daemon_state", "approval_needed", "approval_resolved", "config_updated"].includes(ev.event)) {
          scheduleRefresh();
          if (ev.event === "config_updated" && el("dirPickerBox").open) loadBrowseDirs();
          if (ev.event === "ticket_done" && ev.project === currentProject && ev.id) {
            selectTicket(ev.project, ev.id);
          }
        }
      } catch {
        // ignore malformed line
      }
    };
    es.onerror = () => {
      el("connDot").className = "dot dot-off";
    };
  }

  el("projectSelect").addEventListener("change", (e) => {
    currentProject = e.target.value;
    selectedTicketId = "";
    detailData = null;
    liveSteps = [];
    renderState();
    renderDetail();
    if (el("dirPickerBox").open) loadBrowseDirs();
  });

  el("dirPickerBox").addEventListener("toggle", () => {
    if (el("dirPickerBox").open) loadBrowseDirs();
  });

  el("dirFilterInput").addEventListener("input", renderDirPicker);

  el("pauseBtn").addEventListener("click", async () => {
    if (!stateData) return;
    const ep = stateData.paused ? "/api/resume" : "/api/pause";
    const res = await apiFetch(ep, { method: "POST" });
    if (res.status === 401) { showAuthNeeded(); return; }
    await refreshState();
  });

  el("copyRestartBtn").addEventListener("click", () => {
    copyText("systemctl --user restart gbx-collab.service", "已複製重啟指令");
  });

  el("copyTokenCmdBtn").addEventListener("click", () => {
    copyText("gbx collab ui-token", "已複製取得權杖指令");
  });

  el("authSaveBtn").addEventListener("click", async () => {
    const val = (el("authTokenInput").value || "").trim();
    if (!val) { showToast("請貼上權杖"); return; }
    uiToken = val;
    try { localStorage.setItem("gbx_ui_token", uiToken); } catch {}
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ gbx_ui_token: uiToken }).catch(() => {});
    }
    el("authTokenInput").value = "";
    await refreshState();
    connectSSE();
  });

  el("copyAllowReadBtn").addEventListener("click", () => {
    copyText("gbx collab allow-read ~/path/to/legacy-repo ~/path/to/notes", "已複製 allow-read 範例");
  });

  el("copyAttachBtn").addEventListener("click", () => {
    const proj = getProject();
    if (!proj) return;
    const cid = el("sessionCid").textContent;
    if (!cid || cid === "尚未建立") return;
    copyText(`cd ${shQuote(stateData.root + "/" + proj.name)} && agy -r ${shQuote(cid)}`, "已複製接手指令");
  });

  el("resetSessionBtn").addEventListener("click", async () => {
    const proj = getProject();
    if (!proj) return;
    const res = await apiFetch("/api/reset-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: proj.name }),
    });
    if (res.status === 401) { showAuthNeeded(); return; }
    showToast("已清除此專案續聊對話");
    await refreshState();
  });

  el("compSubmitBtn").addEventListener("click", async () => {
    const proj = getProject();
    const body = el("compBody").value.trim();
    if (!proj || !body) {
      showToast("請選擇專案並輸入內容");
      return;
    }
    const res = await apiFetch("/api/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project: proj.name,
        to: el("compTo").value,
        mode: el("compMode").value,
        session: el("compSession").value,
        body,
      }),
    });
    if (res.status === 401) { showAuthNeeded(); return; }
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "送單失敗");
      return;
    }
    el("compBody").value = "";
    if (data.gemini_prompt) {
      await copyText(data.gemini_prompt, `已建單 ${data.id} 並複製 Gemini 提示詞`);
    } else {
      showToast(`已派單給 agy: ${data.id}`);
    }
    await refreshState();
  });

  el("copyRespBtn").addEventListener("click", () => {
    if (detailData && detailData.response) copyText(detailData.response, "已複製回覆內容");
  });

  for (const tabBtn of document.querySelectorAll(".tab")) {
    tabBtn.addEventListener("click", () => {
      for (const b of document.querySelectorAll(".tab")) b.classList.remove("active");
      tabBtn.classList.add("active");
      activeTab = tabBtn.dataset.tab;
      renderDetail();
    });
  }

  setInterval(() => {
    const proj = getProject();
    if (!proj) return;
    const active = proj.tickets.find((t) => t.state === "running");
    if (active) el("activeTimer").textContent = formatElapsed(active.started_at, null);
  }, 1000);

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(["gbx_ui_token"]).then((res) => {
      if (res && res.gbx_ui_token && !uiToken) uiToken = res.gbx_ui_token;
      refreshState();
      connectSSE();
    }).catch(() => {
      refreshState();
      connectSSE();
    });
  } else {
    refreshState();
    connectSSE();
  }
  setInterval(refreshState, 5000);
})();
