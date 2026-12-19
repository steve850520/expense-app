import { CATEGORY_GROUPS, SUB_TO_MAIN, mapLegacyCategory, parseQuickEntry, convertCurrency, installmentInfo, recommendCards, budgetStatus, fixedExpenseAlerts, invoiceLotteryInfo } from "./src/ledger.mjs";

const PAYMENT_LABELS = { credit_card: "信用卡", bank_card: "銀行卡", line_pay: "LINE Pay", jkopay: "街口支付", pxpay_plus: "全支付", easycard: "悠遊卡", ipas: "一卡通", cash: "現金", company_points: "公司點數", bank_transfer: "銀行轉帳", unknown: "支付方式未知" };
const SOURCE_LABELS = { manual: "手動", gmail: "Gmail", einvoice: "電子發票", invos: "發票存摺", notification: "手機捷徑", shortcut: "手機捷徑", sms: "簡訊捷徑", demo: "示範" };
const PLAN_TABS = ["cards", "budget", "travel", "annual"];
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const TRAVEL_CATS = ["交通", "住宿", "餐飲", "活動", "購物"];

const $ = (id) => document.getElementById(id);
const settings = {
  get endpoint() { return localStorage.getItem("expense.endpoint") || ""; },
  get token() { return localStorage.getItem("expense.token") || ""; },
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const todayStr = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
const monthStr = () => todayStr().slice(0, 7);
const escapeHtml = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => { const v = Math.round(Number(n) || 0); return (v < 0 ? "-NT$" : "NT$") + Math.abs(v).toLocaleString("zh-TW"); };
const compactNum = (n) => { const v = Math.abs(Math.round(Number(n) || 0)); return v === 0 ? "0" : v >= 10000 ? (v / 10000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, "") + "萬" : String(v); };
const sum = (rows, f = (t) => t.signedAmount || 0) => rows.reduce((a, t) => a + f(t), 0);
const groupSum = (rows, key) => { const o = {}; for (const t of rows) o[key(t)] = (o[key(t)] || 0) + (t.signedAmount || 0); return o; };
const options = (items, sel) => items.map(([v, l]) => `<option value="${escapeHtml(v)}"${v === sel ? " selected" : ""}>${escapeHtml(l)}</option>`).join("");
const shiftMonth = (month, n) => { const t = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, "0")}`; };
const taipeiDate = (v) => {
  const raw = String(v || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v || todayStr()).slice(0, 10) : new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
};

let toastTimer = null;
function showToast(msg) {
  const el = $("toast");
  if (!el || !msg) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}
function setStatus(t) { $("status").textContent = t || ""; }
function setQuickStatus(t) { $("quickStatus").textContent = t || ""; }

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg || "已複製到剪貼簿");
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast(okMsg || "已複製到剪貼簿");
  }
}

// ---------- Local Store, Family Members & O(1) Indexed Cache ----------
const LS_KEY = "expense.ledger.v1";
const TX_CACHE_KEY = "expense.serverTx.v1";
const LAST_SYNC_KEY = "expense.lastGmailSyncAt";
const MY_MEMBER_KEY = "expense.myMemberId";
const VIEW_SCOPE_KEY = "expense.viewScope";

let store = {
  members: [{ id: "me", name: "我", email: "" }],
  defaultMember: "me",
  cards: [], budgets: {}, memberBudgets: {}, projects: [], templates: [], fixedItems: [],
  localTx: [], edits: {}, deleted: [], usualPayment: "cash", settingsDirty: false,
};
try { Object.assign(store, JSON.parse(localStorage.getItem(LS_KEY) || "{}")); } catch (e) { /* keep defaults */ }

function ensureMembers() {
  if (!Array.isArray(store.members) || !store.members.length) {
    store.members = [{ id: "me", name: "我", email: "" }];
  }
  if (!store.defaultMember || !store.members.some((m) => m.id === store.defaultMember)) {
    store.defaultMember = store.members[0].id;
  }
  if (!store.memberBudgets || typeof store.memberBudgets !== "object") {
    store.memberBudgets = {};
  }
}
ensureMembers();

let viewScope = localStorage.getItem(VIEW_SCOPE_KEY) || "all";
function normalizeViewScope() {
  ensureMembers();
  if (store.members.length <= 1) return "all";
  if (viewScope !== "all" && !store.members.some((m) => m.id === viewScope)) {
    viewScope = "all";
    localStorage.setItem(VIEW_SCOPE_KEY, viewScope);
  }
  return viewScope;
}
function getMyMemberId() {
  ensureMembers();
  const saved = localStorage.getItem(MY_MEMBER_KEY);
  if (saved && store.members.some((m) => m.id === saved)) return saved;
  return store.defaultMember || store.members[0].id;
}
function setMyMemberId(id) {
  localStorage.setItem(MY_MEMBER_KEY, id);
  if ($("entryMember")) $("entryMember").value = id;
  if ($("fMember")) $("fMember").value = id;
}
function isMultiMember() { ensureMembers(); return store.members.length > 1; }
function memberName(id) {
  if (!id || id === "shared") return "家庭共用";
  const m = store.members.find((x) => x.id === id || x.name === id);
  return m ? m.name : id;
}
function resolveMemberId(raw) {
  if (!raw) return "";
  const s = String(raw).trim().toLowerCase();
  const m = store.members.find((x) => x.id.toLowerCase() === s || x.name.trim().toLowerCase() === s);
  return m ? m.id : "";
}

let serverTx = [];
let hasCachedServerTx = false;
let txCache = null;
let txById = new Map();
let txByMonth = new Map();
let txByYear = new Map();
let cardIndexCache = null;
let demoMode = true;

function invalidateCache() { txCache = null; cardIndexCache = null; }
function saveStore() { ensureMembers(); localStorage.setItem(LS_KEY, JSON.stringify(store)); invalidateCache(); }
function saveServerTxCache() {
  hasCachedServerTx = true;
  try { localStorage.setItem(TX_CACHE_KEY, JSON.stringify(serverTx)); } catch (e) { /* quota safe */ }
}
function hydrateCachedServerTx() {
  if (!settings.endpoint || !settings.token) return false;
  try {
    const raw = localStorage.getItem(TX_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return false;
    serverTx = parsed.map(normalizeTx);
    hasCachedServerTx = true;
    demoMode = false;
    invalidateCache();
    return true;
  } catch (e) {
    return false;
  }
}

function cardIndex() {
  if (cardIndexCache) return cardIndexCache;
  const byId = new Map(), byLast4 = new Map();
  for (const c of store.cards) {
    if (c.id) byId.set(c.id, c);
    if (c.last4 && !byLast4.has(c.last4)) byLast4.set(c.last4, c);
  }
  return cardIndexCache = { byId, byLast4 };
}

function demoData() {
  const m = monthStr();
  const firstId = store.members[0].id;
  const secondId = (store.members[1] && store.members[1].id) || firstId;
  const mk = (d, merchant, amount, sub, pay, extra) => normalizeTx(Object.assign({ id: "demo-" + d + merchant, occurredAt: m + "-" + d + "T12:00:00+08:00", merchant, amount, signedAmount: amount, category: sub, subCategory: sub, paymentMethod: pay, member: firstId, kind: "expense", countsAsExpense: true, sources: ["demo"] }, extra || {}));
  return [
    mk("02", "房租", 15000, "居住與水電", "bank_transfer", { isFixed: true }),
    mk("03", "午餐", 150, "餐飲美食", "cash"),
    mk("05", "全聯福利中心", 856, "購物消費", "credit_card", { items: ["牛奶", "雞蛋"], member: secondId }),
    mk("08", "捷運", 560, "交通與愛車", "easycard", { member: secondId }),
    mk("10", "薪資", 52000, "薪資獎金", "bank_transfer", { kind: "income", type: "income", mainCategory: "收入", signedAmount: 52000, countsAsExpense: false }),
    mk("12", "信用卡繳款", 856, "投資與繳款", "bank_transfer", { kind: "card_payment", type: "fund", mainCategory: "資金流動", countsAsExpense: false }),
  ];
}

function normalizeTx(tx) {
  const mapped = mapLegacyCategory(
    tx.subCategory || tx.category || "",
    tx.kind || "",
    { merchant: tx.merchant, title: tx.title, items: tx.items, note: tx.note }
  );
  const subCategory = tx.subCategory || mapped.subCategory || tx.category || "購物消費";
  const isRefund = tx.kind === "refund" || tx.type === "refund" || tx.txType === "refund" || subCategory === "退款/回饋";
  const type = isRefund ? "refund" : (tx.type || tx.txType || mapped.type || "expense");
  const mainCategory = tx.mainCategory || SUB_TO_MAIN[subCategory] || mapped.mainCategory;
  const amount = tx.amount == null ? null : Math.abs(Math.round(Number(tx.amount)));
  let signed = tx.signedAmount == null ? amount : Math.round(Number(tx.signedAmount));
  if (signed != null) signed = type === "refund" ? -Math.abs(signed) : Math.abs(signed);
  return {
    id: tx.id || uid(),
    occurredAt: tx.occurredAt || tx.date || new Date().toISOString(),
    date: tx.date && /^\d{4}-\d{2}-\d{2}$/.test(tx.date) && !tx.occurredAt ? tx.date : taipeiDate(tx.occurredAt || tx.date || todayStr()),
    merchant: tx.merchant || tx.title || "",
    title: tx.title || tx.merchant || "",
    items: Array.isArray(tx.items) ? tx.items : [],
    amount, signedAmount: signed,
    type, txType: type, mainCategory, subCategory, category: subCategory,
    paymentMethod: tx.paymentMethod || "unknown",
    cardId: tx.cardId || "",
    cardLast4: tx.cardLast4 || "",
    member: tx.member ? String(tx.member).trim() : "",
    project: tx.project || "",
    note: tx.note || "",
    currency: tx.currency || "TWD",
    originalAmount: tx.originalAmount == null ? null : Number(tx.originalAmount),
    fxRate: tx.fxRate == null ? null : Number(tx.fxRate),
    isFixed: !!tx.isFixed,
    installmentTotal: tx.installmentTotal ? Number(tx.installmentTotal) : null,
    installmentPeriods: tx.installmentPeriods ? Number(tx.installmentPeriods) : null,
    installmentIndex: tx.installmentIndex ? Number(tx.installmentIndex) : null,
    kind: tx.kind || (type === "refund" ? "refund" : type === "income" ? "income" : type === "fund" ? "transfer" : "expense"),
    countsAsExpense: type === "expense" || type === "refund",
    confidence: tx.confidence == null ? 1 : tx.confidence,
    needsReview: !!tx.needsReview,
    sources: tx.sources || (tx.source ? [tx.source] : []),
    invoiceNo: tx.invoiceNo || "",
  };
}

function allTx() {
  if (txCache) return txCache;
  txById = new Map();
  for (const tx of serverTx) txById.set(tx.id, tx);
  for (const tx of store.localTx) txById.set(tx.id, normalizeTx(tx));
  for (const [id, patch] of Object.entries(store.edits || {})) {
    if (txById.has(id)) txById.set(id, normalizeTx(Object.assign({}, txById.get(id), patch)));
  }
  for (const id of store.deleted || []) txById.delete(id);
  txCache = [...txById.values()].sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
  txByMonth = new Map();
  txByYear = new Map();
  for (const tx of txCache) {
    const ym = tx.date.slice(0, 7);
    const yr = tx.date.slice(0, 4);
    let mArr = txByMonth.get(ym);
    if (!mArr) txByMonth.set(ym, mArr = []);
    mArr.push(tx);
    let yArr = txByYear.get(yr);
    if (!yArr) txByYear.set(yr, yArr = []);
    yArr.push(tx);
  }
  return txCache;
}

function findTxCard(tx) {
  const { byId, byLast4 } = cardIndex();
  return (tx.cardId && byId.get(tx.cardId)) || (tx.cardLast4 && byLast4.get(tx.cardLast4)) || null;
}
// Effective member of a transaction: explicit member > cardholder of matched card > primary owner.
function txMemberId(tx) {
  if (tx.member) {
    const resolved = resolveMemberId(tx.member);
    if (resolved) return resolved;
  }
  const card = findTxCard(tx);
  if (card && card.member && card.member !== "shared") {
    const resolvedCardOwner = resolveMemberId(card.member);
    if (resolvedCardOwner) return resolvedCardOwner;
  }
  return store.defaultMember || store.members[0].id;
}
function inScope(tx, scope = normalizeViewScope()) {
  if (!isMultiMember() || scope === "all") return true;
  return txMemberId(tx) === scope;
}
function visibleCards(scope = normalizeViewScope()) {
  if (!isMultiMember() || scope === "all") return store.cards;
  return store.cards.filter((c) => !c.member || c.member === "shared" || c.member === scope);
}
function visibleFixedItems(scope = normalizeViewScope()) {
  const items = store.fixedItems || [];
  if (!isMultiMember() || scope === "all") return items;
  return items.filter((f) => !f.member || f.member === "shared" || f.member === scope);
}
function effectiveBudgets(scope = normalizeViewScope()) {
  if (!isMultiMember()) return store.budgets || {};
  if (scope !== "all") return (store.memberBudgets && store.memberBudgets[scope]) || {};
  // Family combined view: use family budget if set for a category, else sum individual member budgets.
  const combined = Object.assign({}, store.budgets || {});
  const subs = Object.keys(CATEGORY_GROUPS).filter((m) => m !== "收入" && m !== "資金流動").flatMap((m) => CATEGORY_GROUPS[m]);
  for (const sub of subs) {
    if (Number(combined[sub]) > 0) continue;
    let memberSum = 0;
    for (const m of store.members) {
      memberSum += Number((store.memberBudgets && store.memberBudgets[m.id] && store.memberBudgets[m.id][sub]) || 0);
    }
    if (memberSum > 0) combined[sub] = memberSum;
  }
  return combined;
}

const isTravel = (tx) => tx.mainCategory === "專案支出" || !!tx.project;
function monthTx(month, includeTravel, scope = normalizeViewScope()) {
  allTx();
  const rows = txByMonth.get(month) || [];
  return rows.filter((tx) => inScope(tx, scope) && (includeTravel || !isTravel(tx)));
}
function yearTx(year, scope = normalizeViewScope()) {
  allTx();
  return (txByYear.get(String(year)) || []).filter((tx) => inScope(tx, scope));
}
function txMatchesCard(tx, cardId) {
  const card = cardIndex().byId.get(cardId);
  if (!card) return tx.cardId === cardId;
  return tx.cardId === card.id || Boolean(card.last4 && tx.cardLast4 && card.last4 === tx.cardLast4);
}
function cardName(tx) {
  const card = findTxCard(tx);
  return card ? card.name : (PAYMENT_LABELS[tx.paymentMethod] || tx.paymentMethod || "支付方式未知");
}
function txSources(tx) {
  const raw = Array.isArray(tx.sources) && tx.sources.length ? tx.sources : (tx.source ? [tx.source] : ["manual"]);
  return [...new Set(raw.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))];
}
function sourceLabel(tx) {
  const labels = txSources(tx).map((s) => SOURCE_LABELS[s] || s);
  return [...new Set(labels)].join("＋") || "手動";
}
function sourceBadgeHtml(tx) {
  const srcs = txSources(tx);
  const cls = tx.needsReview ? "srcBadge warn" : (srcs.length >= 2 ? "srcBadge merged" : "srcBadge");
  const prefix = srcs.length >= 2 ? "✓ " : "";
  return `<span class="${cls}" title="資料來源">${prefix}來源:${escapeHtml(sourceLabel(tx))}</span>`;
}

// ---------- Top View Switcher & Member Selects ----------
function renderMemberBar() {
  ensureMembers();
  const bar = $("memberBar");
  const multi = isMultiMember();
  bar.hidden = !multi;
  const scope = normalizeViewScope();
  if (multi) {
    bar.innerHTML = `<button type="button" data-scope="all" class="${scope === "all" ? "active" : ""}">家庭合計</button>` +
      store.members.map((m) => `<button type="button" data-scope="${escapeHtml(m.id)}" class="${scope === m.id ? "active" : ""}">${escapeHtml(m.name)}</button>`).join("");
  }
  $("entryMemberWrap").hidden = !multi;
  const memberOpts = options(store.members.map((m) => [m.id, m.name]));
  const sharedAndMemberOpts = `<option value="shared">家庭共用</option>` + memberOpts;
  const defaultEntryMember = scope !== "all" ? scope : getMyMemberId();

  const keepEntry = $("entryMember").value;
  $("entryMember").innerHTML = memberOpts;
  $("entryMember").value = store.members.some((m) => m.id === keepEntry) ? keepEntry : defaultEntryMember;

  const keepFMember = $("fMember").value;
  $("fMember").innerHTML = memberOpts;
  $("fMember").value = store.members.some((m) => m.id === keepFMember) ? keepFMember : $("entryMember").value;

  const keepCMember = $("cMember").value;
  $("cMember").innerHTML = sharedAndMemberOpts;
  $("cMember").value = keepCMember && (keepCMember === "shared" || store.members.some((m) => m.id === keepCMember)) ? keepCMember : "shared";

  const keepFxMember = $("fxMember").value;
  $("fxMember").innerHTML = sharedAndMemberOpts;
  $("fxMember").value = keepFxMember && (keepFxMember === "shared" || store.members.some((m) => m.id === keepFxMember)) ? keepFxMember : "shared";

  const keepBatchMember = $("batchMember").value;
  $("batchMember").innerHTML = `<option value="">改歸屬成員（不更改）</option>` + memberOpts;
  $("batchMember").value = store.members.some((m) => m.id === keepBatchMember) ? keepBatchMember : "";
}

$("memberBar").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-scope]");
  if (!btn) return;
  viewScope = btn.dataset.scope;
  localStorage.setItem(VIEW_SCOPE_KEY, viewScope);
  const targetMember = viewScope !== "all" ? viewScope : getMyMemberId();
  $("entryMember").value = targetMember;
  if (!$("fId").value) $("fMember").value = targetMember;
  renderMemberBar();
  renderAll();
});
$("entryMember").addEventListener("change", () => {
  if (!$("fId").value) $("fMember").value = $("entryMember").value;
});

// ---------- Backend Sync ----------
async function api(action, payload) {
  if (!settings.endpoint || !settings.token) throw new Error("尚未設定 Apps Script 網址與 token");
  const res = await fetch(settings.endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ token: settings.token, action, timestamp: Date.now(), nonce: uid(), ...(payload || {}) }),
    signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined,
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "request failed");
  return data;
}
async function tryApi(action, payload) {
  if (demoMode) return null;
  try { return await api(action, payload); } catch (e) { return null; }
}
async function syncSettingsToBackend() {
  store.settingsDirty = true;
  saveStore();
  const { members, defaultMember, cards, budgets, memberBudgets, projects, templates, fixedItems, usualPayment } = store;
  const res = await tryApi("saveSettings", {
    settings: { members, defaultMember, cards, budgets, memberBudgets, projects, templates, fixedItems, usualPayment },
  });
  if (res) { store.settingsDirty = false; saveStore(); }
}
async function applyBackendSettings(incomingSettings) {
  if (store.settingsDirty) {
    await syncSettingsToBackend();
    if (store.settingsDirty) return;
  }
  if (incomingSettings && Object.keys(incomingSettings).length) {
    Object.assign(store, incomingSettings, { settingsDirty: false });
    saveStore();
    renderMemberBar();
  }
}
async function loadSettingsFromBackend() {
  if (store.settingsDirty) {
    await syncSettingsToBackend();
    if (store.settingsDirty) return;
  }
  const data = await tryApi("getSettings", {});
  if (data && data.settings) await applyBackendSettings(data.settings);
}
async function flushPendingTransactions() {
  if (demoMode) return;
  let changed = false;
  if (store.deleted && store.deleted.length) {
    const batchDel = await tryApi("batchDelete", { ids: store.deleted });
    if (batchDel) { store.deleted = []; changed = true; }
    else {
      for (const id of [...store.deleted]) {
        if (await tryApi("delete", { id })) { store.deleted = store.deleted.filter((x) => x !== id); changed = true; }
      }
    }
  }
  const pendingUpserts = [
    ...(store.localTx || []).filter((t) => t.amount > 0).map(normalizeTx),
    ...Object.values(store.edits || {}).map(normalizeTx).filter((t) => t.amount > 0),
  ];
  if (pendingUpserts.length) {
    const batchUp = await tryApi("batchUpsert", { transactions: pendingUpserts });
    if (batchUp) {
      const doneIds = new Set(pendingUpserts.map((t) => t.id));
      store.localTx = (store.localTx || []).filter((t) => !doneIds.has(t.id));
      for (const id of doneIds) delete store.edits[id];
      changed = true;
    } else {
      for (const tx of pendingUpserts) {
        if (await tryApi("upsert", { transaction: tx })) {
          store.localTx = (store.localTx || []).filter((t) => t.id !== tx.id);
          delete store.edits[tx.id];
          changed = true;
        }
      }
    }
  }
  if (changed) saveStore();
}

let loadPromise = null;
let gmailSyncPromise = null;
let lastSyncAt = Number(localStorage.getItem(LAST_SYNC_KEY) || 0);

function recordGmailSyncTime() {
  lastSyncAt = Date.now();
  try { localStorage.setItem(LAST_SYNC_KEY, String(lastSyncAt)); } catch (e) { /* ignore */ }
}

function syncGmailInBackground(manual = false) {
  if (demoMode || !settings.endpoint || !settings.token) return Promise.resolve();
  if (gmailSyncPromise) return gmailSyncPromise;
  const syncBtn = $("syncBtn");
  if (manual) { syncBtn.disabled = true; syncBtn.textContent = "掃描信件…"; }
  $("modeLabel").textContent = "已連線・背景掃描新信件…";

  gmailSyncPromise = (async () => {
    try {
      const res = await api("sync", { days: manual ? 3 : 2, includeList: true });
      recordGmailSyncTime();
      if (Array.isArray(res.transactions)) {
        serverTx = res.transactions.map(normalizeTx);
        saveServerTxCache();
        invalidateCache();
        renderAll();
        showToast(`同步完成：更新 ${res.changed} 筆紀錄`);
      } else if (res.changed === undefined) {
        const legacyChanged = (Array.isArray(res.gmail) ? res.gmail.length : 0)
          + (Array.isArray(res.einvoice) ? res.einvoice.length : 0);
        if (legacyChanged > 0) {
          const listed = await api("list", {});
          serverTx = (listed.transactions || []).map(normalizeTx);
          saveServerTxCache();
          invalidateCache();
          renderAll();
          showToast("已同步最新郵件紀錄");
        } else if (manual) {
          showToast("已是最新狀態，沒有新信件");
        }
      } else if (manual) {
        showToast(res.changed > 0 ? `同步完成：更新 ${res.changed} 筆` : "已是最新狀態，沒有新信件");
      }
      $("modeLabel").textContent = "已連線・自動同步";
      setStatus("同步完成");
    } catch (err) {
      $("modeLabel").textContent = "已連線・自動同步";
      if (manual) showToast("郵件掃描逾時或失敗：" + err.message);
    } finally {
      if (manual) { syncBtn.disabled = false; syncBtn.textContent = "立即同步"; }
      gmailSyncPromise = null;
    }
  })();
  return gmailSyncPromise;
}

function load(autoSync, manual = false) {
  if (loadPromise) return loadPromise;
  loadPromise = loadInner(autoSync, manual).finally(() => { loadPromise = null; });
  return loadPromise;
}
async function loadInner(autoSync, manual = false) {
  $("endpointInput").value = settings.endpoint;
  $("tokenInput").value = settings.token;
  if (!settings.endpoint || !settings.token) {
    demoMode = true;
    hasCachedServerTx = false;
    serverTx = demoData(); invalidateCache();
    $("modeLabel").textContent = "示範模式";
    renderMemberBar();
    renderAll();
    return;
  }
  demoMode = false;
  const syncBtn = $("syncBtn");
  if (!hasCachedServerTx) { syncBtn.disabled = true; syncBtn.textContent = "載入中…"; }
  try {
    await flushPendingTransactions();
    const data = await api("list", { includeSettings: true });
    serverTx = (data.transactions || []).map(normalizeTx);
    saveServerTxCache();
    invalidateCache();
    if (data.hasSettings) await applyBackendSettings(data.settings);
    else await loadSettingsFromBackend();
    $("modeLabel").textContent = "已連線・自動同步";
    setStatus("載入完成");
    renderMemberBar();
    renderAll();

    if (manual) {
      syncBtn.disabled = false;
      await syncGmailInBackground(true);
    } else if (autoSync && Date.now() - lastSyncAt > 15 * 60e3) {
      syncGmailInBackground(false);
    }
  } catch (err) {
    if (hasCachedServerTx) {
      demoMode = false;
      $("modeLabel").textContent = "離線模式（顯示上次同步帳目）";
      setStatus("目前離線，新記帳會先存本機並於連線後自動補同步");
    } else {
      demoMode = true;
      serverTx = demoData(); invalidateCache();
      $("modeLabel").textContent = "連線失敗（顯示示範資料）";
      setStatus("載入失敗：" + err.message);
    }
    renderMemberBar();
    renderAll();
  } finally {
    if (!gmailSyncPromise) { syncBtn.disabled = false; syncBtn.textContent = "立即同步"; }
  }
}

// ---------- 1. 總覽 (Home) ----------
function monthStats(month, includeTravel) {
  const scope = normalizeViewScope();
  const rows = monthTx(month, includeTravel, scope);
  const income = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  const expense = sum(rows.filter((t) => t.countsAsExpense));
  const activeBudgets = effectiveBudgets(scope);
  const budgetTotal = Object.values(activeBudgets).reduce((s, v) => s + (Number(v) || 0), 0);
  const net = income - expense;
  const curMonth = monthStr();
  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const day = month === curMonth ? Number(todayStr().slice(8, 10)) : (month > curMonth ? 1 : daysInMonth);
  const remainingDays = Math.max(1, daysInMonth - day + 1);
  const remainingBudget = budgetTotal ? budgetTotal - expense : null;
  const dailySuggest = remainingBudget == null || month < curMonth ? null : Math.max(0, remainingBudget) / remainingDays;
  return { income, expense, net, savingsRate: income ? net / income : null, budgetTotal, remainingBudget, dailySuggest };
}
const kpiHtml = (items) => items.map(([label, value]) => `<div class="kpi"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`).join("");

function cardExpiryState(card) {
  if (!card.expiry) return "";
  const expMonth = String(card.expiry).slice(0, 7);
  if (expMonth < monthStr()) return "expired";
  if (expMonth <= shiftMonth(monthStr(), 2)) return "soon";
  return "";
}
function monthSpendByCard(month) {
  const spend = {};
  for (const tx of monthTx(month, true, "all")) {
    if (!tx.countsAsExpense) continue;
    const card = findTxCard(tx);
    if (card) spend[card.id] = (spend[card.id] || 0) + (tx.signedAmount || 0);
  }
  return spend;
}
function renderAlerts(month) {
  const scope = normalizeViewScope();
  const alerts = [];
  const rows = monthTx(month, true, scope).filter((t) => t.countsAsExpense);
  const bySub = groupSum(rows, (t) => t.subCategory);
  const activeBudgets = effectiveBudgets(scope);
  for (const [sub, budget] of Object.entries(activeBudgets)) {
    if (!budget) continue;
    const spent = Math.max(0, bySub[sub] || 0);
    const st = budgetStatus(spent, Number(budget));
    if (st.level === "red") alerts.push(["red", `預算超支：${sub} 已用 ${Math.round(st.pct)}%（${money(spent)} / ${money(budget)}）`]);
    else if (st.level === "yellow") alerts.push(["yellow", `預算提醒：${sub} 已用 ${Math.round(st.pct)}%（${money(spent)} / ${money(budget)}）`]);
  }
  const fixedOf = (m) => groupSum(monthTx(m, true, scope).filter((t) => t.countsAsExpense && (t.isFixed || t.mainCategory === "固定支出")), (t) => t.merchant);
  for (const a of fixedExpenseAlerts(
    Object.entries(fixedOf(month)).map(([name, amount]) => ({ name, amount })),
    Object.entries(fixedOf(shiftMonth(month, -1))).map(([name, amount]) => ({ name, amount }))
  )) alerts.push(["yellow", `固定支出上漲：${a.name} ${money(a.previousAmount)} → ${money(a.amount)}（+${Math.round(a.increasePct)}%）`]);

  const spend = monthSpendByCard(month);
  for (const card of visibleCards(scope)) {
    const exp = cardExpiryState(card);
    if (exp === "expired") alerts.push(["red", `卡片已到期：${card.name}，請改綁訂閱`]);
    else if (exp === "soon") alerts.push(["yellow", `卡片將到期：${card.name}（${card.expiry}）`]);
    if (card.status === "disabled" && (card.bindings || []).some((b) => b.status === "使用中")) {
      alerts.push(["red", `停用卡仍有綁定：${card.name}`]);
    }
    if (card.rewardCap && card.rateGeneral) {
      const earned = Math.max(0, spend[card.id] || 0) * Number(card.rateGeneral) / 100;
      if (earned >= card.rewardCap * 0.8) alerts.push(["yellow", `回饋近上限：${card.name} 約 ${money(earned)} / ${money(card.rewardCap)}`]);
    }
  }
  const today = todayStr();
  for (const f of visibleFixedItems(scope)) {
    if (f.nextDue && f.nextDue >= today) {
      const days = Math.round((new Date(f.nextDue + "T00:00:00Z") - new Date(today + "T00:00:00Z")) / 86400000);
      if (days <= 7) alerts.push(["info", `即將扣款：${f.name} ${money(f.amount)}（${days ? days + " 天後" : "今天"}）`]);
    }
  }
  $("alerts").innerHTML = alerts.map(([level, text]) => `<div class="alert ${level}">${escapeHtml(text)}</div>`).join("");
}

function renderInvoiceLottery() {
  const scope = normalizeViewScope();
  const info = invoiceLotteryInfo(todayStr());
  const fmtDate = (d) => `${d.slice(0, 4)}/${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const countIn = (p) => {
    const set = new Set();
    for (const t of allTx()) {
      if (inScope(t, scope) && t.invoiceNo && t.date >= p.periodStart && t.date <= p.periodEnd) set.add(t.invoiceNo);
    }
    return set.size;
  };
  const row = (name, p) => {
    const n = countIn(p);
    const cls = p.status === "可領獎" ? "win" : p.status === "已過期" ? "expired" : "";
    return `<div class="lotteryRow">
      <div class="lotteryHead"><span>${name} ${p.rocYear}年${p.label}</span><span class="badge lotteryBadge ${cls}">${p.status}</span></div>
      <div class="txMeta">開獎 ${fmtDate(p.drawDate)}・領獎至 ${fmtDate(p.claimDeadline)}${n ? `・已存 ${n} 張` : ""}</div>
    </div>`;
  };
  $("invoiceLottery").innerHTML = row("本期", info.current) + row("上期", info.previous);
}

function renderHome() {
  const scope = normalizeViewScope();
  const multi = isMultiMember();
  const month = $("monthInput").value || monthStr();
  const includeTravel = $("includeTravel").checked;
  const s = monthStats(month, includeTravel);

  $("heroLabel").textContent = !multi ? "本月支出" : (scope === "all" ? "家庭本月支出" : `${memberName(scope)}・本月支出`);
  $("heroExpense").textContent = money(s.expense);
  $("kpis").innerHTML = [
    ["本月收入", money(s.income)],
    ["淨結餘", money(s.net)],
    ["儲蓄率", s.savingsRate == null ? "—" : Math.round(s.savingsRate * 100) + "%"],
  ].map(([l, v]) => `<div class="heroStat"><span>${escapeHtml(l)}</span><strong>${escapeHtml(v)}</strong></div>`).join("");

  const hb = $("heroBudget");
  if (s.budgetTotal > 0) {
    const st = budgetStatus(Math.max(0, s.expense), s.budgetTotal);
    const pct = Math.max(0, Math.min(100, Math.round(st.pct)));
    const dailyTxt = s.dailySuggest != null ? `・每日建議可花 ${money(s.dailySuggest)}` : "";
    hb.hidden = false;
    hb.innerHTML = `<div class="barRow"><span>預算剩餘 ${money(s.remainingBudget)}${escapeHtml(dailyTxt)}</span><span>${Math.round(st.pct)}%</span></div><div class="bar"><i class="${st.level}" style="width:${pct}%"></i></div>`;
  } else {
    hb.hidden = true;
  }

  const review = allTx().filter((t) => t.needsReview && inScope(t, scope));
  const junkCount = review.filter((t) => !t.amount || t.amount <= 0).length;
  $("reviewCard").hidden = review.length === 0;
  const junkBtn = $("clearJunkReviewBtn");
  junkBtn.hidden = junkCount === 0;
  if (junkCount > 0) junkBtn.textContent = `一鍵清除缺金額通知 (${junkCount})`;
  $("reviewList").innerHTML = review.map((tx) => {
    const mTag = multi && scope === "all" ? `<span class="memberBadge">${escapeHtml(memberName(txMemberId(tx)))}</span>` : "";
    return `<li><div class="txTop"><span class="txTitle">${mTag}${escapeHtml(tx.merchant || "待確認商家")} ${tx.amount ? money(tx.signedAmount != null ? tx.signedAmount : tx.amount) : "（缺金額）"}</span>
    <span class="txActions"><button type="button" class="small ghost" data-edit="${escapeHtml(tx.id)}">編輯</button>
    <button type="button" class="small" data-confirm="${escapeHtml(tx.id)}">確認</button>
    <button type="button" class="small danger" data-delete="${escapeHtml(tx.id)}">刪除</button></span></div>
    <div class="txMeta">${sourceBadgeHtml(tx)}<span class="badge">${escapeHtml(cardName(tx))}</span>${escapeHtml(tx.subCategory)}・${escapeHtml(tx.date)}${tx.invoiceNo ? "・發票:" + escapeHtml(tx.invoiceNo) : ""}</div></li>`;
  }).join("");

  renderAlerts(month);
  renderInvoiceLottery();

  const rows = monthTx(month, includeTravel, scope).filter((t) => t.countsAsExpense);
  const bySub = groupSum(rows, (t) => t.subCategory);
  const activeBudgets = effectiveBudgets(scope);
  const budgetEntries = Object.entries(activeBudgets).filter(([, v]) => Number(v) > 0);
  $("budgetBarsCard").hidden = budgetEntries.length === 0;
  if (budgetEntries.length) {
    $("budgetBars").innerHTML = budgetEntries.map(([sub, budget]) => {
      const spent = Math.max(0, bySub[sub] || 0);
      const st = budgetStatus(spent, Number(budget));
      const pct = Math.max(0, Math.min(100, Math.round(st.pct)));
      return `<div class="barRow"><span>${escapeHtml(sub)}</span><span>${money(spent)} / ${money(budget)}</span></div><div class="bar"><i class="${st.level}" style="width:${pct}%"></i></div>`;
    }).join("");
  }

  const byMain = groupSum(rows.filter((t) => t.type !== "refund"), (t) => t.mainCategory);
  const byCard = groupSum(rows, cardName);
  const share = (obj) => {
    const pos = Object.entries(obj).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const denom = Math.max(1, pos.reduce((a, [, v]) => a + v, 0));
    return pos.map(([k, v]) =>
      `<div class="barRow"><span>${escapeHtml(k)}</span><span>${money(v)}（${Math.round(v / denom * 100)}%）</span></div><div class="bar"><i style="width:${Math.max(0, Math.min(100, v / denom * 100))}%"></i></div>`).join("");
  };
  const mainHtml = share(byMain);
  let memberHtml = "";
  if (multi && scope === "all" && rows.length) {
    const byMember = groupSum(rows, (t) => memberName(txMemberId(t)));
    const mBars = share(byMember);
    if (mBars) memberHtml = `<h3>家庭成員支出佔比</h3>${mBars}<h3>分類結構</h3>`;
  }
  $("structure").innerHTML = mainHtml
    ? `${memberHtml}${mainHtml}<h3>支付方式佔比</h3>${share(byCard)}`
    : `<p class="muted smallText">本月尚無支出紀錄。</p>`;

  const fixed = sum(rows.filter((t) => t.mainCategory === "固定支出" || t.isFixed));
  const variable = sum(rows) - fixed;
  const tot = Math.max(1, fixed + variable);
  $("fixedVariable").textContent = rows.length ? `固定 ${Math.round(fixed / tot * 100)}%・變動 ${Math.round(variable / tot * 100)}%` : "";

  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  const data = months.map((m) => ({ m, ...monthStats(m, includeTravel) }));
  const max = Math.max(1, ...data.map((d) => Math.max(d.income, Math.max(0, d.expense))));
  const W = 600, H = 165, bw = W / data.length;
  const bars = data.map((d, i) => {
    const x = i * bw + 14, w = (bw - 28) / 2;
    const ih = (Math.max(0, d.income) / max) * 115;
    const eh = (Math.max(0, d.expense) / max) * 115;
    return `<rect x="${x}" y="${132 - ih}" width="${w}" height="${ih}" rx="4" fill="#14b8a6"><title>${d.m} 收入 ${money(d.income)}</title></rect>` +
      `<rect x="${x + w + 3}" y="${132 - eh}" width="${w}" height="${eh}" rx="4" fill="#f59e0b"><title>${d.m} 支出 ${money(d.expense)}</title></rect>` +
      `<text x="${x + w + 1.5}" y="152" font-size="12" fill="currentColor" text-anchor="middle">${Number(d.m.slice(5))}月</text>`;
  }).join("");
  $("trendChart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近6個月收支趨勢">${bars}</svg><p class="muted smallText">綠：收入　橘：支出</p>`;
}

// ---------- 2. 記帳 / 編輯 / 刪除 ----------
async function saveTx(tx, render = true) {
  tx = normalizeTx(tx);
  const res = await tryApi("upsert", { transaction: tx });
  if (res) {
    const saved = res.transaction ? normalizeTx(res.transaction) : tx;
    const i = serverTx.findIndex((t) => t.id === saved.id);
    if (i >= 0) serverTx[i] = saved; else serverTx.unshift(saved);
    saveServerTxCache();
    store.localTx = store.localTx.filter((t) => t.id !== tx.id && t.id !== saved.id);
    delete store.edits[tx.id];
    tx = saved;
  } else if (serverTx.some((t) => t.id === tx.id)) {
    store.edits[tx.id] = tx;
  } else {
    const i = store.localTx.findIndex((t) => t.id === tx.id);
    if (i >= 0) store.localTx[i] = tx; else store.localTx.unshift(tx);
  }
  if (tx.paymentMethod && tx.paymentMethod !== "unknown") store.usualPayment = tx.paymentMethod;
  saveStore();
  if (render) renderAll();
  tx.backendOk = demoMode || !!res;
  return tx;
}

async function deleteTx(id, render = true) {
  const res = await tryApi("delete", { id });
  if (res) { serverTx = serverTx.filter((t) => t.id !== id); saveServerTxCache(); }
  else if (!store.deleted.includes(id)) store.deleted.push(id);
  store.localTx = store.localTx.filter((t) => t.id !== id);
  delete store.edits[id];
  selectedTxIds.delete(id);
  saveStore();
  if (render) renderAll();
  return demoMode || !!res;
}

function setTypeUI(type) {
  $("fType").value = type;
  document.querySelectorAll("#typePills button").forEach((b) => b.classList.toggle("active", b.dataset.type === type));
}

function fillCategorySelects() {
  const mains = Object.keys(CATEGORY_GROUPS);
  $("fMain").innerHTML = mains.map((m) => `<option>${escapeHtml(m)}</option>`).join("");
  const subs = mains.flatMap((m) => CATEGORY_GROUPS[m]);
  $("qCategory").innerHTML = `<option value="">全部分類</option>` + subs.map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  $("batchCategory").innerHTML = `<option value="">改分類（不更改）</option>` + subs.map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  $("fxCategory").innerHTML = (CATEGORY_GROUPS["固定支出"] || []).map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  const pays = Object.entries(PAYMENT_LABELS);
  $("fPayment").innerHTML = options(pays);
  $("batchPayment").innerHTML = `<option value="">改支付方式（不更改）</option>` + options(pays);
  updateSubSelect();
}
function updateSubSelect(selected) {
  const subs = CATEGORY_GROUPS[$("fMain").value] || [];
  $("fSub").innerHTML = subs.map((s) => `<option ${s === selected ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
}
function syncTypeFromCategory() {
  const main = $("fMain").value, sub = $("fSub").value;
  if (sub === "退款/回饋") setTypeUI("refund");
  else if (main === "收入") setTypeUI("income");
  else if (main === "資金流動") setTypeUI("fund");
  else setTypeUI("expense");
}
function applyTypeSelection(type) {
  setTypeUI(type);
  if (type === "refund") {
    $("fMain").value = "收入";
    updateSubSelect("退款/回饋");
  } else {
    $("fMain").value = type === "income" ? "收入" : type === "fund" ? "資金流動" : "變動支出";
    updateSubSelect();
    if (type === "income" && $("fSub").value === "退款/回饋") updateSubSelect("薪資獎金");
  }
}
function fillCardSelects() {
  const keep = ["fCard", "fxCard", "qCard", "batchCard"].map((id) => $(id).value);
  const cardItems = store.cards.map((c) => [c.id, isMultiMember() && c.member && c.member !== "shared" ? `${c.name}（${memberName(c.member)}）` : c.name]);
  const opts = `<option value="">不指定</option>` + options(cardItems);
  $("fCard").innerHTML = opts;
  $("fxCard").innerHTML = opts;
  $("batchCard").innerHTML = `<option value="">改信用卡（不更改）</option><option value="__clear__">清除信用卡綁定</option>` + options(cardItems);
  $("qCard").innerHTML = `<option value="">全部</option>` +
    options(cardItems.map(([id, label]) => ["card:" + id, label])) +
    options(Object.entries(PAYMENT_LABELS).map(([v, l]) => ["pay:" + v, l]));
  ["fCard", "fxCard", "qCard", "batchCard"].forEach((id, i) => { $(id).value = keep[i]; });
  $("projectNames").innerHTML = store.projects.map((p) => `<option value="${escapeHtml(p.name)}">`).join("");
}
function resetForm() {
  $("txForm").reset();
  $("fId").value = "";
  $("fDate").value = todayStr();
  setTypeUI("expense");
  $("fMain").value = "變動支出";
  updateSubSelect("餐飲美食");
  $("fPayment").value = store.usualPayment || "cash";
  $("fCurrency").value = "TWD";
  const scope = normalizeViewScope();
  const activeWriter = scope !== "all" ? scope : getMyMemberId();
  if ($("entryMember")) $("entryMember").value = activeWriter;
  if ($("fMember")) $("fMember").value = activeWriter;
  $("formTitle").textContent = "手動記一筆";
  $("txOriginHint").hidden = true;
  $("txOriginHint").textContent = "";
  $("instHint").textContent = "";
  $("advDrawer").open = false;
}
function fillForm(tx) {
  $("fId").value = tx.id;
  $("fDate").value = tx.date;
  setTypeUI(tx.type || "expense");
  $("fMerchant").value = tx.merchant;
  $("fAmount").value = tx.amount == null ? "" : Math.abs(tx.amount);
  $("fMain").value = tx.mainCategory;
  updateSubSelect(tx.subCategory);
  $("fPayment").value = tx.paymentMethod;
  $("fCard").value = tx.cardId || "";
  $("fMember").value = txMemberId(tx);
  $("fProject").value = tx.project || "";
  $("fNote").value = tx.note || "";
  const isForeign = tx.currency && tx.currency !== "TWD";
  $("fCurrency").value = tx.currency || "TWD";
  $("fOriginal").value = isForeign && tx.originalAmount != null ? tx.originalAmount : "";
  $("fFx").value = isForeign && tx.fxRate != null ? tx.fxRate : "";
  $("fFixed").checked = !!tx.isFixed;
  $("fInstTotal").value = tx.installmentTotal || "";
  $("fInstPeriods").value = tx.installmentPeriods || "";
  $("fInstIndex").value = tx.installmentIndex || "";
  $("formTitle").textContent = tx.id ? "編輯紀錄" : "手動記一筆";
  const originEl = $("txOriginHint");
  if (tx.id) {
    const parts = [`資料來源：${sourceLabel(tx)}`];
    if (tx.invoiceNo) parts.push(`發票號碼：${tx.invoiceNo}`);
    if (tx.cardLast4) parts.push(`卡號末四碼：${tx.cardLast4}`);
    if (tx.needsReview) parts.push("狀態：待確認");
    originEl.textContent = parts.join(" ｜ ");
    originEl.hidden = false;
  } else {
    originEl.hidden = true;
  }
  $("advDrawer").open = Boolean(tx.cardId || tx.project || tx.note || tx.isFixed || isForeign || tx.installmentTotal);
  updateInstHint();
  switchTab("entry");
  $("txForm").scrollIntoView({ behavior: "smooth", block: "start" });
}
function updateInstHint() {
  const total = Number($("fInstTotal").value), periods = Number($("fInstPeriods").value), index = Number($("fInstIndex").value) || 1;
  if (total && periods) {
    const info = installmentInfo(total, periods, index);
    $("instHint").textContent = `分期試算：當期 ${money(info.currentAmount)}，剩餘 ${info.remainingPeriods} 期（${money(info.remainingAmount)}）`;
    if (!$("fAmount").value) $("fAmount").value = info.currentAmount;
  } else $("instHint").textContent = "";
}
function formTx() {
  const currency = $("fCurrency").value;
  const isForeign = currency !== "TWD";
  const original = isForeign && $("fOriginal").value ? Number($("fOriginal").value) : null;
  const fx = isForeign && $("fFx").value ? Number($("fFx").value) : (isForeign ? null : 1);
  let amount = $("fAmount").value ? Number($("fAmount").value) : null;
  if (isForeign && original && fx) amount = convertCurrency(original, fx);
  const type = $("fType").value;
  const cardId = $("fCard").value;
  const card = cardIndex().byId.get(cardId);
  const existing = $("fId").value ? (allTx(), txById.get($("fId").value)) : null;
  return normalizeTx({
    id: $("fId").value || uid(),
    occurredAt: $("fDate").value + "T12:00:00+08:00",
    merchant: $("fMerchant").value.trim(),
    amount,
    signedAmount: amount == null ? null : (type === "refund" ? -Math.abs(amount) : Math.abs(amount)),
    type, mainCategory: $("fMain").value, subCategory: $("fSub").value,
    paymentMethod: $("fPayment").value, cardId,
    cardLast4: card && card.last4 ? card.last4 : (existing ? existing.cardLast4 : ""),
    invoiceNo: existing ? existing.invoiceNo : "",
    member: $("fMember").value || $("entryMember").value || getMyMemberId(),
    project: $("fProject").value.trim(), note: $("fNote").value.trim(),
    currency, originalAmount: isForeign ? original : amount, fxRate: fx,
    isFixed: $("fFixed").checked,
    installmentTotal: $("fInstTotal").value ? Number($("fInstTotal").value) : null,
    installmentPeriods: $("fInstPeriods").value ? Number($("fInstPeriods").value) : null,
    installmentIndex: $("fInstIndex").value ? Number($("fInstIndex").value) : null,
    kind: type === "refund" ? "refund" : type === "income" ? "income" : type === "fund" ? "transfer" : "expense",
    needsReview: false,
    sources: existing && existing.sources && existing.sources.length ? existing.sources : ["manual"],
  });
}

// ---------- 3. 明細 (Always-Visible 1-Click Checkboxes & Full Multi-Field Batch Edit) ----------
const selectedTxIds = new Set();

function clearSelection() {
  selectedTxIds.clear();
  document.querySelectorAll("#dailyList .txCheck").forEach((el) => { el.checked = false; });
  updateBatchBar();
}

function listYear() { return $("qYear").value || todayStr().slice(0, 4); }
function fillYearSelect() {
  allTx();
  const years = [...new Set([todayStr().slice(0, 4), ...txByYear.keys()])]
    .filter((y) => /^\d{4}$/.test(y)).sort().reverse();
  const keep = $("qYear").value;
  $("qYear").innerHTML = years.map((y) => `<option value="${y}">${y} 年</option>`).join("");
  $("qYear").value = years.includes(keep) ? keep : years[0];
}
function updateFilterBadge() {
  const count = [$("qSource").value, $("qCategory").value, $("qCard").value, $("qCurrency").value, $("qProject").value.trim()].filter(Boolean).length;
  $("filterSummary").textContent = count ? `進階篩選（已套用 ${count} 項）・匯出 CSV` : "進階篩選（來源・分類・卡片）・匯出 CSV";
}
function matchSourceFilter(tx, srcSel) {
  if (!srcSel) return true;
  const srcs = txSources(tx);
  if (srcSel === "gmail") return srcs.includes("gmail");
  if (srcSel === "einvoice") return srcs.includes("einvoice") || srcs.includes("invos");
  if (srcSel === "notification") return srcs.includes("notification") || srcs.includes("shortcut") || srcs.includes("sms");
  if (srcSel === "manual") return srcs.includes("manual");
  if (srcSel === "merged") return srcs.length >= 2;
  if (srcSel === "unmerged_auto") return !srcs.includes("manual") && !srcs.includes("demo") && !srcs.includes("einvoice") && !srcs.includes("invos");
  if (srcSel === "review") return !!tx.needsReview;
  return srcs.includes(srcSel);
}
function filteredTx(ignoreMonth = false) {
  const scope = normalizeViewScope();
  const yr = listYear();
  const mo = $("qMonthSelect").value;
  const kw = $("qKeyword").value.trim().toLowerCase();
  const srcSel = $("qSource").value;
  const cat = $("qCategory").value;
  const cardSel = $("qCard").value;
  const currency = $("qCurrency").value;
  const project = $("qProject").value.trim();
  const basePool = !ignoreMonth && mo ? (allTx(), txByMonth.get(`${yr}-${mo}`) || []) : (allTx(), txByYear.get(String(yr)) || []);
  return basePool.filter((tx) => {
    if (!inScope(tx, scope)) return false;
    if (srcSel && !matchSourceFilter(tx, srcSel)) return false;
    if (cat && tx.subCategory !== cat) return false;
    if (currency && tx.currency !== currency) return false;
    if (project && !(tx.project || "").includes(project)) return false;
    if (cardSel.startsWith("card:") && !txMatchesCard(tx, cardSel.slice(5))) return false;
    if (cardSel.startsWith("pay:") && tx.paymentMethod !== cardSel.slice(4)) return false;
    if (kw && !`${tx.merchant} ${tx.note} ${(tx.items || []).join(" ")} ${tx.project} ${tx.invoiceNo || ""} ${sourceLabel(tx)} ${memberName(txMemberId(tx))}`.toLowerCase().includes(kw)) return false;
    return true;
  });
}
function updateBatchBar() {
  allTx();
  for (const id of [...selectedTxIds]) if (!txById.has(id)) selectedTxIds.delete(id);
  const visible = filteredTx();
  const checkedVisible = visible.filter((t) => selectedTxIds.has(t.id)).length;
  const all = $("selectAllTx");
  all.checked = visible.length > 0 && checkedVisible === visible.length;
  all.indeterminate = checkedVisible > 0 && checkedVisible < visible.length;
  $("selectAllText").textContent = visible.length
    ? `一鍵全選目前明細（${checkedVisible}/${visible.length}）`
    : "一鍵全選目前明細";
  $("clearSelectTopBtn").hidden = selectedTxIds.size === 0;
  $("batchBar").hidden = selectedTxIds.size === 0;
  const hiddenCount = selectedTxIds.size - checkedVisible;
  $("batchCount").textContent = hiddenCount > 0
    ? `已勾選 ${selectedTxIds.size} 筆（含其他篩選 ${hiddenCount} 筆）`
    : `已勾選 ${selectedTxIds.size} 筆`;
}
function renderMonthChart() {
  const year = listYear();
  const selectedMonth = $("qMonthSelect").value;
  const rows = filteredTx(true).filter((t) => t.countsAsExpense);
  const totals = Array(12).fill(0);
  for (const t of rows) totals[Number(t.date.slice(5, 7)) - 1] += t.signedAmount || 0;
  const max = Math.max(1, ...totals.map((v) => Math.max(0, v)));
  $("monthChart").innerHTML = totals.map((total, i) => {
    const mm = String(i + 1).padStart(2, "0");
    const pos = Math.max(0, total);
    const pct = Math.max(pos > 0 ? 5 : 0, Math.round(pos / max * 100));
    return `<button type="button" class="monthBar${mm === selectedMonth ? " active" : ""}" data-month="${mm}" aria-label="${year} 年 ${i + 1} 月支出 ${money(total)}">
      <span class="monthAmount">${compactNum(total)}</span>
      <span class="monthTrack"><i style="height:${pct}%"></i></span>
      <span class="monthLabel">${i + 1}月</span>
    </button>`;
  }).join("");
  const yearTotal = totals.reduce((a, v) => a + v, 0);
  const scopePrefix = isMultiMember() ? (normalizeViewScope() === "all" ? "家庭 " : `${memberName(normalizeViewScope())} `) : "";
  $("monthChartSummary").textContent = selectedMonth
    ? `${scopePrefix}${Number(selectedMonth)} 月支出 ${money(totals[Number(selectedMonth) - 1])}（全年 ${money(yearTotal)}，再點同月可看全年）`
    : `${scopePrefix}${year} 全年支出 ${money(yearTotal)}（點選月份柱狀圖可篩選單月）`;
}
function renderList() {
  const scope = normalizeViewScope();
  const showMemberBadge = isMultiMember() && scope === "all";
  fillYearSelect();
  updateFilterBadge();
  renderMonthChart();
  const rows = filteredTx();
  const exp = sum(rows.filter((t) => t.countsAsExpense));
  const inc = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  $("listSummary").textContent = `${rows.length} 筆｜支出 ${money(exp)}${inc ? "・收入 " + money(inc) : ""}`;
  const byDay = {};
  for (const tx of rows) (byDay[tx.date] = byDay[tx.date] || []).push(tx);
  $("dailyList").innerHTML = Object.keys(byDay).sort().reverse().map((day) => {
    const list = byDay[day];
    const dExp = sum(list.filter((t) => t.countsAsExpense));
    const dInc = sum(list.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
    const headRight = `支出 ${money(dExp)}${dInc ? "・收入 " + money(dInc) : ""}`;
    return `<div class="dayHead"><span>${day.slice(5).replace("-", "/")} (週${WEEK[new Date(day + "T12:00:00").getDay()]})</span><span>${escapeHtml(headRight)}</span></div><div class="dayCard">` + list.map((tx) => {
      const inst = tx.installmentTotal && tx.installmentPeriods
        ? installmentInfo(tx.installmentTotal, tx.installmentPeriods, tx.installmentIndex || 1) : null;
      const fx = tx.currency !== "TWD" && tx.originalAmount ? `・${tx.currency} ${tx.originalAmount}` : "";
      const absMoney = money(Math.abs(tx.signedAmount != null ? tx.signedAmount : tx.amount || 0));
      const amtCls = tx.type === "income" ? "amt-inc" : tx.type === "refund" ? "amt-ref" : tx.type === "fund" ? "amt-fund" : "";
      const amtTxt = tx.type === "refund" ? `-${absMoney}` : tx.type === "income" ? `+${absMoney}` : absMoney;
      const mBadge = showMemberBadge ? `<span class="memberBadge">${escapeHtml(memberName(txMemberId(tx)))}</span>` : "";
      const sBadge = sourceBadgeHtml(tx);
      const tags = [
        tx.type === "refund" ? "退款" : tx.type === "fund" ? "資金流動" : tx.subCategory,
        tx.invoiceNo ? `發票:${tx.invoiceNo}` : "",
        tx.project ? `專案:${tx.project}` : "",
        tx.isFixed ? "固定" : "",
        inst ? `分期剩${inst.remainingPeriods}期` : "",
        tx.note || "",
        (tx.items || []).join("、"),
      ].filter(Boolean).join("・");
      return `<div class="txRow" data-row-id="${escapeHtml(tx.id)}">
        <input type="checkbox" class="txCheck" value="${escapeHtml(tx.id)}" aria-label="勾選 ${escapeHtml(tx.merchant || "紀錄")}"${selectedTxIds.has(tx.id) ? " checked" : ""}>
        <div class="txMain">
          <div class="txTop"><span class="txTitle">${escapeHtml(tx.merchant || "待確認商家")}</span><span class="${amtCls}">${amtTxt}</span></div>
          <div class="txMeta">${mBadge}${sBadge}<span class="badge">${escapeHtml(cardName(tx))}</span>${escapeHtml(tags)}${escapeHtml(fx)}</div>
        </div>
        <div class="txActions">
          <button type="button" class="small ghost" data-edit="${escapeHtml(tx.id)}">編輯</button>
          <button type="button" class="small danger" data-delete="${escapeHtml(tx.id)}">刪</button>
        </div>
      </div>`;
    }).join("") + `</div>`;
  }).join("") || `<section class="card"><p class="muted">此條件下沒有紀錄。</p></section>`;
  updateBatchBar();
}

function exportCsv() {
  const rows = filteredTx();
  const head = ["日期", "成員", "資料來源", "發票號碼", "類型", "主分類", "子分類", "名稱", "金額台幣", "支付方式", "卡片", "專案", "幣別", "原幣金額", "匯率", "備註", "固定", "分期"];
  const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const lines = [head.map(esc).join(",")].concat(rows.map((tx) => [
    tx.date,
    memberName(txMemberId(tx)),
    sourceLabel(tx),
    tx.invoiceNo || "",
    tx.type === "refund" ? "退款" : tx.type === "income" ? "收入" : tx.type === "fund" ? "資金流動" : "支出",
    tx.mainCategory, tx.subCategory, tx.merchant, tx.signedAmount,
    PAYMENT_LABELS[tx.paymentMethod] || tx.paymentMethod, cardName(tx), tx.project,
    tx.currency, tx.originalAmount, tx.fxRate, tx.note, tx.isFixed ? "是" : "",
    tx.installmentTotal ? `${tx.installmentIndex || 1}/${tx.installmentPeriods}` : "",
  ].map(esc).join(",")));
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `記帳明細_${listYear()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 4. 規劃（卡片 / 預算 / 旅遊 / 年度） ----------
function renderCards() {
  fillCardSelects();
  renderMemberBar();
  const cards = visibleCards();
  const multi = isMultiMember();
  $("cardList").innerHTML = cards.length ? cards.map((card) => {
    const exp = cardExpiryState(card);
    const holderTag = multi ? `<span class="memberBadge">${escapeHtml(memberName(card.member || "shared"))}</span>` : "";
    const bindings = (card.bindings || []).map((b, i) => `
      <div class="binding"><span>${escapeHtml(b.service)}（${escapeHtml(b.mode)}・${escapeHtml(b.status)}）</span>
      <span><button type="button" class="small ghost" data-binding-status="${escapeHtml(card.id)}:${i}">狀態</button>
      <button type="button" class="small danger" data-binding-delete="${escapeHtml(card.id)}:${i}">移除</button></span></div>`).join("");
    return `<section class="card">
      <div class="txTop"><span>${holderTag}${escapeHtml(card.name)}${card.last4 ? ` (${escapeHtml(card.last4)})` : ""}</span>
      <span class="badge">${card.status === "disabled" ? "停用" : "使用中"}${exp === "expired" ? "・已到期" : exp === "soon" ? "・將到期" : ""}</span></div>
      <p class="muted smallText">一般 ${card.rateGeneral || 0}%・通路 ${card.rateChannel || 0}%（${escapeHtml(card.channelKeys || "無")}）・海外 ${card.rateOverseas || 0}%（手續費 ${card.overseasFee || 0}%）・上限 ${card.rewardCap ? money(card.rewardCap) : "無"}<br>結帳日 ${card.statementDay || "—"}・繳款日 ${card.dueDay || "—"}・效期 ${escapeHtml(card.expiry || "—")}</p>
      ${bindings ? `<div>${bindings}</div>` : ""}
      <div class="row">
        <input type="text" id="bind-${escapeHtml(card.id)}" placeholder="新增綁定服務（如 Netflix）">
        <select id="bindmode-${escapeHtml(card.id)}" style="width:auto"><option>定期</option><option>隨刷</option></select>
        <button type="button" class="small ghost" data-binding-add="${escapeHtml(card.id)}">＋綁定</button>
      </div>
      <div class="row">
        <button type="button" class="small ghost" data-card-edit="${escapeHtml(card.id)}">編輯</button>
        <button type="button" class="small danger" data-card-delete="${escapeHtml(card.id)}">刪除</button>
      </div>
    </section>`;
  }).join("") : `<section class="card"><p class="muted">目前視角尚無卡片，點上方「＋ 新增信用卡」開始建立。</p></section>`;
}
function recommend() {
  const amount = Number($("recAmount").value) || 0;
  const channel = $("recChannel").value.trim();
  const overseas = $("recOverseas").checked;
  const cardsForRec = visibleCards().map((c) => {
    const rates = { general: c.rateGeneral, overseas: c.rateOverseas };
    if (channel && c.rateChannel && (c.channelKeys || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean).some((k) => channel.includes(k) || k.includes(channel))) rates[channel] = c.rateChannel;
    return Object.assign({}, c, { rates });
  });
  const results = recommendCards(cardsForRec, {
    amount, channel, overseas,
    monthSpendByCard: monthSpendByCard(monthStr()),
    today: todayStr(),
  });
  $("recResult").innerHTML = results.length ? results.map((r, i) => `
    <div class="${i === 0 ? "recBest" : "recItem"}">
      <div class="txTop"><span>${i === 0 ? "最佳：" : `${i + 1}. `}${escapeHtml(r.card.name)}</span><span>淨回饋 ${money(r.reward)}</span></div>
      <div class="txMeta">${escapeHtml(r.reason)}</div>
    </div>`).join("") : `<p class="muted smallText">尚無符合條件的有效卡片。</p>`;
}

function renderBudgets() {
  renderMemberBar();
  const scope = normalizeViewScope();
  const multi = isMultiMember();
  $("budgetScopeTitle").textContent = !multi
    ? "月度分類預算"
    : (scope === "all" ? "家庭共同月度預算" : `${memberName(scope)} 的個人月預算`);
  $("budgetScopeHint").textContent = multi
    ? "可透過頂部切換「家庭合計」或「各別成員」分別設定專屬月預算（80% 提醒、100% 警示）。"
    : "達 80% 提醒、100% 警示；留空代表不設限。";

  const targetMap = (!multi || scope === "all") ? (store.budgets || {}) : ((store.memberBudgets && store.memberBudgets[scope]) || {});
  const subs = Object.keys(CATEGORY_GROUPS).filter((m) => m !== "收入" && m !== "資金流動").flatMap((m) => CATEGORY_GROUPS[m]);
  $("budgetForm").innerHTML = `<div class="grid2 drawerGrid">` + subs.map((sub) =>
    `<label>${escapeHtml(sub)}<input type="number" min="0" step="1" data-budget="${escapeHtml(sub)}" value="${targetMap[sub] || ""}" placeholder="未設限"></label>`).join("") + `</div>`;

  const fxItems = visibleFixedItems(scope);
  const monthly = (f) => f.cycle === "bimonthly" ? f.amount / 2 : f.cycle === "yearly" ? f.amount / 12 : f.amount;
  const totalMonthly = fxItems.reduce((s, f) => s + monthly(f), 0);
  $("fixedList").innerHTML = `<p class="muted smallText">目前視角月均固定支出合計約 ${money(totalMonthly)}</p>` +
    (fxItems.map((f) => {
      const mTag = multi ? `<span class="memberBadge">${escapeHtml(memberName(f.member || "shared"))}</span>` : "";
      return `<div class="binding"><span>${mTag}<strong>${escapeHtml(f.name)}</strong> ${money(f.amount)}／${f.cycle === "bimonthly" ? "雙月" : f.cycle === "yearly" ? "年" : "月"}${f.nextDue ? "・下次 " + escapeHtml(f.nextDue) : ""}</span>
      <span><button type="button" class="small ghost" data-fixed-edit="${escapeHtml(f.id)}">編輯</button>
      <button type="button" class="small danger" data-fixed-delete="${escapeHtml(f.id)}">刪除</button></span></div>`;
    }).join("") || "");
}

function travelBucket(tx) {
  const text = `${tx.subCategory} ${tx.merchant} ${tx.note}`;
  if (/交通|機票|高鐵|捷運|計程車|租車/.test(text)) return "交通";
  if (/住宿|飯店|旅館|民宿|hotel/i.test(text)) return "住宿";
  if (/餐飲|餐|咖啡|美食/.test(text)) return "餐飲";
  if (/活動|門票|娛樂|票券/.test(text)) return "活動";
  return "購物";
}
function renderProjects() {
  fillCardSelects();
  const scope = normalizeViewScope();
  const all = allTx();
  $("projectList").innerHTML = store.projects.length ? store.projects.map((p) => {
    const rows = all.filter((t) => t.project === p.name && t.countsAsExpense && inScope(t, scope));
    const actual = sum(rows);
    const byCat = {}, byDay = {};
    for (const t of rows) {
      const b = travelBucket(t);
      byCat[b] = (byCat[b] || 0) + (t.signedAmount || 0);
      byDay[t.date] = (byDay[t.date] || 0) + (t.signedAmount || 0);
    }
    const pct = p.estimate ? Math.max(0, Math.round(actual / p.estimate * 100)) : null;
    return `<section class="card">
      <div class="txTop"><span>${escapeHtml(p.name)}</span><span>${money(actual)}${p.estimate ? ` / ${money(p.estimate)} (${pct}%)` : ""}</span></div>
      <p class="muted smallText">${escapeHtml(p.start || "")}${p.end ? " ~ " + escapeHtml(p.end) : ""}${p.booking ? "・訂位 " + escapeHtml(p.booking) : ""}${p.address ? "<br>住宿：" + escapeHtml(p.address) : ""}${p.mustEat ? "<br>必吃：" + escapeHtml(p.mustEat) : ""}${p.mustBuy ? "<br>必買：" + escapeHtml(p.mustBuy) : ""}</p>
      ${p.estimate ? `<div class="bar"><i class="${pct >= 100 ? "red" : pct >= 80 ? "yellow" : ""}" style="width:${Math.min(100, pct)}%"></i></div>` : ""}
      <p class="smallText">${TRAVEL_CATS.map((c) => `${c} ${money(byCat[c] || 0)}`).join("・")}</p>
      <p class="muted smallText">逐日：${Object.keys(byDay).sort().map((d) => `${d.slice(5)} ${money(byDay[d])}`).join("・") || "尚無紀錄"}</p>
      <div class="row">
        <button type="button" class="small ghost" data-project-edit="${escapeHtml(p.id)}">編輯</button>
        <button type="button" class="small danger" data-project-delete="${escapeHtml(p.id)}">刪除</button>
      </div>
    </section>`;
  }).join("") : `<section class="card"><p class="muted">尚未建立旅遊專案，點上方「＋ 新增旅遊／專案」建立。</p></section>`;
}

function renderAnnual() {
  const scope = normalizeViewScope();
  const year = String($("yearInput").value || todayStr().slice(0, 4));
  const rows = yearTx(year, scope);
  const income = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  const expRows = rows.filter((t) => t.countsAsExpense);
  const expense = sum(expRows);
  const net = income - expense;
  $("annualKpis").innerHTML = kpiHtml([
    ["年度收入", money(income)],
    ["年度支出", money(expense)],
    ["淨結餘", money(net)],
    ["月均支出", money(expense / 12)],
  ]);
  const subs = [...new Set(expRows.map((t) => t.subCategory))];
  const matrix = {};
  for (const sub of subs) matrix[sub] = Array(12).fill(0);
  for (const t of expRows) matrix[t.subCategory][Number(t.date.slice(5, 7)) - 1] += t.signedAmount || 0;
  $("annualMatrix").innerHTML = `<tr><th>分類</th>${Array.from({ length: 12 }, (_, i) => `<th>${i + 1}月</th>`).join("")}<th>合計</th></tr>` +
    subs.map((sub) => {
      const vals = matrix[sub];
      const total = vals.reduce((s, v) => s + v, 0);
      const avg = total / 12;
      return `<tr><td>${escapeHtml(sub)}</td>${vals.map((v) => `<td>${v ? money(v) : "—"}${avg > 0 && v > avg * 1.3 ? " 🔺" : ""}</td>`).join("")}<td>${money(total)}</td></tr>`;
    }).join("");
  const top = subs.map((sub) => [sub, matrix[sub].reduce((s, v) => s + v, 0)])
    .filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  $("annualTop").innerHTML = top.length ? top.map(([sub, v], i) =>
    `<div class="barRow"><span>${i + 1}. ${escapeHtml(sub)}</span><span>${money(v)}</span></div>`).join("") : `<p class="muted smallText">本年度尚無支出。</p>`;
  const cardRows = visibleCards(scope).map((card) => {
    const spend = expRows.filter((t) => txMatchesCard(t, card.id)).reduce((s, t) => s + (t.signedAmount || 0), 0);
    const reward = Math.max(0, spend) * (Number(card.rateGeneral) || 0) / 100;
    return `<tr><td>${escapeHtml(card.name)}</td><td>${money(spend)}</td><td>${money(reward)}</td></tr>`;
  }).join("");
  $("annualCards").innerHTML = `<tr><th>卡片</th><th>年度刷卡</th><th>預估回饋</th></tr>` + (cardRows || `<tr><td colspan="3">尚未新增卡片</td></tr>`);
}

function renderTemplates() {
  renderMemberBar();
  $("templates").innerHTML = (store.templates || []).map((t, i) =>
    `<span class="chipItem"><button type="button" data-template="${i}">${escapeHtml(t.merchant)} ${money(t.amount)}</button><button type="button" class="chipDel" data-template-del="${i}" aria-label="刪除範本">×</button></span>`).join("");
}

// ---------- 5. 設定：家庭成員管理 & 家人專屬 Gmail 自動同步腳本產生器 ----------
function buildFamilyGmailScript(member) {
  const ep = settings.endpoint || "請貼上家庭帳本的_Apps_Script_網址";
  const tk = settings.token || "請貼上家庭帳本的_API_TOKEN";
  return `// 家庭記帳本 — 【${member.name}】專屬 Gmail 自動同步小幫手
// 使用方式：
// 1. 用【${member.name}】自己的 Google 帳號打開 https://script.google.com 新增專案，全選貼上這段程式碼並按儲存。
// 2. 上方函式下拉選單選「install」，按一次「執行」並允許 Gmail 唯讀授權，即完成每小時自動同步！

var FAMILY_ENDPOINT = ${JSON.stringify(ep)};
var API_TOKEN = ${JSON.stringify(tk)};
var MEMBER_NAME = ${JSON.stringify(member.name)};

function install() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "syncMyGmail") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("syncMyGmail").timeBased().everyHours(1).create();
  return syncMyGmail();
}

function syncMyGmail() {
  var props = PropertiesService.getScriptProperties();
  var seenList = [];
  try { seenList = JSON.parse(props.getProperty("SEEN_IDS") || "[]"); } catch (e) { seenList = []; }
  var seen = {};
  seenList.forEach(function (id) { seen[id] = true; });

  var query = 'newer_than:3d (消費 OR 扣款 OR 付款 OR 刷卡 OR 轉帳 OR 匯款 OR 發票 OR 載具 OR "LINE Pay" OR 街口 OR 全支付) -subject:("登入通知" OR "登入提醒" OR "登入成功" OR "驗證碼" OR "維護公告" OR "電子對帳單")';
  var threads = GmailApp.search(query, 0, 25);
  if (!threads.length) return "no threads";
  var cutoff = Date.now() - 4 * 86400000;
  var msgsByThread = GmailApp.getMessagesForThreads(threads);
  var inputs = [];
  var newlySeen = [];

  msgsByThread.forEach(function (msgs) {
    msgs.forEach(function (m) {
      var extId = "gmail:" + MEMBER_NAME + ":" + m.getId();
      if (seen[extId]) return;
      var d = m.getDate();
      if (d && d.getTime() < cutoff) return;
      var subj = String(m.getSubject() || "");
      var iso = d ? d.toISOString() : new Date().toISOString();
      var handled = false;
      m.getAttachments().forEach(function (att) {
        var n = String(att.getName() || "").toLowerCase();
        var texts = [];
        if (/\\.(csv|txt)$/.test(n)) texts.push(att.getDataAsString("UTF-8"));
        else if (/\\.zip$/.test(n)) {
          try {
            Utilities.unzip(att.copyBlob()).forEach(function (b) {
              if (/\\.(csv|txt)$/i.test(String(b.getName() || ""))) texts.push(b.getDataAsString("UTF-8"));
            });
          } catch (e) {}
        }
        texts.forEach(function (csv, idx) {
          String(csv || "").split(/\\r?\\n/).forEach(function (line, li) {
            if (!/[A-Z]{2}[0-9]{8}/i.test(line)) return;
            inputs.push({ source: "einvoice", member: MEMBER_NAME, externalId: extId + ":" + idx + ":" + li, receivedAt: iso, text: line });
            handled = true;
          });
        });
      });
      if (!handled) {
        inputs.push({
          source: "gmail", member: MEMBER_NAME, externalId: extId,
          receivedAt: iso, occurredAt: iso, title: subj,
          text: String(m.getPlainBody() || "").slice(0, 4000),
        });
      }
      newlySeen.push(extId);
    });
  });

  if (!inputs.length) return "nothing new";
  var res = UrlFetchApp.fetch(FAMILY_ENDPOINT, {
    method: "post",
    contentType: "text/plain;charset=utf-8",
    payload: JSON.stringify({ token: API_TOKEN, action: "ingestBatch", member: MEMBER_NAME, inputs: inputs }),
    muteHttpExceptions: true,
  });
  var body = JSON.parse(res.getContentText() || "{}");
  if (body && body.ok) {
    var mergedSeen = seenList.concat(newlySeen).slice(-800);
    props.setProperty("SEEN_IDS", JSON.stringify(mergedSeen));
  }
  return body;
}
`;
}

function renderSettings() {
  ensureMembers();
  const myId = getMyMemberId();
  $("memberList").innerHTML = store.members.map((m) => {
    const isMe = m.id === myId;
    const isPrimary = m.id === store.defaultMember;
    return `<div class="memberRow">
      <div>
        <strong>${escapeHtml(m.name)}</strong>
        ${isMe ? `<span class="memberBadge">📱 這台手機本人</span>` : ""}
        ${isPrimary ? `<span class="badge">主信箱預設</span>` : ""}
        ${m.email ? `<div class="muted smallText">${escapeHtml(m.email)}</div>` : ""}
      </div>
      <div class="txActions">
        ${!isMe ? `<button type="button" class="small" data-member-me="${escapeHtml(m.id)}">設為此手機本人</button>` : ""}
        <button type="button" class="small ghost" data-member-script="${escapeHtml(m.id)}">複製 Gmail 腳本</button>
        <button type="button" class="small ghost" data-member-edit="${escapeHtml(m.id)}">編輯</button>
        ${store.members.length > 1 ? `<button type="button" class="small danger" data-member-delete="${escapeHtml(m.id)}">刪</button>` : ""}
      </div>
    </div>`;
  }).join("");
}

// ---------- Navigation & Tab Lifecycle ----------
const RENDERERS = {
  home: renderHome, entry: renderTemplates, list: renderList,
  cards: renderCards, budget: renderBudgets, travel: renderProjects,
  annual: renderAnnual, settings: renderSettings,
};
let activeTab = "home";
let lastPlanTab = "cards";

function renderAll() { if (RENDERERS[activeTab]) RENDERERS[activeTab](); }

function switchTab(target) {
  const name = target === "plan" ? lastPlanTab : target;
  activeTab = name;
  const isPlan = PLAN_TABS.includes(name);
  if (isPlan) lastPlanTab = name;

  $("planNav").hidden = !isPlan;
  document.querySelectorAll("#tabs button").forEach((b) => {
    b.classList.toggle("active", isPlan ? b.dataset.tab === "plan" : b.dataset.tab === name);
  });
  document.querySelectorAll("#planNav button").forEach((b) => {
    b.classList.toggle("active", b.dataset.subtab === name);
  });
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === "tab-" + name));
  renderAll();
}

document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
document.querySelectorAll("#planNav button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.subtab)));
$("typePills").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-type]");
  if (btn) applyTypeSelection(btn.dataset.type);
});

$("monthInput").addEventListener("change", renderHome);
$("includeTravel").addEventListener("change", renderHome);
$("yearInput").addEventListener("change", renderAnnual);
$("fMain").addEventListener("change", () => { updateSubSelect(); syncTypeFromCategory(); });
$("fSub").addEventListener("change", syncTypeFromCategory);
$("fType").addEventListener("change", () => applyTypeSelection($("fType").value));
$("fCard").addEventListener("change", () => {
  if ($("fCard").value && ($("fPayment").value === "cash" || $("fPayment").value === "unknown")) {
    $("fPayment").value = "credit_card";
  }
});
$("fCurrency").addEventListener("change", () => {
  if ($("fCurrency").value === "TWD") { $("fOriginal").value = ""; $("fFx").value = ""; }
  else if ($("fOriginal").value && $("fFx").value) {
    $("fAmount").value = convertCurrency(Number($("fOriginal").value), Number($("fFx").value));
  }
});
["fInstTotal", "fInstPeriods", "fInstIndex"].forEach((id) => $(id).addEventListener("input", updateInstHint));
$("fOriginal").addEventListener("input", () => {
  if ($("fCurrency").value !== "TWD" && $("fOriginal").value && $("fFx").value) {
    $("fAmount").value = convertCurrency(Number($("fOriginal").value), Number($("fFx").value));
  }
});
$("fFx").addEventListener("input", () => $("fOriginal").dispatchEvent(new Event("input")));

// ---------- Entry Actions ----------
async function quickAdd() {
  const text = $("quickText").value.trim();
  if (!text) return;
  const writerId = $("entryMember").value || getMyMemberId();
  const parsed = parseQuickEntry(text, {
    usualPaymentMethod: store.usualPayment || "cash",
    cards: visibleCards(writerId),
  });
  if (!parsed || !parsed.amount) {
    if (parsed && parsed.currency !== "TWD" && parsed.originalAmount) {
      resetForm();
      $("fMerchant").value = parsed.merchant || "";
      $("fCurrency").value = parsed.currency;
      $("fOriginal").value = parsed.originalAmount;
      $("fPayment").value = parsed.paymentMethod || store.usualPayment || "cash";
      $("fCard").value = parsed.cardId || "";
      $("fMember").value = writerId;
      $("fNote").value = parsed.note || "";
      $("advDrawer").open = true;
      setQuickStatus(`請在下方補上 ${parsed.currency} 匯率後儲存（或寫「拉麵 1200 JPY 0.21」）`);
      $("fFx").focus();
      return;
    }
    setQuickStatus("看不懂金額，請寫像「午餐 150」或「85度C 奶茶 45」");
    return;
  }
  const isRefund = parsed.type === "refund";
  const saved = await saveTx(normalizeTx(Object.assign({}, parsed, {
    id: uid(),
    member: writerId,
    occurredAt: todayStr() + "T12:00:00+08:00",
    signedAmount: isRefund ? -parsed.amount : parsed.amount,
    kind: isRefund ? "refund" : parsed.type === "income" ? "income" : parsed.type === "fund" ? "transfer" : "expense",
    sources: ["manual"],
  })));
  $("quickText").value = "";
  $("receiptName").textContent = "";
  setQuickStatus("");
  const who = isMultiMember() ? `${memberName(writerId)}・` : "";
  showToast(`已記帳：${who}${saved.merchant} ${money(saved.signedAmount)}`);
}
$("quickBtn").addEventListener("click", quickAdd);
$("quickText").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); quickAdd(); } });
$("txForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const saved = await saveTx(formTx());
  resetForm();
  setQuickStatus("");
  showToast(`已儲存：${saved.merchant} ${money(saved.signedAmount)}`);
  switchTab("list");
});
$("resetFormBtn").addEventListener("click", () => { resetForm(); setQuickStatus(""); });
$("copyLastBtn").addEventListener("click", () => {
  const scope = normalizeViewScope();
  const last = allTx().find((t) => inScope(t, scope)) || allTx()[0];
  if (last) fillForm(Object.assign({}, last, { id: "", date: todayStr(), occurredAt: "" }));
  else showToast("尚無上一筆紀錄");
});
$("saveTemplateBtn").addEventListener("click", () => {
  let tx = null;
  const quickRaw = $("quickText").value.trim();
  const writerId = $("entryMember").value || getMyMemberId();
  if (quickRaw) {
    const parsed = parseQuickEntry(quickRaw, { usualPaymentMethod: store.usualPayment || "cash", cards: visibleCards(writerId) });
    if (parsed && parsed.amount) tx = normalizeTx(Object.assign({}, parsed, { id: "", date: todayStr(), member: writerId }));
  }
  if (!tx) tx = formTx();
  if (!tx.merchant || !tx.amount) { setQuickStatus("請先輸入像「拿鐵 120」或填寫下方金額與名稱"); return; }
  store.templates = [tx, ...(store.templates || [])].slice(0, 12);
  saveStore(); syncSettingsToBackend(); renderTemplates();
  showToast(`已存為範本：${tx.merchant}`);
});
$("templates").addEventListener("click", async (e) => {
  const delBtn = e.target.closest("[data-template-del]");
  if (delBtn) {
    store.templates.splice(Number(delBtn.dataset.templateDel), 1);
    saveStore(); syncSettingsToBackend(); renderTemplates();
    return;
  }
  const btn = e.target.closest("[data-template]");
  if (!btn) return;
  const t = store.templates[Number(btn.dataset.template)];
  if (!t) return;
  const writerId = $("entryMember").value || getMyMemberId();
  const saved = await saveTx(Object.assign({}, t, { id: uid(), member: writerId, occurredAt: todayStr() + "T12:00:00+08:00", date: todayStr() }));
  showToast(`已加入：${saved.merchant} ${money(saved.signedAmount)}`);
});
$("voiceBtn").addEventListener("click", () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { showToast("此瀏覽器不支援語音，請用鍵盤聽寫"); $("quickText").focus(); return; }
  const recognition = new Recognition();
  recognition.lang = "zh-TW";
  setQuickStatus("請說話，例如「午餐 150」…");
  recognition.onresult = (ev) => { $("quickText").value = ev.results[0][0].transcript; setQuickStatus("辨識完成，請按加入"); };
  recognition.onerror = () => setQuickStatus("語音辨識未成功，請重試或直接打字");
  recognition.start();
});
$("receiptInput").addEventListener("change", (ev) => {
  const file = ev.target.files[0];
  $("receiptName").textContent = file ? `已選 ${file.name}` : "";
  if (file) showToast("已選收據，請輸入店名與金額後加入");
  $("quickText").focus();
});

// ---------- List Filtering & Instant Batch Handlers ----------
let searchTimer;
["qKeyword", "qProject"].forEach((id) =>
  $(id).addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderList, 120); }));
["qYear", "qMonthSelect", "qSource", "qCategory", "qCard", "qCurrency"].forEach((id) =>
  $(id).addEventListener("change", () => { clearTimeout(searchTimer); renderList(); }));
$("clearFilterBtn").addEventListener("click", () => {
  ["qKeyword", "qSource", "qCategory", "qCard", "qCurrency", "qProject"].forEach((id) => { $(id).value = ""; });
  renderList();
});
$("exportCsvBtn").addEventListener("click", exportCsv);

$("dailyList").addEventListener("change", (e) => {
  const check = e.target.closest(".txCheck");
  if (!check) return;
  if (check.checked) selectedTxIds.add(check.value); else selectedTxIds.delete(check.value);
  updateBatchBar();
});
function syncVisibleCheckboxes() {
  document.querySelectorAll("#dailyList .txCheck").forEach((el) => {
    el.checked = selectedTxIds.has(el.value);
  });
  updateBatchBar();
}
$("selectAllTx").addEventListener("change", (e) => {
  const checked = e.target.checked;
  for (const t of filteredTx()) {
    if (checked) selectedTxIds.add(t.id); else selectedTxIds.delete(t.id);
  }
  syncVisibleCheckboxes();
});
$("invertSelectBtn").addEventListener("click", () => {
  for (const t of filteredTx()) {
    if (selectedTxIds.has(t.id)) selectedTxIds.delete(t.id);
    else selectedTxIds.add(t.id);
  }
  syncVisibleCheckboxes();
});
$("clearSelectTopBtn").addEventListener("click", clearSelection);
$("batchClearBtn").addEventListener("click", clearSelection);
$("monthChart").addEventListener("click", (e) => {
  const bar = e.target.closest("[data-month]");
  if (!bar) return;
  $("qMonthSelect").value = $("qMonthSelect").value === bar.dataset.month ? "" : bar.dataset.month;
  renderList();
});

function resetBatchInputs() {
  ["batchCategory", "batchPayment", "batchMember", "batchCard", "batchProject", "batchType", "batchDate", "batchMerchant", "batchFixed", "batchNote"].forEach((id) => { $(id).value = ""; });
  $("batchClearProject").checked = false;
  $("batchClearNote").checked = false;
  $("batchMoreDrawer").open = false;
  $("batchStatus").textContent = "";
}
function setBatchBusy(busy) {
  ["batchApplyBtn", "batchDeleteBtn", "batchClearBtn"].forEach((id) => { $(id).disabled = busy; });
}
$("batchApplyBtn").addEventListener("click", async () => {
  const ids = [...selectedTxIds];
  const cat = $("batchCategory").value;
  const pay = $("batchPayment").value;
  const memberVal = $("batchMember").value;
  const cardVal = $("batchCard").value;
  const project = $("batchProject").value.trim();
  const clearProject = $("batchClearProject").checked;
  const typeVal = $("batchType").value;
  const dateVal = $("batchDate").value;
  const merchantVal = $("batchMerchant").value.trim();
  const fixedVal = $("batchFixed").value;
  const noteVal = $("batchNote").value.trim();
  const clearNote = $("batchClearNote").checked;

  if (!ids.length) return;
  const hasChange = Boolean(cat || pay || memberVal || cardVal || project || clearProject || typeVal || dateVal || merchantVal || fixedVal || noteVal || clearNote);
  if (!hasChange) {
    $("batchStatus").textContent = "請至少選擇或填寫一項要更改的條件";
    return;
  }
  setBatchBusy(true);
  $("batchStatus").textContent = `正在批次更新 ${ids.length} 筆…`;
  allTx();
  const pickedCard = cardVal && cardVal !== "__clear__" ? cardIndex().byId.get(cardVal) : null;
  const patches = ids.map((id) => txById.get(id)).filter(Boolean).map((tx) => {
    const patch = Object.assign({}, tx);
    if (memberVal) patch.member = memberVal;
    if (typeVal) {
      patch.type = typeVal;
      patch.kind = typeVal === "refund" ? "refund" : typeVal === "income" ? "income" : typeVal === "fund" ? "transfer" : "expense";
      if (!cat) {
        if (typeVal === "refund") { patch.mainCategory = "收入"; patch.subCategory = "退款/回饋"; patch.category = "退款/回饋"; }
        else if (typeVal === "income" && patch.mainCategory !== "收入") { patch.mainCategory = "收入"; patch.subCategory = "其他進帳"; patch.category = "其他進帳"; }
        else if (typeVal === "fund") { patch.mainCategory = "資金流動"; patch.subCategory = "投資與繳款"; patch.category = "投資與繳款"; }
        else if (typeVal === "expense" && (patch.mainCategory === "收入" || patch.mainCategory === "資金流動")) {
          patch.mainCategory = "變動支出"; patch.subCategory = "購物消費"; patch.category = "購物消費";
        }
      }
    }
    if (cat) {
      patch.subCategory = cat; patch.category = cat;
      const main = SUB_TO_MAIN[cat];
      if (main) patch.mainCategory = main;
      if (!typeVal) {
        if (cat === "退款/回饋") { patch.type = "refund"; patch.kind = "refund"; }
        else if (main === "收入") { patch.type = "income"; patch.kind = "income"; }
        else if (main === "資金流動") { patch.type = "fund"; patch.kind = "transfer"; }
        else { patch.type = "expense"; patch.kind = "expense"; }
      }
    }
    if (pay) patch.paymentMethod = pay;
    if (cardVal === "__clear__") {
      patch.cardId = "";
      patch.cardLast4 = "";
    } else if (pickedCard) {
      patch.cardId = pickedCard.id;
      patch.cardLast4 = pickedCard.last4 || patch.cardLast4 || "";
      if (!pay && (patch.paymentMethod === "unknown" || patch.paymentMethod === "cash")) {
        patch.paymentMethod = "credit_card";
      }
    }
    if (clearProject) patch.project = "";
    else if (project) patch.project = project;
    if (dateVal) {
      patch.date = dateVal;
      patch.occurredAt = dateVal + "T12:00:00+08:00";
    }
    if (merchantVal) {
      patch.merchant = merchantVal;
      patch.title = merchantVal;
    }
    if (fixedVal === "true") patch.isFixed = true;
    else if (fixedVal === "false") patch.isFixed = false;
    if (clearNote) patch.note = "";
    else if (noteVal) patch.note = noteVal;
    patch.needsReview = false;
    return normalizeTx(patch);
  });

  let failed = 0;
  try {
    const batchRes = await tryApi("batchUpsert", { transactions: patches });
    if (batchRes && Array.isArray(batchRes.transactions)) {
      const map = new Map(batchRes.transactions.map((t) => [t.id, normalizeTx(t)]));
      serverTx = serverTx.map((t) => map.get(t.id) || t);
      for (const [id, saved] of map) {
        if (!serverTx.some((t) => t.id === id)) serverTx.unshift(saved);
        store.localTx = store.localTx.filter((t) => t.id !== id);
        delete store.edits[id];
      }
      saveServerTxCache();
      saveStore();
    } else {
      for (const p of patches) {
        const saved = await saveTx(p, false);
        if (!saved.backendOk) failed++;
      }
    }
  } finally { setBatchBusy(false); }

  resetBatchInputs();
  selectedTxIds.clear();
  renderAll();
  showToast(failed ? `已更新 ${patches.length} 筆（${failed} 筆暫存本機）` : `已完成 ${patches.length} 筆批次更新`);
});

$("batchDeleteBtn").addEventListener("click", async () => {
  const ids = [...selectedTxIds];
  if (!ids.length || !confirm(`確定刪除勾選的 ${ids.length} 筆紀錄？`)) return;
  setBatchBusy(true);
  $("batchStatus").textContent = `正在刪除 ${ids.length} 筆…`;
  let failed = 0;
  try {
    const batchRes = await tryApi("batchDelete", { ids });
    if (batchRes) {
      const delSet = new Set(ids);
      serverTx = serverTx.filter((t) => !delSet.has(t.id));
      store.localTx = store.localTx.filter((t) => !delSet.has(t.id));
      for (const id of delSet) delete store.edits[id];
      saveServerTxCache();
      saveStore();
    } else {
      for (const id of ids) if (!(await deleteTx(id, false))) failed++;
    }
  } finally { setBatchBusy(false); }
  resetBatchInputs();
  selectedTxIds.clear();
  renderAll();
  showToast(failed ? `已刪除 ${ids.length} 筆（${failed} 筆待連線同步）` : `已刪除 ${ids.length} 筆紀錄`);
});

$("clearJunkReviewBtn").addEventListener("click", async () => {
  const scope = normalizeViewScope();
  const junkIds = allTx().filter((t) => t.needsReview && inScope(t, scope) && (!t.amount || t.amount <= 0)).map((t) => t.id);
  if (!junkIds.length || !confirm(`確定清除 ${junkIds.length} 筆缺少金額的待確認通知（如銀行登入提醒）？`)) return;
  const batchRes = await tryApi("batchDelete", { ids: junkIds });
  if (batchRes) {
    const delSet = new Set(junkIds);
    serverTx = serverTx.filter((t) => !delSet.has(t.id));
    store.localTx = store.localTx.filter((t) => !delSet.has(t.id));
    for (const id of delSet) delete store.edits[id];
    saveServerTxCache();
    saveStore();
  } else {
    for (const id of junkIds) await deleteTx(id, false);
  }
  renderAll();
  showToast(`已清除 ${junkIds.length} 筆缺金額通知`);
});

// ---------- Delegated Click Actions ----------
document.body.addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-edit]");
  if (edit) { allTx(); const tx = txById.get(edit.dataset.edit); if (tx) fillForm(tx); return; }

  const del = e.target.closest("[data-delete]");
  if (del) {
    if (confirm("確定刪除這筆紀錄？")) {
      await deleteTx(del.dataset.delete);
      showToast("已刪除紀錄");
    }
    return;
  }

  const confirmBtn = e.target.closest("[data-confirm]");
  if (confirmBtn) {
    allTx();
    const tx = txById.get(confirmBtn.dataset.confirm);
    if (!tx) return;
    if (!tx.amount || tx.amount <= 0) {
      fillForm(tx);
      setQuickStatus("此筆紀錄缺少金額，請補填金額後按儲存");
      $("fAmount").focus();
      return;
    }
    const patch = Object.assign({}, tx, { needsReview: false, confidence: Math.max(tx.confidence || 0, 0.99) });
    const res = await tryApi("confirm", { id: tx.id, transaction: patch });
    if (res && res.transaction) {
      const normalized = normalizeTx(res.transaction);
      const i = serverTx.findIndex((t) => t.id === tx.id);
      if (i >= 0) serverTx[i] = normalized;
      saveServerTxCache();
      delete store.edits[tx.id];
      saveStore();
      renderAll();
    } else {
      await saveTx(patch);
    }
    showToast("已確認入帳");
    return;
  }

  // Family member management buttons
  const memberMe = e.target.closest("[data-member-me]");
  if (memberMe) {
    setMyMemberId(memberMe.dataset.memberMe);
    renderMemberBar();
    renderSettings();
    showToast(`已將這台手機設為：${memberName(memberMe.dataset.memberMe)}`);
    return;
  }
  const memberScript = e.target.closest("[data-member-script]");
  if (memberScript) {
    const m = store.members.find((x) => x.id === memberScript.dataset.memberScript);
    if (m) await copyText(buildFamilyGmailScript(m), `已複製【${m.name}】專屬 Gmail 自動同步腳本`);
    return;
  }
  const memberEdit = e.target.closest("[data-member-edit]");
  if (memberEdit) {
    const m = store.members.find((x) => x.id === memberEdit.dataset.memberEdit);
    if (!m) return;
    $("mId").value = m.id;
    $("mName").value = m.name;
    $("mEmail").value = m.email || "";
    $("mSubmitBtn").textContent = "儲存成員修改";
    $("mResetBtn").hidden = false;
    $("mName").focus();
    return;
  }
  const memberDel = e.target.closest("[data-member-delete]");
  if (memberDel) {
    const m = store.members.find((x) => x.id === memberDel.dataset.memberDelete);
    if (!m || store.members.length <= 1) return;
    if (!confirm(`確定移除成員「${m.name}」？（既有帳目不會被刪除）`)) return;
    store.members = store.members.filter((x) => x.id !== m.id);
    if (store.defaultMember === m.id) store.defaultMember = store.members[0].id;
    if (viewScope === m.id) { viewScope = "all"; localStorage.setItem(VIEW_SCOPE_KEY, "all"); }
    saveStore(); syncSettingsToBackend(); renderMemberBar(); renderAll();
    showToast(`已移除成員：${m.name}`);
    return;
  }

  const cardEdit = e.target.closest("[data-card-edit]");
  if (cardEdit) {
    const c = store.cards.find((x) => x.id === cardEdit.dataset.cardEdit);
    if (!c) return;
    $("cId").value = c.id; $("cName").value = c.name; $("cStatus").value = c.status || "active";
    $("cMember").value = c.member || "shared";
    $("cStatementDay").value = c.statementDay || ""; $("cDueDay").value = c.dueDay || "";
    $("cExpiry").value = c.expiry || ""; $("cRateGeneral").value = c.rateGeneral || "";
    $("cRateChannel").value = c.rateChannel || ""; $("cChannelKeys").value = c.channelKeys || "";
    $("cRateOverseas").value = c.rateOverseas || ""; $("cCap").value = c.rewardCap || "";
    $("cOverseasFee").value = c.overseasFee == null ? 1.5 : c.overseasFee; $("cLast4").value = c.last4 || "";
    $("cardFormTitle").textContent = "編輯信用卡";
    $("cardDrawer").open = true;
    $("cardDrawer").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const cardDelete = e.target.closest("[data-card-delete]");
  if (cardDelete) {
    if (!confirm("刪除這張卡片？")) return;
    store.cards = store.cards.filter((c) => c.id !== cardDelete.dataset.cardDelete);
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const bindAdd = e.target.closest("[data-binding-add]");
  if (bindAdd) {
    const card = store.cards.find((c) => c.id === bindAdd.dataset.bindingAdd);
    const inputEl = card && $("bind-" + card.id);
    const service = inputEl ? inputEl.value.trim() : "";
    if (!card || !service) return;
    card.bindings = card.bindings || [];
    card.bindings.push({ service, mode: $("bindmode-" + card.id).value, status: "使用中" });
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const bindStatus = e.target.closest("[data-binding-status]");
  if (bindStatus) {
    const [cardId, idx] = bindStatus.dataset.bindingStatus.split(":");
    const card = store.cards.find((c) => c.id === cardId);
    if (!card || !card.bindings || !card.bindings[Number(idx)]) return;
    const order = ["使用中", "待改綁", "已解綁"];
    const b = card.bindings[Number(idx)];
    b.status = order[(order.indexOf(b.status) + 1) % order.length];
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const bindDelete = e.target.closest("[data-binding-delete]");
  if (bindDelete) {
    const [cardId, idx] = bindDelete.dataset.bindingDelete.split(":");
    const card = store.cards.find((c) => c.id === cardId);
    if (!card || !card.bindings) return;
    card.bindings.splice(Number(idx), 1);
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const fixedEdit = e.target.closest("[data-fixed-edit]");
  if (fixedEdit) {
    const f = store.fixedItems.find((x) => x.id === fixedEdit.dataset.fixedEdit);
    if (!f) return;
    $("fxId").value = f.id; $("fxName").value = f.name; $("fxAmount").value = f.amount;
    $("fxMember").value = f.member || "shared";
    $("fxCycle").value = f.cycle; $("fxNextDue").value = f.nextDue || "";
    $("fxCategory").value = f.category || ""; $("fxCard").value = f.cardId || "";
    $("fixedFormTitle").textContent = "編輯固定支出";
    $("fixedDrawer").open = true;
    $("fixedDrawer").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const fixedDelete = e.target.closest("[data-fixed-delete]");
  if (fixedDelete) {
    store.fixedItems = store.fixedItems.filter((f) => f.id !== fixedDelete.dataset.fixedDelete);
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const projectEdit = e.target.closest("[data-project-edit]");
  if (projectEdit) {
    const p = store.projects.find((x) => x.id === projectEdit.dataset.projectEdit);
    if (!p) return;
    $("pId").value = p.id; $("pName").value = p.name; $("pEstimate").value = p.estimate || "";
    $("pStart").value = p.start || ""; $("pEnd").value = p.end || "";
    $("pBooking").value = p.booking || ""; $("pAddress").value = p.address || "";
    $("pMustEat").value = p.mustEat || ""; $("pMustBuy").value = p.mustBuy || "";
    $("projectFormTitle").textContent = "編輯旅遊／專案";
    $("projectDrawer").open = true;
    $("projectDrawer").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const projectDelete = e.target.closest("[data-project-delete]");
  if (projectDelete) {
    if (!confirm("刪除此專案？（既有記帳明細不會被刪除）")) return;
    store.projects = store.projects.filter((p) => p.id !== projectDelete.dataset.projectDelete);
    saveStore(); syncSettingsToBackend(); renderAll();
  }
});

// ---------- Settings Member Form & Invite ----------
function resetMemberForm() {
  $("memberForm").reset();
  $("mId").value = "";
  $("mSubmitBtn").textContent = "＋ 新增成員";
  $("mResetBtn").hidden = true;
}
$("mResetBtn").addEventListener("click", resetMemberForm);
$("memberForm").addEventListener("submit", (e) => {
  e.preventDefault();
  ensureMembers();
  const name = $("mName").value.trim();
  const email = $("mEmail").value.trim().toLowerCase();
  if (!name) return;
  const editId = $("mId").value;
  if (editId) {
    const m = store.members.find((x) => x.id === editId);
    if (m) { m.name = name; m.email = email; }
  } else {
    store.members.push({ id: "m-" + uid().slice(0, 8), name, email });
  }
  saveStore();
  syncSettingsToBackend();
  resetMemberForm();
  renderMemberBar();
  fillCardSelects();
  renderAll();
  showToast(editId ? `已更新成員：${name}` : `已新增家庭成員：${name}`);
});

$("shareFamilyBtn").addEventListener("click", async () => {
  const appUrl = location.origin + location.pathname;
  const ep = settings.endpoint || "（請向主帳號索取 Apps Script 網址）";
  const msg = `【家庭記帳本邀請】\n1. 手機打開網址（可加到主畫面）：\n${appUrl}\n2. 點右下角「設定」，貼上雲端網址與家庭 Token 後按「儲存並同步」：\n網址：${ep}\n3. 在「家庭成員」點選你自己的名字按「設為此手機本人」，之後就能隨時記帳，並在上方自由切換「看自己」或「家庭合計」！`;
  await copyText(msg, "已複製家人邀請說明，可直接貼到 LINE 傳給家人");
});

$("cardForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const existing = store.cards.find((c) => c.id === $("cId").value);
  const card = {
    id: $("cId").value || uid(),
    name: $("cName").value.trim(),
    member: $("cMember").value || "shared",
    status: $("cStatus").value,
    statementDay: $("cStatementDay").value ? Number($("cStatementDay").value) : null,
    dueDay: $("cDueDay").value ? Number($("cDueDay").value) : null,
    expiry: $("cExpiry").value,
    rateGeneral: Number($("cRateGeneral").value) || 0,
    rateChannel: Number($("cRateChannel").value) || 0,
    channelKeys: $("cChannelKeys").value.trim(),
    rateOverseas: Number($("cRateOverseas").value) || 0,
    rewardCap: $("cCap").value ? Number($("cCap").value) : null,
    overseasFee: Number($("cOverseasFee").value) || 0,
    last4: $("cLast4").value.trim(),
    bindings: existing ? existing.bindings || [] : [],
  };
  if (existing) Object.assign(existing, card); else store.cards.push(card);
  saveStore(); syncSettingsToBackend();
  $("cardForm").reset(); $("cId").value = ""; $("cOverseasFee").value = 1.5; $("cMember").value = "shared";
  $("cardFormTitle").textContent = "＋ 新增信用卡";
  $("cardDrawer").open = false;
  showToast("已儲存信用卡");
  renderAll();
});
$("resetCardBtn").addEventListener("click", () => {
  $("cardForm").reset(); $("cId").value = ""; $("cOverseasFee").value = 1.5; $("cMember").value = "shared";
  $("cardFormTitle").textContent = "＋ 新增信用卡";
});
$("recBtn").addEventListener("click", recommend);
$("saveBudgetsBtn").addEventListener("click", () => {
  const scope = normalizeViewScope();
  const multi = isMultiMember();
  const target = (!multi || scope === "all")
    ? (store.budgets = store.budgets || {})
    : (store.memberBudgets[scope] = store.memberBudgets[scope] || {});
  document.querySelectorAll("[data-budget]").forEach((input) => {
    const v = Number(input.value) || 0;
    if (v) target[input.dataset.budget] = v;
    else delete target[input.dataset.budget];
  });
  saveStore(); syncSettingsToBackend(); renderAll();
  showToast(!multi || scope === "all" ? "已儲存家庭分類預算" : `已儲存 ${memberName(scope)} 的個人預算`);
});
$("fixedForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const item = {
    id: $("fxId").value || uid(),
    name: $("fxName").value.trim(),
    member: $("fxMember").value || "shared",
    amount: Number($("fxAmount").value) || 0,
    cycle: $("fxCycle").value,
    nextDue: $("fxNextDue").value,
    category: $("fxCategory").value,
    cardId: $("fxCard").value,
  };
  const i = store.fixedItems.findIndex((f) => f.id === item.id);
  if (i >= 0) store.fixedItems[i] = item; else store.fixedItems.push(item);
  saveStore(); syncSettingsToBackend();
  $("fixedForm").reset(); $("fxId").value = ""; $("fxMember").value = "shared";
  $("fixedFormTitle").textContent = "＋ 新增固定支出";
  $("fixedDrawer").open = false;
  showToast("已儲存固定支出");
  renderAll();
});
$("resetFixedBtn").addEventListener("click", () => {
  $("fixedForm").reset(); $("fxId").value = ""; $("fxMember").value = "shared";
  $("fixedFormTitle").textContent = "＋ 新增固定支出";
});
$("projectForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const project = {
    id: $("pId").value || uid(),
    name: $("pName").value.trim(),
    estimate: $("pEstimate").value ? Number($("pEstimate").value) : null,
    start: $("pStart").value, end: $("pEnd").value,
    booking: $("pBooking").value.trim(), address: $("pAddress").value.trim(),
    mustEat: $("pMustEat").value.trim(), mustBuy: $("pMustBuy").value.trim(),
  };
  const i = store.projects.findIndex((p) => p.id === project.id);
  if (i >= 0) store.projects[i] = project; else store.projects.push(project);
  saveStore(); syncSettingsToBackend();
  $("projectForm").reset(); $("pId").value = "";
  $("projectFormTitle").textContent = "＋ 新增旅遊／專案";
  $("projectDrawer").open = false;
  showToast("已儲存專案");
  renderAll();
});
$("resetProjectBtn").addEventListener("click", () => {
  $("projectForm").reset(); $("pId").value = "";
  $("projectFormTitle").textContent = "＋ 新增旅遊／專案";
});
$("saveSettingsBtn").addEventListener("click", () => {
  lastSyncAt = 0;
  localStorage.removeItem(LAST_SYNC_KEY);
  localStorage.setItem("expense.endpoint", $("endpointInput").value.trim());
  localStorage.setItem("expense.token", $("tokenInput").value.trim());
  load(true, true);
});
$("clearSettingsBtn").addEventListener("click", () => {
  localStorage.removeItem("expense.endpoint");
  localStorage.removeItem("expense.token");
  localStorage.removeItem(TX_CACHE_KEY);
  localStorage.removeItem(LAST_SYNC_KEY);
  hasCachedServerTx = false;
  load(false);
  showToast("已切換回示範模式");
});
$("syncBtn").addEventListener("click", () => { load(false, true); });

// ---------- Init ----------
$("monthInput").value = monthStr();
$("yearInput").value = Number(todayStr().slice(0, 4));
renderMemberBar();
fillCategorySelects();
fillCardSelects();
resetForm();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("service-worker.js").catch(() => {});
if (hydrateCachedServerTx()) {
  $("modeLabel").textContent = "已連線・更新中…";
  renderAll();
}
load(true);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(true); });
