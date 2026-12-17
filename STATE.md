# STATE — 自動記帳 app

更新：2026-12-17

## 目前進度（已完成）

- 本機專案在 `~/workspace/expense-app/`，已 `git init -b main` 並 stage 全部檔案，尚未 commit、尚未推 GitHub（GitHub 未連接）。
- PWA：本月支出、付款方式/分類拆分、最近紀錄、待確認確認、現金語音/打字/拍收據備援、設定 token、離線殼、manifest 與圖示，可加 iPhone 主畫面。
- 核心邏輯 `src/core.mjs`：信用卡/銀行卡/LINE Pay/街口/全支付/悠遊卡/一卡通/現金判別、金額/商家/卡號末四碼/發票號碼解析、ATM/轉帳/繳卡費不計支出、退款負數、三來源去重合併、發票附件解析、月彙總。
- 後端 `apps-script/Code.gs`（由 `npm run build` 產生）：token 驗證、webhook ingest/manual/sync/confirm、Gmail 掃描（唯讀）、發票附件解析、選配官方發票 API（未設定自動跳過）、Sheet 分頁建立、每小時觸發器安裝函式、LockService。
- README：架構、開源參考取捨、部署、iOS 捷徑、載具、資安、限制說明。
- GitHub Actions：test workflow、Pages 部署 workflow（只發布 PWA 檔案）。

## 測試結果

- `npm test`：14/14 通過（解析 8、去重合併、彙總、發票附件、完整假資料一天流程）。
- `npm run check`：app.js、service-worker.js、Code.gs 語法通過。過程中發現並修復 check 腳本無法檢查 `.gs` 副檔名的 bug，改用 vm 編譯檢查。
- 本機 HTTP 服務 PWA 檔案全部 200。
- 秘密掃描：repo 內無硬編碼 token/密碼/驗證碼。

## 未完成 / 需使用者核准或提供

1. 連接 GitHub 後：建立 repo、commit、push、啟用 Pages。未核准前不對外發布。
2. 建立正式 Google Sheet 並部署 Apps Script（需使用者授權 Google 帳號、自行設定 API_TOKEN）。未核准前不建立/修改使用者 Sheet。
3. 財政部平台開啟「寄送消費資訊」到 Gmail（使用者操作）；官方 API appID 個人通常無法申請，不建議。
4. iPhone 建立捷徑自動化（使用者操作，步驟在 README）。
5. 用真實銀行 Email 樣本（去識別化）微調解析規則；目前以虛構案例驗證。
6. ZIP 發票附件尚未解析（Apps Script 需 Utilities.unzip，列為下一步）；CSV/TXT 已支援。

## 額度中斷後如何續做

- 本檔案即續做起點：先讀 STATE.md 與 README，再跑 `npm test && npm run check` 確認現況。
- 若免費 token 額度用完，停在目前狀態即可；恢復後從「未完成」第 1 項依序繼續，不要重做已完成部分。
- 任何對外發布、建立 Sheet、部署授權都必須先取得使用者明確核准。

## 費用原則（2026-12-17 使用者指定）
- 全部以免費為主；任何要付費的部分，必須先問使用者並說明金額與用途，核准後才可進行。
- 目前架構使用免費額度：Google Sheets、Apps Script、Gmail、GitHub Pages（公開 repo）。未使用付費服務。
- 正式帳本已建立：「自動記帳帳本」，5 個分頁與表頭已寫入。Apps Script 部署仍需使用者在自己的 Google 帳號授權並自行設定 API_TOKEN。

## 2026-12-17 下午更新（取代上方「未完成」第 1、2 項）
- 正式帳本「自動記帳帳本」已建立，5 分頁與表頭驗證完成。
- Apps Script 後端已由使用者部署，/exec 網址使用者已提供並驗證有正常回應（網址不寫入本檔；token 由使用者自行設定，勿索取）。
- GitHub 已連接；程式已推上 repo。推送曾被拒，原因是 .github/workflows 檔需要 GitHub App 沒有的權限，拿掉該檔後推送成功——之後推程式不要包含 workflow 檔。
- 使用者選擇：repo 改公開、用免費 GitHub Pages（不要 Cloudflare）。已改公開、Pages 已啟用（main / root），網頁驗證可正常打開（示範模式）。
- 使用者已回報網頁「設定」完成（Apps Script 網址與自設 token 已貼上；token 勿索取）。
- 財政部電子發票平台：使用者已開啟「寄送消費資訊」；目前選項只有每月寄送（無每週），已選每月並設定寄送通知信箱為其 Gmail。品名會在每月發票寄到後合併補上，刷卡/支付通知先即時記金額與商家。官方「統一發票兌獎」App 無法直接連接讀取，已向使用者說明。
- iPhone 捷徑自動化步驟已給使用者（訊息包含「消費」與「扣款」各建一個，POST JSON：token/action=ingest/source=notification/text=訊息內容）；等待使用者設定完成後回報或截圖卡住的畫面。
- 之後依序：用真實消費測試並微調解析、ZIP 發票附件解析。
- 使用者沒有電腦，全部流程以手機操作為準。

## 2026-12-17 記帳本擴充（在原程式上修改，未建新 Space）
- 前端改為八分頁記帳本：總覽 KPI/6 個月趨勢/預算進度/結構與卡片佔比/提醒、快速記帳+完整表單（分期/多幣別/專案/範本/複製上筆）、明細搜尋/批次修改/編輯刪除/CSV/按日分組、信用卡庫/綁定/刷卡推薦、分類預算/固定支出追蹤、旅遊專案、年度總表（矩陣 🔺/Top5/卡片年度）、設定。分類改四大群組+收入，資金流動不計消費，含旅遊/僅日常切換。
- 新增 src/ledger.mjs 純邏輯（分類對應、快速解析、匯率、分期、刷卡推薦、預算警示），前端與 Apps Script 共用；測試 28/28。
- 後端新版：transactions 擴充至 31 欄（setup 自動補表頭）、upsert/delete/getSettings/saveSettings（settings 分塊）、list 上限 1000。**使用者需把新版 apps-script/Code.gs 貼回 Apps Script 部署新版本（URL/token 不變）並執行 setup()**；未更新前前端手動紀錄/卡片/預算/專案先存裝置本機，自動記帳照常。
- Service worker 快取 v3。推送排除 .github/workflows/* 與 icons/*.png。
- 2026-12-17 14:44 使用者同意測試並推送後：28/28 測試通過並已推上 GitHub，Pages 同網址更新；已通知使用者需更新 Apps Script 後端（貼新版 Code.gs、部署新版本、執行 setup()），並詢問是否需要帶著操作，尚未回覆，不要催促。
- iOS 捷徑已修正並由使用者回報完成；使用者截圖曾露出 token，已建議三處一起換新（Apps Script 屬性、網頁設定、捷徑），是否已換未確認。
- 開啟/切回記帳網頁時自動掃描最近 3 天 Gmail 與發票再載入（使用者要求，已上線）。
- Gmail 掃描實測：2 筆發票成功入帳，部分銀行通知進待確認需微調解析；轉帳/繳卡費正確不計支出、無重複。

## 2026-12-17 傍晚更新
- 使用者同意帶著更新 Apps Script 後回報「好了」，但找不到 setup；助理已直接把 transactions 新欄位補到 31 欄並驗證。新版 Apps Script 是否完整部署仍未獨立證實：17:38 發票檢查時 settings 為空、無 budgets/cards 分頁，預算/卡片警示暫無法檢查；若手動紀錄/卡片/預算設定不同步，先查部署版本，不要重複要求使用者加欄位。
- 發票存摺（custom.invos-invoice，唯讀金鑰在 Secure Vault）已連接；每日 23:00 Asia/Taipei 執行 invoice-daily-check。2026-12-17 17:38 手動執行：最近 7 天 13 張發票合計 2,054 元，10 張新入帳、3 張補齊、無重複；待確認新增 1 張（12/12 玉星企業 380 元，品名僅「餐飲娛樂類」），另有原有 8 筆 Gmail 低信心待確認。已通知使用者，不要重複通知同一結果。
- 使用者回報打開記帳本沒有自動更新；介面美化已完成並推上線（深藍→藍綠漸層、卡片式、手機單欄表單），service worker 快取 v4，測試 28/28。已請使用者完全關閉後重開；是否已看到新版尚未回報，不要催促。
- LINE/銀行 App 推播在 iOS 無法被捷徑或第三方讀取，已向使用者說明；已提出「複製 LINE 通知後點一鍵捷徑入帳」的免費替代方案並提醒銀行簡訊通知可能收費，使用者尚未回覆是否要設定，不要重複推銷。
- 2026-12-17 全面檢查優化（未推送）：修台北日期誤判、快速記帳失敗跳錯分頁、明細亂碼、金額誤抓餘額、發票附件統編誤作金額、卡片末四碼誤作金額、同發票號碼金額更正仍去重、捷徑重送內容雜湊防重複、待確認重複寫入、list 依日期排序、confirm 加鎖、篩選/表單重渲染被重置。效能：allTx 快取、只渲染目前分頁、搜尋 debounce、同步 5 分鐘節流+防併發、API 30 秒 timeout、後端 sheet/raw 快取與批次寫入、SW 改 stale-while-revalidate 快取 v5。測試 29/29。後端新版需使用者貼新 Code.gs 部署才生效（API 相容）。
- 2026-12-17 晚：總覽新增發票對獎狀態卡（本期/上期、開獎日、領獎期限、狀態、已存發票張數；中獎結果提示到發票存摺 App 看，不假裝知道中獎），支付方式新增「公司點數」（company_points，快速記帳可辨識）。SW 快取 v6，測試 31/31。未推送，等主代理處理。
