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

test("bank login alerts are ignored even with anti-fraud transfer text, while real transfers parse cleanly", () => {
  const login1 = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "【國泰世華】CUBE App 登入通知",
    text: "親愛的客戶您好，您於 2026/12/18 14:20 登入行動銀行（登入IP: 1.2.3.4）。防詐騙提醒：切勿聽信不明指示操作ATM、轉帳或付款，每日轉帳限額 50,000 元。",
  });
  assert.equal(login1.kind, "ignore");
  assert.equal(login1.countsAsExpense, false);

  const login2 = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "網路銀行登入成功提醒",
    text: "您已於新裝置登入網路銀行，若非本人扣款或轉帳設定請聯繫客服。",
  });
  assert.equal(login2.kind, "ignore");

  const realTransfer = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "【玉山銀行】臺幣轉帳交易結果通知",
    text: "您於 2026/12/18 透過行動銀行轉帳成功，轉出帳號：***1111，轉入帳號：***2222，轉帳金額：新臺幣 2,500 元，手續費：0 元，可用餘額：38,000 元。",
  });
  assert.equal(realTransfer.kind, "transfer");
  assert.equal(realTransfer.amount, 2500);
  assert.equal(realTransfer.paymentMethod, "bank_transfer");
  assert.match(realTransfer.merchant, /轉帳/);
  assert.equal(realTransfer.countsAsExpense, false);
  assert.equal(realTransfer.needsReview, false);
});

test("Shopee and e-commerce emails pick final paid total instead of initial/item prices", () => {
  const shopee1 = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "蝦皮購物 - 訂單付款確認通知",
    text: "訂單編號 261218XYZ 商品：無線藍牙耳機 原價 NT$1,290 NT$699 x 1 商品總金額：NT$699 運費總金額：NT$45 運費折抵：-NT$45 賣場優惠券：-NT$50 蝦幣折抵：-NT$19 總付款金額：NT$630",
  });
  assert.equal(shopee1.amount, 630);
  assert.equal(shopee1.merchant, "蝦皮購物");
  assert.equal(shopee1.countsAsExpense, true);

  const shopee2 = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "蝦皮購物訂單成立",
    text: "商品金額：$500 運費：$60 優惠券折抵：-$100 訂單總金額：$460",
  });
  assert.equal(shopee2.amount, 460);

  const shopee3 = parseEvent({
    source: "notification",
    receivedAt: at,
    text: "蝦皮購物：商品小計 $890，蝦幣折抵 -$50，實付 $840",
  });
  assert.equal(shopee3.amount, 840);

  const shopeeCrossedOut = parseEvent({
    source: "gmail",
    receivedAt: at,
    text: "蝦皮購物 保溫瓶 原價 $990 $599 優惠 -$50 $549",
  });
  assert.equal(shopeeCrossedOut.amount, 549);

  // Two different family members buying the same priced item on the same day stay separate.
  const { transactions } = processEvents([], [
    { source: "manual", occurredAt: at, merchant: "麥當勞", amount: 150, paymentMethod: "cash", member: "me" },
    { source: "manual", occurredAt: at, merchant: "麥當勞", amount: 150, paymentMethod: "cash", member: "wife" },
  ]);
  assert.equal(transactions.length, 2);
});

test("Uber/delivery ads, monthly statements, and cancelled orders are ignored; real Uber & Uber Eats receipts parse accurately", async () => {
  const { guessCategory, parseInvoiceNo } = await import("../src/core.mjs");

  // 1) Uber & Uber Eats promo ads must be ignored even though they contain "付款"/"消費"/$ amounts.
  for (const ad of [
    {
      title: "Uber 專屬乘車優惠：本週享 85 折！",
      text: "好久不見！輸入優惠序號 UBERTW80，使用 LINE Pay 或信用卡付款享單趟現折 NT$80（最高折抵 $100）。立即叫車！取消訂閱",
    },
    {
      title: "Uber Eats 週末點餐優惠",
      text: "單筆消費滿 $299 折 $60，結帳付款輸入折扣碼馬上領取免外送費優惠！unsubscribe",
    },
    {
      title: "【國泰世華】12月份信用卡電子帳單通知",
      text: "本期應繳總金額：NT$18,500，最低應繳金額：NT$1,000，繳款截止日 2026/12/28。",
    },
    {
      title: "蝦皮購物 - 訂單已取消通知",
      text: "您的訂單已取消，並未完成付款，不會向您收取 NT$450。",
    },
  ]) {
    const parsed = parseEvent({ source: "gmail", receivedAt: at, ...ad });
    assert.equal(parsed.kind, "ignore", ad.title);
    assert.equal(parsed.countsAsExpense, false, ad.title);
  }

  // 2) Real Uber ride receipt (even with "取消訂閱" in footer) parses as 交通與愛車 + bullet card last4.
  const uberRide = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "您在 Uber 的週五晚間行程收據",
    text: "感謝您搭乘 Uber。總計 NT$245.00 行程費用 NT$245.00 付款方式 Visa •••• 1234 如需取消訂閱行銷信請點此",
  });
  assert.equal(uberRide.kind, "expense");
  assert.equal(uberRide.amount, 245);
  assert.equal(uberRide.cardLast4, "1234");
  assert.equal(uberRide.merchant, "Uber");
  assert.equal(uberRide.category, "交通與愛車");

  // 3) Real Uber Eats receipt parses as 餐飲美食 (NOT 交通與愛車).
  const uberEats = parseEvent({
    source: "gmail",
    receivedAt: at,
    title: "透過 Uber Eats 訂購的訂單收據",
    text: "感謝您透過 Uber Eats 訂購。總計 NT$320 付款方式 Apple Pay •••• 5678 發票號碼：AB-87654321",
  });
  assert.equal(uberEats.kind, "expense");
  assert.equal(uberEats.amount, 320);
  assert.equal(uberEats.cardLast4, "5678");
  assert.equal(uberEats.invoiceNo, "AB87654321");
  assert.equal(uberEats.merchant, "Uber Eats");
  assert.equal(uberEats.category, "餐飲美食");

  // 4) "含稅" / "免稅" must not hijack categories into 保險與稅費, while real taxes still match.
  assert.equal(guessCategory("星巴克 (含稅)", ["拿鐵(應稅)"]), "餐飲美食");
  assert.equal(guessCategory("昇恆昌免稅店", []), "購物消費");
  assert.equal(guessCategory("房屋稅繳款", []), "保險與稅費");
  assert.equal(parseInvoiceNo("電子發票號碼 AB-12345678"), "AB12345678");
});
