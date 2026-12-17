"use strict";
const PAYMENT_LABELS = { credit_card: "信用卡", bank_card: "銀行卡", line_pay: "LINE Pay", jkopay: "街口支付", pxpay_plus: "全支付", easycard: "悠遊卡", ipas: "一卡通", cash: "現金", bank_transfer: "銀行轉帳", unknown: "待確認" };
const $ = (id) => document.getElementById(id);
const settings = {
  get endpoint() { return localStorage.getItem("expense.endpoint") || ""; },
  get token() { return localStorage.getItem("expense.token") || ""; },
};
const demo = [
  { id: "d1", occurredAt: new Date().toISOString(), amount: 356, signedAmount: 356, merchant: "全聯福利中心（示範）", items: ["牛奶", "雞蛋"], category: "購物", paymentMethod: "credit_card", countsAsExpense: true, needsReview: false, sources: ["notification", "einvoice"] },
  { id: "d2", occurredAt: new Date().toISOString(), amount: 180, signedAmount: 180, merchant: "星巴克（示範）", items: ["拿鐵"], category: "餐飲", paymentMethod: "line_pay", countsAsExpense: true, needsReview: false, sources: ["notification"] },
  { id: "d3", occurredAt: new Date().toISOString(), amount: 85, signedAmount: 85, merchant: "雞排（示範）", items: [], category: "餐飲", paymentMethod: "cash", countsAsExpense: true, needsReview: true, sources: ["einvoice"] },
];
let transactions = demo;

function escapeHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function money(n) { return "NT$" + Math.round(Number(n) || 0).toLocaleString("zh-TW"); }
function setStatus(text) { $("status").textContent = text || ""; }

function render() {
  const month = new Date().toISOString().slice(0, 7);
  $("monthLabel").textContent = month + " 支出";
  const rows = transactions.filter((tx) => tx.countsAsExpense && String(tx.occurredAt || "").startsWith(month));
  $("monthTotal").textContent = money(rows.reduce((sum, tx) => sum + (tx.signedAmount ?? tx.amount ?? 0), 0));
  const byPayment = {}, byCategory = {};
  for (const tx of rows) {
    const value = tx.signedAmount ?? tx.amount ?? 0;
    const label = PAYMENT_LABELS[tx.paymentMethod] || "待確認";
    byPayment[label] = (byPayment[label] || 0) + value;
    byCategory[tx.category || "其他"] = (byCategory[tx.category || "其他"] || 0) + value;
  }
  $("paymentBreakdown").textContent = Object.entries(byPayment).map(([k, v]) => `${k} ${money(v)}`).join("・");
  $("categoryBreakdown").textContent = Object.entries(byCategory).map(([k, v]) => `${k} ${money(v)}`).join("・");
  $("txList").innerHTML = transactions.slice(0, 50).map((tx) => `
    <li><div class="txTop"><strong>${escapeHtml(tx.merchant || "待確認商家")}</strong><span>${tx.countsAsExpense ? money(tx.signedAmount ?? tx.amount) : "不計支出"}</span></div>
    <div class="txMeta"><span class="badge">${escapeHtml(PAYMENT_LABELS[tx.paymentMethod] || "待確認")}</span>${escapeHtml(tx.category || "其他")}・${escapeHtml(String(tx.occurredAt || "").slice(0, 10))}${tx.items && tx.items.length ? "・" + escapeHtml(tx.items.join("、")) : ""}</div></li>`).join("") || "<li class='muted'>還沒有紀錄</li>";
  const review = transactions.filter((tx) => tx.needsReview);
  $("reviewCard").hidden = review.length === 0;
  $("reviewList").innerHTML = review.map((tx) => `
    <li><div class="txTop"><span>${escapeHtml(tx.merchant || "待確認")} ${tx.amount ? money(tx.amount) : ""}</span>
    <button type="button" data-confirm="${escapeHtml(tx.id)}">確認無誤</button></div>
    <div class="txMeta">${escapeHtml(PAYMENT_LABELS[tx.paymentMethod] || "待確認")}・信心較低，請核對</div></li>`).join("");
  document.querySelectorAll("[data-confirm]").forEach((btn) => btn.addEventListener("click", () => confirmTx(btn.dataset.confirm)));
}

async function api(action, payload) {
  if (!settings.endpoint || !settings.token) throw new Error("尚未設定 Apps Script 網址與 token");
  const res = await fetch(settings.endpoint, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ token: settings.token, action, timestamp: Date.now(), nonce: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()), ...(payload || {}) }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "request failed");
  return data;
}

async function load(autoSync) {
  $("endpointInput").value = settings.endpoint;
  $("tokenInput").value = settings.token;
  if (!settings.endpoint || !settings.token) { transactions = demo; $("modeLabel").textContent = "示範模式（假資料）"; render(); return; }
  try {
    if (autoSync) { setStatus("更新中…"); await api("sync", { days: 3 }); }
    const data = await api("list", {});
    if (!data.ok) throw new Error(data.error || "load failed");
    transactions = data.transactions || [];
    $("modeLabel").textContent = "已連接你的 Google 表格";
    setStatus("載入完成");
  } catch (err) {
    setStatus("載入失敗，先顯示示範資料：" + err.message);
    transactions = demo;
  }
  render();
}

async function confirmTx(id) {
  const tx = transactions.find((t) => t.id === id);
  if (tx) tx.needsReview = false;
  render();
  if (settings.endpoint && settings.token) {
    try { await api("confirm", { id }); } catch (err) { setStatus("確認同步失敗：" + err.message); }
  }
}

$("saveSettingsBtn").addEventListener("click", () => {
  localStorage.setItem("expense.endpoint", $("endpointInput").value.trim());
  localStorage.setItem("expense.token", $("tokenInput").value.trim());
  load();
});
$("clearSettingsBtn").addEventListener("click", () => {
  localStorage.removeItem("expense.endpoint");
  localStorage.removeItem("expense.token");
  load();
});
$("syncBtn").addEventListener("click", async () => {
  if (!settings.endpoint) { setStatus("示範模式不用同步，設定後可掃 Gmail 與發票"); return; }
  setStatus("同步中…");
  try { await api("sync", { days: 3 }); await load(); } catch (err) { setStatus("同步失敗：" + err.message); }
});
$("cashBtn").addEventListener("click", async () => {
  const text = $("cashText").value.trim();
  if (!text) return;
  if (!settings.endpoint) { setStatus("示範模式：設定後這句會送進待確認/記帳流程"); return; }
  try { await api("manual", { text }); $("cashText").value = ""; await load(); }
  catch (err) { setStatus("加入失敗：" + err.message); }
});
$("voiceBtn").addEventListener("click", () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { setStatus("這個瀏覽器不支援語音辨識，請用鍵盤聽寫或直接打字"); $("cashText").focus(); return; }
  const recognition = new Recognition();
  recognition.lang = "zh-TW";
  recognition.onresult = (event) => { $("cashText").value = event.results[0][0].transcript; };
  recognition.onerror = () => setStatus("語音辨識失敗，請再試一次或打字");
  recognition.start();
});
$("receiptInput").addEventListener("change", (event) => {
  const file = event.target.files[0];
  $("receiptName").textContent = file ? `已選 ${file.name}，請在上方補一句金額與店名後加入` : "";
  if (file && !$("cashText").value) $("cashText").value = "現金收據 ";
  $("cashText").focus();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("service-worker.js").catch(() => {});
load(true);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(true); });
