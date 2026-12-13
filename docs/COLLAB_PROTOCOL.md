# Gemini 與 Antigravity (agy) 協作規範

這份文件說明網頁版／手機版 Gemini（透過 GemBridge 存取 `/workspace`）如何與本機端 Antigravity（`agy`）在同一個專案目錄內分工協作、互相交接與遠端派單。

## 目錄結構（位於 `/workspace/<project>/.collab/`）

- `requests/<id>.md`：交辦工單。檔名必須只含英數字、點、底線、連字號（例如 `20261213-0945-fix-bug.md`），不可為符號連結，大小上限 32 KiB。
- `status/<id>.json`：執行狀態（`running`、`done`、`denied`、`failed`、`rejected`）。
- `responses/<id>.md`：收單方寫回的執行結果、變更檔案清單與摘要。
- `HANDOFF.md`：專案目前的共筆交接單（進度、未解決事項、下一步）。
- `events.jsonl`：僅供稽核的事件紀錄。

## 派單給本機端 agy（手機遙控用法）

當你在 Gemini 網頁版或手機 App 想請本機端 `agy` 幫忙看程式、審查或改寫專案檔案時，寫一張工單到 `/workspace/<project>/.collab/requests/<id>.md`，格式如下：

```markdown
---
id: 20261213-0945-check-tests
from: gemini
to: agy
mode: review
scope: src/
---

請檢查目前 pytest 失敗的原因，列出需要修改的檔案與建議做法，不要直接改檔。
```

欄位說明：
- `id`：必須與檔名（不含 `.md`）完全一致。
- `from`：發送方，寫 `gemini`。
- `to`：接收方，寫 `agy`（本機 watcher 只會處理 `to: agy` 且 `from != agy` 的工單）。
- `mode`：
  - `ask`：唯讀問答（只能讀檔與唯讀 git/搜尋指令，不可改檔）。
  - `review`：唯讀審查（同上，用於程式碼審查與排查）。
  - `work`：工作模式（可修改該專案目錄內的檔案並執行白名單開發指令如 `pytest`、`git`、`python3`、`npm`）。
- `scope`（選填）：建議處理的子路徑或範圍。
- `session`（選填）：`continue`（預設，自動延續該專案最近一次的 agy 對話上下文）或 `new`（強制開全新 agy 對話）。
- `request_read`（選填）：逗號分隔的本機額外唯讀目錄（例如 `/home/user/legacy-app`）。若本機尚未核准，系統會在主機 Chrome 側邊欄跳出通知讓使用者一鍵開放並重跑。

說明：本機端可由使用者透過側邊欄勾選或 `gbx collab allow-read` 掛載唯讀參考目錄（例如舊專案或筆記），讓 `agy` 在不改動外部檔案的前提下跨目錄查資料；實際已開放的唯讀目錄會在派單時自動告知 `agy`。若 `agy` 執行期間發現還需要某個外部目錄，也會透過被拒事件或回覆中的 `REQUEST_READ: <路徑>` 自動觸發側邊欄一鍵核准通知。

寫完工單後，稍等幾秒檢查 `/workspace/<project>/.collab/status/<id>.json`：
- 若狀態為 `running`，表示本機 `agy` 正在處理，此時請勿同時修改 `scope` 內的檔案。
- 狀態變成 `done`、`denied`、`failed` 或 `rejected` 後，讀取 `/workspace/<project>/.collab/responses/<id>.md` 查看結果與變更檔案。

## 接手來自 agy 的工單

當本機端派單給你時（`to: gemini`），先讀取 `/workspace/<project>/.collab/requests/<id>.md` 與 `/workspace/<project>/.collab/HANDOFF.md`，完成後將結果寫到 `/workspace/<project>/.collab/responses/<id>.md` 並更新 `HANDOFF.md`。

## 協作安全守則

1. 嚴禁在 `.collab/` 任何檔案內寫入 API Key、Token、密碼或 Cookie。
2. 不可越出指定專案目錄，也不要在 `.collab/` 內建立符號連結。
3. 每次修改專案或完成交接後，務必更新 `/workspace/<project>/.collab/HANDOFF.md`。
