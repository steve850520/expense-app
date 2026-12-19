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
  ["credit_card", /信用卡|credit\s*card|apple\s*pay|google\s*pay|samsung\s*pay|\b(?:visa|mastercard|jcb|amex)\b|刷卡|簽帳(?!金融)|卡號末|末四碼|末4碼/i],
  ["bank_card", /簽帳金融卡|金融卡|簽帳金融|\bdebit(?:\s*card)?\b|銀行卡|台灣\s*pay|twqr|存款帳戶扣款|帳戶扣款/i],
  ["company_points", /公司點數/],
  ["cash", /現金|\bcash\b/i],
  ["bank_transfer", /銀行轉帳|轉帳|匯款|\btransfer\b/i],
];

// Subcategory names aligned with src/ledger.mjs CATEGORY_GROUPS & LEDGER_RULES.
// Order matters: subscriptions before entertainment, telecom before housing utilities,
// Uber Eats / foodpanda before Uber ride-hailing, specific tax names instead of bare "稅" (avoids "含稅"/"免稅").
const CATEGORY_RULES = [
  ["通訊與訂閱", /電信|中華電信|台灣大哥大|遠傳|亞太|手機費|電話費|網路費|寬頻|光纖|訂閱|netflix|spotify|youtube|disney|icloud|google\s*one|chatgpt|claude|app\s*store|google\s*play|會員費/i],
  ["居住與水電", /電費|水費|瓦斯|水電|房租|租金|管理費|台電|自來水/i],
  ["保險與稅費", /保險|保費|健保|勞保|國民年金|所得稅|牌照稅|燃料稅|房屋稅|地價稅|營業稅|遺產稅|贈與稅|稅捐|國稅|地方稅|繳稅/i],
  ["旅遊住宿", /機票|飯店|旅館|酒店|住宿|民宿|旅行社|旅遊|旅行|agoda|booking\.com|airbnb|expedia|klook|kkday/i],
  ["餐飲美食", /uber\s*eats|ubereats|優食|foodpanda|富胖達|外送|午餐|晚餐|早餐|宵夜|餐廳|餐飲|餐|咖啡|飲料|手搖|奶茶|便當|雞排|拉麵|麵|飯|麥當勞|肯德基|摩斯|星巴克|路易莎|cama|85\s*度\s*c|50\s*嵐|超商|便利商店|7-?eleven|7-?11|全家|萊爾富|ok超商|小吃|火鍋|燒烤|壽司|披薩|漢堡|\bfood\b|\bcafe\b|\brestaurant\b/i],
  ["交通與愛車", /捷運|公車|計程車|uber(?!\s*eats)|yoxi|line\s*(?:taxi|go)|台灣大車隊|55688|加油|油錢|中油|台塑石油|停車|高鐵|台鐵|火車|悠遊卡|悠遊|一卡通|過路費|\betc\b|e-?tag|youbike|gogoro|修車|保養|輪胎/i],
  ["醫療保健", /藥局|診所|醫院|牙醫|看醫生|掛號|保健|維他命|眼鏡|醫療|復健/i],
  ["休閒娛樂", /電影|遊戲|steam|playstation|nintendo|演唱會|展覽|ktv|唱歌|玩具|書店|書局|誠品|博客來|買書|電子書|漫畫|娛樂/i],
  ["投資與繳款", /股票|基金|證券|投資|繳卡費|卡費|繳貸款|還貸款/i],
  ["購物消費", /蝦皮|shopee|momo|pchome|coupang|酷澎|淘寶|百貨|超市|全聯|家樂福|大潤發|costco|好市多|屈臣氏|康是美|寶雅|uniqlo|無印良品|ikea|衣服|鞋|包包|購物|買/i],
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

const LOGIN_NOTICE_TITLE_RE = /登入\s*(?:通知|提醒|成功|訊息|異常|紀錄|警示|資訊)|(?:網路銀行|行動銀行|網銀|行動網銀|APP)\s*登入|登入\s*(?:網路銀行|行動銀行|網銀|APP)|新裝置|裝置綁定|綁定(?:成功|通知|裝置)|解除綁定|雙重驗證|安全驗證|密碼(?:變更|修改|重設|設定|到期)|(?:基本|個人|聯絡)資料變更|約定(?:轉帳)?帳號(?:設定|新增)|開卡(?:成功|通知)|系統維護|例行維護|服務暫停|防詐騙|反詐騙|詐騙提醒|電子(?:對)?帳單|綜合對帳單|信用卡帳單|帳單通知|對帳單通知|月結單|權益(?:通知|變更)|服務條款/i;

const LOGIN_NOTICE_BODY_RE = /登入(?:時間|日期|IP|位置|裝置|成功|通知|提醒)|裝置綁定(?:成功|通知)|變更密碼成功|修改密碼成功|電子對帳單已寄送|綜合對帳單|本期應繳(?:總)?金額.*最低應繳金額/i;

// Marketing / promotional / coupon / newsletter patterns (Uber, Uber Eats, foodpanda, Shopee, banks, etc.)
const PROMO_TITLE_RE = /優惠|折扣|折抵|折價券|優惠券|優惠碼|優惠序號|折扣碼|免運|外送費\s*0\s*元|[1-9][0-9]?\s*折|買一送一|買\s*1\s*送\s*1|限時|好康|回饋活動|最高回饋|抽獎|免費領|立即領|點數到期|即將到期|好久不見|想念您|推薦給您|精選推薦|會員專屬|開卡禮|首刷禮|滿額贈|登錄活動/i;

const PROMO_BODY_RE = /優惠序號|優惠碼|折扣碼|輸入序號|領取優惠|立即(?:訂購|點餐|選購|逛逛|叫車|體驗|登錄|領取)|前往選購|手刀搶購|馬上領取|滿\s*(?:NT\$|\$)?\s*[0-9,]+\s*折|享\s*[1-9][0-9]?\s*折|最高折抵|現折\s*(?:NT\$|\$)?\s*[0-9,]+|(?:乘車|點餐|外送|專屬)優惠|免外送費|可用額度|優惠活動|廣告|行銷活動|抽獎/i;

// Signals that prove an email/notification is a real completed transaction or receipt (even if footer has "取消訂閱" or promo banners).
const REAL_TX_TITLE_RE = /收據|消費通知|刷卡通知|扣款通知|交易通知|交易結果|付款通知|付款確認|訂單成立|入帳通知|轉帳結果|轉帳通知|匯款通知|電子發票開立|發票開立/i;

const REAL_TX_SIGNAL_RE = /(?:消費|交易|刷卡|扣款|付款|轉帳|轉出|匯款|匯入|入帳|提款|儲值|實付|總付款|訂單總)金額[:：]?\s*(?:NT\$|TWD|新[台臺]幣|\$)?\s*[0-9]|(?:行程|訂單|電子|交易|消費|付款)收據|行程費用|(?:消費|刷卡|扣款|付款|轉帳|匯款|繳費)成功|已完成(?:付款|扣款|轉帳)|特約商店[:：]|授權碼[:：]|發票號碼[:：]?\s*[A-Z]{2}-?[0-9]{8}|轉入帳號[:：]?\s*[*0-9]|卡號末[四4]碼[:：]?\s*[0-9]{4}|[•·●*]{3,}\s*[0-9]{4}/i;

export function detectKind(text, title) {
  const subj = normalizeText(title || "");
  const t = normalizeText(text);
  const combined = subj ? `${subj} ${t}` : t;

  if (/驗證碼|\botp\b|一次性密碼|動態密碼/i.test(combined)) return "otp";

  // Cancelled orders that are NOT refunds (e.g. "訂單已取消，未收取費用") -> ignore.
  if (/(?:訂單|交易|行程|授權)已取消|取消(?:訂單|通知)/.test(combined) && !/退款|退貨|刷退|\brefund\b/i.test(combined)) {
    return "ignore";
  }

  // Login / binding / password / monthly statement summary / maintenance -> ignore.
  if (subj && LOGIN_NOTICE_TITLE_RE.test(subj) && !REAL_TX_TITLE_RE.test(subj)) {
    return "ignore";
  }
  if ((LOGIN_NOTICE_TITLE_RE.test(combined) || LOGIN_NOTICE_BODY_RE.test(combined)) && !REAL_TX_SIGNAL_RE.test(combined)) {
    return "ignore";
  }

  // Marketing / Uber / delivery / e-commerce promotional ads -> ignore unless real receipt/tx signals exist.
  if (subj && PROMO_TITLE_RE.test(subj) && !REAL_TX_TITLE_RE.test(subj) && !REAL_TX_SIGNAL_RE.test(t)) {
    return "ignore";
  }
  if (PROMO_BODY_RE.test(combined) && !REAL_TX_TITLE_RE.test(subj) && !REAL_TX_SIGNAL_RE.test(combined)) {
    return "ignore";
  }
  // Newsletter / marketing emails with unsubscribe footer but zero real transaction signal -> ignore.
  if (/取消訂閱|\bunsubscribe\b/i.test(combined) && !REAL_TX_TITLE_RE.test(subj) && !REAL_TX_SIGNAL_RE.test(combined)) {
    return "ignore";
  }

  if (/授權失敗|交易失敗|扣款失敗|轉帳失敗|餘額不足|付款失敗/.test(combined)) return "failed";
  if (/預授權|授權保留|\bhold\b/i.test(combined)) return "hold";
  if (/\batm\b|提款|提領/i.test(combined) && !/消費|刷卡|付款給|購物/.test(combined)) return "atm_withdrawal";
  if (/信用卡.*(繳款|還款|扣繳)|繳卡費|卡費.*扣款|自動扣繳.*信用卡/.test(combined)) return "card_payment";
  if (/儲值|加值/.test(combined) && !/消費|付款給|購物/.test(combined)) return "topup";
  if (/退款|退貨|刷退|\brefund\b/i.test(combined)) return "refund";
  if (/轉帳|匯款|轉出帳號|轉入帳號/.test(combined) && !/付款給|繳費|購物|消費|蝦皮|momo|pchome/i.test(combined)) return "transfer";
  if (/薪資|薪水|入帳|匯入|利息|配息|股息/.test(combined) && !/消費|扣款|付款|轉出/.test(combined)) return "income";
  return "expense";
}

export function countsAsExpense(kind) {
  return kind === "expense" || kind === "refund";
}

// Tier 1: Explicit final checkout / settled payment labels (highest priority;
// if an email lists subtotals then final total, take the LAST valid match).
const FINAL_AMOUNT_RE = /(?:總付款金額|實際付款金額|實付總金額|實付總額|實付金額|付款總金額|付款總額|訂單總金額|訂單總計|訂單總額|應付總金額|應付總額|應付金額|結帳總金額|結帳總額|結帳金額|刷卡金額|扣款金額|消費金額|交易金額|轉帳金額|轉出金額|匯款金額|匯入金額|入帳金額|提款金額|扣繳金額)[:：]?\s*(?:NT\$|TWD|新[台臺]幣|\$)?\s*([0-9]+(?:\.[0-9]+)?)/gi;

// Tier 2: Secondary total labels ("實付", "應付", "訂單金額", "付款金額", "總計", "總額", "合計"),
// guarded so "商品總計" / "運費總額" / "優惠合計" / "最低應繳" are excluded.
const TOTAL_AMOUNT_RE = /(?:付款金額|訂單金額|實付|應付|總計|總額|合計)[:：]?\s*(?:NT\$|TWD|新[台臺]幣|\$)?\s*([0-9]+(?:\.[0-9]+)?)/gi;

// Tier 3: Generic "金額" label, guarded so "商品金額" / "商品總金額" / "運費金額" / "折抵金額" are excluded.
const GENERIC_LABEL_AMOUNT_RE = /金額[:：]?\s*(?:NT\$|TWD|新[台臺]幣|\$)?\s*([0-9]+(?:\.[0-9]+)?)/gi;

// Tier 4: Bare currency ("NT$356", "新臺幣 356", "$356") or "356 元".
const CURRENCY_AMOUNT_RE = /(?:NT\$|TWD|新[台臺]幣|\$)\s*([0-9]+(?:\.[0-9]+)?)/gi;
const YUAN_AMOUNT_RE = /([0-9]+(?:\.[0-9]+)?)\s*元/gi;

const NON_FINAL_PREFIX_RE = /(?:商品(?:總)?|運費(?:總)?|外送費|服務費|原價|定價|市價|售價|單價|小計|折扣|折抵|優惠(?:券|碼)?|現折|折|省下?|現省|送|贈|回饋|蝦幣|點數|手續費|餘額|額度|上限|最高|低消|可用|最低(?:應繳)?|滿)\s*[:：]?\s*$/;
const NON_FINAL_SUFFIX_RE = /^\s*(?:元)?\s*(?:優惠(?:券|碼|金|序號)?|乘車優惠|點餐優惠|折價券|抵用券|購物金|禮券|回饋(?:金)?|折扣|折抵|點數|蝦幣|P幣|LINE\s*POINTS)/i;
const DISCOUNT_SIGN_RE = /[-－−~～]\s*$/;
const ECOMMERCE_CONTEXT_RE = /蝦皮|shopee|momo|pchome|coupang|酷澎|訂單|購物車|結帳|原價|優惠券|蝦幣|運費/i;

function pickValidMatches_(t, regex, checkAffix) {
  const valid = [];
  for (const m of t.matchAll(regex)) {
    const before = t.slice(Math.max(0, m.index - 12), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 14);
    if (DISCOUNT_SIGN_RE.test(before)) continue;
    if (checkAffix && (NON_FINAL_PREFIX_RE.test(before) || NON_FINAL_SUFFIX_RE.test(after))) continue;
    const amount = Math.round(Number(m[1]));
    if (Number.isFinite(amount) && amount > 0) valid.push(amount);
  }
  return valid;
}

export function parseAmount(text) {
  const t = normalizeText(text).replace(/,/g, "");

  // 1. Explicit final total / transaction amount labels (last match wins for bottom checkout totals).
  const tier1 = pickValidMatches_(t, FINAL_AMOUNT_RE, false);
  if (tier1.length) return tier1[tier1.length - 1];

  // 2. Secondary total labels not preceded by 商品/運費/折抵/餘額/最低.
  const tier2 = pickValidMatches_(t, TOTAL_AMOUNT_RE, true);
  if (tier2.length) return tier2[tier2.length - 1];

  // 3. Generic "金額" not preceded by 商品/運費/折抵/餘額.
  const tier3 = pickValidMatches_(t, GENERIC_LABEL_AMOUNT_RE, true);
  if (tier3.length) return tier3[tier3.length - 1];

  // 4. Bare NT$/$ or 元 amounts (skipping 原價/單價/運費/折抵/-$50/餘額).
  // In e-commerce receipts (e.g. Shopee crossed-out price "$599 $399 ... $350"),
  // final paid total sits at the end; in standard bank SMS, tx amount sits first.
  const isEcom = ECOMMERCE_CONTEXT_RE.test(t);
  for (const re of [CURRENCY_AMOUNT_RE, YUAN_AMOUNT_RE]) {
    const matches = pickValidMatches_(t, re, true);
    if (matches.length) return isEcom ? matches[matches.length - 1] : matches[0];
  }
  return null;
}

// Supports both "AB12345678" and hyphenated "AB-12345678" (common in Shopee/ECPay/Uber invoices),
// normalizing to 10-char "AB12345678" so cross-source invoice deduplication always matches.
export function parseInvoiceNo(text) {
  const m = normalizeText(text).toUpperCase().match(/\b([A-Z]{2})-?([0-9]{8})\b/);
  return m ? `${m[1]}${m[2]}` : "";
}

export function parseCardLast4(text) {
  const t = normalizeText(text);
  const explicit = t.match(/(?:末四碼|末4碼|卡號末|尾號)[:：]?\s*([0-9]{4})/);
  if (explicit) return explicit[1];
  for (const m of t.matchAll(/[•·●*]{2,}\s*([0-9]{4})/g)) {
    const before = t.slice(Math.max(0, m.index - 8), m.index);
    if (!/帳號[:：]?\s*$/.test(before)) return m[1];
  }
  return "";
}

export function parseMerchant(text) {
  const t = normalizeText(text);
  const explicitPatterns = [
    /(?:特約商店|商店名稱|商家|店家|收款方|受款人|收款人|付款給)[:：]\s*([^,，。;；|]+)/,
    /(?:於|在)\s*([^,，。;；|]{2,30}?)\s*(?:消費|刷卡|付款|購物)/,
  ];
  for (const pattern of explicitPatterns) {
    const m = t.match(pattern);
    if (m) {
      const merchant = m[1].replace(/(信用卡|金融卡|line\s*pay|街口支付|全支付).*$/i, "").trim();
      if (merchant && !/^(您|你|本行|銀行|通知|網路銀行|行動銀行)$/.test(merchant)) return merchant;
    }
  }
  if (/蝦皮購物|蝦皮店到店|\bshopee\b/i.test(t)) return "蝦皮購物";
  if (/momo\s*購物/i.test(t)) return "momo購物網";
  if (/pchome/i.test(t)) return "PChome";
  if (/coupang|酷澎/i.test(t)) return "Coupang 酷澎";
  if (/uber\s*eats|ubereats/i.test(t)) return "Uber Eats";
  if (/\buber\b/i.test(t)) return "Uber";
  if (/foodpanda/i.test(t)) return "foodpanda";
  const fallbackPatterns = [
    /(?:消費|刷卡)[:：]?\s*([^,，。;；|]{2,30}?)(?:\s*(?:NT\$|\$|[0-9,]+\s*元))/i,
    /^([^,，。;；|]{2,30}?)\s*(?:消費|扣款|付款)/,
  ];
  for (const pattern of fallbackPatterns) {
    const m = t.match(pattern);
    if (m) {
      const merchant = m[1]
        .replace(/(信用卡|金融卡|line\s*pay|街口支付|全支付).*$/i, "")
        .replace(/\s*[-－—]\s*訂單.*$/, "")
        .trim();
      if (merchant && !/^(您|你|本行|銀行|通知|網路銀行|行動銀行)$/.test(merchant)) return merchant;
    }
  }
  const acct = t.match(/轉入(?:銀行|帳號)[:：]?\s*([*0-9\-]{4,20})/);
  if (acct) return `轉帳（${acct[1]}）`;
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
  const kind = input.kind || detectKind([input.text, input.body].filter(Boolean).join(" "), input.title);
  let paymentMethod = input.paymentMethod || detectPaymentMethod(text);
  // A carrier invoice with no other payment signal is most often cash in
  // Taiwan, but keep confidence lower so it can be reviewed.
  let paymentInferred = false;
  if (paymentMethod === "unknown" && source === "einvoice") {
    paymentMethod = "cash";
    paymentInferred = true;
  }
  const amount = input.amount != null ? Math.round(Number(input.amount)) : parseAmount(text);
  let merchant = input.merchant || parseMerchant(text);
  if (!merchant && kind === "transfer" && amount) merchant = "銀行轉帳";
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
    member: input.member ? String(input.member).trim() : "",
    memberInferred: !!input.memberInferred,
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
  const base = [day, tx.amount || "", normalizeMerchant(tx.merchant), tx.paymentMethod || ""];
  if (tx.member) base.push(tx.member);
  return base.join("|");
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
  // Two explicit different family members buying the same priced item on the same day stay separate,
  // while an invoice whose member was merely defaulted can still merge into the actual spender's swipe.
  if (a.member && b.member && a.member !== b.member && !a.memberInferred && !b.memberInferred) return false;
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
  if (
    (!merged.member || merged.memberInferred) &&
    incoming.member &&
    !incoming.memberInferred
  ) {
    merged.member = incoming.member;
    merged.memberInferred = false;
  }
  for (const key of ["mainCategory", "subCategory", "project", "note", "cardId", "txType", "member"]) {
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
