# AGX 靜態審查與 GBX 選型

審查 [AGX adcd85e](https://github.com/xsser/agx/tree/adcd85e4bb78b204a55274a6e5769f82134fc139) 的 Linux 安裝、登入、附件、MCP 任務和本機保存流程。未執行其安裝器、登入程序或連接帳號。這是針對本機用途的程式碼檢視，未做全面安全驗證。

| 發現 | 影響及處理 |
|---|---|
| install.sh 優先安裝 bin/agx。以 zipfile 逐一比對，本版封裝中對應 src 的八個 Python 模組內容一致。 | 比對僅適用這版及這八個模組，未驗證未來發行檔或其他腳本。 |
| [登入](https://github.com/xsser/agx/blob/adcd85e/src/agx_cli.py#L5073) 和 [更新](https://github.com/xsser/agx/blob/adcd85e/src/chrome_cookie.py#L473) 會接觸瀏覽器的 Google 登入狀態，並額外保存 Cookie。 | 目錄 0700、檔案 0600 有助隔離其他使用者，同帳號程序仍能接觸副本。現版 GBX 只開啟一般瀏覽器的對話網址，不讀取瀏覽器設定檔或 Cookie。 |
| [附件展開](https://github.com/xsser/agx/blob/adcd85e/src/interactive_support.py#L1258) 會檢查敏感名稱、大小與二進位內容，但沒有把實際路徑限定在專案內。 | 可能誤傳專案外的文字。GBX 不在主機展開 @file，改用既有容器工具。 |
| [背景任務](https://github.com/xsser/agx/blob/adcd85e/src/mcp_server.py#L650) 會保存提示和工作狀態。終端也有歷史檔。 | GBX 只另存續聊網址，不維護本機提示詞紀錄。瀏覽器及 Google 仍可能保存歷史。 |
| AGX 提供額外 MCP HTTP、Vertex 相容代理和雲端任務。 | 目前需求集中在終端與共用專案，沿用既有 GemBridge HTTPS 入口，不新增公開服務。未實作 Vertex 代理或 AGY 自動委派，也未驗證雙倍額度宣稱。 |
