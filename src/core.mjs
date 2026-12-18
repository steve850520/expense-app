// Pure parsing / dedupe logic. No Node, browser, or Apps Script APIs here,
// so the same file can be embedded into Apps Script by scripts/build-apps-script.mjs.

export const PAYMENT_METHODS = {
  credit_card: "信用卡",
  bank_card: "銀行卡",
  line_pay: "LINE Pay",
  jkopay: "街口支付",
  pxpay_plus: "全支付",
  easycard: "悠遊卡",
  ipas: "一卡通",
  cash: "現金",
  company_points: "公司點數",
  bank_transfer: "銀行轉帳",
  unknown: "支付方式未知",
};

const PAYMENT_PATTERNS = [
  ["line_pay", /line\s*pay|linepay/i],
  ["jkopay", /街口支付|街口|jko\s*pay|jkopay/i],
  ["pxpay_plus", /全支付|pxpay(?:\s*plus)?/i],
  ["easycard", /悠遊卡|easycard/i],
  ["ipas", /一卡通|i\s*pass|ipass/i],
  ["credit_card", /信用卡|credit\s*card|刷卡|簽帳(?!金融)|卡號末|末四碼|末4碼/i],
  ["bank_card", /簽帳金融卡|金融卡|簽帳金融|\bdebit(?:\s*card)?\b|銀行卡|存款帳戶扣款|帳戶扣款/i],
  ["company_points", /公司點數/],
  ["cash", /現金|\bcash\b/i],
  ["bank_transfer", /銀行轉帳|轉帳|匯款|\btransfer\b/i],
];

// Subcategory names aligned with src/ledger.mjs CATEGORY_GROUPS & LEDGER_RULES.
// Order matters: subscriptions before entertainment, telecom before housing utilities.
const CATEGORY_RULES = [
  ["通訊與訂閱", /電信|中華電信|台灣大哥大|遠傳|亞太|手機費|電話費|網路費|寬頻|光纖|訂閱|netflix|spotify|youtube|disney|icloud|google\s*one|chatgpt|會員費/i],
  ["居住與水電", /電費|水費|瓦斯|水電|房租|租金|管理費|台電|自來水/i],
  ["保險與稅費", /保險|保費|健保|勞保|所得稅|牌照稅|燃料稅|稅/i],
  ["旅遊住宿", /機票|飯店|旅館|酒店|住宿|民宿|旅行社|旅遊|旅行|agoda|booking\.com|airbnb|expedia/i],
  ["餐飲美食", /午餐|晚餐|早餐|宵夜|餐廳|餐飲|餐|咖啡|飲料|手搖|奶茶|便當|雞排|拉麵|麵|飯|麥當勞|肯德基|星巴克|超商|便利商店|7-?eleven|7-?11|全家|萊爾富|ok超商|小吃|火鍋|燒烤|壽司|披薩|漢堡|\bfood\b|\bcafe\b|\brestaurant\b/i],
  ["交通與愛車", /捷運|公車|計程車|uber|加油|油錢|停車|高鐵|台鐵|火車|悠遊卡|悠遊|一卡通|過路費|\betc\b|修車|保養|輪胎/i],
  ["醫療保健", /藥局|診所|醫院|牙醫|看醫生|掛號|保健|維他命|眼鏡|醫療|復健/i],
  ["休閒娛樂", /電影|遊戲|steam|演唱會|展覽|ktv|唱歌|玩具|書|漫畫|娛樂/i],
  ["投資與繳款", /股票|基金|證券|投資|繳卡費|卡費|繳貸款|還貸款/i],
  ["購物消費", /蝦皮|momo|pchome|百貨|超市|全聯|家樂福|大潤發|costco|好市多|衣服|鞋|包包|購物|買/i],
];

export function normalizeText(value) {
  return String(value == null ? "" : value)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMerchant(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/股份有限公司|有限公司|企業社|商行/g, "")
    .replace(/[\s\-_/|()（）\[\].,，。:：]/g, "");
}

export function detectPaymentMethod(text) {
  const t = normalizeText(text);
  for (const [method, pattern] of PAYMENT_PATTERNS) {
    if (pattern.test(t)) return method;
  }
  return "unknown";
}

export function detectKind(text) {
  const t = normalizeText(text);
  if (/驗證碼|\botp\b|一次性密碼/i.test(t)) return "otp";
  if (/授權失敗|交易失敗|扣款失敗|餘額不足|付款失敗/.test(t)) return "failed";
  if (/預授權|授權保留|\bhold\b/i.test(t)) return "hold";
  if (/最高回饋|可用額度|優惠活動|廣告/.test(t) && !/消費|扣款成功|付款成功/.test(t)) return "ignore";
  if (/\batm\b|提款|提領/i.test(t) && !/消費|刷卡|付款給|購物/.test(t)) return "atm_withdrawal";
  if (/信用卡.*(繳款|還款|扣繳)|繳卡費|卡費.*扣款|自動扣繳.*信用卡/.test(t)) return "card_payment";
  if (/儲值|加值/.test(t) && !/消費|付款給|購物/.test(t)) return "topup";
  if (/退款|退貨|刷退|\brefund\b/i.test(t)) return "refund";
  if (/轉帳|匯款/.test(t) && !/付款給|繳費|購物|消費/.test(t)) return "transfer";
  if (/薪資|薪水|入帳|匯入|利息/.test(t) && !/消費|扣款|付款/.test(t)) return "income";
  return "expense";
}

export function countsAsExpense(kind) {
  return kind === "expense" || kind === "refund";
}

const AMOUNT_PATTERNS = [
  /(?:消費金額|交易金額|扣款金額|付款金額|金額|總計|合計|應付|實付)[:：]?\s*(?:NT\$|TWD|\$)?\s*([0-9]+(?:\.[0-9]+)?)/gi,
  /(?:NT\$|TWD|新台幣|\$)\s*([0-9]+(?:\.[0-9]+)?)/gi,
  /([0-9]+(?:\.[0-9]+)?)\s*元/gi,
];

export function parseAmount(text) {
  const t = normalizeText(text).replace(/,/g, "");
  for (const pattern of AMOUNT_PATTERNS) {
    // Skip balance/limit figures ("餘額 NT$20,000") when hunting for the amount.
    const m = [...t.matchAll(pattern)]
      .find((x) => !/(餘額|額度|上限|可用)\s*$/.test(t.slice(Math.max(0, x.index - 8), x.index)));
    if (m) {
      const amount = Math.round(Number(m[1]));
      if (Number.isFinite(amount) && amount > 0) return amount;
    }
  }
  return null;
}

export function parseInvoiceNo(text) {
  const m = normalizeText(text).toUpperCase().match(/\b([A-Z]{2}[0-9]{8})\b/);
  return m ? m[1] : "";
}

export function parseCardLast4(text) {
  const t = normalizeText(text);
  const m = t.match(/(?:末四碼|末4碼|卡號末|尾號)[:：]?\s*([0-9]{4})/) || t.match(/\*{2,}([0-9]{4})/);
  return m ? m[1] : "";
}

export function parseMerchant(text) {
  const t = normalizeText(text);
  const patterns = [
    /(?:特約商店|商店名稱|商家|店家|收款方|付款給)[:：]\s*([^,，。;；|]+)/,
    /(?:於|在)\s*([^,，。;；|]{2,30}?)\s*(?:消費|刷卡|付款|購物)/,
    /(?:消費|刷卡)[:：]?\s*([^,，。;；|]{2,30}?)(?:\s*(?:NT\$|\$|[0-9,]+\s*元))/i,
    /^([^,，。;；|]{2,30}?)\s*(?:消費|扣款|付款)/,
  ];
  for (const pattern of patterns) {
    const m = t.match(pattern);
    if (m) {
      const merchant = m[1].replace(/(信用卡|金融卡|line\s*pay|街口支付|全支付).*$/i, "").trim();
      if (merchant && !/^(您|你|本行|銀行|通知)$/.test(merchant)) return merchant;
    }
  }
  return "";
}

export function guessCategory(merchant, items) {
  const haystack = `${merchant || ""} ${(items || []).join(" ")}`;
  for (const [category, pattern] of CATEGORY_RULES) {
    if (pattern.test(haystack)) return category;
  }
  return "購物消費";
}

// Supports ISO timestamps, Date instances, YYYY/M/D, YYYYMMDD, ROC dates (115/05/01),
// and MOF e-invoice invDate objects ({ year: 115, month: 5, date: 1 }).
export function toIsoDate(value, fallback) {
  if (!value) return fallback || "";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? (fallback || "") : value.toISOString();
  }
  if (typeof value === "object" && value.year != null) {
    const rawYear = Number(value.year);
    const year = rawYear < 1911 ? rawYear + 1911 : rawYear;
    const month = String(Number(value.month) || 1).padStart(2, "0");
    const day = String(Number(value.date || value.day) || 1).padStart(2, "0");
    return `${year}-${month}-${day}T00:00:00.000Z`;
  }
  const s = String(value).trim();
  const ymd = s.match(/^(\d{2,4})[-/](\d{1,2})[-/](\d{1,2})$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (ymd) {
    const rawYear = Number(ymd[1]);
    const year = rawYear < 1911 ? rawYear + 1911 : rawYear;
    const month = ymd[2].padStart(2, "0");
    const day = ymd[3].padStart(2, "0");
    const d = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? s : d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

export function parseEvent(input) {
  const source = input.source || "notification";
  const text = normalizeText([input.title, input.text, input.body].filter(Boolean).join(" "));
  const kind = input.kind || detectKind(text);
  let paymentMethod = input.paymentMethod || detectPaymentMethod(text);
  // A carrier invoice with no other payment signal is most often cash in
  // Taiwan, but keep confidence lower so it can be reviewed.
  let paymentInferred = false;
  if (paymentMethod === "unknown" && source === "einvoice") {
    paymentMethod = "cash";
    paymentInferred = true;
  }
  const amount = input.amount != null ? Math.round(Number(input.amount)) : parseAmount(text);
  const merchant = input.merchant || parseMerchant(text);
  const items = Array.isArray(input.items) ? input.items.filter(Boolean) : [];
  const occurredAt = toIsoDate(input.occurredAt || input.date, input.receivedAt || new Date().toISOString());
  let confidence = 0.35;
  if (amount) confidence += 0.3;
  if (merchant) confidence += 0.15;
  if (paymentMethod !== "unknown" && !paymentInferred) confidence += 0.15;
  if (items.length) confidence += 0.1;
  if (source === "einvoice") confidence += 0.05;
  confidence = Math.min(0.99, Math.round(confidence * 100) / 100);

  return {
    id: input.id || "",
    source,
    occurredAt,
    amount: amount || null,
    signedAmount: amount ? (kind === "refund" ? -amount : amount) : null,
    merchant,
    items,
    category: input.category || guessCategory(merchant, items),
    paymentMethod,
    paymentInferred,
    cardLast4: input.cardLast4 || parseCardLast4(text),
    invoiceNo: input.invoiceNo || parseInvoiceNo(text),
    kind,
    countsAsExpense: countsAsExpense(kind),
    confidence,
    needsReview: !amount || confidence < 0.7,
    rawText: text.slice(0, 2000),
    externalId: input.externalId || "",
    // Structured extras (quick entry / upsert) pass through untouched; the
    // backend fills defaults for anything missing. See src/ledger.mjs.
    title: input.title || merchant,
    mainCategory: input.mainCategory || "",
    subCategory: input.subCategory || "",
    project: input.project || "",
    note: input.note || "",
    currency: input.currency || "TWD",
    originalAmount: input.originalAmount != null ? input.originalAmount : amount,
    fxRate: input.fxRate != null ? input.fxRate : 1,
    cardId: input.cardId || "",
    isFixed: !!input.isFixed,
    installmentTotal: input.installmentTotal != null ? input.installmentTotal : null,
    installmentPeriods: input.installmentPeriods != null ? input.installmentPeriods : null,
    installmentIndex: input.installmentIndex != null ? input.installmentIndex : null,
    txType: input.txType || input.type || "",
  };
}

export function taipeiDay(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw) return "";
  const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? raw.slice(0, 10)
    : new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}

export function fingerprint(tx) {
  if (tx.invoiceNo) return `inv:${tx.invoiceNo}`;
  const day = taipeiDay(tx.occurredAt);
  return [day, tx.amount || "", normalizeMerchant(tx.merchant), tx.paymentMethod || ""].join("|");
}

function daysApart(a, b) {
  const da = new Date(a).getTime();
  const db = new Date(b).getTime();
  if (Number.isNaN(da) || Number.isNaN(db)) return 999;
  return Math.abs(da - db) / 86400000;
}

function isMerchantMatch_(ma, mb) {
  if (!ma || !mb) return false;
  if (ma === mb) return true;
  const shorter = ma.length <= mb.length ? ma : mb;
  const longer = ma.length <= mb.length ? mb : ma;
  if (shorter.length < 2) return false;
  if (!longer.includes(shorter)) return false;
  if (shorter === "全家" && /^全家福/.test(longer)) return false;
  if (shorter === "統一" && /^統一(時代|夢時代|阪急)/.test(longer)) return false;
  return true;
}

export function isSameTransaction(a, b) {
  // Same invoice number is the same purchase even if an amount was corrected.
  if (a.invoiceNo && b.invoiceNo) return a.invoiceNo === b.invoiceNo;
  if (!a.amount || !b.amount || a.amount !== b.amount) return false;
  if (a.kind !== b.kind) return false;
  if (daysApart(a.occurredAt, b.occurredAt) > 2) return false;
  const ma = normalizeMerchant(a.merchant);
  const mb = normalizeMerchant(b.merchant);
  if (!isMerchantMatch_(ma, mb)) return false;
  const paymentCompatible =
    a.paymentMethod === b.paymentMethod ||
    a.paymentMethod === "unknown" ||
    b.paymentMethod === "unknown" ||
    a.paymentInferred ||
    b.paymentInferred;
  return paymentCompatible;
}

export function mergeTransactions(existing, incoming) {
  const merged = { ...existing };
  const sources = new Set([...(existing.sources || [existing.source]), incoming.source].filter(Boolean));
  merged.sources = [...sources];
  if (!merged.merchant && incoming.merchant) merged.merchant = incoming.merchant;
  if ((!merged.items || !merged.items.length) && incoming.items && incoming.items.length) merged.items = incoming.items;
  if (!merged.invoiceNo && incoming.invoiceNo) merged.invoiceNo = incoming.invoiceNo;
  if (!merged.cardLast4 && incoming.cardLast4) merged.cardLast4 = incoming.cardLast4;
  // A concrete payment signal beats an inferred cash guess from an invoice.
  if (
    (merged.paymentMethod === "unknown" || merged.paymentInferred) &&
    incoming.paymentMethod !== "unknown" &&
    !incoming.paymentInferred
  ) {
    merged.paymentMethod = incoming.paymentMethod;
    merged.paymentInferred = false;
  }
  if (!merged.category || merged.category === "其他" || merged.category === "購物消費") {
    const refined = guessCategory(merged.merchant, merged.items);
    merged.category = refined;
    if (!merged.subCategory || merged.subCategory === "其他" || merged.subCategory === "購物消費") {
      merged.subCategory = refined;
      merged.mainCategory = "";
    }
  }
  for (const key of ["mainCategory", "subCategory", "project", "note", "cardId", "txType"]) {
    if (!merged[key] && incoming[key]) merged[key] = incoming[key];
  }
  if ((!merged.currency || merged.currency === "TWD") && incoming.currency && incoming.currency !== "TWD") {
    merged.currency = incoming.currency;
    merged.originalAmount = incoming.originalAmount;
    merged.fxRate = incoming.fxRate;
  }
  merged.confidence = Math.min(0.99, Math.max(existing.confidence || 0, incoming.confidence || 0) + (sources.size > 1 ? 0.08 : 0));
  merged.needsReview = !merged.amount || merged.confidence < 0.7;
  merged.fingerprint = fingerprint(merged);
  return merged;
}

// Process a batch of raw inputs against existing transactions.
// Returns final transactions plus which inputs were merged as duplicates.
// Ensures all results merged into the same slot share the final merged object.
export function processEvents(existingTransactions, inputs) {
  const transactions = (existingTransactions || []).map((tx) => ({
    ...tx,
    sources: tx.sources || [tx.source].filter(Boolean),
    fingerprint: tx.fingerprint || fingerprint(tx),
  }));
  const slotIndices = [];
  const results = [];
  for (const input of inputs || []) {
    const parsed = parseEvent(input);
    const index = transactions.findIndex((tx) => isSameTransaction(tx, parsed));
    if (index >= 0) {
      transactions[index] = mergeTransactions(transactions[index], parsed);
      slotIndices.push(index);
      results.push({ action: "merged", transaction: transactions[index] });
    } else {
      parsed.sources = [parsed.source];
      parsed.fingerprint = fingerprint(parsed);
      transactions.push(parsed);
      slotIndices.push(transactions.length - 1);
      results.push({ action: parsed.needsReview ? "review" : "created", transaction: parsed });
    }
  }
  for (let i = 0; i < results.length; i++) {
    results[i].transaction = transactions[slotIndices[i]];
  }
  return { transactions, results };
}

export function summarize(transactions, yearMonth) {
  const rows = (transactions || []).filter(
    (tx) => tx.countsAsExpense && taipeiDay(tx.occurredAt).startsWith(yearMonth)
  );
  const byCategory = {};
  const byPayment = {};
  let total = 0;
  for (const tx of rows) {
    const value = tx.signedAmount != null ? tx.signedAmount : tx.amount || 0;
    total += value;
    const cat = tx.category || "購物消費";
    byCategory[cat] = (byCategory[cat] || 0) + value;
    const label = PAYMENT_METHODS[tx.paymentMethod] || tx.paymentMethod || "支付方式未知";
    byPayment[label] = (byPayment[label] || 0) + value;
  }
  return { yearMonth, total, count: rows.length, byCategory, byPayment };
}

// Best-effort parser for the Ministry of Finance "寄送消費資訊" attachment
// (CSV/TXT). Column order varies, so detect fields by shape, not position.
export function parseInvoiceAttachment(text) {
  const rows = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const invoiceNo = parseInvoiceNo(line);
    if (!invoiceNo) continue;
    const cells = (line.match(/"([^"]*)"|[^,|\t]+/g) || [])
      .map((c) => normalizeText(c.replace(/^"|"$/g, ""))).filter(Boolean);
    const dateCell = cells.find((c) => /(?:20\d{2}|1\d{2})[-/]\d{1,2}[-/]\d{1,2}/.test(c)) || "";
    // Exclude seller tax ids (8 digits) and the invoice's own digits.
    const amountCells = cells.filter((c) => /^[0-9,]+$/.test(c)
      && !/^[0-9]{8}$/.test(c.replace(/,/g, ""))
      && Number(c.replace(/,/g, "")) > 0);
    const amount = amountCells.length ? Math.max(...amountCells.map((c) => Number(c.replace(/,/g, "")))) : parseAmount(line);
    const merchant = cells.find(
      (c) => c !== invoiceNo && c !== dateCell && !/^[0-9,]+$/.test(c) && !/(?:20\d{2}|1\d{2})[-/]/.test(c)
        && !/^(統編|賣方|買方)/.test(c)
    ) || "";
    const items = cells.filter((c) => c !== merchant && c !== invoiceNo && c !== dateCell && !/^[0-9,]+$/.test(c));
    rows.push({
      source: "einvoice",
      occurredAt: dateCell ? toIsoDate(dateCell, "") : "",
      amount,
      merchant,
      items,
      invoiceNo,
      text: line,
    });
  }
  return rows;
}
