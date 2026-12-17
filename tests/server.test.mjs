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
  assert.equal(headers.length, 31);
  assert.deepEqual(headers.slice(0, 18), OLD_HEADERS);
  assert.deepEqual(headers.slice(18), ["main_category", "subcategory", "project", "note",
    "currency", "original_amount", "fx_rate", "card_id", "is_fixed",
    "installment_total", "installment_periods", "installment_index", "tx_type"]);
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
