import test from "node:test";
import assert from "node:assert/strict";
import { parseEvent, processEvents, summarize, parseInvoiceAttachment } from "../src/core.mjs";

const at = "2026-12-17T04:00:00.000Z";

test("credit card notification", () => {
  const tx = parseEvent({ source: "notification", receivedAt: at, text: "信用卡消費通知：於全聯福利中心消費 NT$356，卡號末四碼1234" });
  assert.equal(tx.amount, 356);
  assert.equal(tx.paymentMethod, "credit_card");
  assert.equal(tx.cardLast4, "1234");
  assert.match(tx.merchant, /全聯/);
  assert.equal(tx.countsAsExpense, true);
});

test("LINE Pay and JKO Pay", () => {
  assert.equal(parseEvent({ source: "notification", receivedAt: at, text: "LINE Pay 付款給星巴克 $180" }).paymentMethod, "line_pay");
  assert.equal(parseEvent({ source: "notification", receivedAt: at, text: "街口支付扣款金額：NT$99，商家：全家便利商店" }).paymentMethod, "jkopay");
  assert.equal(parseEvent({ source: "notification", receivedAt: at, text: "全支付付款 NT$250，店家：全聯" }).paymentMethod, "pxpay_plus");
});

test("bank card email", () => {
  const tx = parseEvent({ source: "gmail", receivedAt: at, text: "金融卡消費通知，交易金額 1,200 元，特約商店：家樂福" });
  assert.equal(tx.amount, 1200);
  assert.equal(tx.paymentMethod, "bank_card");
});

test("ATM withdrawal and card payment are not expenses", () => {
  const atm = parseEvent({ source: "notification", receivedAt: at, text: "ATM提款 NT$3,000，帳戶餘額 20,000" });
  assert.equal(atm.kind, "atm_withdrawal");
  assert.equal(atm.countsAsExpense, false);
  const card = parseEvent({ source: "gmail", receivedAt: at, text: "信用卡自動扣繳卡費 NT$8,500 已完成" });
  assert.equal(card.kind, "card_payment");
  assert.equal(card.countsAsExpense, false);
});

test("refund is negative", () => {
  const tx = parseEvent({ source: "gmail", receivedAt: at, text: "信用卡刷退 NT$500，特約商店：蝦皮購物" });
  assert.equal(tx.kind, "refund");
  assert.equal(tx.signedAmount, -500);
});

test("cash invoice infers cash with lower confidence", () => {
  const tx = parseEvent({ source: "einvoice", receivedAt: at, occurredAt: at, amount: 85, merchant: "路邊攤", items: ["雞排"], invoiceNo: "AB12345678" });
  assert.equal(tx.paymentMethod, "cash");
  assert.equal(tx.paymentInferred, true);
});

test("three sources merge into one transaction", () => {
  const { transactions, results } = processEvents([], [
    { source: "notification", receivedAt: at, occurredAt: at, text: "信用卡於全聯福利中心消費 NT$356，末四碼1234" },
    { source: "gmail", receivedAt: at, occurredAt: at, text: "信用卡消費金額 NT$356，特約商店：全聯福利中心" },
    { source: "einvoice", receivedAt: at, occurredAt: at, amount: 356, merchant: "全聯福利中心", items: ["牛奶", "雞蛋"], invoiceNo: "CD87654321" },
  ]);
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].paymentMethod, "credit_card");
  assert.deepEqual(transactions[0].items, ["牛奶", "雞蛋"]);
  assert.deepEqual(results.map((r) => r.action), ["created", "merged", "merged"]);
});

test("same amount different merchant stays separate", () => {
  const { transactions } = processEvents([], [
    { source: "notification", receivedAt: at, occurredAt: at, text: "LINE Pay 付款給星巴克 $180" },
    { source: "notification", receivedAt: at, occurredAt: at, text: "LINE Pay 付款給全家便利商店 $180" },
  ]);
  assert.equal(transactions.length, 2);
});

test("summary excludes transfers and ATM", () => {
  const { transactions } = processEvents([], [
    { source: "notification", receivedAt: at, occurredAt: at, text: "信用卡於全聯消費 NT$300" },
    { source: "notification", receivedAt: at, occurredAt: at, text: "ATM提款 NT$3,000" },
    { source: "notification", receivedAt: at, occurredAt: at, text: "轉帳 NT$5,000" },
  ]);
  const summary = summarize(transactions, "2026-12");
  assert.equal(summary.total, 300);
  assert.equal(summary.count, 1);
});

test("invoice attachment text rows", () => {
  const rows = parseInvoiceAttachment("2026/12/17,AB12345678,全聯福利中心,356,牛奶\n2026/12/17,CD87654321,星巴克,180,拿鐵");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].invoiceNo, "AB12345678");
  assert.equal(rows[0].amount, 356);
  assert.equal(rows[1].merchant, "星巴克");
});

test("low confidence goes to review", () => {
  const { results } = processEvents([], [{ source: "manual", receivedAt: at, text: "現金買東西" }]);
  assert.equal(results[0].action, "review");
});

test("mobile payment top-up is not an expense yet", () => {
  const tx = parseEvent({ source: "notification", receivedAt: at, text: "LINE Pay 儲值 NT$1,000 完成" });
  assert.equal(tx.kind, "topup");
  assert.equal(tx.countsAsExpense, false);
});

test("failed, preauth, OTP and ads are not expenses", () => {
  for (const text of [
    "信用卡授權失敗 NT$999，餘額不足",
    "飯店預授權 NT$5,000",
    "3D驗證碼通知，交易金額 NT$1,280",
    "信用卡最高回饋 NT$1,000 優惠活動",
  ]) {
    const tx = parseEvent({ source: "gmail", receivedAt: at, text });
    assert.equal(tx.countsAsExpense, false, text);
  }
});

test("amount ignores balance, invoice tax id is not an amount, Taipei day", async () => {
  const { parseAmount, taipeiDay, isSameTransaction, toIsoDate } = await import("../src/core.mjs");
  assert.equal(parseAmount("餘額 NT$20,000 消費 NT$356"), 356);
  assert.equal(parseInvoiceAttachment("2026/12/17,AB12345678,全聯,12345678,356,牛奶")[0].amount, 356);
  assert.equal(taipeiDay("2026-12-16T17:00:00Z"), "2026-12-17");
  assert.equal(isSameTransaction(
    { invoiceNo: "AB12345678", amount: 100 }, { invoiceNo: "AB12345678", amount: 101 }), true);
  // Short merchant collision guards
  assert.equal(isSameTransaction(
    { merchant: "全家", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" },
    { merchant: "全家便利商店", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" }
  ), true);
  assert.equal(isSameTransaction(
    { merchant: "全家", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" },
    { merchant: "全家福鞋業", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" }
  ), false);
  assert.equal(isSameTransaction(
    { merchant: "餐", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" },
    { merchant: "麥當勞餐廳", amount: 100, kind: "expense", occurredAt: at, paymentMethod: "cash" }
  ), false);
  // ROC date & MOF object normalization
  assert.equal(toIsoDate("115/12/17", "").slice(0, 10), "2026-12-17");
  assert.equal(toIsoDate({ year: 115, month: 12, date: 17 }, "").slice(0, 10), "2026-12-17");
});
