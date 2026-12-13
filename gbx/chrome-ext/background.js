const API_STATE = "http://127.0.0.1:18789/api/state";

function enableSidePanel() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

async function pollApprovals() {
  if (!chrome.storage || !chrome.storage.local) return;
  let token = "";
  let seen = [];
  try {
    const stored = await chrome.storage.local.get(["gbx_ui_token", "gbx_seen_approvals"]);
    token = stored.gbx_ui_token || "";
    seen = Array.isArray(stored.gbx_seen_approvals) ? stored.gbx_seen_approvals : [];
  } catch {
    return;
  }
  if (!token) return;
  let data = null;
  try {
    const res = await fetch(API_STATE, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    data = await res.json();
  } catch {
    return;
  }
  const items = (data && Array.isArray(data.approvals)) ? data.approvals : [];
  const count = items.length;
  if (chrome.action && chrome.action.setBadgeText) {
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" }).catch(() => {});
    if (count > 0 && chrome.action.setBadgeBackgroundColor) {
      chrome.action.setBadgeBackgroundColor({ color: "#e2a84b" }).catch(() => {});
    }
  }
  const seenSet = new Set(seen);
  const nextSeen = items.map((x) => x.id).filter(Boolean);
  for (const item of items) {
    if (!item.id || seenSet.has(item.id)) continue;
    if (chrome.notifications && chrome.notifications.create) {
      const isCodex = item.kind === "codex_dispatch";
      const isPkg = item.kind === "pkg_install";
      chrome.notifications.create(`apr-${item.id}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon128.png"),
        title: isCodex
          ? `請求派工給 Codex（${item.project || "-"}）`
          : isPkg
            ? `AGY 請求安裝依賴（${item.project || "-"}）`
            : `AGY 請求唯讀權限（${item.project || "-"}）`,
        message: isCodex
          ? `${item.model || "luna"} · ${item.target || ""}\n${item.reason || "請打開側邊欄核准或拒絕"}`
          : `${item.target || ""}\n${item.reason || "請打開側邊欄核准或拒絕"}`,
      }).catch(() => {});
    }
  }
  chrome.storage.local.set({ gbx_seen_approvals: nextSeen }).catch(() => {});
}

function setupAlarm() {
  if (chrome.alarms && chrome.alarms.create) {
    chrome.alarms.create("pollApprovals", { periodInMinutes: 0.5 });
  }
}

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener(async () => {
    try {
      if (chrome.windows && chrome.sidePanel && chrome.sidePanel.open) {
        const win = await chrome.windows.getLastFocused();
        if (win && win.id != null) await chrome.sidePanel.open({ windowId: win.id });
      }
    } catch {
      // User can still click extension action icon
    }
  });
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === "pollApprovals") pollApprovals();
  });
}

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanel();
  setupAlarm();
  pollApprovals();
});
chrome.runtime.onStartup.addListener(() => {
  enableSidePanel();
  setupAlarm();
  pollApprovals();
});
enableSidePanel();
setupAlarm();
