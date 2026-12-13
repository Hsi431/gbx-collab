// GBX Collab side panel — conversation-thread view with Bearer auth, approvals, and host folder picker.
// Data: /api/state, /api/thread, /api/browse, /api/stream (SSE). All text is rendered via textContent or md.js (DOM-only).
(() => {
  const API = location.protocol.startsWith("http") ? location.origin : "http://127.0.0.1:18789";
  const UNBOUND = "__unbound__";
  const $ = (id) => document.getElementById(id);
  const h = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem("gbx." + k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("gbx." + k, v); } catch { /* ignore */ } },
  };

  let uiToken = "";
  try { uiToken = localStorage.getItem("gbx_ui_token") || ""; } catch { /* ignore */ }

  const FS_MIN = 11, FS_MAX = 20, FS_DEFAULT = 13;
  let fontSize = parseInt(store.get("fontSize", String(FS_DEFAULT)), 10);
  if (!Number.isFinite(fontSize) || fontSize < FS_MIN || fontSize > FS_MAX) fontSize = FS_DEFAULT;
  function applyFontSize(size, persist = false) {
    fontSize = Math.min(FS_MAX, Math.max(FS_MIN, Math.round(size)));
    document.documentElement.style.setProperty("--fs", `${fontSize}px`);
    const val = $("fsResetBtn");
    if (val) val.textContent = `${fontSize}px`;
    if ($("fsDecBtn")) $("fsDecBtn").disabled = fontSize <= FS_MIN;
    if ($("fsIncBtn")) $("fsIncBtn").disabled = fontSize >= FS_MAX;
    if (persist) {
      store.set("fontSize", String(fontSize));
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ gbx_font_size: fontSize }).catch(() => {});
      }
    }
  }

  let stateData = null;
  let project = store.get("project", "");
  let cid = "";
  let follow = true;
  let thread = null;
  let threadKey = "";
  let threadSig = "";
  let forceBottom = true;
  let stateTimer = null;
  let toastTimer = null;
  let es = null;
  let browseDirs = [];
  let seenApprovalIds = new Set();
  let approvalsInitialized = false;
  const openWork = new Set();
  const openAsk = new Set();
  const openFiles = new Set();
  const thinking = new Set();

  // ---------- small helpers ----------
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 2400);
  }
  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(label || "已複製");
    } catch {
      toast("剪貼簿權限受限，請手動複製");
    }
  }
  function showAuthNeeded() {
    $("offlineBanner").classList.add("hidden");
    $("authBanner").classList.remove("hidden");
    $("connDot").className = "dot";
    if (!thread) {
      const box = $("thread");
      box.textContent = "";
      box.append(h("div", "empty", "請先在上方貼上本機存取權杖。\n在終端機執行 gbx collab ui-token 即可取得。"));
    }
    if (es) {
      es.close();
      es = null;
    }
  }
  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (uiToken) headers["Authorization"] = `Bearer ${uiToken}`;
    const res = await fetch(API + path, { cache: "no-store", ...opts, headers });
    if (res.status === 401) {
      showAuthNeeded();
      const err = new Error("需要存取權杖");
      err.auth = true;
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }
  const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const shortCid = (c) => (c ? c.slice(0, 8) : "");
  const toggleSet = (set, k) => (set.has(k) ? set.delete(k) : set.add(k));
  const who = (a) => ({ human: "你", gemini: "Gemini", agy: "agy", codex: "Codex", host: "主機安裝" }[a] || a || "-");
  const pad = (n) => String(n).padStart(2, "0");

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m}m${pad(sec % 60)}s`;
    return `${Math.floor(m / 60)}h${pad(m % 60)}m`;
  }
  const fmtClock = (sec) => `${pad(Math.floor(sec / 60))}:${pad(Math.floor(sec % 60))}`;
  function elapsed(item) {
    const s = Date.parse(item.started_at || "");
    if (Number.isNaN(s)) return null;
    const e = item.finished_at ? Date.parse(item.finished_at) : Date.now();
    return Math.max(0, (e - s) / 1000);
  }
  function fmtTok(u) {
    const n = u && u.total_tokens;
    if (typeof n !== "number") return "";
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k tok` : `${n} tok`;
  }
  function dayLabel(ms) {
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms);
    const now = new Date();
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  // ---------- tool names -> verbs ----------
  const VERBS = [
    [/(view|read|open)_?file|read_?url|\bcat\b|^read/i, "讀取"],
    [/list_?dir|^ls\b|^list/i, "列出"],
    [/grep|search|find/i, "搜尋"],
    [/write|edit|replace|create_?file|patch|apply|delete_?file/i, "寫入"],
    [/command|bash|shell|exec|terminal|^run/i, "執行"],
    [/browser|url|web|fetch|http/i, "瀏覽"],
  ];
  function verbOf(step) {
    if (step.denied) return "被拒";
    const n = String(step.tool_name || step.step_type || "");
    for (const [re, v] of VERBS) if (re.test(n)) return v;
    return n.replace(/^CORTEX_STEP_TYPE_/, "").toLowerCase().slice(0, 10) || "步驟";
  }
  function relPath(t) {
    if (!t) return "";
    if (stateData && project) {
      const pre = `${stateData.root}/${project}/`;
      if (t.startsWith(pre)) return t.slice(pre.length);
    }
    return t;
  }
  const isRunningState = (s) => /run|progress|pending|start/i.test(String(s || ""));

  // ---------- notifications, approvals & folder picker ----------
  function updateBadge(count) {
    if (typeof chrome === "undefined" || !chrome.action || !chrome.action.setBadgeText) return;
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" }).catch(() => {});
    if (count > 0 && chrome.action.setBadgeBackgroundColor) {
      chrome.action.setBadgeBackgroundColor({ color: "#e2a84b" }).catch(() => {});
    }
  }
  function notifyApproval(item) {
    if (typeof chrome === "undefined" || !chrome.notifications || !chrome.notifications.create) return;
    const iconUrl = (chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL("icon128.png") : "icon128.png";
    const isCodex = item.kind === "codex_dispatch";
    const isPkg = item.kind === "pkg_install";
    const title = isCodex
      ? `請求派工給 Codex（${item.project}）`
      : isPkg
        ? `AGY 請求安裝依賴（${item.project}）`
        : `AGY 請求唯讀權限（${item.project}）`;
    chrome.notifications.create(`apr-${item.id}`, {
      type: "basic",
      iconUrl,
      title,
      message: isCodex
        ? `${item.model || "luna"} · ${item.target}\n${item.reason || "請在側邊欄核准或拒絕"}`
        : `${item.target}\n${item.reason || "請在側邊欄核准或拒絕"}`,
    }).catch(() => {});
  }
  function renderApprovals() {
    const card = $("approvalsCard");
    const list = $("approvalsList");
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
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ gbx_seen_approvals: Array.from(currentIds) }).catch(() => {});
    }

    if (!items.length) {
      card.classList.add("hidden");
      list.textContent = "";
      return;
    }
    card.classList.remove("hidden");
    $("approvalsCount").textContent = String(items.length);
    list.textContent = "";
    for (const item of items) {
      const isCodex = item.kind === "codex_dispatch";
      const isPkg = item.kind === "pkg_install";
      const row = h("div", "apr-item");
      const meta = h("div", "apr-meta mono");
      meta.append(h("span", null, item.project || "-"), h("span", null, item.ticket_id || "-"));
      const targetText = isCodex
        ? `Codex (${item.model || "luna"}${item.effort ? " · " + item.effort : ""} · ${item.ticket_type || "邏輯"}) → ${item.target || ""}`
        : isPkg
          ? `主機安裝：${item.target || ""}`
          : (item.target || "");
      const target = h("div", "apr-target mono", targetText);
      const reason = h("div", "apr-reason", item.reason || (isCodex ? "請求主機代派給 Codex" : isPkg ? "請求在主機安裝專案依賴" : "請求唯讀外部目錄"));
      row.append(meta, target, reason);
      if (isCodex && item.body) {
        const snippet = String(item.body).trim();
        row.append(h("div", "apr-note", snippet.length > 240 ? snippet.slice(0, 240) + "…" : snippet));
      }
      if (item.cross_project) {
        row.append(h("div", "apr-note", "跨專案唯讀（系統會自動隱藏對方的 .collab/）"));
      }
      if (Array.isArray(item.warnings) && item.warnings.length) {
        row.append(h("div", "apr-warn", `目錄內偵測到疑似機密檔：${item.warnings.join("、")}`));
      }
      const actions = h("div", "apr-actions");

      if (isCodex) {
        const bGo = h("button", "btn-xs btn-amber", "核准並派給 Codex");
        bGo.type = "button";
        bGo.onclick = () => handleApproval(item.id, "approve", false);
        const bDeny = h("button", "btn-xs btn-danger-ghost", "拒絕");
        bDeny.type = "button";
        bDeny.onclick = () => handleApproval(item.id, "deny", false);
        actions.append(bGo, bDeny);
      } else if (isPkg) {
        const bRetry = h("button", "btn-xs btn-amber", "安裝並續做");
        bRetry.type = "button";
        bRetry.onclick = () => handleApproval(item.id, "approve", true);
        const bAllow = h("button", "btn-xs btn-primary", "僅安裝");
        bAllow.type = "button";
        bAllow.onclick = () => handleApproval(item.id, "approve", false);
        const bDeny = h("button", "btn-xs btn-danger-ghost", "拒絕");
        bDeny.type = "button";
        bDeny.onclick = () => handleApproval(item.id, "deny", false);
        actions.append(bRetry, bAllow, bDeny);
      } else {
        const bRetry = h("button", "btn-xs btn-amber", "開放並續做");
        bRetry.type = "button";
        bRetry.onclick = () => handleApproval(item.id, "approve", true);
        const bAllow = h("button", "btn-xs btn-primary", "僅開放");
        bAllow.type = "button";
        bAllow.onclick = () => handleApproval(item.id, "approve", false);
        const bDeny = h("button", "btn-xs btn-danger-ghost", "拒絕");
        bDeny.type = "button";
        bDeny.onclick = () => handleApproval(item.id, "deny", false);
        actions.append(bRetry, bAllow, bDeny);
      }
      row.append(actions);
      list.append(row);
    }
  }
  async function handleApproval(id, action, retry) {
    try {
      const res = await api("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, retry }),
      });
      if (action === "approve") {
        if (res && res.approval && res.approval.kind === "codex_dispatch") {
          toast(`已核准派給 Codex：${res.continuation_id || ""}`);
        } else if (res && res.approval && res.approval.kind === "pkg_install") {
          toast(`已核准主機安裝：${res.continuation_id || ""}`);
        } else if (res && res.continuation_id) {
          toast(`已開放並建立續做工單：${res.continuation_id}`);
        } else {
          toast(retry ? "已開放並排入重跑" : "已開放唯讀權限");
        }
      } else {
        toast("已拒絕請求");
      }
      await refreshState();
      if ($("dirPickerBox").open) await loadBrowseDirs();
    } catch (e) {
      if (!e.auth) toast(e.message || "處理核准失敗");
    }
  }
  async function toggleReadDir(projName, dirPath, add) {
    try {
      await api("/api/read-dirs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: projName, action: add ? "add" : "remove", path: dirPath }),
      });
      toast(add ? "已開放唯讀目錄" : "已移除唯讀目錄");
      await refreshState();
      if ($("dirPickerBox").open) await loadBrowseDirs();
    } catch (e) {
      if (!e.auth) toast(e.message || "更新目錄失敗");
    }
  }
  function renderDirPicker() {
    const list = $("dirPickerList");
    const proj = getProj();
    const filter = ($("dirFilterInput").value || "").trim().toLowerCase();
    list.textContent = "";
    const filtered = browseDirs.filter((d) => !filter || d.name.toLowerCase().includes(filter) || d.path.toLowerCase().includes(filter));
    if (!filtered.length) {
      list.append(h("div", "menu-note", browseDirs.length ? "沒有符合篩選的資料夾" : "無可勾選資料夾"));
      return;
    }
    for (const d of filtered) {
      const label = h("label", "dir-row");
      const left = h("span", "dir-left");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!d.enabled;
      cb.onchange = () => proj && toggleReadDir(proj.name, d.path, cb.checked);
      const name = h("span", "dir-name mono", d.name);
      name.title = d.path;
      left.append(cb, name);
      label.append(left, h("span", "dir-tag mono", d.enabled ? "已開放" : ""));
      list.append(label);
    }
  }
  async function loadBrowseDirs() {
    const proj = getProj();
    if (!proj) return;
    try {
      const data = await api(`/api/browse?project=${encodeURIComponent(proj.name)}`);
      browseDirs = data.dirs || [];
      renderDirPicker();
    } catch { /* auth/offline handled cleanly */ }
  }

  // ---------- connection / header ----------
  function getProj() {
    if (!stateData) return null;
    return stateData.projects.find((p) => p.name === project) || null;
  }
  function setOnline(ok) {
    $("offlineBanner").classList.toggle("hidden", ok);
    if (ok) $("authBanner").classList.add("hidden");
    const busy = ok && thread && thread.items.some((i) => i.state === "running");
    $("connDot").className = "dot" + (ok ? (busy ? " busy" : " on") : "");
  }

  let lastProjNames = "";
  function renderHeader() {
    if (!stateData) return;
    renderApprovals();
    renderModelSelect();
    const names = stateData.projects.map((p) => p.name);
    const sel = $("projectSelect");
    if (names.join("\n") !== lastProjNames) {
      lastProjNames = names.join("\n");
      sel.textContent = "";
      for (const n of names) sel.append(new Option(n, n));
    }
    sel.value = project;

    const proj = getProj();
    const convs = (proj && proj.conversations) || [];
    const cur = (proj && proj.session && proj.session.conversation_id) || "";
    const btn = $("convBtn");
    btn.classList.toggle("past", !follow);
    if (cid === UNBOUND) {
      btn.textContent = `未綁定工單 · ${(proj && proj.unbound_count) || 0} 張 ▾`;
    } else if (cid) {
      const c = convs.find((x) => x.cid === cid);
      btn.textContent = `${follow || cid === cur ? "對話" : "歷史對話"} ${shortCid(cid)} · ${c ? c.count : 0} 張工單 ▾`;
    } else {
      btn.textContent = "新對話 ▾";
    }

    const paused = !!stateData.paused;
    const pb = $("pauseBtn");
    pb.textContent = paused ? "恢復" : "暫停";
    pb.classList.toggle("on", paused);
    $("pausedBanner").classList.toggle("hidden", !paused);

    $("resetSessionBtn").disabled = !cur;
    const rd = $("readDirs");
    rd.textContent = "";
    const globalSet = new Set((proj && proj.global_read_dirs) || []);
    const projOnlyList = (stateData.config && stateData.config.project_read_dirs && proj && stateData.config.project_read_dirs[proj.name]) || [];
    const projOnlySet = new Set(projOnlyList);
    if (proj && proj.read_dirs && proj.read_dirs.length) {
      for (const dir of proj.read_dirs) {
        const chip = h("span", "rdir-chip");
        const txt = h("span", "rdir-text", dir);
        txt.title = dir;
        if (globalSet.has(dir) && !projOnlySet.has(dir)) {
          chip.append(txt, h("span", "rdir-tag", "全域"));
        } else {
          const rm = h("button", "rdir-x", "×");
          rm.type = "button";
          rm.title = "移除唯讀權限";
          rm.onclick = () => toggleReadDir(proj.name, dir, false);
          chip.append(txt, rm);
        }
        rd.append(chip);
      }
    } else {
      rd.textContent = "尚未設定（點下方勾選資料夾即可開放）";
    }
    const iso = $("isoStatus");
    const isoBanner = $("isoBanner");
    const isoInfo = stateData.isolation || {};
    const bwrapOn = !!isoInfo.bwrap_active;
    const allowUnsandboxed = !!isoInfo.allow_unsandboxed_work;
    if (iso) {
      iso.textContent = bwrapOn
        ? "OS 路徑遮罩已啟用 (bwrap 白名單)"
        : allowUnsandboxed
          ? "未啟用 bwrap（已放行 unsandboxed work）"
          : "未啟用 bwrap（work 已預設拒絕）";
    }
    if (isoBanner) {
      if (stateData.isolation && !bwrapOn) {
        isoBanner.textContent = allowUnsandboxed
          ? "未啟用 bwrap 路徑隔離（已開啟 --allow-unsandboxed-work），work 與主機共用帳號權限。"
          : "未啟用 bwrap 路徑隔離，目前僅允許 ask / review 唯讀單（work 已預設停用）。";
        isoBanner.classList.remove("hidden");
      } else {
        isoBanner.classList.add("hidden");
      }
    }
    renderHint();
  }

  function renderHint() {
    const left = $("hintLeft");
    const act = $("hintAction");
    if (!follow) {
      left.textContent = "正在看歷史對話，送出的工單會進入目前對話";
      act.textContent = "回到目前對話";
      act.disabled = false;
      act.onclick = () => selectCid(null);
      return;
    }
    const real = cid && cid !== UNBOUND ? cid : "";
    left.textContent = real ? real : "下一張 agy 工單會建立新對話";
    left.title = real;
    act.textContent = "複製接手指令";
    act.disabled = !real;
    act.onclick = () => {
      if (!real || !stateData) return;
      copy(`cd ${shq(stateData.root + "/" + project)} && agy -r ${shq(real)}`, "已複製接手指令");
    };
  }

  // ---------- menus ----------
  function closeMenus() {
    for (const id of ["convMenu", "moreMenu"]) $(id).classList.add("hidden");
  }
  function toggleMenu(id) {
    const m = $(id);
    const willOpen = m.classList.contains("hidden");
    closeMenus();
    if (willOpen) m.classList.remove("hidden");
  }
  function buildConvMenu() {
    const menu = $("convMenu");
    menu.textContent = "";
    const proj = getProj();
    if (!proj) return;
    const cur = (proj.session && proj.session.conversation_id) || "";
    const convs = proj.conversations || [];
    if (!convs.length && !proj.unbound_count) menu.append(h("div", "menu-note", "尚無對話紀錄"));
    for (const c of convs) {
      const b = h("button", c.cid === cid ? "active" : "");
      b.type = "button";
      const top = h("div", "mi-top");
      top.append(h("span", "mono", shortCid(c.cid)), h("span", "mi-meta", `${c.count} 張 · ${dayLabel(Date.parse(c.last_at || ""))}`));
      if (c.cid === cur) top.append(h("span", "tag", "目前"));
      b.append(top, h("div", "mi-title", c.title || "(無標題)"));
      b.onclick = () => selectCid(c.cid === cur ? null : c.cid);
      menu.append(b);
    }
    if (proj.unbound_count) {
      const b = h("button", cid === UNBOUND ? "active" : "");
      b.type = "button";
      const top = h("div", "mi-top");
      top.append(h("span", null, "未綁定工單"), h("span", "mi-meta", `${proj.unbound_count} 張`));
      b.append(top, h("div", "mi-title", "被拒、交接給 Gemini 或尚未啟動 agy 的工單"));
      b.onclick = () => selectCid(UNBOUND);
      menu.append(b);
    }
  }
  function selectCid(c) {
    closeMenus();
    if (c === null) {
      follow = true;
      const proj = getProj();
      cid = (proj && proj.session && proj.session.conversation_id) || (proj && proj.conversations[0] && proj.conversations[0].cid) || "";
    } else {
      follow = false;
      cid = c;
    }
    forceBottom = true;
    renderHeader();
    refreshThread();
  }

  // ---------- thread rendering ----------
  function workBlock(item, steps) {
    const wrap = h("div", "work" + (openWork.has(item.id) ? " open" : ""));
    const btn = h("button", "work-btn");
    btn.type = "button";
    const parts = [];
    if (item.state === "running") parts.push(`${steps.length} 個步驟`);
    else {
      const sec = elapsed(item);
      if (sec != null) parts.push(`工作了 ${fmtDur(sec)}`);
    }
    const counts = new Map();
    let denied = 0;
    for (const s of steps) {
      if (s.denied) { denied++; continue; }
      const v = verbOf(s);
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    if (item.state !== "running") for (const [v, n] of counts) parts.push(`${v} ${n}`);
    denied = Math.max(denied, item.denied_count || 0);

    if (steps.length) btn.append(h("span", "chev"));
    btn.append(h("span", "work-txt", parts.join(" · ") || "已完成"));
    if (denied) btn.append(h("span", "warn", `· ${denied} 個被拒`));
    if (!steps.length) btn.disabled = true;
    btn.onclick = () => { toggleSet(openWork, item.id); rerender(item.id); };
    wrap.append(btn);

    if (steps.length) {
      const list = h("div", "steps mono");
      for (const s of steps) {
        const row = h("div", "st" + (s.denied ? " deny" : isRunningState(s.state) ? " running" : ""));
        const target = relPath(s.target) || s.tool_name || s.step_type || "";
        row.append(h("span", "v", verbOf(s)), h("span", "t", s.denied && s.error ? `${target}（${s.error}）` : target));
        row.lastChild.title = s.target || "";
        row.append(h("span", "d", typeof s.duration_seconds === "number" ? `${s.duration_seconds.toFixed(1)}s` : ""));
        list.append(row);
      }
      wrap.append(list);
    }
    return wrap;
  }

  function liveRow(item, text, running) {
    const row = h("div", "live");
    row.append(h("span", "pulse" + (running ? "" : " idle")));
    if (running) {
      const clock = h("span", "clock", fmtClock(elapsed(item) || 0));
      if (item.started_at) clock.dataset.start = item.started_at;
      row.append(h("span", null, "執行中"), clock);
      row.append(h("span", "cur mono", `· ${text}`));
    } else {
      row.append(h("span", "cur", text));
    }
    return row;
  }

  function answer(item) {
    const div = h("div", "ans");
    div.append(window.GbxMarkdown.render(item.response_body));
    return div;
  }

  function footer(item, turn) {
    const foot = h("div", "foot");
    const tok = fmtTok(item.usage);
    if (tok) foot.append(h("span", null, tok));
    const files = item.changed_files || [];
    if (files.length) {
      const b = h("button", null, `${files.length} 個檔案變更${openFiles.has(item.id) ? " ▴" : " ▾"}`);
      b.type = "button";
      b.onclick = () => { toggleSet(openFiles, item.id); rerender(item.id); };
      foot.append(b);
    } else if (item.mode === "work") {
      foot.append(h("span", null, "無檔案變更"));
    }
    if (item.state === "denied") foot.append(h("span", "warn", "部分動作被拒"));
    if (item.response_body) {
      const c = h("button", null, "複製回覆");
      c.type = "button";
      c.onclick = () => copy(item.response_body, "已複製回覆");
      foot.append(c);
    }
    const idb = h("button", null, "複製 ID");
    idb.type = "button";
    idb.onclick = () => copy(item.id, "已複製工單 ID");
    foot.append(idb);
    turn.append(foot);
    if (files.length && openFiles.has(item.id)) {
      const box = h("div", "files");
      for (const f of files) box.append(h("span", "file", f));
      turn.append(box);
    }
  }

  function renderTurn(item) {
    const turn = h("article", "turn");
    turn.dataset.tid = item.id;

    const ask = h("div", "ask");
    const meta = h("div", "meta");
    meta.append(h("b", null, who(item.from)), document.createTextNode(` → ${who(item.to)} · ${item.mode || "-"}`));
    if (item.model) meta.append(document.createTextNode(" · "), h("span", "meta-model mono", item.model));
    meta.append(h("span", "meta-id mono", item.id));
    const reqText = item.request_body || "(無內容)";
    const long = reqText.length > 140 || reqText.split("\n").length > 3;
    ask.append(meta, h("div", "ask-body" + (long && !openAsk.has(item.id) ? " clamp" : ""), reqText));
    if (long) {
      const more = h("button", "link-btn", openAsk.has(item.id) ? "收合" : "展開全文");
      more.type = "button";
      more.onclick = () => { toggleSet(openAsk, item.id); rerender(item.id); };
      ask.append(more);
    }
    turn.append(ask);

    if (item.to === "gemini") {
      turn.append(h("div", "status-line", item.response_body ? "Gemini 已回覆" : "已交接給 Gemini，等待回覆…"));
      if (item.response_body) turn.append(answer(item));
      return turn;
    }
    if (item.state === "pending") {
      const paused = stateData && stateData.paused;
      turn.append(liveRow(item, item.error ? `無法解析：${item.error}` : paused ? "已暫停，排隊中" : "等待 daemon 接單…", false));
      return turn;
    }
    if (item.state === "deferred") {
      turn.append(liveRow(item, item.summary || "已達每小時上限，暫緩排隊稍後自動重試…", false));
      return turn;
    }
    if (item.state === "awaiting_approval") {
      turn.append(liveRow(item, item.summary || "等待你在上方核准派給 Codex…", false));
      return turn;
    }
    if (item.state === "rejected") {
      turn.append(h("div", "status-line warn", `已拒絕：${item.error || item.summary || "未知原因"}`));
      return turn;
    }

    const steps = item.steps || [];
    if (steps.length || item.state !== "running") turn.append(workBlock(item, steps));
    if (item.state === "running") {
      const last = steps[steps.length - 1];
      const cur = thinking.has(item.id)
        ? "思考 / 撰寫回覆中"
        : last
          ? `${verbOf(last)} ${relPath(last.target) || last.tool_name || ""}`
          : (item.to === "host" ? "主機安裝依賴中…" : (item.to === "codex" ? "Codex 執行中…" : "啟動 agy…"));
      turn.append(liveRow(item, cur, true));
      return turn;
    }
    if (item.state === "failed") turn.append(h("div", "status-line err", `失敗：${item.summary || "未知原因"}`));
    if (item.response_body) turn.append(answer(item));
    footer(item, turn);
    return turn;
  }

  function nearBottom(box) {
    return box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  }

  function renderThread() {
    const box = $("thread");
    const stick = forceBottom || nearBottom(box);
    const prevTop = box.scrollTop;
    forceBottom = false;
    box.textContent = "";
    const items = (thread && thread.items) || [];
    if (!project) {
      box.append(h("div", "empty", "~/Gemini_Workspace 下還沒有專案。\n先執行 gbx collab init <project>。"));
      return;
    }
    if (!items.length) {
      box.append(h("div", "empty", "這個對話還沒有工單。\n在下方輸入任務派給 agy，\n或讓 Gemini 透過 GemBridge 寫入 .collab/requests/。"));
      return;
    }
    let prev = null;
    for (const it of items) {
      const ms = Date.parse(it.at || "");
      if (!Number.isNaN(ms) && (prev === null || ms - prev > 30 * 60 * 1000 || new Date(ms).toDateString() !== new Date(prev).toDateString())) {
        box.append(h("div", "divider", dayLabel(ms)));
      }
      if (!Number.isNaN(ms)) prev = ms;
      box.append(renderTurn(it));
    }
    box.scrollTop = stick ? box.scrollHeight : prevTop;
    $("jumpBtn").classList.toggle("hidden", nearBottom(box));
  }

  function rerender(tid) {
    const item = thread && thread.items.find((i) => i.id === tid);
    const box = $("thread");
    const node = box.querySelector(`[data-tid="${CSS.escape(tid)}"]`);
    if (!item || !node) return;
    const stick = nearBottom(box);
    node.replaceWith(renderTurn(item));
    if (stick) box.scrollTop = box.scrollHeight;
  }

  // ---------- data ----------
  async function refreshState() {
    try {
      const data = await api("/api/state");
      if (!data || !Array.isArray(data.projects)) throw new Error("bad state payload");
      stateData = data;
    } catch (e) {
      if (!e || !e.auth) setOnline(false);
      return;
    }
    const names = stateData.projects.map((p) => p.name);
    if (!names.includes(project)) {
      project = names[0] || "";
      follow = true;
    }
    const proj = getProj();
    if (follow) {
      const sess = (proj && proj.session && proj.session.conversation_id) || "";
      cid = sess || (proj && proj.conversations && proj.conversations[0] && proj.conversations[0].cid) || "";
    }
    renderHeader();
    await refreshThread();
    setOnline(true);
  }

  async function refreshThread() {
    if (!project) {
      thread = null;
      threadKey = "";
      renderThread();
      return;
    }
    const key = `${project}|${cid}`;
    let data;
    try {
      data = await api(`/api/thread?project=${encodeURIComponent(project)}&cid=${encodeURIComponent(cid)}`);
      if (!data || !Array.isArray(data.items)) return;
    } catch {
      return;
    }
    if (`${project}|${cid}` !== key) return;
    const sig = (stateData && stateData.paused ? "P" : "") + JSON.stringify(data.items.map((i) => [
      i.id, i.state, i.model || "", i.finished_at, (i.steps || []).length, (i.response_body || "").length,
      (i.steps || []).map((s) => s.state).join(","),
    ]));
    if (key !== threadKey) forceBottom = true;
    else if (sig === threadSig) return;
    thread = data;
    threadKey = key;
    threadSig = sig;
    for (const it of data.items) if (it.state !== "running") thinking.delete(it.id);
    renderThread();
  }

  function scheduleState() {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(refreshState, 200);
  }

  function upsertStep(ev) {
    const item = thread && thread.items.find((i) => i.id === ev.id);
    if (!item) { scheduleState(); return; }
    const step = {
      step_index: ev.step_index, state: ev.state, step_type: ev.step_type, tool_name: ev.tool_name,
      target: ev.target, duration_seconds: ev.duration_seconds, denied: !!ev.denied || ev.event === "agy_denied",
      error: ev.error,
    };
    const steps = item.steps || (item.steps = []);
    const idx = step.step_index != null ? steps.findIndex((s) => s.step_index === step.step_index) : -1;
    if (idx >= 0) steps[idx] = { ...steps[idx], ...step, denied: steps[idx].denied || step.denied };
    else steps.push(step);
    if (item.state === "pending" || item.state === "deferred") item.state = "running";
    thinking.delete(item.id);
    rerender(item.id);
  }

  function onEvent(ev) {
    if (ev.replay) return;
    if (["approval_needed", "approval_resolved", "daemon_state"].includes(ev.event)) {
      scheduleState();
      if (ev.event === "approval_resolved" && $("dirPickerBox").open) loadBrowseDirs();
      return;
    }
    if (ev.project && ev.project !== project) {
      if (["ticket_claimed", "ticket_done", "ticket_rejected", "ticket_deferred"].includes(ev.event)) scheduleState();
      return;
    }
    switch (ev.event) {
      case "agy_step":
      case "agy_denied":
        upsertStep(ev);
        break;
      case "agy_thinking":
        thinking.add(ev.id);
        rerender(ev.id);
        break;
      case "agy_init":
        if (follow && ev.conversation_id) cid = ev.conversation_id;
        scheduleState();
        break;
      case "ticket_done":
      case "ticket_rejected":
      case "ticket_deferred":
        thinking.delete(ev.id);
        scheduleState();
        break;
      case "ticket_claimed":
      case "resume_fallback":
        scheduleState();
        break;
      case "config_updated":
        scheduleState();
        if ($("dirPickerBox").open) loadBrowseDirs();
        break;
      default:
        break;
    }
  }

  function connectSSE() {
    if (es) {
      es.close();
      es = null;
    }
    if (!uiToken) return;
    es = new EventSource(`${API}/api/stream?token=${encodeURIComponent(uiToken)}`);
    es.onopen = () => setOnline(true);
    es.onerror = () => setOnline(false);
    es.onmessage = (msg) => {
      let ev;
      try { ev = JSON.parse(msg.data); } catch { return; }
      if (ev && typeof ev === "object") onEvent(ev);
    };
  }

  // ---------- composer ----------
  const CHIPS = {
    to: [["agy", "agy"], ["codex", "Codex"], ["gemini", "交接 Gemini"]],
    mode: [["work", "work"], ["review", "review"], ["ask", "ask"]],
    session: [["continue", "沿用對話"], ["new", "新對話"]],
  };
  const comp = { to: store.get("to", "agy"), mode: store.get("mode", "work"), session: "continue" };
  let agyModel = store.get("agyModel", "");
  let codexModel = store.get("codexModel", "luna");
  function renderModelSelect() {
    const sel = $("modelSelect");
    if (!sel) return;
    if (comp.to === "gemini") {
      sel.classList.add("hidden");
      return;
    }
    sel.classList.remove("hidden");
    sel.textContent = "";
    const modelsInfo = (stateData && stateData.models) || {};
    if (comp.to === "codex") {
      const list = Array.isArray(modelsInfo.codex) && modelsInfo.codex.length ? modelsInfo.codex : ["luna", "sol62", "sol", "terra", "astra"];
      for (const m of list) sel.append(new Option(m, m));
      if (!list.includes(codexModel)) codexModel = list[0];
      sel.value = codexModel;
      return;
    }
    const agyDef = modelsInfo.agy_default || "";
    const defLabel = agyDef ? `預設 (${agyDef})` : "預設模型";
    sel.append(new Option(defLabel, ""));
    const rawList = Array.isArray(modelsInfo.agy) ? modelsInfo.agy.slice() : [];
    if (!rawList.length) rawList.push("gemini-pro-orchestrator-neon");
    if (agyModel && !rawList.includes(agyModel)) rawList.push(agyModel);
    for (const m of rawList) sel.append(new Option(m, m));
    sel.value = agyModel;
  }
  function renderChips() {
    for (const k of Object.keys(CHIPS)) {
      const opt = CHIPS[k].find((o) => o[0] === comp[k]) || CHIPS[k][0];
      comp[k] = opt[0];
      $("chip-" + k).textContent = opt[1];
    }
    $("chip-mode").classList.toggle("chip-warn", comp.to !== "gemini" && comp.mode === "work");
    $("chip-session").classList.toggle("hidden", comp.to !== "agy");
    renderModelSelect();
  }
  $("modelSelect").addEventListener("change", (e) => {
    if (comp.to === "codex") {
      codexModel = e.target.value || "luna";
      store.set("codexModel", codexModel);
    } else if (comp.to === "agy") {
      agyModel = e.target.value || "";
      store.set("agyModel", agyModel);
    }
  });
  for (const k of Object.keys(CHIPS)) {
    $("chip-" + k).addEventListener("click", () => {
      const opts = CHIPS[k];
      const i = opts.findIndex((o) => o[0] === comp[k]);
      comp[k] = opts[(i + 1) % opts.length][0];
      if (k !== "session") store.set(k, comp[k]);
      renderChips();
    });
  }

  const ta = $("compBody");
  function autosize() {
    ta.style.height = "auto";
    ta.style.height = Math.min(160, ta.scrollHeight) + "px";
  }
  ta.addEventListener("input", autosize);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });

  async function submit() {
    const body = ta.value.trim();
    if (!project) { toast("請先建立或選擇專案"); return; }
    if (!body) { ta.focus(); return; }
    const btn = $("sendBtn");
    btn.disabled = true;
    try {
      const data = await api("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project, to: comp.to, mode: comp.mode, body,
          session: comp.to === "agy" ? comp.session : "",
          model: comp.to === "agy" ? agyModel : (comp.to === "codex" ? codexModel : ""),
        }),
      });
      ta.value = "";
      autosize();
      comp.session = "continue";
      renderChips();
      follow = true;
      forceBottom = true;
      if (data.gemini_prompt) await copy(data.gemini_prompt, `已建單 ${data.id}，Gemini 提示詞已複製`);
      else if (comp.to === "codex") toast(`已送出 Codex 工單 ${data.id}，請在上方核准派工`);
      else toast(`已派單給 agy：${data.id}`);
      await refreshState();
    } catch (e) {
      if (!e.auth) toast(e.message || "送單失敗");
    } finally {
      btn.disabled = false;
    }
  }
  $("sendBtn").addEventListener("click", submit);

  // ---------- header & auth controls ----------
  $("projectSelect").addEventListener("change", (e) => {
    project = e.target.value;
    store.set("project", project);
    follow = true;
    thread = null;
    threadKey = "";
    refreshState();
    if ($("dirPickerBox").open) loadBrowseDirs();
  });
  $("convBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    buildConvMenu();
    toggleMenu("convMenu");
  });
  $("moreBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu("moreMenu");
    if (!$("moreMenu").classList.contains("hidden") && $("dirPickerBox").open) loadBrowseDirs();
  });
  for (const id of ["convMenu", "moreMenu"]) $(id).addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", closeMenus);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

  $("dirPickerBox").addEventListener("toggle", () => {
    if ($("dirPickerBox").open) loadBrowseDirs();
  });
  $("dirFilterInput").addEventListener("input", renderDirPicker);

  $("pauseBtn").addEventListener("click", async () => {
    if (!stateData) return;
    try {
      await api(stateData.paused ? "/api/resume" : "/api/pause", { method: "POST" });
    } catch (e) {
      if (!e.auth) toast(e.message);
    }
    refreshState();
  });
  $("resetSessionBtn").addEventListener("click", async () => {
    closeMenus();
    if (!project) return;
    if (!confirm("清除續聊後，下一張 agy 工單會開新的對話。確定嗎？")) return;
    try {
      await api("/api/reset-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project }),
      });
      toast("已清除續聊，下一張工單會開新對話");
    } catch (e) {
      if (!e.auth) toast(e.message);
    }
    follow = true;
    refreshState();
  });
  $("copyAllowReadBtn").addEventListener("click", () => {
    closeMenus();
    copy("gbx collab allow-read ~/path/to/legacy-repo ~/path/to/notes", "已複製 allow-read 範例");
  });
  $("fsDecBtn").addEventListener("click", () => applyFontSize(fontSize - 1, true));
  $("fsIncBtn").addEventListener("click", () => applyFontSize(fontSize + 1, true));
  $("fsResetBtn").addEventListener("click", () => applyFontSize(FS_DEFAULT, true));
  $("copyRestartBtn").addEventListener("click", () => copy("systemctl --user restart gbx-collab.service", "已複製重啟指令"));
  $("copyTokenCmdBtn").addEventListener("click", () => copy("gbx collab ui-token", "已複製取得權杖指令"));

  async function saveAuthToken() {
    const val = ($("authTokenInput").value || "").trim();
    if (!val) { toast("請貼上權杖"); return; }
    uiToken = val;
    try { localStorage.setItem("gbx_ui_token", uiToken); } catch { /* ignore */ }
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ gbx_ui_token: uiToken }).catch(() => {});
    }
    $("authTokenInput").value = "";
    await refreshState();
    connectSSE();
  }
  $("authSaveBtn").addEventListener("click", saveAuthToken);
  $("authTokenInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveAuthToken();
  });

  const box = $("thread");
  box.addEventListener("scroll", () => $("jumpBtn").classList.toggle("hidden", nearBottom(box)));
  $("jumpBtn").addEventListener("click", () => { box.scrollTop = box.scrollHeight; });

  setInterval(() => {
    for (const el of document.querySelectorAll(".clock[data-start]")) {
      const s = Date.parse(el.dataset.start);
      if (!Number.isNaN(s)) el.textContent = fmtClock(Math.max(0, (Date.now() - s) / 1000));
    }
  }, 1000);

  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshState(); });

  applyFontSize(fontSize, false);
  renderChips();
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(["gbx_ui_token", "gbx_font_size"]).then((res) => {
      if (res && res.gbx_ui_token && !uiToken) uiToken = res.gbx_ui_token;
      if (res && typeof res.gbx_font_size === "number" && store.get("fontSize", "") === "") {
        applyFontSize(res.gbx_font_size, false);
      }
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
