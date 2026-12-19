import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Run the exact Apps Script bundle (core + ledger + server, exports
// stripped like scripts/build-apps-script.mjs) against fake Sheets.
class FakeSheet {
  constructor(rows = []) { this.rows = rows.map((r) => [...r]); this.maxCols = 26; }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(_after, count) { this.maxCols += count; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => r.length)); }
  setFrozenRows() {}
  appendRow(row) { this.rows.push([...row]); }
  deleteRow(row) { this.rows.splice(row - 1, 1); }
  getDataRange() {
    const rows = this.rows;
    return { getValues: () => rows.map((r) => [...r]) };
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    const sheet = this;
    return {
      getValues() {
        return Array.from({ length: numRows }, (_, i) =>
          Array.from({ length: numCols }, (_, j) => (sheet.rows[row - 1 + i] || [])[col - 1 + j] ?? ""));
      },
      setValues(values) {
        values.forEach((valuesRow, i) => {
          while (sheet.rows.length < row + i) sheet.rows.push([]);
          valuesRow.forEach((value, j) => { sheet.rows[row - 1 + i][col - 1 + j] = value; });
        });
      },
    };
  }
}

const OLD_HEADERS = ["id", "occurred_at", "amount", "signed_amount", "merchant", "items",
  "category", "payment_method", "card_last4", "invoice_no", "kind", "counts_as_expense",
  "confidence", "needs_review", "sources", "fingerprint", "created_at", "updated_at"];

function loadBackend() {
  const sheets = {
    transactions: new FakeSheet([
      OLD_HEADERS,
      ["legacy-1", "2026-12-01T04:00:00.000Z", 180, 180, "星巴克", "拿鐵", "餐飲",
        "line_pay", "", "", "expense", "TRUE", 0.9, "FALSE", "gmail", "fp1",
        "2026-12-01T04:00:00.000Z", "2026-12-01T04:00:00.000Z"],
    ]),
  };
  let uuid = 0;
  const context = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name) => sheets[name] || null,
        insertSheet: (name) => (sheets[name] = new FakeSheet()),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => (k === "API_TOKEN" ? "secret" : "") }),
    },
    ContentService: {
      MimeType: { JSON: "json" },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => `uuid-${++uuid}`,
      formatDate: (_d, _tz, fmt) => (fmt === "yyyy-MM" ? "2026-12" : "2026/12/17"),
    },
    GmailApp: { search: () => [] },
    UrlFetchApp: { fetch: () => ({ getContentText: () => "{}" }) },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyHours: () => ({ create() {} }) }) }) },
  };
  vm.createContext(context);
  const bundle = ["core.mjs", "ledger.mjs"]
    .map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/^export\s+/gm, ""))
    .join("\n") + readFileSync(new URL("../src/server.gs.js", import.meta.url), "utf8");
  vm.runInContext(bundle, context);
  const post = (body) => JSON.parse(context.doPost({
    postData: { contents: JSON.stringify({ token: "secret", ...body }) },
  }).text);
  return { context, sheets, post };
}

test("setup appends new headers to an existing sheet without moving data", () => {
  const { context, sheets, post } = loadBackend();
  context.setup();
  const headers = sheets.transactions.rows[0];
  assert.equal(headers.length, 32);
  assert.deepEqual(headers.slice(0, 18), OLD_HEADERS);
  assert.deepEqual(headers.slice(18), ["main_category", "subcategory", "project", "note",
    "currency", "original_amount", "fx_rate", "card_id", "is_fixed",
    "installment_total", "installment_periods", "installment_index", "tx_type", "member"]);
  assert.equal(sheets.transactions.rows[1][4], "星巴克");

  // Legacy row reads back with derived new categories.
  const listed = post({ action: "list", month: "2026-12" });
  assert.equal(listed.ok, true);
  const legacy = listed.transactions.find((tx) => tx.id === "legacy-1");
  assert.equal(legacy.mainCategory, "變動支出");
  assert.equal(legacy.subCategory, "餐飲美食");
  assert.equal(legacy.category, "餐飲美食");
  assert.equal(legacy.txType, "expense");
  assert.equal(legacy.currency, "TWD");
});

test("upsert insert/update/delete with type sign rules", () => {
  const { context, post } = loadBackend();
  context.setup();

  const salary = post({ action: "upsert", transaction: {
    title: "薪水", amount: 50000, type: "income", mainCategory: "收入",
    subCategory: "薪資獎金", occurredAt: "2026-12-05", paymentMethod: "bank_transfer",
  } });
  assert.equal(salary.ok, true);
  assert.equal(salary.created, true);
  assert.equal(salary.transaction.countsAsExpense, false);
  assert.equal(salary.transaction.signedAmount, 50000);

  const refund = post({ action: "upsert", transaction: {
    id: "refund-1", merchant: "蝦皮", amount: 500, type: "refund",
    subCategory: "退款/回饋", occurredAt: "2026-12-06",
  } });
  assert.equal(refund.transaction.countsAsExpense, true);
  assert.equal(refund.transaction.signedAmount, -500);
  assert.equal(refund.transaction.txType, "refund");

  const fund = post({ action: "upsert", transaction: {
    merchant: "繳卡費", amount: 8500, type: "fund", subCategory: "投資與繳款",
    occurredAt: "2026-12-07",
  } });
  assert.equal(fund.transaction.countsAsExpense, false);

  const foreign = post({ action: "upsert", transaction: {
    merchant: "拉麵", originalAmount: 1200, currency: "JPY", fxRate: 0.21,
    subCategory: "餐飲美食", project: "東京", occurredAt: "2026-12-08",
  } });
  assert.equal(foreign.transaction.amount, 252);
  assert.equal(foreign.transaction.project, "東京");

  // Update by id keeps one row and applies the patch.
  const updated = post({ action: "upsert", transaction: { id: "refund-1", amount: 450, note: "部分退款" } });
  assert.equal(updated.created, false);
  assert.equal(updated.transaction.amount, 450);
  assert.equal(updated.transaction.signedAmount, -450);
  assert.equal(updated.transaction.merchant, "蝦皮");
  assert.equal(updated.transaction.note, "部分退款");

  assert.equal(post({ action: "upsert", transaction: { merchant: "沒金額" } }).ok, false);

  // Changing type on update syncs kind/counts/sign.
  const retyped = post({ action: "upsert", transaction: {
    id: salary.transaction.id, type: "expense", subCategory: "餐飲美食", amount: 300,
  } });
  assert.equal(retyped.transaction.kind, "expense");
  assert.equal(retyped.transaction.countsAsExpense, true);

  const before = post({ action: "list" }).transactions.length;
  assert.equal(post({ action: "delete", id: "refund-1" }).ok, true);
  assert.equal(post({ action: "list" }).transactions.length, before - 1);
  assert.equal(post({ action: "delete", id: "refund-1" }).ok, false);
});

test("settings round-trip, including >40000 char chunking", () => {
  const { context, sheets, post } = loadBackend();
  context.setup();
  assert.deepEqual(post({ action: "getSettings" }).settings, {});

  const small = { budgets: { "餐飲美食": 8000 }, cards: [{ id: "c1" }] };
  assert.equal(post({ action: "saveSettings", settings: small }).chunks, 1);
  assert.deepEqual(post({ action: "getSettings" }).settings, small);

  const big = { blob: "x".repeat(90000), budgets: { "餐飲美食": 8000 } };
  const saved = post({ action: "saveSettings", settings: big });
  assert.equal(saved.ok, true);
  assert.equal(saved.chunks, 3);
  assert.deepEqual(post({ action: "getSettings" }).settings, big);
  const keys = sheets.settings.rows.slice(1).map((r) => r[0]);
  assert.deepEqual(keys.sort(), ["ledger_settings_1", "ledger_settings_2", "ledger_settings_3"]);

  // Shrinking back removes stale chunks.
  post({ action: "saveSettings", settings: small });
  assert.deepEqual(sheets.settings.rows.slice(1).map((r) => r[0]), ["ledger_settings"]);
  assert.deepEqual(post({ action: "getSettings" }).settings, small);
});

test("manual structured + quick text, confirm, unauthorized", () => {
  const { context, post } = loadBackend();
  context.setup();

  const structured = post({ action: "manual", transaction: {
    merchant: "雞排", amount: 85, subCategory: "餐飲美食", paymentMethod: "cash",
  } });
  assert.equal(structured.ok, true);
  assert.equal(structured.transaction.amount, 85);

  const quick = post({ action: "manual", text: "現金停車費60" });
  assert.equal(quick.results[0].amount, 60);
  assert.equal(quick.results[0].subCategory, "交通與愛車");

  const confirmed = post({ action: "confirm", id: "legacy-1", amount: 200, subCategory: "餐飲美食" });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.transaction.amount, 200);
  assert.equal(confirmed.transaction.needsReview, false);

  const denied = JSON.parse(context.doPost({
    postData: { contents: JSON.stringify({ token: "wrong", action: "list" }) },
  }).text);
  assert.equal(denied.ok, false);
});

test("same-batch merge deduplicates writes, cross-run einvoice merges with card, leading-zero last4, review_queue resolves", () => {
  const { context, sheets, post } = loadBackend();
  context.setup();

  // Add a custom rule to the rules sheet.
  sheets.rules.appendRow(["路易莎", "餐飲美食", "信用卡"]);

  // 1) Cross-run merge: first an e-invoice (inferred cash), then a credit card notification with leading-zero last4 "0123".
  context.ingest_([
    { source: "einvoice", externalId: "inv:AB99887766", invoiceNo: "AB99887766", occurredAt: "2026-12-10T03:00:00Z", amount: 356, merchant: "全聯福利中心", items: ["鮮奶"] },
  ]);
  const countAfterInv = sheets.transactions.getLastRow();
  context.ingest_([
    { source: "notification", externalId: "notif:1", occurredAt: "2026-12-10T03:01:00Z", text: "信用卡於全聯福利中心消費 NT$356，末四碼0123" },
  ]);
  assert.equal(sheets.transactions.getLastRow(), countAfterInv, "card notice should merge into existing einvoice row");
  const merged = post({ action: "list", month: "2026-12" }).transactions.find((t) => t.invoiceNo === "AB99887766");
  assert.equal(merged.paymentMethod, "credit_card");
  assert.equal(merged.cardLast4, "0123");

  // 2) Same-batch merge of two brand-new events writes only 1 new row, not 2.
  const beforeBatch = sheets.transactions.getLastRow();
  const batchRes = context.ingest_([
    { source: "notification", externalId: "notif:2", occurredAt: "2026-12-11T05:00:00Z", text: "信用卡於路易莎消費 NT$125，末四碼0456" },
    { source: "einvoice", externalId: "inv:CD11223344", invoiceNo: "CD11223344", occurredAt: "2026-12-11T05:02:00Z", amount: 125, merchant: "路易莎咖啡", items: ["莊園拿鐵"] },
  ]);
  assert.equal(sheets.transactions.getLastRow(), beforeBatch + 1, "same-batch merge must only write 1 row");
  assert.equal(batchRes[0].id, batchRes[1].id);

  // 3) Low-confidence item enters review_queue and gets resolved_at set upon confirm.
  const lowRes = post({ action: "ingest", externalId: "notif:low1", text: "不知名通知" });
  const lowId = lowRes.results[0].id;
  const rqBefore = sheets.review_queue.rows.find((r) => r[1] === lowId);
  assert.ok(rqBefore && !rqBefore[4], "review_queue row should be unresolved initially");
  const conf = post({ action: "confirm", id: lowId, amount: 99, merchant: "補齊商店" });
  assert.equal(conf.ok, true);
  const rqAfter = sheets.review_queue.rows.find((r) => r[1] === lowId);
  assert.ok(rqAfter && rqAfter[4], "review_queue row should have resolved_at set after confirm");

  // 4) batchUpsert and batchDelete handle multiple items in a single lock/request.
  const bUp = post({
    action: "batchUpsert",
    transactions: [
      { id: "b-1", merchant: "早餐", amount: 65, subCategory: "餐飲美食", occurredAt: "2026-12-12" },
      { id: "b-2", merchant: "捷運", amount: 35, subCategory: "交通與愛車", occurredAt: "2026-12-12" },
    ],
  });
  assert.equal(bUp.ok, true);
  assert.equal(bUp.count, 2);

  const bUpdate = post({
    action: "batchUpsert",
    transactions: [
      { id: "b-1", merchant: "早餐", amount: 75, subCategory: "餐飲美食", project: "台北" },
      { id: "b-2", merchant: "捷運", amount: 35, subCategory: "交通與愛車", project: "台北" },
    ],
  });
  assert.equal(bUpdate.count, 2);
  const afterBatchList = post({ action: "list", month: "2026-12" }).transactions;
  assert.equal(afterBatchList.find((t) => t.id === "b-1").amount, 75);
  assert.equal(afterBatchList.find((t) => t.id === "b-2").project, "台北");

  const bDel = post({ action: "batchDelete", ids: ["b-1", "b-2"] });
  assert.equal(bDel.ok, true);
  assert.equal(bDel.count, 2);
  const afterDelList = post({ action: "list", month: "2026-12" }).transactions;
  assert.equal(afterDelList.some((t) => t.id === "b-1" || t.id === "b-2"), false);

  // 5) Bank login alerts and amountless Gmail notices are recorded in raw_events as ignored
  // and NEVER added to transactions or review_queue; real transfer emails ARE added cleanly.
  const txCountBeforeMail = sheets.transactions.getLastRow();
  const mailRes = context.ingest_([
    {
      source: "gmail",
      externalId: "gmail:login-1",
      title: "【台新銀行】行動銀行登入通知",
      text: "您於 12/18 登入行動銀行，防詐騙提醒：切勿依他人指示轉帳或扣款。",
    },
    {
      source: "gmail",
      externalId: "gmail:notice-2",
      title: "銀行服務條款更新通知",
      text: "本行將於下月更新轉帳與刷卡約定條款。",
    },
    {
      source: "gmail",
      externalId: "gmail:transfer-3",
      title: "臺幣轉帳交易通知",
      text: "您已完成轉帳成功，轉入帳號：***9876，轉帳金額：新臺幣 1,800 元。",
    },
  ]);
  assert.equal(mailRes[0].action, "ignored");
  assert.equal(mailRes[1].action, "ignored");
  assert.equal(mailRes[2].action, "created");
  assert.equal(mailRes[2].amount, 1800);
  assert.equal(sheets.transactions.getLastRow(), txCountBeforeMail + 1, "only real transfer should be written to transactions");

  // 6) Combined list+settings in 1 request, and batch Gmail scan skipping old messages & login subjects.
  post({ action: "saveSettings", settings: { usualPayment: "line_pay" } });
  const combined = post({ action: "list", includeSettings: true });
  assert.equal(combined.hasSettings, true);
  assert.equal(combined.settings.usualPayment, "line_pay");

  let bodyFetchedForOld = false;
  let bodyFetchedForLogin = false;
  context.GmailApp.search = () => [{}];
  context.GmailApp.getMessagesForThreads = () => [[
    {
      getId: () => "old-msg-1",
      getDate: () => new Date(Date.now() - 30 * 86400000), // 30 days old in same thread
      getSubject: () => "信用卡消費通知",
      getAttachments: () => { bodyFetchedForOld = true; return []; },
      getPlainBody: () => { bodyFetchedForOld = true; return "信用卡於星巴克消費 NT$150"; },
    },
    {
      getId: () => "login-msg-2",
      getDate: () => new Date(),
      getSubject: () => "【玉山銀行】行動銀行登入通知",
      getAttachments: () => { bodyFetchedForLogin = true; return []; },
      getPlainBody: () => { bodyFetchedForLogin = true; return "登入成功"; },
    },
    {
      getId: () => "fresh-msg-3",
      getDate: () => new Date(),
      getSubject: () => "信用卡消費通知",
      getAttachments: () => [],
      getPlainBody: () => "信用卡於麥當勞消費 NT$169，末四碼5566",
    },
  ]];
  const syncOut = post({ action: "sync", days: 2, includeList: true });
  assert.equal(bodyFetchedForOld, false, "must skip fetching MIME body for old messages in thread");
  assert.equal(bodyFetchedForLogin, false, "must skip fetching MIME body for login subject");
  assert.equal(syncOut.changed, 1);
  assert.ok(Array.isArray(syncOut.transactions) && syncOut.transactions.some((t) => t.amount === 169));

  // 7) Multi-member family attribution: forwarded email, supplementary card last4, and ingestBatch by member name.
  post({
    action: "saveSettings",
    settings: {
      defaultMember: "m-me",
      members: [
        { id: "m-me", name: "我", email: "me@gmail.com" },
        { id: "m-wife", name: "老婆", email: "wife@gmail.com" },
      ],
      cards: [
        { id: "c-supp", name: "老婆附卡", last4: "7788", member: "m-wife" },
      ],
    },
  });

  // Forwarded email from wife@gmail.com + supplementary card swipe (7788) + main owner fallback
  const famIngest = context.ingest_([
    { source: "gmail", externalId: "fam:1", recipientHint: "wife@gmail.com", text: "LINE Pay 付款給星巴克 NT$145" },
    { source: "notification", externalId: "fam:2", text: "信用卡於康是美消費 NT$490，末四碼7788" },
    { source: "notification", externalId: "fam:3", text: "信用卡於加油站消費 NT$1,100，末四碼9999" },
  ]);
  assert.equal(famIngest[0].member, "m-wife");
  assert.equal(famIngest[1].member, "m-wife");
  assert.equal(famIngest[2].member, "m-me");

  // Family member's standalone Gmail script calling ingestBatch with plain Chinese member name "老婆"
  const batchIngest = post({
    action: "ingestBatch",
    member: "老婆",
    inputs: [
      { externalId: "wife-gmail:10", source: "gmail", title: "全支付扣款通知", text: "全支付於全聯消費 NT$320" },
    ],
  });
  assert.equal(batchIngest.ok, true);
  assert.equal(batchIngest.results[0].member, "m-wife");
  assert.equal(batchIngest.results[0].amount, 320);

  // 8) Query-parameter token (?token=...) & MUSE unauthorized diagnostic flags (hasQueryToken / hasBodyToken)
  const queryAuthOk = JSON.parse(context.doPost({
    parameter: { token: " secret\n", member: "老婆" },
    postData: {
      contents: JSON.stringify({
        inputs: [
          { source: "einvoice", externalId: "inv:ZZ12345678", invoiceNo: "ZZ12345678", occurredAt: "2026-12-19", amount: 210, merchant: "屈臣氏", items: ["化妝棉"] },
        ],
      }),
    },
  }).text);
  assert.equal(queryAuthOk.ok, true);
  assert.equal(queryAuthOk.results[0].member, "m-wife");
  assert.equal(queryAuthOk.results[0].amount, 210);

  const queryAuthBad = JSON.parse(context.doPost({
    parameter: { token: "wrong-query-token" },
    postData: { contents: JSON.stringify({ action: "list" }) },
  }).text);
  assert.equal(queryAuthBad.ok, false);
  assert.equal(queryAuthBad.error, "unauthorized");
  assert.equal(queryAuthBad.hasQueryToken, true);
  assert.equal(queryAuthBad.hasBodyToken, false);
});
