# 記帳本（自動記帳 + 預算/卡片/旅遊）

結論：這是自動記帳加上完整記帳本功能的個人系統：快速記帳、儀表板 KPI 與 6 個月趨勢、分類預算 80%/100% 警示、信用卡庫/綁定/刷卡推薦、固定支出追蹤、旅遊專案、年度總表、多幣別與分期、明細搜尋/批次修改/CSV 匯出。信用卡／銀行卡、LINE Pay／街口／全支付等行動支付、現金三類都支援；紀錄存在你自己的 Google 表格，網頁可加到 iPhone 主畫面，程式碼用 GitHub 管理且不含任何秘密。

## 它怎麼自動記帳

| 來源 | 抓什麼 | 怎麼進來 |
|---|---|---|
| Gmail | 銀行／信用卡／行動支付消費通知信、財政部「寄送消費資訊」發票附件 | Apps Script 每小時掃描（唯讀，不寄信、不刪信） |
| 電子發票載具 | 發票號碼、商家、金額、品名 | 主要路線是財政部寄送消費資訊到 Gmail 後解析附件；官方 API 需申請 appID，個人自用通常不符合，所以只保留選配 |
| iPhone 捷徑 | 銀行簡訊文字、分享的通知文字 | iOS 捷徑自動化 POST 到 Apps Script webhook |
| 現金備援 | 沒有發票的現金消費 | PWA 說一句或打一句（例如「現金雞排85」）、拍收據後補金額 |

三個來源會核對合併：同一筆消費同時出現在通知、Email、發票時只記一筆，品名用發票的、付款方式用通知的。低信心或缺金額的進「待確認」，不會亂猜。ATM 提款、轉帳、繳信用卡費不計支出，避免重複記帳；退款記負數。

### 重要限制（先講清楚）

- iOS 不能讓第三方讀取銀行 App 的推播通知內容，這是系統限制。手機通知路線靠的是銀行簡訊觸發捷徑自動化，或你用分享把通知文字送進來；銀行 App 推播本身讀不到。
- 沒有發票、沒有通知的現金消費，系統無法自動得知，只能靠語音一句或拍收據補登。
- 銀行 Email 版型會變，解析規則需要隨實際信件微調；先用待確認佇列兜底。

## 架構

```
iPhone 捷徑 ─┐
Gmail ───────┼─> Google Apps Script（你的帳號）─> Google Sheet（你的帳本）
發票附件 ────┘        ^                              ^
                      │ token 驗證                    │ 讀取
                 PWA（GitHub Pages，可加主畫面）──────┘
```

- 前端：靜態 PWA（`index.html`、`app.js`），部署 GitHub Pages，公開也無妨，因為不含秘密；token 只存在你手機瀏覽器。
- 後端：`apps-script/Code.gs`（由 `src/core.mjs` + `src/ledger.mjs` + `src/server.gs.js` 產生）；新版後端支援 upsert/delete/getSettings/saveSettings 與擴充欄位，舊後端未更新時前端會先把手動紀錄與卡片/預算/專案存在裝置本機，綁你的 Google Sheet，定時掃 Gmail、接收 webhook、寫入 Sheet。
- 資料分頁：`transactions`、`raw_events`、`review_queue`、`rules`、`settings`。
- 去重：發票號碼優先；其次金額＋商家正規化＋2 天內＋付款方式相容才合併；同額不同商家不合併。

## 開源參考與取捨

研究後借鑑概念、未複製程式碼：

- [arumwu/home-money-operator](https://github.com/arumwu/home-money-operator)（Apache-2.0）：財政部寄送消費資訊到 Gmail、附件去重。借流程，不用它較重的伺服器架構。
- [kylinfish/mailquill](https://github.com/kylinfish/mailquill)（MIT）：台灣銀行帳單 parser 分層與分類。借概念，改成 Apps Script 規則解析。
- [MakersCircle/moniq](https://github.com/makerscircle/moniq)（MIT）：PWA＋Google Sheets、離線殼。借同步模式；注意 iOS PWA 無背景同步，靠開啟時載入與定時觸發器補齊。
- 財政部電子發票 API 規格：需申請審查取得 appID，資格偏營業人，個人版不直接串，改用寄送消費資訊。
- Apps Script 官方文件：GmailApp、SpreadsheetApp、Web App webhook、時間觸發器；免費配額足夠個人使用（單次執行 6 分鐘等限制）。

## 部署步驟（需要你核准與操作的部分）

1. GitHub：連接 GitHub 後把本專案推上去，啟用 Pages（Settings → Pages → GitHub Actions）。在連接前，程式只在本機。
2. 建立 Google Sheet（空白即可），開啟「擴充功能 → Apps Script」，貼上 `apps-script/Code.gs` 全部內容。
3. 在 Apps Script「專案設定 → 指令碼屬性」新增 `API_TOKEN`，值用一組只有你知道的長隨機字串。不要把 token 寫進程式碼或 GitHub，也不要傳給任何人。
4. 在 Apps Script 編輯器依序執行 `setup()`（建分頁）與 `installTriggers()`（每小時掃描），授權時確認是你的帳號。
5. 部署 → 新增部署作業 → 網頁應用程式：執行身分「我」、存取權「所有人」（靠 token 驗證）。複製 `/exec` 網址。
6. 開 PWA 網址，在設定貼上 `/exec` 網址與 token，儲存。iPhone Safari 分享 → 加入主畫面。

## iOS 捷徑設定

銀行簡訊自動化（推薦）：

1. 捷徑 App → 自動化 → 新增 → 訊息 → 寄件者或內容包含消費關鍵字（例如「消費」「扣款」），選「立即執行」。
2. 動作加「取得 URL 內容」：URL 填你的 `/exec` 網址，方法 POST，標頭 `Content-Type: application/json`，主體 JSON：
   `{"token":"你的token","action":"ingest","source":"notification","text":"<捷徑輸入的訊息內容>"}`
3. 用關鍵字觸發而非銀行名稱，避免 OTP 或優惠簡訊誤觸；OTP 簡訊不要送進來。

分享版：建立一個捷徑接收分享文字，同樣 POST 上面 JSON，在銀行 App 通知長按或複製文字後分享即可。

## 電子發票載具設定

1. 到財政部電子發票整合服務平台，確認手機條碼載具已歸戶，並開啟「寄送消費資訊」到你的 Gmail。
2. 之後 Apps Script 掃 Gmail 時會解析附件（CSV/TXT），自動帶入發票號碼、商家、金額、品名。
3. 若你已合法取得官方 API 的 appID，才在指令碼屬性加 `EINVOICE_APP_ID`、`CARRIER_ID`、`CARRIER_VERIFY`；沒有就留空，程式會自動跳過。驗證碼絕對不要寫進 GitHub 或傳給別人。

## 資安說明

- Repo 內沒有 token、密碼、載具驗證碼；秘密只放在 Apps Script 指令碼屬性與你手機瀏覽器。
- Webhook 與讀取都用 POST body 驗證 token（不放 URL）；含 timestamp 與 nonce 防重放，寫入用 LockService 防併發重複。
- 商家/品名寫入 Sheet 前防公式注入；授權失敗、預授權、OTP、廣告通知不計支出。
- PWA 對所有商家/品名做 HTML 跳脫，避免惡意文字注入；Service Worker 不快取 API 回應與含 token 的請求。
- 原始通知文字會存進 `raw_events` 供核對，Sheet 請保持私人、不要公開分享。
- token 若外洩，到指令碼屬性換一組新的，舊的立即失效。

## 本機開發與測試

```bash
npm test        # 解析、去重合併、完整假資料流程
npm run build   # 產生 apps-script/Code.gs
npm run check   # 語法檢查
```

改 `src/` 後記得 `npm run build` 再把新 `Code.gs` 貼回 Apps Script。
