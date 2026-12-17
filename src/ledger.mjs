// Pure ledger logic: categories, quick entry, currency, installments,
// card recommendation, budgets. No imports and no Node/browser/Apps Script
// APIs, so it works in the browser, in Node tests, and embedded into
// Apps Script by scripts/build-apps-script.mjs (exports stripped there).

export const CATEGORY_GROUPS = {
  "固定支出": ["居住與水電", "通訊與訂閱", "保險與稅費"],
  "變動支出": ["餐飲美食", "交通與愛車", "購物消費", "休閒娛樂", "醫療保健"],
  "專案支出": ["旅遊住宿"],
  "資金流動": ["投資與繳款"],
  "收入": ["薪資獎金", "投資股息", "副業收入", "退款/回饋", "其他進帳"],
};

// subCategory -> mainCategory, derived from CATEGORY_GROUPS.
export const SUB_TO_MAIN = {};
for (const [main, subs] of Object.entries(CATEGORY_GROUPS)) {
  for (const sub of subs) SUB_TO_MAIN[sub] = main;
}

const LEGACY_CATEGORY = {
  "餐飲": "餐飲美食",
  "交通": "交通與愛車",
  "購物": "購物消費",
  "醫療": "醫療保健",
  "娛樂": "休閒娛樂",
  // "生活繳費" and "其他" are resolved by keyword below.
};

// Keyword rules, most specific first: [subCategory, type, pattern].
// type is expense | income | fund here (refund is handled separately).
const LEDGER_RULES = [
  ["薪資獎金", "income", /薪水|薪資|獎金|年終|salary|bonus/i],
  ["投資股息", "income", /股息|配息|股利|利息|dividend/i],
  ["副業收入", "income", /副業|接案|兼職|外快|稿費|分潤/],
  ["其他進帳", "income", /紅包|中獎|獎學金|補助|退稅/],
  ["投資與繳款", "fund", /繳卡費|信用卡.*(繳款|還款|扣繳)|卡費|股票|基金|證券|投資|儲值|加值|提款|轉帳|匯款|繳貸款|還貸款/],
  ["旅遊住宿", "expense", /機票|飯店|旅館|酒店|住宿|民宿|旅遊|旅行|agoda|booking\.com|airbnb|expedia/i],
  ["保險與稅費", "expense", /保險|保費|健保|勞保|稅|牌照稅|燃料稅|所得稅/],
  ["通訊與訂閱", "expense", /電信|中華電信|台灣大哥大|遠傳|亞太|手機費|電話費|網路費|寬頻|光纖|訂閱|netflix|spotify|youtube|disney|icloud|google one|chatgpt|會員費/i],
  ["居住與水電", "expense", /房租|租金|管理費|電費|水費|瓦斯|水電|台電|自來水/],
  ["餐飲美食", "expense", /午餐|晚餐|早餐|宵夜|餐廳|餐飲|便當|雞排|拉麵|麵|飯|咖啡|飲料|手搖|奶茶|星巴克|麥當勞|肯德基|超商|便利商店|7-?eleven|全家|萊爾富|小吃|火鍋|燒烤|壽司|披薩|漢堡|food|cafe|restaurant/i],
  ["交通與愛車", "expense", /捷運|公車|計程車|uber|加油|油錢|停車|高鐵|台鐵|火車|悠遊卡|一卡通|過路費|etc|修車|保養|輪胎/i],
  ["醫療保健", "expense", /藥局|診所|醫院|牙醫|看醫生|掛號|保健|維他命|眼鏡|醫療|復健/i],
  ["休閒娛樂", "expense", /電影|遊戲|steam|演唱會|展覽|ktv|唱歌|玩具|書|漫畫|娛樂/i],
  ["購物消費", "expense", /蝦皮|momo|pchome|百貨|超市|全聯|家樂福|大潤發|costco|好市多|衣服|鞋|包包|購物|買/i],
];

function ledgerText(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(" ");
  if (value && typeof value === "object") {
    return [value.merchant, value.title, value.name, ledgerText(value.items), value.note]
      .filter(Boolean).join(" ");
  }
  return String(value == null ? "" : value);
}

function ledgerNum(value) {
  const n = Number(String(value == null ? "" : value).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function ledgerRound2(n) {
  return Math.round(n * 100) / 100;
}

// Map an old category / kind onto the new two-level categories.
// Third arg may be a merchant string, an items array, or {merchant, items}.
// Returns { mainCategory, subCategory, type: 'expense'|'income'|'fund' }.
// Note: a refund returns type 'expense' (it nets against spending and
// countsAsExpense) while displaying under 收入/退款/回饋; the backend
// stores tx_type 'refund' for it so the sign is preserved.
export function mapLegacyCategory(category, kind, merchantOrItems) {
  const cat = String(category || "").trim();
  const k = String(kind || "").trim().toLowerCase();
  const haystack = `${cat} ${ledgerText(merchantOrItems)}`;

  if (k === "refund" || cat === "退款/回饋") {
    return { mainCategory: "收入", subCategory: "退款/回饋", type: "expense" };
  }
  if (["card_payment", "transfer", "atm", "atm_withdrawal", "topup",
       "failed", "hold", "otp", "ignore"].includes(k)) {
    return { mainCategory: "資金流動", subCategory: "投資與繳款", type: "fund" };
  }
  if (SUB_TO_MAIN[cat]) {
    const mainCategory = SUB_TO_MAIN[cat];
    const type = mainCategory === "收入" ? "income"
      : mainCategory === "資金流動" ? "fund" : "expense";
    return { mainCategory, subCategory: cat, type };
  }
  if (k === "income") {
    for (const [sub, type, pattern] of LEDGER_RULES) {
      if (type === "income" && pattern.test(haystack)) {
        return { mainCategory: "收入", subCategory: sub, type: "income" };
      }
    }
    return { mainCategory: "收入", subCategory: "其他進帳", type: "income" };
  }
  if (LEGACY_CATEGORY[cat]) {
    // 娛樂 that is really a subscription (Netflix/Spotify…) is fixed spend.
    if (cat === "娛樂" && /netflix|spotify|youtube|disney|訂閱/i.test(haystack)) {
      return { mainCategory: "固定支出", subCategory: "通訊與訂閱", type: "expense" };
    }
    const subCategory = LEGACY_CATEGORY[cat];
    return { mainCategory: SUB_TO_MAIN[subCategory], subCategory, type: "expense" };
  }
  // 生活繳費 / 其他 / unknown: decide by keyword, else generic shopping.
  for (const [sub, type, pattern] of LEDGER_RULES) {
    if (pattern.test(haystack)) {
      return { mainCategory: SUB_TO_MAIN[sub], subCategory: sub, type };
    }
  }
  if (cat === "生活繳費") {
    return { mainCategory: "固定支出", subCategory: "居住與水電", type: "expense" };
  }
  return { mainCategory: "變動支出", subCategory: "購物消費", type: "expense" };
}

export function convertCurrency(originalAmount, fxRate) {
  const amount = ledgerNum(originalAmount);
  const rate = ledgerNum(fxRate);
  if (amount == null || rate == null || rate <= 0) return null;
  return Math.round(amount * rate);
}

// 1-based index. Remainder goes to the last period, e.g. 10000/3 =
// 3333, 3333, 3334. remaining* describe what is left AFTER this period.
export function installmentInfo(total, periods, index) {
  const totalAmount = Math.round(ledgerNum(total) || 0);
  const count = Math.max(1, Math.floor(ledgerNum(periods) || 1));
  const current = Math.min(count, Math.max(1, Math.floor(ledgerNum(index) || 1)));
  const base = Math.floor(totalAmount / count);
  const currentAmount = current === count ? totalAmount - base * (count - 1) : base;
  const paidThroughCurrent = current === count ? totalAmount : base * current;
  return {
    currentAmount,
    periodAmount: currentAmount,
    remainingPeriods: count - current,
    remainingAmount: totalAmount - paidThroughCurrent,
    total: totalAmount,
    periods: count,
    index: current,
  };
}

const CURRENCY_WORDS = [
  ["JPY", /日幣|日圓|日元|円|jpy|yen/i],
  ["USD", /美金|美元|usd/i],
  ["EUR", /歐元|eur/i],
  ["KRW", /韓元|韓幣|krw/i],
  ["CNY", /人民幣|cny|rmb/i],
  ["HKD", /港幣|港元|hkd/i],
  ["GBP", /英鎊|gbp/i],
  ["TWD", /台幣|新台幣|twd|nt\$/i],
];

const QUICK_PAYMENT = [
  ["line_pay", /line\s*pay|linepay/i],
  ["jkopay", /街口|jko\s*pay/i],
  ["pxpay_plus", /全支付|pxpay/i],
  ["easycard", /悠遊卡|easycard/i],
  ["ipas", /一卡通|i\s*pass/i],
  ["credit_card", /信用卡|刷卡|credit\s*card/i],
  ["bank_card", /金融卡|簽帳金融|debit/i],
  ["bank_transfer", /轉帳|匯款/i],
  ["company_points", /公司點數/],
  ["cash", /現金|cash/i],
];

// Parse one-line quick entries such as:
//   「午餐 150」「現金雞排85」「薪水 50000」「日幣拉麵 1200 JPY 0.21」
// opts: { usualPaymentMethod, cards?: [{id, name, last4}] }
// A foreign amount without an fx rate returns amount: null (needsReview).
export function parseQuickEntry(text, opts) {
  const options = opts || {};
  let rest = String(text || "")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ",")
    .trim();

  let note = "";
  const noteMatch = rest.match(/(?:備註|note)[:：]\s*(.+)$/i) || rest.match(/#\s*(\S.*)$/);
  if (noteMatch) {
    note = noteMatch[1].trim();
    rest = rest.slice(0, noteMatch.index).trim();
  }

  // Explicit fx rate: 匯率0.21 / @0.21 / x32
  let fxRate = null;
  const fxMatch = rest.match(/(?:匯率|fx|rate|@|×|(?:^|\s)x(?=\s*[0-9]))\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (fxMatch) {
    fxRate = Number(fxMatch[1]);
    rest = (rest.slice(0, fxMatch.index) + " " + rest.slice(fxMatch.index + fxMatch[0].length)).trim();
  }

  let currency = "TWD";
  for (const [code, pattern] of CURRENCY_WORDS) {
    if (pattern.test(rest)) { currency = code; break; }
  }

  // Strip matched card name/last4 first so 1234 is not read as the amount.
  let cardId = "", cardLast4 = "";
  for (const card of options.cards || []) {
    const name = card && (card.name || card.label);
    const last4 = card && String(card.last4 || card.cardLast4 || "");
    if ((name && rest.includes(name)) || (last4 && rest.includes(last4))) {
      cardId = card.id || ""; cardLast4 = last4;
      if (name) rest = rest.split(name).join(" ");
      if (last4) rest = rest.split(last4).join(" ");
      break;
    }
  }

  // Numbers left in the text, with positions.
  const numbers = [...rest.matchAll(/[0-9][0-9,]*(?:\.[0-9]+)?/g)]
    .map((m) => ({ raw: m[0], value: Number(m[0].replace(/,/g, "")), index: m.index }));

  let originalAmount = null;
  if (numbers.length) {
    if (currency !== "TWD" && fxRate == null && numbers.length >= 2) {
      // 「1200 JPY 0.21」/「USD 50 32」: first number is the amount,
      // the trailing one is the fx rate.
      originalAmount = numbers[0].value;
      fxRate = numbers[numbers.length - 1].value;
      numbers.splice(numbers.length - 1, 1);
      numbers.splice(0, 1);
    } else {
      // Prefer the largest / last plausible amount; drop it from the title.
      const pick = numbers.reduce((a, b) => (b.value >= a.value ? b : a));
      originalAmount = pick.value;
      numbers.splice(numbers.indexOf(pick), 1);
    }
  }
  // Remove consumed number tokens (amount + fx) from the title text.
  let title = rest;
  const consumed = [];
  if (originalAmount != null) consumed.push(originalAmount);
  if (fxRate != null && currency !== "TWD") consumed.push(fxRate);
  for (const value of consumed) {
    let removed = false;
    title = title.replace(/[0-9][0-9,]*(?:\.[0-9]+)?/g, (token) => {
      if (!removed && Number(token.replace(/,/g, "")) === value) { removed = true; return " "; }
      return token;
    });
  }

  // Payment method: explicit keyword > matched card > usual > default.
  let paymentMethod = "";
  for (const [method, pattern] of QUICK_PAYMENT) {
    if (pattern.test(rest)) { paymentMethod = method; break; }
  }
  if (cardId && !paymentMethod) paymentMethod = "credit_card";

  const isRefund = /退款|退貨|刷退|refund/i.test(rest);
  const mapped = mapLegacyCategory("", isRefund ? "refund" : "", rest);
  // mapLegacyCategory with no kind already keyword-infers income/fund/expense.
  const type = isRefund ? "refund" : mapped.type;
  if (!paymentMethod) {
    paymentMethod = options.usualPaymentMethod
      || (type === "income" || type === "fund" ? "bank_transfer" : "cash");
  }

  title = title
    .replace(/line\s*pay|linepay|街口支付|街口|全支付|悠遊卡|一卡通|信用卡|金融卡|刷卡|公司點數|現金|轉帳|匯款|cash/gi, " ")
    .replace(/日幣|日圓|日元|美金|美元|歐元|韓元|韓幣|人民幣|港幣|港元|英鎊|台幣|新台幣|円/gi, " ")
    .replace(/\b(jpy|usd|eur|krw|cny|rmb|hkd|gbp|twd|yen)\b/gi, " ")
    .replace(/nt\$|\$|元|匯率/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,，。:：\-]+|[\s,，。:：\-]+$/g, "")
    .trim();
  if (!title) title = mapped.subCategory;

  const isForeign = currency !== "TWD";
  const amount = originalAmount == null ? null
    : isForeign ? convertCurrency(originalAmount, fxRate)
    : Math.round(originalAmount);

  return {
    title,
    merchant: title,
    amount,
    originalAmount,
    currency,
    fxRate: isForeign ? fxRate : 1,
    type,
    mainCategory: mapped.mainCategory,
    subCategory: mapped.subCategory,
    category: mapped.subCategory,
    paymentMethod,
    cardId,
    cardLast4,
    note,
    needsReview: amount == null,
  };
}

function ledgerRate(value) {
  const n = ledgerNum(value);
  if (n == null) return null;
  // Accept both 0.03 and 3 (percent) spellings.
  return n > 1 ? n / 100 : n;
}

function ledgerExpiryKey(card) {
  const raw = String(card.expiry || card.expiryDate || card.expiresAt || card.validUntil || "").trim();
  if (!raw) return "";
  let m = raw.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${(m[3] || "31").padStart(2, "0")}`;
  m = raw.match(/^(\d{1,2})[-/](\d{2})$/); // MM/YY as printed on cards
  if (m) return `20${m[2]}-${m[1].padStart(2, "0")}-31`;
  return "";
}

// Rank cards for one purchase. Card fields (aliases accepted):
//   { id, name, disabled|enabled|active, expiry (YYYY-MM[-DD] or MM/YY),
//     rates: { general, overseas, <channel>: rate }, rate|rewardRate,
//     overseasRate, overseasFee|foreignFee, rewardCap|cap|monthlyCap }
// Rates/fees may be decimals (0.03) or percents (3).
// opts: { amount, channel, overseas, monthSpendByCard: {cardId: spend}, today }
// Returns [{ card, netRate, reward, capRemaining, reason }] best first.
// capRemaining is null when the card has no cap.
export function recommendCards(cards, opts) {
  const options = opts || {};
  const amount = ledgerNum(options.amount) || 0;
  const todayRaw = options.today ? new Date(options.today) : new Date();
  const today = Number.isNaN(todayRaw.getTime())
    ? new Date().toISOString().slice(0, 10)
    : todayRaw.toISOString().slice(0, 10);
  const spendByCard = options.monthSpendByCard || {};

  const ranked = [];
  for (const card of cards || []) {
    if (!card) continue;
    if (card.disabled || card.enabled === false || card.active === false) continue;
    if (/disabled|inactive|停用/i.test(String(card.status || ""))) continue;
    const expiry = ledgerExpiryKey(card);
    // YYYY-MM expiry is valid through that month; a full date through that day.
    const rawExpiry = String(card.expiry || card.expiryDate || card.expiresAt || card.validUntil || "");
    const expired = expiry && (/^\d{4}[-/]\d{1,2}$/.test(rawExpiry.trim())
      ? today.slice(0, 7) > expiry.slice(0, 7)
      : today > expiry);
    if (expired) continue;

    const rates = card.rates || card.channelRates || {};
    let rate = null;
    let rateLabel = "一般回饋";
    if (options.channel && rates[options.channel] != null) {
      rate = ledgerRate(rates[options.channel]);
      rateLabel = `${options.channel} 回饋`;
    } else if (options.overseas && (rates.overseas != null || card.overseasRate != null)) {
      rate = ledgerRate(rates.overseas != null ? rates.overseas : card.overseasRate);
      rateLabel = "海外回饋";
    } else {
      rate = ledgerRate(rates.general != null ? rates.general
        : rates.default != null ? rates.default
        : card.rate != null ? card.rate
        : card.rewardRate != null ? card.rewardRate
        : card.cashbackRate);
    }
    if (rate == null) rate = 0;

    const fee = options.overseas
      ? (ledgerRate(card.overseasFee != null ? card.overseasFee : card.foreignFee) || 0)
      : 0;
    const netRate = Math.round((rate - fee) * 1e6) / 1e6;

    const cap = ledgerNum(card.rewardCap != null ? card.rewardCap
      : card.cap != null ? card.cap : card.monthlyCap);
    let capRemaining = null;
    if (cap != null && cap > 0) {
      const monthSpend = ledgerNum(
        spendByCard[card.id] != null ? spendByCard[card.id]
        : spendByCard[card.name] != null ? spendByCard[card.name]
        : card.last4 != null ? spendByCard[card.last4] : null) || 0;
      capRemaining = Math.max(0, ledgerRound2(cap - monthSpend * rate));
    }
    let reward = amount * netRate;
    if (capRemaining != null) reward = Math.min(reward, capRemaining);
    reward = ledgerRound2(reward);

    const pct = (r) => `${ledgerRound2(r * 100)}%`;
    let reason = fee
      ? `${rateLabel} ${pct(rate)} − 海外手續費 ${pct(fee)} = 淨 ${pct(netRate)}`
      : `${rateLabel} ${pct(rate)}`;
    reason += `，預估回饋 NT$${reward}`;
    if (capRemaining != null) {
      reason += capRemaining <= 0 ? "（本月回饋上限已滿）" : `（回饋上限剩 NT$${capRemaining}）`;
    }
    ranked.push({ card, netRate, reward, capRemaining, reason });
  }
  ranked.sort((a, b) => b.reward - a.reward || b.netRate - a.netRate);
  return ranked;
}

export function budgetStatus(spent, budget) {
  const limit = ledgerNum(budget);
  if (limit == null || limit <= 0) return { pct: 0, level: "none" };
  const pct = Math.round(((ledgerNum(spent) || 0) / limit) * 1000) / 10;
  const level = pct >= 100 ? "red" : pct >= 80 ? "yellow" : "green";
  return { pct, level };
}

// current/previous: [{ name|title|merchant, amount }]. Alert when an item
// present in both rose by >= 20%.
export function fixedExpenseAlerts(current, previous) {
  const before = {};
  for (const item of previous || []) {
    const name = item && (item.name || item.title || item.merchant);
    if (name) before[name] = (before[name] || 0) + (ledgerNum(item.amount) || 0);
  }
  const alerts = [];
  for (const item of current || []) {
    const name = item && (item.name || item.title || item.merchant);
    const amount = item ? ledgerNum(item.amount) : null;
    const previousAmount = name ? before[name] : null;
    if (!name || amount == null || !previousAmount || previousAmount <= 0) continue;
    if (amount < previousAmount * 1.2) continue;
    const increasePct = Math.round(((amount - previousAmount) / previousAmount) * 1000) / 10;
    alerts.push({
      name,
      amount,
      previousAmount,
      increase: amount - previousAmount,
      increasePct,
      message: `${name} 從 NT$${previousAmount} 漲到 NT$${amount}（+${increasePct}%）`,
    });
  }
  return alerts;
}

// Taiwan uniform-invoice lottery periods: two months per period
// (Jan-Feb, Mar-Apr, ..., Nov-Dec). The draw is on the 25th of the month
// after the period ends (e.g. Nov-Dec draws Jan 25 next year). Claim
// deadlines follow the Ministry of Finance convention: Jan-Feb period
// claims until Jul 5, Mar-Apr until Sep 5, May-Jun until Nov 5,
// Jul-Aug until Jan 5 next year, Sep-Oct until Mar 5 next year,
// Nov-Dec until May 5 next year. Pure string math, no timezone drift.
export function invoiceLotteryInfo(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  const year = m ? Number(m[1]) : new Date().getFullYear();
  const month = m ? Number(m[2]) : new Date().getMonth() + 1;
  const today = m ? String(dateStr) : `${year}-${String(month).padStart(2, "0")}-01`;
  const fmt = (y, mo, d) => `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const periodOf = (y, mo) => {
    const startMonth = mo % 2 === 1 ? mo : mo - 1; // odd month starts a period
    const endMonth = startMonth + 1;
    // Draw: 25th of the month after the period ends.
    const draw = endMonth === 12 ? fmt(y + 1, 1, 25) : fmt(y, endMonth + 1, 25);
    // Claim deadline month = period start + 6 months, on the 5th
    // (Jan-Feb -> Jul 5, ..., Nov-Dec -> May 5 next year).
    const claimTotal = y * 12 + (startMonth - 1) + 6;
    const claimDeadline = fmt(Math.floor(claimTotal / 12), claimTotal % 12 + 1, 5);
    const status = today < draw ? "未開獎" : today <= claimDeadline ? "可領獎" : "已過期";
    return {
      label: `${startMonth}-${endMonth}月期`,
      rocYear: y - 1911,
      startMonth, endMonth,
      periodStart: fmt(y, startMonth, 1),
      periodEnd: fmt(y, endMonth, [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][endMonth - 1]),
      drawDate: draw,
      claimDeadline,
      status,
    };
  };
  const current = periodOf(year, month);
  const prevTotal = year * 12 + (month - 1) - 2;
  const previous = periodOf(Math.floor(prevTotal / 12), prevTotal % 12 + 1);
  return { current, previous };
}
