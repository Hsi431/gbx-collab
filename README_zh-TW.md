# gbx-collab（繁體中文）

**讓網頁版／手機版 Gemini（透過 [GemBridge](https://github.com/mingzi206-gh/GemBridge)）與本機 Antigravity (`agy`) 雙向協作的純檔案橋接器與 Chrome 雙欄側邊欄監控。**

本專案基於開源的 [GemBridge](https://github.com/mingzi206-gh/GemBridge)（`mingzi206-gh/GemBridge`）延伸：GemBridge 走 Google 官方自訂 MCP（HTTPS + OAuth 2.1）連接你的 `~/Gemini_Workspace`，`gbx-collab` 則在同一份工作區裡建立 `.collab/` 工單總線與本機監控面板，完全不碰瀏覽器 Cookie 或網頁 DOM。

## 核心功能

- **Chrome 雙欄側邊欄（`gbx/chrome-ext/`）**：左欄留給 Gemini 網頁版對話，右欄連線本機 `127.0.0.1:18789`（Bearer 權杖驗證＋`Last-Event-ID` SSE 串流），同步看 `agy` 狀態、每一步工具呼叫、待核准唯讀權限彈窗、資料夾勾選器、一鍵複製接手（`agy -r`）、重開新對話與快速派單。
- **手機／網頁 Gemini 自動呼叫本機 agy**：Gemini 在 `<專案>/.collab/requests/<id>.md` 寫入 `to: agy` 工單後，本機 `gbx collab daemon` 會自動原子領單、以 `--sandbox` 跑完並寫回 `status/<id>.json` 與 `responses/<id>.md`。
- **專案續聊記憶（`--resume`）**：自動把每個專案的 `conversation_id` 存在 `.collab/session.json`，下一張工單預設沿用上下文，若舊對話失效會自動改開新對話重試。
- **主機端唯讀參考白名單（`gbx collab allow-read`）**：可由側邊欄勾選或 `gbx collab allow-read` 開放唯讀舊專案或筆記，同時封鎖 `~`、`/`、`/etc`、`~/.ssh`、`~/.gemini` 等敏感路徑。
- **終端即時監看與接手**：`gbx collab watch` 可即時滾動看串流，`gbx collab attach <專案>` 可直接跳進同一個 `agy` 對話接手。
- **縱深安全隔離**：以 `agy --sandbox --disable-slash-commands` 作為 OS 隔離邊界並限制整個行程群組逾時清理；明確禁止 `agy` 寫入 `.collab/`、`brain/` 僅開放目前對話 ID、隨機 nonce 隔離工單提示、符號連結檢查、限流自動延後（`deferred`）與 `gbx collab pause` 緊急開關。

## 快速安裝

```bash
git clone https://github.com/Hsi431/gbx-collab.git ~/gbx-collab
cd ~/gbx-collab
./install.sh --service
```

如果你是用 Codex / Claude Code / Antigravity 等 Agent 幫忙架設，直接請對方讀 [`AGENTS.md`](AGENTS.md) 就會照步驟裝好並跑完測試。

接著搭配 [GemBridge](https://github.com/mingzi206-gh/GemBridge) 把 `~/Gemini_Workspace` 掛上 Gemini，再到 Chrome `chrome://extensions` 開啟「開發人員模式」載入 `~/gbx-collab/gbx/chrome-ext`；首次開啟側邊欄時，在終端執行 `gbx collab ui-token` 貼上權杖驗證即可。

## 驗證測試

```bash
python3 gbx/test_gbx.py
python3 gbx/test_collab.py
```

授權：MIT License（詳見 [`LICENSE`](LICENSE)）。
