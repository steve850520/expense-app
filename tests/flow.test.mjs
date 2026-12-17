import test from "node:test";
import assert from "node:assert/strict";
import { processEvents, summarize, parseInvoiceAttachment } from "../src/core.mjs";

// Simulates one full day through the same pipeline Apps Script uses:
// shortcut notification + Gmail + invoice digest + cash fallback.
test("full fake day flow", () => {
  const day = "2026-12-17T03:00:00.000Z";
  const invoiceRows = parseInvoiceAttachment(
    "2026/12/17,AB12345678,全聯福利中心,356,牛奶\n2026/12/17,EF11112222,雞排攤,85,雞排"
  ).map((row) => ({ ...row, receivedAt: day, occurredAt: day }));

  const { transactions } = processEvents([], [
    { source: "notification", receivedAt: day, occurredAt: day, text: "信用卡於全聯福利中心消費 NT$356，末四碼1234" },
    { source: "gmail", receivedAt: day, occurredAt: day, text: "LINE Pay 付款通知，商家：星巴克，金額 NT$180" },
    ...invoiceRows,
    { source: "manual", receivedAt: day, occurredAt: day, text: "現金停車費 60元", paymentMethod: "cash" },
    { source: "notification", receivedAt: day, occurredAt: day, text: "ATM提款 NT$3,000" },
    { source: "gmail", receivedAt: day, occurredAt: day, text: "信用卡自動扣繳卡費 NT$8,500" },
  ]);

  const expenses = transactions.filter((tx) => tx.countsAsExpense);
  assert.equal(expenses.length, 4); // 全聯 merged, 星巴克, 雞排現金, 停車現金
  const summary = summarize(transactions, "2026-12");
  assert.equal(summary.total, 356 + 180 + 85 + 60);
  assert.equal(summary.byPayment["信用卡"], 356);
  assert.equal(summary.byPayment["LINE Pay"], 180);
  assert.equal(summary.byPayment["現金"], 145);
});
