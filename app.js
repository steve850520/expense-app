import { CATEGORY_GROUPS, mapLegacyCategory, parseQuickEntry, convertCurrency, installmentInfo, recommendCards, budgetStatus, fixedExpenseAlerts, invoiceLotteryInfo } from "./src/ledger.mjs";

const PAYMENT_LABELS = { credit_card: "信用卡", bank_card: "銀行卡", line_pay: "LINE Pay", jkopay: "街口支付", pxpay_plus: "全支付", easycard: "悠遊卡", ipas: "一卡通", cash: "現金", company_points: "公司點數", bank_transfer: "銀行轉帳", unknown: "支付方式未知" };
const $ = (id) => document.getElementById(id);
const settings = {
  get endpoint() { return localStorage.getItem("expense.endpoint") || ""; },
  get token() { return localStorage.getItem("expense.token") || ""; },
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const todayStr = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
const monthStr = () => todayStr().slice(0, 7);
function escapeHtml(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function money(n) { const v = Math.round(Number(n) || 0); return (v < 0 ? "-NT$" : "NT$") + Math.abs(v).toLocaleString("zh-TW"); }
function setStatus(t) { $("status").textContent = t || ""; }
const sum = (rows, f = (t) => t.signedAmount || 0) => rows.reduce((a, t) => a + f(t), 0);
const groupSum = (rows, key) => { const o = {}; for (const t of rows) o[key(t)] = (o[key(t)] || 0) + (t.signedAmount || 0); return o; };
const options = (items, sel) => items.map(([v, l]) => `<option value="${escapeHtml(v)}"${v === sel ? " selected" : ""}>${escapeHtml(l)}</option>`).join("");
// YYYY-MM shifted by n months, pure string math (no timezone drift).
const shiftMonth = (month, n) => { const t = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, "0")}`; };
// Taipei calendar date for an ISO timestamp (UTC slice would misdate
// early-morning Taiwan purchases to the previous day/month).
const taipeiDate = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? String(v || todayStr()).slice(0, 10) : new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10); };

// ---------- local state (cards/budgets/projects/templates/fixed + tx overlay) ----------
const LS_KEY = "expense.ledger.v1";
let store = { cards: [], budgets: {}, projects: [], templates: [], fixedItems: [], localTx: [], edits: {}, deleted: [], usualPayment: "cash" };
try { Object.assign(store, JSON.parse(localStorage.getItem(LS_KEY) || "{}")); } catch (e) { /* keep defaults */ }
function saveStore() { localStorage.setItem(LS_KEY, JSON.stringify(store)); txCache = null; }
let serverTx = [];
let txCache = null;
let demoMode = true;

function demoData() {
  const m = monthStr();
  const mk = (d, merchant, amount, sub, pay, extra) => normalizeTx(Object.assign({ id: "demo-" + d + merchant, occurredAt: m + "-" + d + "T12:00:00+08:00", merchant, amount, signedAmount: amount, category: sub, subCategory: sub, paymentMethod: pay, kind: "expense", countsAsExpense: true, sources: ["demo"] }, extra || {}));
  return [
    mk("02", "房租", 15000, "居住與水電", "bank_transfer", { isFixed: true }),
    mk("03", "午餐", 150, "餐飲美食", "cash"),
    mk("05", "全聯福利中心", 856, "購物消費", "credit_card", { items: ["牛奶", "雞蛋"] }),
    mk("08", "捷運", 560, "交通與愛車", "easycard"),
    mk("10", "薪資", 52000, "薪資獎金", "bank_transfer", { kind: "income", type: "income", mainCategory: "收入", signedAmount: 52000, countsAsExpense: false }),
    mk("12", "信用卡繳款", 856, "投資與繳款", "bank_transfer", { kind: "card_payment", type: "fund", mainCategory: "資金流動", countsAsExpense: false }),
  ];
}

function normalizeTx(tx) {
  const mapped = mapLegacyCategory(tx.subCategory || tx.category || "", tx.kind || "", tx.merchant || "", tx.items || []);
  const type = tx.type || tx.txType || mapped.type || "expense";
  const mainCategory = tx.mainCategory || mapped.mainCategory;
  const subCategory = tx.subCategory || mapped.subCategory || tx.category || "其他";
  const amount = tx.amount == null ? null : Math.round(Number(tx.amount));
  let signed = tx.signedAmount == null ? amount : Math.round(Number(tx.signedAmount));
  if (type === "income" && signed != null) signed = Math.abs(signed);
  if (tx.kind === "refund" && signed != null) signed = -Math.abs(signed);
  return {
    id: tx.id || uid(),
    occurredAt: tx.occurredAt || tx.date || new Date().toISOString(),
    date: tx.date && /^\d{4}-\d{2}-\d{2}$/.test(tx.date) && !tx.occurredAt ? tx.date : taipeiDate(tx.occurredAt || tx.date || todayStr()),
    merchant: tx.merchant || tx.title || "",
    title: tx.title || tx.merchant || "",
    items: tx.items || [],
    amount, signedAmount: signed,
    type, mainCategory, subCategory, category: subCategory,
    paymentMethod: tx.paymentMethod || "unknown",
    cardId: tx.cardId || "",
    cardLast4: tx.cardLast4 || "",
    project: tx.project || "",
    note: tx.note || "",
    currency: tx.currency || "TWD",
    originalAmount: tx.originalAmount == null ? null : Number(tx.originalAmount),
    fxRate: tx.fxRate == null ? null : Number(tx.fxRate),
    isFixed: !!tx.isFixed,
    installmentTotal: tx.installmentTotal ? Number(tx.installmentTotal) : null,
    installmentPeriods: tx.installmentPeriods ? Number(tx.installmentPeriods) : null,
    installmentIndex: tx.installmentIndex ? Number(tx.installmentIndex) : null,
    kind: tx.kind || (type === "income" ? "income" : type === "fund" ? "transfer" : "expense"),
    countsAsExpense: type === "expense",
    confidence: tx.confidence == null ? 1 : tx.confidence,
    needsReview: !!tx.needsReview,
    sources: tx.sources || (tx.source ? [tx.source] : []),
    invoiceNo: tx.invoiceNo || "",
  };
}

function allTx() {
  if (txCache) return txCache;
  const byId = new Map();
  for (const tx of serverTx) byId.set(tx.id, tx);
  for (const tx of store.localTx) byId.set(tx.id, normalizeTx(tx));
  for (const [id, patch] of Object.entries(store.edits || {})) {
    if (byId.has(id)) byId.set(id, normalizeTx(Object.assign({}, byId.get(id), patch)));
  }
  for (const id of store.deleted || []) byId.delete(id);
  return txCache = [...byId.values()].sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
}
function isTravel(tx) { return tx.mainCategory === "專案支出" || !!tx.project; }
function monthTx(month, includeTravel) {
  return allTx().filter((tx) => tx.date.startsWith(month) && (includeTravel || !isTravel(tx)));
}
function cardName(tx) {
  const card = store.cards.find((c) => c.id === tx.cardId) || store.cards.find((c) => c.last4 && tx.cardLast4 && c.last4 === tx.cardLast4);
  return card ? card.name : (PAYMENT_LABELS[tx.paymentMethod] || tx.paymentMethod || "支付方式未知");
}

// ---------- backend API (backward compatible: old backend lacks upsert/settings) ----------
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
  const { cards, budgets, projects, templates, fixedItems, usualPayment } = store;
  await tryApi("saveSettings", { settings: { cards, budgets, projects, templates, fixedItems, usualPayment } });
}
async function loadSettingsFromBackend() {
  const data = await tryApi("getSettings", {});
  if (data && data.settings && Object.keys(data.settings).length) {
    Object.assign(store, data.settings);
    saveStore();
  }
}

let loadPromise = null, lastSyncAt = 0;
function load(autoSync) {
  if (loadPromise) return loadPromise;
  loadPromise = loadInner(autoSync).finally(() => { loadPromise = null; });
  return loadPromise;
}
async function loadInner(autoSync) {
  $("endpointInput").value = settings.endpoint;
  $("tokenInput").value = settings.token;
  if (!settings.endpoint || !settings.token) {
    demoMode = true;
    serverTx = demoData(); txCache = null;
    $("modeLabel").textContent = "示範模式（假資料）";
    renderAll();
    return;
  }
  demoMode = false;
  try {
    // Gmail scan is the slow part: at most once per 5 minutes on open/return.
    if (autoSync && Date.now() - lastSyncAt > 5 * 60e3) { setStatus("更新中…"); await api("sync", { days: 3 }); lastSyncAt = Date.now(); }
    const data = await api("list", {});
    serverTx = (data.transactions || []).map(normalizeTx); txCache = null;
    $("modeLabel").textContent = "已連接你的 Google 表格・自動同步";
    setStatus("載入完成");
    await loadSettingsFromBackend();
  } catch (err) {
    demoMode = true;
    serverTx = demoData(); txCache = null;
    $("modeLabel").textContent = "連接失敗，顯示示範資料";
    setStatus("載入失敗：" + err.message);
  }
  renderAll();
}

// ---------- dashboard ----------
function monthStats(month, includeTravel) {
  const rows = monthTx(month, includeTravel);
  const income = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  const expense = sum(rows.filter((t) => t.type === "expense"));
  const budgetTotal = Object.values(store.budgets || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  const net = income - expense;
  const now = new Date();
  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const day = month === monthStr() ? now.getDate() : daysInMonth;
  const remainingDays = Math.max(1, daysInMonth - day + 1);
  const remainingBudget = budgetTotal ? budgetTotal - expense : null;
  return {
    income, expense, net,
    savingsRate: income ? net / income : null,
    budgetTotal, remainingBudget,
    dailySuggest: remainingBudget != null ? remainingBudget / remainingDays : null,
  };
}
function kpiHtml(items) {
  return items.map(([label, value]) => `<div class="kpi"><div class="label">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div></div>`).join("");
}
function renderAlerts(month) {
  const alerts = [];
  const rows = monthTx(month, true).filter((t) => t.type === "expense");
  const bySub = groupSum(rows, (t) => t.subCategory);
  for (const [sub, budget] of Object.entries(store.budgets || {})) {
    if (!budget) continue;
    const st = budgetStatus(bySub[sub] || 0, Number(budget));
    if (st.level === "red") alerts.push(["red", `預算警示：${sub} 已用 ${Math.round(st.pct)}%（${money(bySub[sub] || 0)} / ${money(budget)}）`]);
    else if (st.level === "yellow") alerts.push(["yellow", `預算提醒：${sub} 已用 ${Math.round(st.pct)}%（${money(bySub[sub] || 0)} / ${money(budget)}）`]);
  }
  // fixed expense +20% vs previous month (by merchant)
  const fixedOf = (m) => groupSum(monthTx(m, true).filter((t) => t.isFixed || t.mainCategory === "固定支出"), (t) => t.merchant);
  const curFixed = fixedOf(month), prevFixed = fixedOf(shiftMonth(month, -1));
  for (const a of fixedExpenseAlerts(
    Object.entries(curFixed).map(([name, amount]) => ({ name, amount })),
    Object.entries(prevFixed).map(([name, amount]) => ({ name, amount }))
  )) alerts.push(["yellow", `固定支出上漲：${a.name} ${money(a.previousAmount)} → ${money(a.amount)}（+${Math.round(a.increasePct)}%）`]);
  // cards: expiry / cap / rebinding
  const spend = monthSpendByCard(month);
  for (const card of store.cards) {
    const exp = cardExpiryState(card);
    if (exp === "expired") alerts.push(["red", `卡片已到期：${card.name}，請改綁訂閱項目`]);
    else if (exp === "soon") alerts.push(["yellow", `卡片將到期：${card.name}（${card.expiry}）`]);
    if (card.status === "disabled" && (card.bindings || []).some((b) => b.status === "使用中")) {
      alerts.push(["red", `卡片已停用但仍有綁定使用中：${card.name}，請改綁`]);
    }
    if (card.rewardCap && card.rateGeneral) {
      const earned = (spend[card.id] || 0) * Number(card.rateGeneral) / 100;
      if (earned >= card.rewardCap * 0.8) alerts.push(["yellow", `回饋接近上限：${card.name} 約已回饋 ${money(earned)} / 上限 ${money(card.rewardCap)}`]);
    }
  }
  for (const f of store.fixedItems || []) {
    if (f.nextDue && f.nextDue >= todayStr()) {
      const days = Math.round((new Date(f.nextDue) - new Date(todayStr())) / 86400000);
      if (days <= 7) alerts.push(["info", `固定支出即將扣款：${f.name} ${money(f.amount)}，${f.nextDue}（${days} 天後）`]);
    }
  }
  $("alerts").innerHTML = alerts.map(([level, text]) => `<div class="alert ${level}">${escapeHtml(text)}</div>`).join("");
}
function cardExpiryState(card) {
  if (!card.expiry) return "";
  const expMonth = String(card.expiry).slice(0, 7);
  if (expMonth < monthStr()) return "expired";
  if (expMonth <= shiftMonth(monthStr(), 2)) return "soon";
  return "";
}
function monthSpendByCard(month) {
  const spend = {};
  for (const tx of monthTx(month, true)) {
    if (tx.type !== "expense") continue;
    const card = store.cards.find((c) => c.id === tx.cardId) || store.cards.find((c) => c.last4 && tx.cardLast4 && c.last4 === tx.cardLast4);
    if (card) spend[card.id] = (spend[card.id] || 0) + (tx.signedAmount || 0);
  }
  return spend;
}
function renderInvoiceLottery() {
  const info = invoiceLotteryInfo(todayStr());
  const fmtDate = (d) => `${d.slice(0, 4)}/${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const countIn = (p) => new Set(allTx()
    .filter((t) => t.invoiceNo && t.date >= p.periodStart && t.date <= p.periodEnd)
    .map((t) => t.invoiceNo)).size;
  const row = (name, p) => {
    const n = countIn(p);
    const cls = p.status === "可領獎" ? "win" : p.status === "已過期" ? "expired" : "";
    return `<div class="lotteryRow">
      <div class="lotteryHead"><span>${name} ${p.rocYear}年${p.label}</span><span class="badge lotteryBadge ${cls}">${p.status}</span></div>
      <div class="txMeta">開獎日 ${fmtDate(p.drawDate)}・領獎期限 ${fmtDate(p.claimDeadline)}${n ? `・已存發票 ${n} 張` : ""}</div>
    </div>`;
  };
  $("invoiceLottery").innerHTML = row("本期", info.current) + row("上期", info.previous);
}
function renderHome() {
  const month = $("monthInput").value || monthStr();
  const includeTravel = $("includeTravel").checked;
  const s = monthStats(month, includeTravel);
  $("kpis").innerHTML = kpiHtml([
    ["本月收入", money(s.income)],
    ["本月支出", money(s.expense)],
    ["淨結餘", money(s.net)],
    ["儲蓄率", s.savingsRate == null ? "—" : Math.round(s.savingsRate * 100) + "%"],
    ["剩餘預算", s.remainingBudget == null ? "未設預算" : money(s.remainingBudget)],
    ["每日建議可花", s.dailySuggest == null ? "—" : money(s.dailySuggest)],
  ]);
  renderAlerts(month);
  renderInvoiceLottery();
  // 6-month trend SVG bars
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(month, i - 5));
  const data = months.map((m) => ({ m, ...monthStats(m, includeTravel) }));
  const max = Math.max(1, ...data.map((d) => Math.max(d.income, d.expense)));
  const W = 640, H = 190, bw = W / data.length;
  const bars = data.map((d, i) => {
    const x = i * bw + 14, w = (bw - 28) / 2;
    const ih = (d.income / max) * 130, eh = (d.expense / max) * 130;
    return `<rect x="${x}" y="${150 - ih}" width="${w}" height="${ih}" rx="4" fill="#14b8a6"><title>${d.m} 收入 ${money(d.income)}</title></rect>` +
      `<rect x="${x + w + 3}" y="${150 - eh}" width="${w}" height="${eh}" rx="4" fill="#f59e0b"><title>${d.m} 支出 ${money(d.expense)}</title></rect>` +
      `<text x="${x + bw / 2 - 14}" y="172" font-size="13" fill="currentColor" text-anchor="middle">${d.m.slice(5)}月</text>`;
  }).join("");
  $("trendChart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近6個月收支趨勢">${bars}</svg><p class="muted">綠：收入　橘：支出</p>`;
  const rows = monthTx(month, includeTravel).filter((t) => t.type === "expense");
  const fixed = sum(rows.filter((t) => t.mainCategory === "固定支出" || t.isFixed));
  const variable = sum(rows) - fixed;
  const tot = fixed + variable || 1;
  $("fixedVariable").textContent = `固定 ${money(fixed)}（${Math.round(fixed / tot * 100)}%）・變動 ${money(variable)}（${Math.round(variable / tot * 100)}%）`;
  // budget bars
  const bySub = groupSum(rows, (t) => t.subCategory);
  const budgetEntries = Object.entries(store.budgets || {}).filter(([, v]) => Number(v) > 0);
  $("budgetBars").innerHTML = budgetEntries.length ? budgetEntries.map(([sub, budget]) => {
    const spent = bySub[sub] || 0;
    const st = budgetStatus(spent, Number(budget));
    const pct = Math.min(100, Math.round(st.pct));
    return `<div class="barRow"><span>${escapeHtml(sub)}</span><span>${money(spent)} / ${money(budget)}（${Math.round(st.pct)}%）</span></div><div class="bar"><i class="${st.level}" style="width:${pct}%"></i></div>`;
  }).join("") : `<p class="muted">尚未設定預算，到「預算」分頁設定分類預算。</p>`;
  // structure + card share
  const byMain = groupSum(rows, (t) => t.mainCategory);
  const byCard = groupSum(rows, cardName);
  const share = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
    `<div class="barRow"><span>${escapeHtml(k)}</span><span>${money(v)}（${Math.round(v / tot * 100)}%）</span></div><div class="bar"><i style="width:${Math.min(100, v / tot * 100)}%"></i></div>`).join("");
  $("structure").innerHTML = `<h3>支出結構</h3>${share(byMain) || "<p class='muted'>本月尚無支出</p>"}<h3>卡片／支付佔比</h3>${share(byCard)}`;
  // review
  const review = allTx().filter((t) => t.needsReview);
  $("reviewCard").hidden = review.length === 0;
  $("reviewList").innerHTML = review.map((tx) => `
    <li><div class="txTop"><span>${escapeHtml(tx.merchant || "待確認商家")} ${tx.amount ? money(tx.amount) : ""}</span>
    <span><button type="button" class="small ghost" data-edit="${escapeHtml(tx.id)}">編輯</button>
    <button type="button" class="small" data-confirm="${escapeHtml(tx.id)}">確認無誤</button></span></div>
    <div class="txMeta">${escapeHtml(cardName(tx))}・${escapeHtml(tx.subCategory)}・${escapeHtml(tx.date)}・信心較低，請核對</div></li>`).join("");
}

// ---------- entry / edit / delete ----------
async function saveTx(tx, render = true) {
  tx = normalizeTx(tx);
  const res = await tryApi("upsert", { transaction: tx });
  if (res) {
    const i = serverTx.findIndex((t) => t.id === tx.id);
    if (i >= 0) serverTx[i] = tx; else serverTx.unshift(tx);
    store.localTx = store.localTx.filter((t) => t.id !== tx.id);
    delete store.edits[tx.id];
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
  if (res) serverTx = serverTx.filter((t) => t.id !== id);
  else if (!store.deleted.includes(id)) store.deleted.push(id);
  store.localTx = store.localTx.filter((t) => t.id !== id);
  delete store.edits[id];
  saveStore();
  if (render) renderAll();
  return demoMode || !!res;
}
function fillCategorySelects() {
  const mains = Object.keys(CATEGORY_GROUPS);
  $("fMain").innerHTML = mains.map((m) => `<option>${escapeHtml(m)}</option>`).join("");
  const subs = mains.flatMap((m) => CATEGORY_GROUPS[m]);
  $("qCategory").innerHTML = `<option value="">全部分類</option>` + subs.map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  $("batchCategory").innerHTML = `<option value="">不更改分類</option>` + subs.map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  $("fxCategory").innerHTML = (CATEGORY_GROUPS["固定支出"] || []).map((s) => `<option>${escapeHtml(s)}</option>`).join("");
  const pays = Object.entries(PAYMENT_LABELS);
  $("fPayment").innerHTML = options(pays);
  $("batchPayment").innerHTML = `<option value="">不更改支付方式</option>` + options(pays);
  updateSubSelect();
}
function updateSubSelect(selected) {
  const main = $("fMain").value;
  const subs = CATEGORY_GROUPS[main] || [];
  $("fSub").innerHTML = subs.map((s) => `<option ${s === selected ? "selected" : ""}>${escapeHtml(s)}</option>`).join("");
}
function fillCardSelects() {
  // Preserve current selections: re-rendering must not reset filters/forms.
  const keep = ["fCard", "fxCard", "qCard"].map((id) => $(id).value);
  const opts = `<option value="">不指定</option>` + options(store.cards.map((c) => [c.id, c.name]));
  $("fCard").innerHTML = opts;
  $("fxCard").innerHTML = opts;
  $("qCard").innerHTML = `<option value="">全部</option>` +
    options(store.cards.map((c) => ["card:" + c.id, c.name])) +
    options(Object.entries(PAYMENT_LABELS).map(([v, l]) => ["pay:" + v, l]));
  ["fCard", "fxCard", "qCard"].forEach((id, i) => { $(id).value = keep[i]; });
  $("projectNames").innerHTML = store.projects.map((p) => `<option value="${escapeHtml(p.name)}">`).join("");
}
function resetForm() {
  $("txForm").reset();
  $("fId").value = "";
  $("fDate").value = todayStr();
  $("fMain").value = "變動支出";
  updateSubSelect("餐飲美食");
  $("fPayment").value = store.usualPayment || "cash";
  $("formTitle").textContent = "完整記一筆";
  $("instHint").textContent = "";
}
function fillForm(tx) {
  $("fId").value = tx.id;
  $("fDate").value = tx.date;
  $("fType").value = tx.type;
  $("fMerchant").value = tx.merchant;
  $("fAmount").value = tx.amount == null ? "" : Math.abs(tx.amount);
  $("fMain").value = tx.mainCategory;
  updateSubSelect(tx.subCategory);
  $("fPayment").value = tx.paymentMethod;
  $("fCard").value = tx.cardId || "";
  $("fProject").value = tx.project || "";
  $("fNote").value = tx.note || "";
  $("fCurrency").value = tx.currency || "TWD";
  $("fOriginal").value = tx.originalAmount == null ? "" : tx.originalAmount;
  $("fFx").value = tx.fxRate == null ? "" : tx.fxRate;
  $("fFixed").checked = !!tx.isFixed;
  $("fInstTotal").value = tx.installmentTotal || "";
  $("fInstPeriods").value = tx.installmentPeriods || "";
  $("fInstIndex").value = tx.installmentIndex || "";
  $("formTitle").textContent = "編輯這一筆";
  updateInstHint();
  switchTab("entry");
}
function updateInstHint() {
  const total = Number($("fInstTotal").value), periods = Number($("fInstPeriods").value), index = Number($("fInstIndex").value) || 1;
  if (total && periods) {
    const info = installmentInfo(total, periods, index);
    $("instHint").textContent = `分期：當期 ${money(info.currentAmount)}，剩餘 ${info.remainingPeriods} 期，剩餘金額 ${money(info.remainingAmount)}`;
    if (!$("fAmount").value) $("fAmount").value = info.currentAmount;
  } else $("instHint").textContent = "";
}
function formTx() {
  const currency = $("fCurrency").value;
  const original = $("fOriginal").value ? Number($("fOriginal").value) : null;
  const fx = $("fFx").value ? Number($("fFx").value) : null;
  let amount = $("fAmount").value ? Number($("fAmount").value) : null;
  if (currency !== "TWD" && original && fx) amount = convertCurrency(original, fx);
  const type = $("fType").value;
  return normalizeTx({
    id: $("fId").value || uid(),
    occurredAt: $("fDate").value + "T12:00:00+08:00",
    merchant: $("fMerchant").value.trim(),
    amount, signedAmount: amount,
    type, mainCategory: $("fMain").value, subCategory: $("fSub").value,
    paymentMethod: $("fPayment").value, cardId: $("fCard").value,
    project: $("fProject").value.trim(), note: $("fNote").value.trim(),
    currency, originalAmount: original, fxRate: fx,
    isFixed: $("fFixed").checked,
    installmentTotal: $("fInstTotal").value ? Number($("fInstTotal").value) : null,
    installmentPeriods: $("fInstPeriods").value ? Number($("fInstPeriods").value) : null,
    installmentIndex: $("fInstIndex").value ? Number($("fInstIndex").value) : null,
    kind: type === "income" ? "income" : type === "fund" ? "transfer" : "expense",
    sources: ["manual"],
  });
}

// ---------- list ----------
function listYear() { return $("qYear").value || todayStr().slice(0, 4); }
function fillYearSelect() {
  const years = [...new Set([todayStr().slice(0, 4), ...allTx().map((t) => t.date.slice(0, 4))])]
    .filter((y) => /^\d{4}$/.test(y)).sort().reverse();
  const keep = $("qYear").value;
  $("qYear").innerHTML = years.map((y) => `<option value="${y}">${y} 年</option>`).join("");
  $("qYear").value = years.includes(keep) ? keep : years[0];
}
function filteredTx(ignorePeriod = false) {
  const kw = $("qKeyword").value.trim().toLowerCase();
  const period = listYear() + ($("qMonthSelect").value ? "-" + $("qMonthSelect").value : "");
  const cat = $("qCategory").value;
  const cardSel = $("qCard").value;
  const currency = $("qCurrency").value;
  const project = $("qProject").value.trim();
  return allTx().filter((tx) => {
    if (!ignorePeriod && !tx.date.startsWith(period)) return false;
    if (cat && tx.subCategory !== cat) return false;
    if (currency && tx.currency !== currency) return false;
    if (project && !(tx.project || "").includes(project)) return false;
    if (cardSel.startsWith("card:") && tx.cardId !== cardSel.slice(5)) return false;
    if (cardSel.startsWith("pay:") && tx.paymentMethod !== cardSel.slice(4)) return false;
    if (kw && !`${tx.merchant} ${tx.note} ${(tx.items || []).join(" ")} ${tx.project}`.toLowerCase().includes(kw)) return false;
    return true;
  });
}
const selectedTxIds = new Set();
function updateBatchBar() {
  const visible = filteredTx();
  const visibleIds = new Set(visible.map((t) => t.id));
  const checkedVisible = visible.filter((t) => selectedTxIds.has(t.id)).length;
  const all = $("selectAllTx");
  all.checked = visible.length > 0 && checkedVisible === visible.length;
  all.indeterminate = checkedVisible > 0 && checkedVisible < visible.length;
  $("batchBar").hidden = selectedTxIds.size === 0;
  $("batchCount").textContent = `已勾選 ${selectedTxIds.size} 筆`;
  return visibleIds;
}
function renderMonthChart() {
  const year = listYear();
  const selectedMonth = $("qMonthSelect").value;
  const rows = filteredTx(true).filter((t) => t.type === "expense" && t.date.startsWith(year));
  const totals = Array(12).fill(0);
  rows.forEach((t) => { totals[Number(t.date.slice(5, 7)) - 1] += t.signedAmount || 0; });
  const max = Math.max(1, ...totals);
  $("monthChart").innerHTML = totals.map((total, i) => {
    const mm = String(i + 1).padStart(2, "0");
    const pct = Math.max(total ? 4 : 0, Math.round(total / max * 100));
    return `<button type="button" class="monthBar${mm === selectedMonth ? " active" : ""}" data-month="${mm}" aria-label="${year} 年 ${i + 1} 月支出 ${money(total)}，點選篩選該月明細">
      <span class="monthAmount">${total ? money(total).replace("NT$", "") : "0"}</span>
      <span class="monthTrack"><i style="height:${pct}%"></i></span>
      <span class="monthLabel">${i + 1}月</span>
    </button>`;
  }).join("");
  const yearTotal = totals.reduce((a, v) => a + v, 0);
  $("monthChartSummary").textContent = selectedMonth
    ? `${year} 年 ${Number(selectedMonth)} 月支出 ${money(totals[Number(selectedMonth) - 1])}・全年支出 ${money(yearTotal)}。再點一次該月可看全部月份。`
    : `${year} 年全年支出 ${money(yearTotal)}，目前顯示全部月份明細。點圖表月份可只看該月。`;
}
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
function renderList() {
  fillYearSelect();
  renderMonthChart();
  const rows = filteredTx();
  const exp = sum(rows.filter((t) => t.type === "expense"));
  const inc = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  const periodLabel = `${listYear()} 年${$("qMonthSelect").value ? " " + Number($("qMonthSelect").value) + " 月" : "全部月份"}`;
  $("listSummary").textContent = `${periodLabel}・${rows.length} 筆・支出 ${money(exp)}・收入 ${money(inc)}`;
  const byDay = {};
  rows.forEach((tx) => { (byDay[tx.date] = byDay[tx.date] || []).push(tx); });
  $("dailyList").innerHTML = Object.keys(byDay).sort().reverse().map((day) => {
    const list = byDay[day];
    const dExp = sum(list.filter((t) => t.type === "expense"));
    const dInc = sum(list.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
    const label = `${day.slice(5).replace("-", "/")} (週${WEEK[new Date(day + "T12:00:00").getDay()]})｜支出 ${money(dExp)}${dInc ? "・收入 " + money(dInc) : ""}`;
    return `<div class="dayHead"><span>${escapeHtml(label)}</span></div><div class="dayCard">` + list.map((tx) => {
      const inst = tx.installmentTotal && tx.installmentPeriods
        ? installmentInfo(tx.installmentTotal, tx.installmentPeriods, tx.installmentIndex || 1) : null;
      const fx = tx.currency !== "TWD" && tx.originalAmount ? `・${tx.currency} ${tx.originalAmount} @ ${tx.fxRate}` : "";
      const sign = tx.type === "income" ? "+" : tx.type === "fund" ? "" : "";
      return `<div class="txRow">
        <input type="checkbox" class="txCheck" value="${escapeHtml(tx.id)}" aria-label="勾選 ${escapeHtml(tx.merchant || "這一筆")}"${selectedTxIds.has(tx.id) ? " checked" : ""}>
        <div class="txMain">
          <div class="txTop"><span>${escapeHtml(tx.merchant || "待確認商家")}</span><span>${sign}${money(Math.abs(tx.signedAmount || 0))}${tx.type === "fund" ? "（資金流動）" : ""}</span></div>
          <div class="txMeta"><span class="badge">${escapeHtml(cardName(tx))}</span>${escapeHtml(tx.mainCategory)}／${escapeHtml(tx.subCategory)}${tx.project ? "・專案：" + escapeHtml(tx.project) : ""}${tx.isFixed ? "・固定" : ""}${inst ? `・分期當期 ${money(inst.currentAmount)}，剩 ${inst.remainingPeriods} 期` : ""}${fx}${tx.note ? "・" + escapeHtml(tx.note) : ""}${(tx.items || []).length ? "・" + escapeHtml(tx.items.join("、")) : ""}</div>
        </div>
        <div class="txActions">
          <button type="button" class="small ghost" data-edit="${escapeHtml(tx.id)}">編輯</button>
          <button type="button" class="small danger" data-delete="${escapeHtml(tx.id)}">刪除</button>
        </div>
      </div>`;
    }).join("") + `</div>`;
  }).join("") || `<section class="card"><p class="muted">沒有符合的紀錄。</p></section>`;
  updateBatchBar();
}
function exportCsv() {
  const rows = filteredTx();
  const head = ["日期", "類型", "主分類", "子分類", "名稱", "金額台幣", "支付方式", "卡片", "專案", "幣別", "原幣金額", "匯率", "備註", "固定", "分期"];
  const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const lines = [head.map(esc).join(",")].concat(rows.map((tx) => [
    tx.date, tx.type === "income" ? "收入" : tx.type === "fund" ? "資金流動" : "支出",
    tx.mainCategory, tx.subCategory, tx.merchant, tx.signedAmount,
    PAYMENT_LABELS[tx.paymentMethod] || tx.paymentMethod, cardName(tx), tx.project,
    tx.currency, tx.originalAmount, tx.fxRate, tx.note, tx.isFixed ? "是" : "",
    tx.installmentTotal ? `${tx.installmentIndex || 1}/${tx.installmentPeriods}` : "",
  ].map(esc).join(",")));
  const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "記帳明細.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- cards ----------
function renderCards() {
  fillCardSelects();
  $("cardList").innerHTML = store.cards.length ? store.cards.map((card) => {
    const exp = cardExpiryState(card);
    const bindings = (card.bindings || []).map((b, i) => `
      <div class="binding"><span>${escapeHtml(b.service)}・${escapeHtml(b.mode)}・${escapeHtml(b.status)}</span>
      <span><button type="button" class="small ghost" data-binding-status="${escapeHtml(card.id)}:${i}">改狀態</button>
      <button type="button" class="small danger" data-binding-delete="${escapeHtml(card.id)}:${i}">移除</button></span></div>`).join("");
    return `<section class="card">
      <div class="txTop"><span>${escapeHtml(card.name)}${card.last4 ? "（末四碼 " + escapeHtml(card.last4) + "）" : ""}</span>
      <span class="badge">${card.status === "disabled" ? "停用" : "使用中"}${exp === "expired" ? "・已到期" : exp === "soon" ? "・將到期" : ""}</span></div>
      <p class="muted">結帳日 ${card.statementDay || "—"}・繳款日 ${card.dueDay || "—"}・有效期限 ${escapeHtml(card.expiry || "—")}<br>
      一般回饋 ${card.rateGeneral || 0}%・通路 ${card.rateChannel || 0}%（${escapeHtml(card.channelKeys || "未設定")}）・海外 ${card.rateOverseas || 0}%・上限 ${card.rewardCap ? money(card.rewardCap) : "無"}・海外手續費 ${card.overseasFee || 0}%</p>
      <h3>綁定項目</h3>${bindings || `<p class="muted">尚未綁定訂閱／平台。</p>`}
      <div class="row">
        <input type="text" id="bind-${escapeHtml(card.id)}" placeholder="服務名稱，例如 Netflix">
        <select id="bindmode-${escapeHtml(card.id)}"><option>定期</option><option>隨刷</option></select>
        <button type="button" class="small" data-binding-add="${escapeHtml(card.id)}">新增綁定</button>
      </div>
      <div class="row">
        <button type="button" class="small ghost" data-card-edit="${escapeHtml(card.id)}">編輯卡片</button>
        <button type="button" class="small danger" data-card-delete="${escapeHtml(card.id)}">刪除卡片</button>
      </div>
    </section>`;
  }).join("") : `<section class="card"><p class="muted">尚未新增信用卡。先在上方新增你的卡片，刷卡推薦就會照回饋率與上限計算。</p></section>`;
}
function recommend() {
  const amount = Number($("recAmount").value) || 0;
  const channel = $("recChannel").value.trim();
  const overseas = $("recOverseas").checked;
  const cardsForRec = store.cards.map((c) => {
    const rates = { general: c.rateGeneral, overseas: c.rateOverseas };
    if (channel && c.rateChannel && (c.channelKeys || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean).some((k) => channel.includes(k) || k.includes(channel))) rates[channel] = c.rateChannel;
    return Object.assign({}, c, { rates });
  });
  const results = recommendCards(cardsForRec, {
    amount, channel, overseas,
    monthSpendByCard: monthSpendByCard(monthStr()),
    today: todayStr(),
  });
  if (!results.length) {
    $("recResult").innerHTML = `<p class="muted">沒有可用的卡片（尚未新增、全部停用或已到期）。</p>`;
    return;
  }
  $("recResult").innerHTML = results.map((r, i) => `
    <div class="${i === 0 ? "recBest" : ""}">
      <div class="txTop"><span>${i === 0 ? "推薦：" : i === 1 ? "次選：" : ""}${escapeHtml(r.card.name)}</span><span>淨回饋約 ${money(r.reward)}</span></div>
      <div class="txMeta">淨回饋率 ${(r.netRate * 100).toFixed(2)}%${r.capRemaining != null ? `・上限剩餘約 ${money(r.capRemaining)}` : ""}${r.reason ? "・" + escapeHtml(r.reason) : ""}</div>
    </div>`).join("");
}

// ---------- budgets & fixed ----------
function renderBudgets() {
  const subs = Object.keys(CATEGORY_GROUPS).filter((m) => m !== "收入" && m !== "資金流動").flatMap((m) => CATEGORY_GROUPS[m]);
  $("budgetForm").innerHTML = `<div class="grid2">` + subs.map((sub) =>
    `<label>${escapeHtml(sub)}<input type="number" min="0" step="1" data-budget="${escapeHtml(sub)}" value="${store.budgets[sub] || ""}" placeholder="月預算"></label>`).join("") + `</div>`;
  const monthly = (f) => f.cycle === "bimonthly" ? f.amount / 2 : f.cycle === "yearly" ? f.amount / 12 : f.amount;
  const totalMonthly = (store.fixedItems || []).reduce((s, f) => s + monthly(f), 0);
  $("fixedList").innerHTML = `<p class="muted">固定支出月均合計約 ${money(totalMonthly)}</p>` +
    ((store.fixedItems || []).map((f) => `
    <div class="binding"><span><strong>${escapeHtml(f.name)}</strong> ${money(f.amount)}／${f.cycle === "bimonthly" ? "雙月（月均 " + money(monthly(f)) + "）" : f.cycle === "yearly" ? "年（月均 " + money(monthly(f)) + "）" : "月"}・${escapeHtml(f.category || "")}${f.nextDue ? "・下次扣款 " + escapeHtml(f.nextDue) : ""}</span>
    <span><button type="button" class="small ghost" data-fixed-edit="${escapeHtml(f.id)}">編輯</button>
    <button type="button" class="small danger" data-fixed-delete="${escapeHtml(f.id)}">刪除</button></span></div>`).join("") ||
    `<p class="muted">尚未追蹤固定支出。</p>`);
}

// ---------- travel ----------
const TRAVEL_CATS = ["交通", "住宿", "餐飲", "活動", "購物"];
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
  $("projectList").innerHTML = store.projects.length ? store.projects.map((p) => {
    const rows = allTx().filter((t) => t.project === p.name && t.type === "expense");
    const actual = sum(rows);
    const byCat = {}, byDay = {};
    rows.forEach((t) => {
      byCat[travelBucket(t)] = (byCat[travelBucket(t)] || 0) + (t.signedAmount || 0);
      byDay[t.date] = (byDay[t.date] || 0) + (t.signedAmount || 0);
    });
    const pct = p.estimate ? Math.round(actual / p.estimate * 100) : null;
    return `<section class="card">
      <div class="txTop"><span>${escapeHtml(p.name)}</span><span>${money(actual)}${p.estimate ? " / 預估 " + money(p.estimate) + "（" + pct + "%）" : ""}</span></div>
      <p class="muted">${escapeHtml(p.start || "")} ~ ${escapeHtml(p.end || "")}${p.booking ? "・訂位代號 " + escapeHtml(p.booking) : ""}${p.address ? "<br>地址：" + escapeHtml(p.address) : ""}${p.mustEat ? "<br>必吃：" + escapeHtml(p.mustEat) : ""}${p.mustBuy ? "<br>必買：" + escapeHtml(p.mustBuy) : ""}</p>
      ${p.estimate ? `<div class="bar"><i class="${pct >= 100 ? "red" : pct >= 80 ? "yellow" : ""}" style="width:${Math.min(100, pct)}%"></i></div>` : ""}
      <p>${TRAVEL_CATS.map((c) => `${c} ${money(byCat[c] || 0)}`).join("・")}</p>
      <p class="muted">逐日：${Object.keys(byDay).sort().map((d) => `${d.slice(5)} ${money(byDay[d])}`).join("・") || "尚無花費"}</p>
      <div class="row">
        <button type="button" class="small ghost" data-project-edit="${escapeHtml(p.id)}">編輯專案</button>
        <button type="button" class="small danger" data-project-delete="${escapeHtml(p.id)}">刪除專案</button>
      </div>
    </section>`;
  }).join("") : `<section class="card"><p class="muted">尚未建立旅遊專案。</p></section>`;
}

// ---------- annual ----------
function renderAnnual() {
  const year = String($("yearInput").value || new Date().getFullYear());
  const rows = allTx().filter((t) => t.date.startsWith(year));
  const income = sum(rows.filter((t) => t.type === "income"), (t) => Math.abs(t.signedAmount || 0));
  const expense = sum(rows.filter((t) => t.type === "expense"));
  const net = income - expense;
  $("annualKpis").innerHTML = kpiHtml([
    ["年度收入", money(income)],
    ["年度支出", money(expense)],
    ["年度淨結餘", money(net)],
    ["儲蓄率", income ? Math.round(net / income * 100) + "%" : "—"],
    ["月均支出", money(expense / 12)],
  ]);
  const subs = [...new Set(rows.filter((t) => t.type === "expense").map((t) => t.subCategory))];
  const matrix = {};
  subs.forEach((sub) => { matrix[sub] = Array(12).fill(0); });
  rows.filter((t) => t.type === "expense").forEach((t) => {
    matrix[t.subCategory][Number(t.date.slice(5, 7)) - 1] += t.signedAmount || 0;
  });
  $("annualMatrix").innerHTML = `<tr><th>分類</th>${Array.from({ length: 12 }, (_, i) => `<th>${i + 1}月</th>`).join("")}<th>合計</th></tr>` +
    subs.map((sub) => {
      const vals = matrix[sub];
      const total = vals.reduce((s, v) => s + v, 0);
      const avg = total / 12;
      return `<tr><td>${escapeHtml(sub)}</td>${vals.map((v) => `<td>${v ? money(v) : "—"}${avg && v > avg * 1.3 ? " 🔺" : ""}</td>`).join("")}<td>${money(total)}</td></tr>`;
    }).join("");
  const top = subs.map((sub) => [sub, matrix[sub].reduce((s, v) => s + v, 0)]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  $("annualTop").innerHTML = top.length ? top.map(([sub, v], i) =>
    `<div class="barRow"><span>${i + 1}. ${escapeHtml(sub)}</span><span>${money(v)}</span></div>`).join("") : `<p class="muted">本年度尚無支出。</p>`;
  const cardRows = store.cards.map((card) => {
    const spend = rows.filter((t) => t.type === "expense" && (t.cardId === card.id || (card.last4 && t.cardLast4 === card.last4)))
      .reduce((s, t) => s + (t.signedAmount || 0), 0);
    const reward = spend * (Number(card.rateGeneral) || 0) / 100;
    return `<tr><td>${escapeHtml(card.name)}</td><td>${money(spend)}</td><td>${money(reward)}</td></tr>`;
  }).join("");
  $("annualCards").innerHTML = `<tr><th>卡片</th><th>年度刷卡</th><th>估計回饋</th></tr>` + (cardRows || `<tr><td colspan="3">尚未新增卡片</td></tr>`);
}

function renderTemplates() {
  $("templates").innerHTML = (store.templates || []).map((t, i) =>
    `<button type="button" data-template="${i}">${escapeHtml(t.merchant)} ${money(t.amount)}</button>`).join("");
}
const RENDERERS = { home: renderHome, entry: renderTemplates, list: renderList, cards: renderCards, budget: renderBudgets, travel: renderProjects, annual: renderAnnual };
let activeTab = "home";
function renderAll() { if (RENDERERS[activeTab]) RENDERERS[activeTab](); }

// ---------- events ----------
function switchTab(name) {
  activeTab = name;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === "tab-" + name));
  renderAll();
}
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
$("monthInput").addEventListener("change", renderHome);
$("includeTravel").addEventListener("change", renderHome);
$("yearInput").addEventListener("change", renderAnnual);
$("fMain").addEventListener("change", () => updateSubSelect());
$("fType").addEventListener("change", () => {
  const type = $("fType").value;
  $("fMain").value = type === "income" ? "收入" : type === "fund" ? "資金流動" : "變動支出";
  updateSubSelect();
});
["fInstTotal", "fInstPeriods", "fInstIndex"].forEach((id) => $(id).addEventListener("input", updateInstHint));
$("fOriginal").addEventListener("input", () => {
  if ($("fCurrency").value !== "TWD" && $("fOriginal").value && $("fFx").value) {
    $("fAmount").value = convertCurrency(Number($("fOriginal").value), Number($("fFx").value));
  }
});
$("fFx").addEventListener("input", () => $("fOriginal").dispatchEvent(new Event("input")));

async function quickAdd() {
  const text = $("quickText").value.trim();
  if (!text) return;
  const parsed = parseQuickEntry(text, { usualPaymentMethod: store.usualPayment || "cash" });
  if (!parsed || !parsed.amount) { setStatus("看不懂這句，請寫像「午餐 150」"); return; }
  await saveTx(normalizeTx(Object.assign({}, parsed, {
    id: uid(),
    occurredAt: todayStr() + "T12:00:00+08:00",
    signedAmount: parsed.amount,
    kind: parsed.type === "income" ? "income" : parsed.type === "fund" ? "transfer" : "expense",
    sources: ["manual"],
  })));
  $("quickText").value = "";
}
$("quickBtn").addEventListener("click", quickAdd);
$("quickText").addEventListener("keydown", (e) => { if (e.key === "Enter") quickAdd(); });
$("txForm").addEventListener("submit", async (e) => { e.preventDefault(); await saveTx(formTx()); resetForm(); switchTab("list"); });
$("resetFormBtn").addEventListener("click", resetForm);
$("copyLastBtn").addEventListener("click", () => {
  const last = allTx()[0];
  if (last) fillForm(Object.assign({}, last, { id: "", date: todayStr() }));
});
$("saveTemplateBtn").addEventListener("click", () => {
  const tx = formTx();
  if (!tx.merchant || !tx.amount) return;
  store.templates = store.templates || [];
  store.templates.unshift(tx);
  store.templates = store.templates.slice(0, 12);
  saveStore(); syncSettingsToBackend(); renderTemplates();
});
$("templates").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-template]");
  if (!btn) return;
  const t = store.templates[Number(btn.dataset.template)];
  await saveTx(Object.assign({}, t, { id: uid(), occurredAt: todayStr() + "T12:00:00+08:00", date: todayStr() }));
});
$("voiceBtn").addEventListener("click", () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { $("quickText").focus(); return; }
  const recognition = new Recognition();
  recognition.lang = "zh-TW";
  recognition.onresult = (event) => { $("quickText").value = event.results[0][0].transcript; };
  recognition.start();
});
$("receiptInput").addEventListener("change", (event) => {
  const file = event.target.files[0];
  $("receiptName").textContent = file ? `已選 ${file.name}，請補一句金額與店名後加入` : "";
  $("quickText").focus();
});
let searchTimer;
["qKeyword", "qYear", "qMonthSelect", "qCategory", "qCard", "qCurrency", "qProject"].forEach((id) =>
  $(id).addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderList, 120); }));
$("exportCsvBtn").addEventListener("click", exportCsv);
$("dailyList").addEventListener("change", (e) => {
  const check = e.target.closest(".txCheck");
  if (!check) return;
  if (check.checked) selectedTxIds.add(check.value); else selectedTxIds.delete(check.value);
  updateBatchBar();
});
$("selectAllTx").addEventListener("change", (e) => {
  const visible = filteredTx();
  if (e.target.checked) visible.forEach((t) => selectedTxIds.add(t.id));
  else visible.forEach((t) => selectedTxIds.delete(t.id));
  renderList();
});
$("batchClearBtn").addEventListener("click", () => { selectedTxIds.clear(); renderList(); });
$("monthChart").addEventListener("click", (e) => {
  const bar = e.target.closest("[data-month]");
  if (!bar) return;
  $("qMonthSelect").value = $("qMonthSelect").value === bar.dataset.month ? "" : bar.dataset.month;
  renderList();
  $("dailyList").scrollIntoView({ behavior: "smooth", block: "start" });
});
function setBatchBusy(busy) {
  ["batchApplyBtn", "batchDeleteBtn", "batchClearBtn"].forEach((id) => { $(id).disabled = busy; });
}
$("batchApplyBtn").addEventListener("click", async () => {
  const ids = [...selectedTxIds];
  const cat = $("batchCategory").value;
  const pay = $("batchPayment").value;
  const project = $("batchProject").value.trim();
  const clearProject = $("batchClearProject").checked;
  if (!ids.length) return;
  if (!cat && !pay && !project && !clearProject) {
    $("batchStatus").textContent = "請先選要更改的分類、支付方式或專案標籤。";
    return;
  }
  setBatchBusy(true);
  $("batchStatus").textContent = `正在更新 ${ids.length} 筆…`;
  let failed = 0;
  try {
    for (const id of ids) {
      const tx = allTx().find((t) => t.id === id);
      if (!tx) continue;
      const patch = Object.assign({}, tx);
      if (cat) {
        patch.subCategory = cat;
        patch.category = cat;
        const main = Object.keys(CATEGORY_GROUPS).find((m) => CATEGORY_GROUPS[m].includes(cat));
        if (main) patch.mainCategory = main;
      }
      if (pay) patch.paymentMethod = pay;
      if (clearProject) patch.project = "";
      else if (project) patch.project = project;
      const saved = await saveTx(patch, false);
      if (!saved.backendOk) failed++;
    }
  } finally { setBatchBusy(false); }
  $("batchCategory").value = ""; $("batchPayment").value = "";
  $("batchProject").value = ""; $("batchClearProject").checked = false;
  renderAll();
  $("batchStatus").textContent = failed
    ? `已更新 ${ids.length} 筆，但其中 ${failed} 筆同步後端失敗，已先存在這台裝置，請確認網路與後端設定後再同步。`
    : `已更新 ${ids.length} 筆並同步完成。`;
});
$("batchDeleteBtn").addEventListener("click", async () => {
  const ids = [...selectedTxIds];
  if (!ids.length || !confirm(`確定刪除勾選的 ${ids.length} 筆明細？刪除後無法復原。`)) return;
  setBatchBusy(true);
  $("batchStatus").textContent = `正在刪除 ${ids.length} 筆…`;
  let failed = 0;
  try {
    for (const id of ids) if (!(await deleteTx(id, false))) failed++;
  } finally { setBatchBusy(false); }
  selectedTxIds.clear();
  renderAll();
  $("batchStatus").textContent = failed
    ? `已刪除 ${ids.length} 筆，但其中 ${failed} 筆同步後端失敗，已先在這台裝置隱藏，請確認網路與後端設定後再同步。`
    : `已刪除 ${ids.length} 筆並同步完成。`;
  if (failed) $("batchBar").hidden = false;
  else $("batchBar").hidden = true;
});
document.body.addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-edit]");
  if (edit) { const tx = allTx().find((t) => t.id === edit.dataset.edit); if (tx) fillForm(tx); return; }
  const del = e.target.closest("[data-delete]");
  if (del) { if (confirm("刪除這一筆？")) await deleteTx(del.dataset.delete); return; }
  const confirmBtn = e.target.closest("[data-confirm]");
  if (confirmBtn) {
    const tx = allTx().find((t) => t.id === confirmBtn.dataset.confirm);
    if (tx) await saveTx(Object.assign({}, tx, { needsReview: false, confidence: Math.max(tx.confidence || 0, 0.95) }));
    return;
  }
  const cardEdit = e.target.closest("[data-card-edit]");
  if (cardEdit) {
    const c = store.cards.find((x) => x.id === cardEdit.dataset.cardEdit);
    if (!c) return;
    $("cId").value = c.id; $("cName").value = c.name; $("cStatus").value = c.status || "active";
    $("cStatementDay").value = c.statementDay || ""; $("cDueDay").value = c.dueDay || "";
    $("cExpiry").value = c.expiry || ""; $("cRateGeneral").value = c.rateGeneral || "";
    $("cRateChannel").value = c.rateChannel || ""; $("cChannelKeys").value = c.channelKeys || "";
    $("cRateOverseas").value = c.rateOverseas || ""; $("cCap").value = c.rewardCap || "";
    $("cOverseasFee").value = c.overseasFee == null ? 1.5 : c.overseasFee; $("cLast4").value = c.last4 || "";
    $("cardFormTitle").textContent = "編輯信用卡";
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
    const service = $("bind-" + card.id).value.trim();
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
    card.bindings.splice(Number(idx), 1);
    saveStore(); syncSettingsToBackend(); renderAll();
    return;
  }
  const fixedEdit = e.target.closest("[data-fixed-edit]");
  if (fixedEdit) {
    const f = store.fixedItems.find((x) => x.id === fixedEdit.dataset.fixedEdit);
    if (!f) return;
    $("fxId").value = f.id; $("fxName").value = f.name; $("fxAmount").value = f.amount;
    $("fxCycle").value = f.cycle; $("fxNextDue").value = f.nextDue || "";
    $("fxCategory").value = f.category || ""; $("fxCard").value = f.cardId || "";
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
    $("projectFormTitle").textContent = "編輯旅遊專案";
    return;
  }
  const projectDelete = e.target.closest("[data-project-delete]");
  if (projectDelete) {
    if (!confirm("刪除這個專案？紀錄本身不會被刪。")) return;
    store.projects = store.projects.filter((p) => p.id !== projectDelete.dataset.projectDelete);
    saveStore(); syncSettingsToBackend(); renderAll();
  }
});
$("cardForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const existing = store.cards.find((c) => c.id === $("cId").value);
  const card = {
    id: $("cId").value || uid(),
    name: $("cName").value.trim(),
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
  $("cardForm").reset(); $("cId").value = ""; $("cOverseasFee").value = 1.5;
  $("cardFormTitle").textContent = "新增信用卡";
  renderAll();
});
$("resetCardBtn").addEventListener("click", () => { $("cardForm").reset(); $("cId").value = ""; });
$("recBtn").addEventListener("click", recommend);
$("saveBudgetsBtn").addEventListener("click", () => {
  document.querySelectorAll("[data-budget]").forEach((input) => {
    const v = Number(input.value) || 0;
    if (v) store.budgets[input.dataset.budget] = v;
    else delete store.budgets[input.dataset.budget];
  });
  saveStore(); syncSettingsToBackend(); renderAll();
});
$("fixedForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const item = {
    id: $("fxId").value || uid(),
    name: $("fxName").value.trim(),
    amount: Number($("fxAmount").value) || 0,
    cycle: $("fxCycle").value,
    nextDue: $("fxNextDue").value,
    category: $("fxCategory").value,
    cardId: $("fxCard").value,
  };
  const i = store.fixedItems.findIndex((f) => f.id === item.id);
  if (i >= 0) store.fixedItems[i] = item; else store.fixedItems.push(item);
  saveStore(); syncSettingsToBackend();
  $("fixedForm").reset(); $("fxId").value = "";
  renderAll();
});
$("resetFixedBtn").addEventListener("click", () => { $("fixedForm").reset(); $("fxId").value = ""; });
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
  $("projectFormTitle").textContent = "新增旅遊專案";
  renderAll();
});
$("resetProjectBtn").addEventListener("click", () => { $("projectForm").reset(); $("pId").value = ""; });
$("saveSettingsBtn").addEventListener("click", () => { lastSyncAt = 0;
  localStorage.setItem("expense.endpoint", $("endpointInput").value.trim());
  localStorage.setItem("expense.token", $("tokenInput").value.trim());
  load(true);
});
$("clearSettingsBtn").addEventListener("click", () => {
  localStorage.removeItem("expense.endpoint");
  localStorage.removeItem("expense.token");
  load(false);
});
$("syncBtn").addEventListener("click", () => { lastSyncAt = 0; load(true); });

// ---------- init ----------
$("monthInput").value = monthStr();
$("yearInput").value = new Date().getFullYear();
fillCategorySelects();
fillCardSelects();
resetForm();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("service-worker.js").catch(() => {});
load(true);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(true); });
