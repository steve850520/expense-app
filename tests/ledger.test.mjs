import test from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORY_GROUPS, mapLegacyCategory, parseQuickEntry, convertCurrency,
  installmentInfo, recommendCards, budgetStatus, fixedExpenseAlerts, invoiceLotteryInfo,
} from "../src/ledger.mjs";
import { guessCategory } from "../src/core.mjs";

test("category groups are the agreed two-level tree", () => {
  assert.deepEqual(CATEGORY_GROUPS, {
    "固定支出": ["居住與水電", "通訊與訂閱", "保險與稅費"],
    "變動支出": ["餐飲美食", "交通與愛車", "購物消費", "休閒娛樂", "醫療保健"],
    "專案支出": ["旅遊住宿"],
    "資金流動": ["投資與繳款"],
    "收入": ["薪資獎金", "投資股息", "副業收入", "退款/回饋", "其他進帳"],
  });
});

test("legacy categories and kinds map to new categories", () => {
  assert.deepEqual(mapLegacyCategory("餐飲", "expense"),
    { mainCategory: "變動支出", subCategory: "餐飲美食", type: "expense" });
  assert.deepEqual(mapLegacyCategory("交通", "expense"),
    { mainCategory: "變動支出", subCategory: "交通與愛車", type: "expense" });
  assert.deepEqual(mapLegacyCategory("購物", "expense"),
    { mainCategory: "變動支出", subCategory: "購物消費", type: "expense" });
  assert.deepEqual(mapLegacyCategory("醫療", "expense"),
    { mainCategory: "變動支出", subCategory: "醫療保健", type: "expense" });
  assert.deepEqual(mapLegacyCategory("娛樂", "expense", "電影院"),
    { mainCategory: "變動支出", subCategory: "休閒娛樂", type: "expense" });
  assert.deepEqual(mapLegacyCategory("娛樂", "expense", "Netflix"),
    { mainCategory: "固定支出", subCategory: "通訊與訂閱", type: "expense" });
  // 生活繳費 splits by keyword.
  assert.equal(mapLegacyCategory("生活繳費", "expense", "台電電費").subCategory, "居住與水電");
  assert.equal(mapLegacyCategory("生活繳費", "expense", "中華電信").subCategory, "通訊與訂閱");
  assert.equal(mapLegacyCategory("生活繳費", "expense", "房租").mainCategory, "固定支出");
  assert.equal(mapLegacyCategory("其他", "expense", "機票").subCategory, "旅遊住宿");
  // Kinds.
  assert.deepEqual(mapLegacyCategory("其他", "income", "薪水入帳"),
    { mainCategory: "收入", subCategory: "薪資獎金", type: "income" });
  assert.equal(mapLegacyCategory("", "income", "股息").subCategory, "投資股息");
  assert.deepEqual(mapLegacyCategory("購物", "refund", "蝦皮"),
    { mainCategory: "收入", subCategory: "退款/回饋", type: "expense" });
  for (const kind of ["card_payment", "transfer", "atm_withdrawal", "atm", "topup"]) {
    assert.deepEqual(mapLegacyCategory("其他", kind),
      { mainCategory: "資金流動", subCategory: "投資與繳款", type: "fund" }, kind);
  }
  // Already-new names pass through; items array form works.
  assert.equal(mapLegacyCategory("餐飲美食", "expense").mainCategory, "變動支出");
  assert.equal(mapLegacyCategory("其他", "expense", ["牛奶"]).type, "expense");
});

test("guessCategory returns new subcategory names", () => {
  assert.equal(guessCategory("星巴克", []), "餐飲美食");
  assert.equal(guessCategory("Uber Eats", []), "餐飲美食");
  assert.equal(guessCategory("foodpanda", []), "餐飲美食");
  assert.equal(guessCategory("Uber", []), "交通與愛車");
  assert.equal(mapLegacyCategory("", "expense", "Uber Eats 麥當勞").subCategory, "餐飲美食");
  assert.equal(mapLegacyCategory("", "expense", "星巴克(含稅)").subCategory, "餐飲美食");
  assert.equal(mapLegacyCategory("", "expense", "牌照稅").subCategory, "保險與稅費");
  assert.equal(guessCategory("中華電信", []), "通訊與訂閱");
  assert.equal(guessCategory("台電", ["電費"]), "居住與水電");
  assert.equal(guessCategory("Netflix", []), "通訊與訂閱");
  assert.equal(guessCategory("全聯福利中心", []), "購物消費");
  assert.equal(guessCategory("不知名商店", []), "購物消費");
});

test("quick entry: plain, cash-prefixed, income, foreign currency", () => {
  const lunch = parseQuickEntry("午餐 150");
  assert.equal(lunch.title, "午餐");
  assert.equal(lunch.amount, 150);
  assert.equal(lunch.currency, "TWD");
  assert.equal(lunch.fxRate, 1);
  assert.equal(lunch.type, "expense");
  assert.equal(lunch.subCategory, "餐飲美食");
  assert.equal(lunch.paymentMethod, "cash");

  const chicken = parseQuickEntry("現金雞排85");
  assert.equal(chicken.title, "雞排");
  assert.equal(chicken.amount, 85);
  assert.equal(chicken.paymentMethod, "cash");
  assert.equal(chicken.subCategory, "餐飲美食");

  const salary = parseQuickEntry("薪水 50000");
  assert.equal(salary.amount, 50000);
  assert.equal(salary.type, "income");
  assert.deepEqual([salary.mainCategory, salary.subCategory], ["收入", "薪資獎金"]);

  const ramen = parseQuickEntry("日幣拉麵 1200 JPY 0.21");
  assert.equal(ramen.title, "拉麵");
  assert.equal(ramen.originalAmount, 1200);
  assert.equal(ramen.currency, "JPY");
  assert.equal(ramen.fxRate, 0.21);
  assert.equal(ramen.amount, 252);
  assert.equal(ramen.subCategory, "餐飲美食");

  const usd = parseQuickEntry("美金咖啡 5 USD 匯率32");
  assert.equal(usd.amount, 160);
  assert.equal(usd.currency, "USD");

  // Usual payment method applies unless the text names one.
  assert.equal(parseQuickEntry("午餐 150", { usualPaymentMethod: "line_pay" }).paymentMethod, "line_pay");
  assert.equal(parseQuickEntry("信用卡全聯 1,200", { usualPaymentMethod: "line_pay" }).paymentMethod, "credit_card");
  assert.equal(parseQuickEntry("房租 12000").subCategory, "居住與水電");
  assert.equal(parseQuickEntry("繳卡費 8500").type, "fund");
  assert.equal(parseQuickEntry("退款蝦皮 500").type, "refund");
  assert.equal(parseQuickEntry("Netflix 390").subCategory, "通訊與訂閱");
  // Foreign amount without a rate cannot be converted yet.
  const noFx = parseQuickEntry("拉麵 1200 JPY");
  assert.equal(noFx.amount, null);
  assert.equal(noFx.needsReview, true);
  // Card match by name / last4.
  const cards = [{ id: "c1", name: "玉山卡", last4: "1234" }];
  const byCard = parseQuickEntry("玉山卡全聯 356", { cards });
  assert.equal(parseQuickEntry("玉山卡1234 全聯 356", { cards }).amount, 356);
  assert.equal(byCard.cardId, "c1");
  assert.equal(byCard.paymentMethod, "credit_card");
});

test("convertCurrency rounds to TWD and rejects bad rates", () => {
  assert.equal(convertCurrency(1200, 0.21), 252);
  assert.equal(convertCurrency(5, 32.5), 163);
  assert.equal(convertCurrency(100, 0), null);
  assert.equal(convertCurrency("x", 1), null);
});

test("installments put the remainder in the last period", () => {
  assert.deepEqual(
    (({ currentAmount, remainingPeriods, remainingAmount }) =>
      ({ currentAmount, remainingPeriods, remainingAmount }))(installmentInfo(10000, 3, 1)),
    { currentAmount: 3333, remainingPeriods: 2, remainingAmount: 6667 });
  const last = installmentInfo(10000, 3, 3);
  assert.equal(last.currentAmount, 3334);
  assert.equal(last.remainingPeriods, 0);
  assert.equal(last.remainingAmount, 0);
  assert.equal(installmentInfo(12000, 12, 1).currentAmount, 1000);
  assert.equal(installmentInfo(999, 1, 1).currentAmount, 999);
});

test("recommendCards excludes disabled/expired and ranks by reward", () => {
  const cards = [
    { id: "a", name: "A", rates: { general: 0.01 } },
    { id: "b", name: "B", rates: { general: 0.03 }, disabled: true },
    { id: "c", name: "C", rates: { general: 0.05 }, expiry: "2026-11" },
    { id: "d", name: "D", rates: { general: 0.02 }, expiry: "2026-12" },
    { id: "e", name: "E", rates: { general: 0.04 }, expiry: "2026-12-16" },
  ];
  const ranked = recommendCards(cards, { amount: 10000, today: "2026-12-17" });
  // b disabled, c expired last month, e expired yesterday; d valid thru Dec.
  assert.deepEqual(ranked.map((r) => r.card.id), ["d", "a"]);
  assert.equal(ranked[0].reward, 200);
  assert.equal(ranked[0].capRemaining, null);
});

test("recommendCards: channel rate, overseas fee, cap", () => {
  const cards = [
    { id: "overseas", name: "海外卡", rates: { general: 0.01, overseas: 0.03 }, overseasFee: 0.015 },
    { id: "plain", name: "一般卡", rate: 0.02, overseasFee: 0.015 },
    { id: "online", name: "網購卡", rates: { general: 0.01, online: 0.05 } },
  ];
  const abroad = recommendCards(cards, { amount: 10000, overseas: true, today: "2026-12-17" });
  assert.equal(abroad[0].card.id, "overseas"); // net 1.5% beats plain net 0.5% and online general 1% (no fee set)
  const overseasCard = abroad.find((r) => r.card.id === "overseas");
  assert.equal(overseasCard.netRate, 0.015);
  assert.equal(overseasCard.reward, 150);
  assert.match(overseasCard.reason, /海外手續費/);
  const plain = abroad.find((r) => r.card.id === "plain");
  assert.equal(plain.netRate, 0.005);

  const online = recommendCards(cards, { amount: 10000, channel: "online", today: "2026-12-17" });
  assert.equal(online[0].card.id, "online");
  assert.equal(online[0].reward, 500);

  // Cap: already earned ~900 of a 1000 cap this month (30000 * 3%).
  const capped = recommendCards(
    [{ id: "x", name: "X", rate: 0.03, rewardCap: 1000 },
     { id: "y", name: "Y", rate: 0.02 }],
    { amount: 10000, monthSpendByCard: { x: 30000 }, today: "2026-12-17" });
  assert.equal(capped[0].card.id, "y"); // x capped at 100 more, y earns 200 uncapped
  const x = capped.find((r) => r.card.id === "x");
  assert.equal(x.capRemaining, 100);
  assert.equal(x.reward, 100);

  const maxed = recommendCards(
    [{ id: "x", name: "X", rate: 0.03, rewardCap: 500 }],
    { amount: 10000, monthSpendByCard: { x: 30000 }, today: "2026-12-17" });
  assert.equal(maxed[0].capRemaining, 0);
  assert.equal(maxed[0].reward, 0);
  assert.match(maxed[0].reason, /上限已滿/);
});

test("budgetStatus thresholds at 80 and 100", () => {
  assert.deepEqual(budgetStatus(500, 1000), { pct: 50, level: "green" });
  assert.deepEqual(budgetStatus(799, 1000), { pct: 79.9, level: "green" });
  assert.deepEqual(budgetStatus(800, 1000), { pct: 80, level: "yellow" });
  assert.deepEqual(budgetStatus(999, 1000), { pct: 99.9, level: "yellow" });
  assert.deepEqual(budgetStatus(1000, 1000), { pct: 100, level: "red" });
  assert.deepEqual(budgetStatus(1200, 1000), { pct: 120, level: "red" });
  assert.deepEqual(budgetStatus(500, 0), { pct: 0, level: "none" });
  assert.deepEqual(budgetStatus(500, null), { pct: 0, level: "none" });
});

test("fixedExpenseAlerts fires at +20% or more", () => {
  const alerts = fixedExpenseAlerts(
    [{ name: "房租", amount: 13200 }, { name: "電信費", amount: 599 }, { name: "保險", amount: 1200 }],
    [{ name: "房租", amount: 11000 }, { name: "電信費", amount: 599 }, { name: "保險", amount: 1001 }]);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].name, "房租");
  assert.equal(alerts[0].previousAmount, 11000);
  assert.equal(alerts[0].increasePct, 20);
  assert.deepEqual(fixedExpenseAlerts([{ name: "新項目", amount: 999 }], []), []);
});

test("invoice lottery periods, draw dates and claim deadlines", () => {
  const dec = invoiceLotteryInfo("2026-12-17");
  assert.equal(dec.current.label, "11-12月期");
  assert.equal(dec.current.rocYear, 115);
  assert.equal(dec.current.drawDate, "2027-01-25");
  assert.equal(dec.current.claimDeadline, "2027-05-05");
  assert.equal(dec.current.status, "未開獎");
  assert.equal(dec.previous.label, "9-10月期");
  assert.equal(dec.previous.status, "可領獎");
  assert.equal(dec.previous.claimDeadline, "2027-03-05");
  const jan = invoiceLotteryInfo("2027-01-25");
  assert.equal(jan.current.label, "1-2月期");
  assert.equal(jan.current.drawDate, "2027-03-25");
  assert.equal(jan.current.claimDeadline, "2027-07-05");
  assert.equal(jan.previous.label, "11-12月期");
  assert.equal(jan.previous.status, "可領獎");
  assert.equal(invoiceLotteryInfo("2027-07-05").previous.claimDeadline, "2027-11-05");
});

test("quick entry recognizes company points payment", () => {
  const tx = parseQuickEntry("公司點數 午餐 150");
  assert.equal(tx.paymentMethod, "company_points");
  assert.equal(tx.title, "午餐");
  assert.equal(tx.amount, 150);
});

test("quick entry handles numeric brand names, card last4 ambiguity, pxpay cleanup, THB/VND", () => {
  const b1 = parseQuickEntry("85度C 奶茶 45");
  assert.equal(b1.amount, 45);
  assert.equal(b1.title, "85度C 奶茶");
  assert.equal(b1.subCategory, "餐飲美食");

  const b2 = parseQuickEntry("50嵐 四季春 35");
  assert.equal(b2.amount, 35);
  assert.equal(b2.title, "50嵐 四季春");

  const b3 = parseQuickEntry("7-11 購物袋 2");
  assert.equal(b3.amount, 2);
  assert.equal(b3.title, "7-11 購物袋");

  // Single number matching a card's last4 must remain the purchase amount.
  const cards = [{ id: "c1200", name: "台新卡", last4: "1200" }];
  const onlyAmount = parseQuickEntry("聚餐 1200", { cards });
  assert.equal(onlyAmount.amount, 1200);
  assert.equal(onlyAmount.cardId, "");

  const withCard = parseQuickEntry("聚餐 150 1200", { cards });
  assert.equal(withCard.amount, 150);
  assert.equal(withCard.cardId, "c1200");
  assert.equal(withCard.cardLast4, "1200");

  const px = parseQuickEntry("雞排 85 pxpay");
  assert.equal(px.paymentMethod, "pxpay_plus");
  assert.equal(px.title, "雞排");

  const thb = parseQuickEntry("泰銖按摩 500 THB 0.95");
  assert.equal(thb.currency, "THB");
  assert.equal(thb.amount, 475);
});

test("recommendCards caps gross reward before deducting uncapped overseas fee", () => {
  const cards = [
    { id: "capped", name: "高回饋低上限卡", rates: { overseas: 0.03 }, overseasFee: 0.015, rewardCap: 600 },
    { id: "uncapped", name: "無上限海外卡", rates: { overseas: 0.025 }, overseasFee: 0.015 },
  ];
  const ranked = recommendCards(cards, { amount: 50000, overseas: true, today: "2026-12-17" });
  // capped: min(1500, 600) - 750 = -150; uncapped: 1250 - 750 = +500
  assert.equal(ranked[0].card.id, "uncapped");
  assert.equal(ranked[0].reward, 500);
  assert.equal(ranked[1].card.id, "capped");
  assert.equal(ranked[1].reward, -150);
});
