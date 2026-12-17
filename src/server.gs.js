// Google Apps Script backend. This file is concatenated after src/core.mjs
// (exports stripped) by scripts/build-apps-script.mjs into apps-script/Code.gs.
// Secrets live ONLY in Script Properties, never in this repo:
//   API_TOKEN            personal token the PWA / iOS Shortcut must send
//   EINVOICE_APP_ID      optional, only if the user obtained one officially
//   CARRIER_ID           optional mobile barcode carrier id
//   CARRIER_VERIFY       optional carrier verification code

var SHEETS = {
  transactions: ["id", "occurred_at", "amount", "signed_amount", "merchant", "items", "category", "payment_method", "card_last4", "invoice_no", "kind", "counts_as_expense", "confidence", "needs_review", "sources", "fingerprint", "created_at", "updated_at",
    "main_category", "subcategory", "project", "note", "currency", "original_amount",
    "fx_rate", "card_id", "is_fixed", "installment_total", "installment_periods",
    "installment_index", "tx_type"],
  raw_events: ["id", "received_at", "source", "external_id", "raw_text", "status"],
  review_queue: ["id", "transaction_id", "reason", "created_at", "resolved_at"],
  rules: ["keyword", "category", "payment_method"],
  settings: ["key", "value"],
};

function prop_(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || "";
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function tokenOk_(provided) {
  var expected = prop_("API_TOKEN");
  if (!expected || !provided || provided.length !== expected.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
}

function ensureHeaders_(sheet, name) {
  var headers = SHEETS[name];
  if (sheet.getMaxColumns() < headers.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), headers.length - sheet.getMaxColumns());
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    return;
  }
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var current = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  var missing = headers.filter(function (h) { return current.indexOf(h) === -1; });
  if (missing.length) {
    // Append-only migration: existing columns/data are never moved.
    sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
  }
}

var sheetCache_ = {};
function sheet_(name) {
  if (sheetCache_[name]) return sheetCache_[name];
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.setFrozenRows(1);
  }
  ensureHeaders_(sheet, name);
  return sheetCache_[name] = sheet;
}

// Run once manually after creating the Sheet, and again after redeploying
// a version with new columns (it only appends missing headers).
function setup() {
  Object.keys(SHEETS).forEach(sheet_);
  return "sheets ready";
}

// Run once manually to install the hourly Gmail/invoice scan.
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "scheduledScan") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("scheduledScan").timeBased().everyHours(1).create();
  return "trigger installed";
}

function boolCell_(value) {
  return value === true || value === "TRUE" || value === "true" || value === 1;
}

function numCell_(value) {
  if (value === "" || value == null) return null;
  var n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isoCell_(value) {
  if (value instanceof Date) return value.toISOString();
  return value == null ? "" : String(value);
}

function readTransactions_() {
  var sheet = sheet_("transactions");
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var v = values[r];
    if (!v[0]) continue;
    var merchant = v[4] || "";
    var items = v[5] ? String(v[5]).split("、") : [];
    var kind = v[10] || "expense";
    // Legacy rows have blank extras: derive them from category/kind so the
    // frontend always sees the new two-level categories and tx_type.
    var mapped = mapLegacyCategory(v[6] || "", kind, { merchant: merchant, items: items });
    var subCategory = v[19] || mapped.subCategory;
    var mainCategory = v[18] || SUB_TO_MAIN[subCategory] || mapped.mainCategory;
    var txType = v[30] || (kind === "refund" || subCategory === "退款/回饋" ? "refund" : mapped.type);
    var amount = numCell_(v[2]);
    rows.push({
      row: r + 1, id: String(v[0]), occurredAt: isoCell_(v[1]), amount: amount,
      signedAmount: numCell_(v[3]), merchant: merchant, title: merchant,
      items: items, category: subCategory,
      mainCategory: mainCategory, subCategory: subCategory,
      project: v[20] || "", note: v[21] || "",
      currency: v[22] || "TWD",
      originalAmount: numCell_(v[23]) != null ? numCell_(v[23]) : amount,
      fxRate: numCell_(v[24]) != null ? numCell_(v[24]) : 1,
      cardId: v[25] ? String(v[25]) : "", isFixed: boolCell_(v[26]),
      installmentTotal: numCell_(v[27]), installmentPeriods: numCell_(v[28]),
      installmentIndex: numCell_(v[29]), txType: txType, type: txType,
      paymentMethod: v[7] || "unknown", cardLast4: String(v[8] || ""), invoiceNo: v[9] || "",
      kind: kind,
      countsAsExpense: v[11] === "" || v[11] == null
        ? (txType === "expense" || txType === "refund") : boolCell_(v[11]),
      confidence: Number(v[12]) || 0, needsReview: boolCell_(v[13]),
      sources: v[14] ? String(v[14]).split(",") : [], fingerprint: v[15] || "",
      source: (String(v[14] || "").split(",")[0] || ""),
      createdAt: isoCell_(v[16]), updatedAt: isoCell_(v[17]),
    });
  }
  return rows;
}

function safeCell_(value) {
  var text = String(value == null ? "" : value);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

// First defined value among alias keys on obj.
function pick_(obj, keys) {
  for (var i = 0; i < keys.length; i++) {
    if (obj && obj[keys[i]] !== undefined && obj[keys[i]] !== null && obj[keys[i]] !== "") {
      return obj[keys[i]];
    }
  }
  return undefined;
}

// Merge a structured transaction (upsert/manual/confirm) or a parsed event
// (ingest) over an existing row, deriving categories, type, sign and
// countsAsExpense. Sign convention (legacy): expense/income/fund positive,
// refund negative; countsAsExpense is true only for expense and refund.
function normalizeTx_(input, existing) {
  var tx = {};
  var base = existing || {};
  Object.keys(base).forEach(function (k) { tx[k] = base[k]; });
  var src = input || {};
  function take(field, keys) {
    var value = pick_(src, keys);
    if (value !== undefined) tx[field] = value;
  }
  take("id", ["id"]);
  take("occurredAt", ["occurredAt", "occurred_at", "date"]);
  // Text fields may be explicitly cleared with "" on update.
  function takeText(field, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (src[keys[i]] !== undefined && src[keys[i]] !== null) { tx[field] = src[keys[i]]; return; }
    }
  }
  takeText("merchant", ["merchant", "title", "name"]);
  take("items", ["items"]);
  takeText("paymentMethod", ["paymentMethod", "payment_method"]);
  takeText("cardLast4", ["cardLast4", "card_last4"]);
  takeText("invoiceNo", ["invoiceNo", "invoice_no"]);
  take("kind", ["kind"]);
  takeText("project", ["project"]);
  takeText("note", ["note"]);
  take("currency", ["currency"]);
  takeText("cardId", ["cardId", "card_id"]);
  take("source", ["source"]);
  take("sources", ["sources"]);
  take("confidence", ["confidence"]);
  take("createdAt", ["createdAt", "created_at"]);
  if (src.needsReview !== undefined) tx.needsReview = !!src.needsReview;
  if (src.isFixed !== undefined || src.is_fixed !== undefined) {
    tx.isFixed = boolCell_(src.isFixed !== undefined ? src.isFixed : src.is_fixed);
  }
  ["installmentTotal", "installmentPeriods", "installmentIndex"].forEach(function (field) {
    var snake = field.replace(/[A-Z]/g, function (c) { return "_" + c.toLowerCase(); });
    var value = pick_(src, [field, snake]);
    if (value !== undefined) tx[field] = numCell_(value);
  });
  if (typeof tx.items === "string") tx.items = tx.items ? tx.items.split(/[、,]/) : [];
  tx.items = Array.isArray(tx.items) ? tx.items.filter(Boolean) : [];
  tx.merchant = String(tx.merchant || "");
  tx.title = tx.merchant;
  tx.occurredAt = tx.occurredAt instanceof Date ? tx.occurredAt.toISOString()
    : String(tx.occurredAt || new Date().toISOString());
  tx.currency = String(tx.currency || "TWD").toUpperCase();
  var fx = pick_(src, ["fxRate", "fx_rate"]);
  if (fx !== undefined) tx.fxRate = numCell_(fx);
  if (tx.fxRate == null) tx.fxRate = tx.currency === "TWD" ? 1 : null;
  var original = pick_(src, ["originalAmount", "original_amount"]);
  if (original !== undefined) tx.originalAmount = numCell_(original);

  var amount = pick_(src, ["amount"]);
  if (amount !== undefined) tx.amount = Math.abs(Math.round(Number(amount)) || 0) || null;
  if (tx.amount == null && tx.originalAmount != null && tx.fxRate) {
    tx.amount = convertCurrency(tx.originalAmount, tx.fxRate);
  }
  if (tx.amount == null && tx.installmentTotal && tx.installmentPeriods) {
    tx.amount = installmentInfo(tx.installmentTotal, tx.installmentPeriods, tx.installmentIndex || 1).currentAmount;
  }
  if (tx.originalAmount == null) tx.originalAmount = tx.currency === "TWD" ? tx.amount : null;

  // Categories: explicit subcategory wins, then explicit main, then mapping.
  var explicitSub = pick_(src, ["subCategory", "subcategory", "sub_category"]);
  var explicitMain = pick_(src, ["mainCategory", "main_category"]);
  var rawCategory = pick_(src, ["category"]) || tx.subCategory || tx.category || "";
  var mapped = mapLegacyCategory(explicitSub || rawCategory, tx.kind || "",
    { merchant: tx.merchant, items: tx.items });
  tx.subCategory = explicitSub && SUB_TO_MAIN[explicitSub] ? explicitSub : mapped.subCategory;
  tx.mainCategory = SUB_TO_MAIN[tx.subCategory]
    || (explicitMain && CATEGORY_GROUPS[explicitMain] ? explicitMain : mapped.mainCategory);
  if (explicitMain && CATEGORY_GROUPS[explicitMain]
      && CATEGORY_GROUPS[explicitMain].indexOf(tx.subCategory) !== -1) {
    tx.mainCategory = explicitMain;
  }
  tx.category = tx.subCategory;

  var explicitType = pick_(src, ["txType", "tx_type", "type"]);
  var type = ["expense", "income", "fund", "refund"].indexOf(explicitType) !== -1
    ? explicitType : mapped.type;
  if (tx.kind === "refund" || tx.subCategory === "退款/回饋") type = "refund";
  tx.txType = type;
  tx.type = type;
  // Keep kind in sync when the caller set type (or a refund subcategory)
  // without explicitly sending a kind.
  if (src.kind === undefined) tx.kind = type;
  tx.countsAsExpense = type === "expense" || type === "refund";
  tx.signedAmount = tx.amount == null ? null : (type === "refund" ? -tx.amount : tx.amount);
  tx.paymentMethod = tx.paymentMethod || "unknown";
  tx.cardLast4 = String(tx.cardLast4 || "");
  tx.cardId = String(tx.cardId || "");
  tx.project = String(tx.project || "");
  tx.note = String(tx.note || "");
  tx.isFixed = !!tx.isFixed;
  if (tx.confidence == null) tx.confidence = 1;
  if (tx.needsReview === undefined) tx.needsReview = tx.amount == null;
  if (!tx.sources || !tx.sources.length) tx.sources = [tx.source || "manual"];
  tx.fingerprint = fingerprint(tx);
  return tx;
}

function writeTransaction_(input, existingRow) {
  var tx = normalizeTx_(input, null);
  var now = new Date().toISOString();
  var id = tx.id || Utilities.getUuid();
  var row = [
    id, tx.occurredAt, tx.amount == null ? "" : tx.amount,
    tx.signedAmount == null ? "" : tx.signedAmount,
    safeCell_(tx.merchant), safeCell_(tx.items.join("、")), tx.category, tx.paymentMethod,
    tx.cardLast4, tx.invoiceNo || "", tx.kind, tx.countsAsExpense ? "TRUE" : "FALSE",
    tx.confidence, tx.needsReview ? "TRUE" : "FALSE", tx.sources.join(","),
    tx.fingerprint, tx.createdAt || now, now,
    tx.mainCategory, tx.subCategory, safeCell_(tx.project), safeCell_(tx.note),
    tx.currency, tx.originalAmount == null ? "" : tx.originalAmount,
    tx.fxRate == null ? "" : tx.fxRate, tx.cardId, tx.isFixed ? "TRUE" : "FALSE",
    tx.installmentTotal == null ? "" : tx.installmentTotal,
    tx.installmentPeriods == null ? "" : tx.installmentPeriods,
    tx.installmentIndex == null ? "" : tx.installmentIndex, tx.txType,
  ];
  var sheet = sheet_("transactions");
  if (existingRow) sheet.getRange(existingRow, 1, 1, row.length).setValues([row]);
  else sheet.appendRow(row);
  return id;
}

var rawSeenCache_ = null;
function rawSeen_(externalId) {
  if (!externalId) return false;
  if (!rawSeenCache_) {
    rawSeenCache_ = {};
    var values = sheet_("raw_events").getDataRange().getValues();
    for (var r = 1; r < values.length; r++) if (values[r][3]) rawSeenCache_[values[r][3]] = true;
  }
  return !!rawSeenCache_[externalId];
}
function hashText_(text) {
  var h = 5381;
  for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function ingest_(inputs) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var existing = readTransactions_();
    var fresh = [], rawRows = [];
    inputs.forEach(function (input) {
      // Shortcut resends carry no id: fall back to a content hash so the
      // same notification text is only ingested once.
      if (!input.externalId && (input.text || input.body)) {
        input.externalId = "hash:" + hashText_(String(input.text || input.body));
      }
      if (input.externalId && rawSeen_(input.externalId)) return;
      if (input.externalId) rawSeenCache_[input.externalId] = true;
      rawRows.push([
        Utilities.getUuid(), new Date().toISOString(), input.source || "",
        input.externalId || "", String(input.text || input.body || "").slice(0, 2000), "received",
      ]);
      fresh.push(input);
    });
    if (rawRows.length) {
      var rawSheet = sheet_("raw_events");
      rawSheet.getRange(rawSheet.getLastRow() + 1, 1, rawRows.length, 6).setValues(rawRows);
    }
    var result = processEvents(existing, fresh);
    var rowById = {};
    existing.forEach(function (tx) { rowById[tx.id] = tx.row; });
    var queued = {};
    sheet_("review_queue").getDataRange().getValues().forEach(function (row) {
      if (row[1] && !row[4]) queued[row[1]] = true;
    });
    var reviewRows = [];
    result.results.forEach(function (r) {
      var tx = r.transaction;
      var id = writeTransaction_(tx, tx.id && rowById[tx.id] ? rowById[tx.id] : null);
      tx.id = id;
      if (tx.needsReview && !queued[id]) {
        queued[id] = true;
        reviewRows.push([Utilities.getUuid(), id, "low confidence or missing amount", new Date().toISOString(), ""]);
      }
    });
    if (reviewRows.length) {
      var reviewSheet = sheet_("review_queue");
      reviewSheet.getRange(reviewSheet.getLastRow() + 1, 1, reviewRows.length, 5).setValues(reviewRows);
    }
    return result.results.map(function (r) {
      var t = r.transaction;
      var mapped = mapLegacyCategory(t.subCategory || t.category, t.kind, t);
      return {
        action: r.action, id: t.id, amount: t.amount, merchant: t.merchant,
        paymentMethod: t.paymentMethod, needsReview: t.needsReview,
        mainCategory: t.mainCategory || mapped.mainCategory,
        subCategory: t.subCategory || mapped.subCategory,
        type: t.txType || (t.kind === "refund" ? "refund" : mapped.type),
      };
    });
  } finally {
    lock.releaseLock();
  }
}

// Scan recent Gmail for bank/payment mail and Ministry of Finance invoice
// digests ("寄送消費資訊" attachments). Runs on a time trigger; also callable
// from the PWA "sync now" button. Read-only on mail: never sends or deletes.
function scanGmail_(days) {
  var query = "newer_than:" + (days || 3) + "d (消費 OR 扣款 OR 付款 OR 刷卡 OR 發票 OR 載具 OR \"LINE Pay\" OR 街口 OR 全支付)";
  var threads = GmailApp.search(query, 0, 50);
  var inputs = [];
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (message) {
      var externalId = "gmail:" + message.getId();
      if (rawSeen_(externalId)) return;
      var attachments = message.getAttachments();
      var handledAttachment = false;
      attachments.forEach(function (att) {
        var name = att.getName().toLowerCase();
        if (/\.(csv|txt)$/.test(name)) {
          var rows = parseInvoiceAttachment(att.getDataAsString("UTF-8"));
          rows.forEach(function (row, i) {
            row.externalId = externalId + ":" + (row.invoiceNo || i);
            row.receivedAt = message.getDate().toISOString();
            inputs.push(row);
          });
          if (rows.length) handledAttachment = true;
        }
      });
      if (!handledAttachment) {
        inputs.push({
          source: "gmail",
          externalId: externalId,
          receivedAt: message.getDate().toISOString(),
          occurredAt: message.getDate().toISOString(),
          title: message.getSubject(),
          text: message.getPlainBody().slice(0, 4000),
        });
      }
    });
  });
  return inputs.length ? ingest_(inputs) : [];
}

// Optional official e-invoice API path. Personal use normally cannot obtain
// an appID, so the Gmail digest above is the primary route. This stays inert
// until all three properties are set by the user in Script Properties.
function scanEinvoiceApi_() {
  var appId = prop_("EINVOICE_APP_ID");
  var carrierId = prop_("CARRIER_ID");
  var verify = prop_("CARRIER_VERIFY");
  if (!appId || !carrierId || !verify) return { skipped: "einvoice api not configured" };
  var now = new Date();
  var start = Utilities.formatDate(new Date(now.getFullYear(), now.getMonth(), 1), "Asia/Taipei", "yyyy/MM/dd");
  var end = Utilities.formatDate(now, "Asia/Taipei", "yyyy/MM/dd");
  var payload = {
    version: "0.6", action: "carrierInvChk", cardType: "3J0002",
    cardNo: carrierId, cardEncrypt: verify, startDate: start, endDate: end,
    onlyWinningInv: "N", uuid: Utilities.getUuid(), appID: appId,
    expTimeStamp: "2147483647", timeStamp: String(Math.floor(now.getTime() / 1000)),
  };
  var response = UrlFetchApp.fetch("https://api.einvoice.nat.gov.tw/PB2CAPIVAN/invServ/InvServ", {
    method: "post", payload: payload, muteHttpExceptions: true,
  });
  var data = JSON.parse(response.getContentText() || "{}");
  var details = data.details || [];
  var inputs = details.map(function (d) {
    return {
      source: "einvoice", externalId: "inv:" + d.invNum, invoiceNo: d.invNum,
      occurredAt: d.invDate, amount: Number(d.amount) || null,
      merchant: d.sellerName || "", text: d.invNum + " " + (d.sellerName || ""),
    };
  });
  return inputs.length ? ingest_(inputs) : [];
}

function scheduledScan() {
  scanGmail_(3);
  scanEinvoiceApi_();
}


// Structured insert-or-update by id. A client-supplied id that is not found
// is inserted with that id; no id gets a fresh UUID. Caller holds no lock:
// this takes the script lock itself.
function upsertTransaction_(input) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var existing = null;
    if (input && input.id) {
      var all = readTransactions_();
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === String(input.id)) { existing = all[i]; break; }
      }
    }
    var tx = normalizeTx_(input, existing);
    if (tx.amount == null || tx.amount <= 0) return { ok: false, error: "amount required" };
    if (!tx.merchant) tx.merchant = tx.subCategory;
    tx.title = tx.merchant;
    if (!existing && (input.confidence === undefined)) tx.confidence = 1;
    if (input.needsReview === undefined) tx.needsReview = false;
    var row = existing ? existing.row : null;
    delete tx.row;
    tx.id = writeTransaction_(tx, row);
    return { ok: true, created: !existing, transaction: tx };
  } finally {
    lock.releaseLock();
  }
}

function deleteTransaction_(id) {
  if (!id) return { ok: false, error: "id required" };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var all = readTransactions_();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === String(id)) {
        sheet_("transactions").deleteRow(all[i].row);
        return { ok: true, deleted: String(id) };
      }
    }
    return { ok: false, error: "not found" };
  } finally {
    lock.releaseLock();
  }
}

var SETTINGS_KEY = "ledger_settings";
var SETTINGS_CHUNK = 40000; // Sheets cells cap at 50000 chars.

function readSettingsRows_() {
  var values = sheet_("settings").getDataRange().getValues();
  var rows = {}; // key -> {row, value}
  for (var r = 1; r < values.length; r++) {
    if (values[r][0]) rows[String(values[r][0])] = { row: r + 1, value: String(values[r][1] == null ? "" : values[r][1]) };
  }
  return rows;
}

function getSettings_() {
  var rows = readSettingsRows_();
  var text = "";
  if (rows[SETTINGS_KEY]) {
    text = rows[SETTINGS_KEY].value;
  } else {
    for (var i = 1; rows[SETTINGS_KEY + "_" + i]; i++) text += rows[SETTINGS_KEY + "_" + i].value;
  }
  if (!text) return { ok: true, settings: {} };
  try {
    return { ok: true, settings: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: "settings corrupt" };
  }
}

function saveSettings_(settings) {
  var text = JSON.stringify(settings == null ? {} : settings);
  var chunks = [];
  if (text.length <= SETTINGS_CHUNK) {
    chunks.push([SETTINGS_KEY, text]);
  } else {
    for (var i = 0; i * SETTINGS_CHUNK < text.length; i++) {
      chunks.push([SETTINGS_KEY + "_" + (i + 1), text.slice(i * SETTINGS_CHUNK, (i + 1) * SETTINGS_CHUNK)]);
    }
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = sheet_("settings");
    var rows = readSettingsRows_();
    var keep = {};
    chunks.forEach(function (pair) {
      keep[pair[0]] = true;
      if (rows[pair[0]]) sheet.getRange(rows[pair[0]].row, 1, 1, 2).setValues([pair]);
      else sheet.appendRow(pair);
    });
    // Remove the single-key form / stale chunks from a previous save.
    var stale = Object.keys(rows)
      .filter(function (key) {
        return (key === SETTINGS_KEY || key.indexOf(SETTINGS_KEY + "_") === 0) && !keep[key];
      })
      .map(function (key) { return rows[key].row; })
      .sort(function (a, b) { return b - a; });
    stale.forEach(function (row) { sheet.deleteRow(row); });
    return { ok: true, chars: text.length, chunks: chunks.length };
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  return json_({ ok: true, service: "expense-app", status: "up" });
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) { body = {}; }
  if (!tokenOk_(body.token)) return json_({ ok: false, error: "unauthorized" });
  if (body.timestamp && Math.abs(Date.now() - Number(body.timestamp)) > 5 * 60 * 1000) {
    return json_({ ok: false, error: "stale request" });
  }
  var action = body.action || "ingest";
  try {
    if (action === "list") {
      var all = readTransactions_();
      var month = body.month || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM");
      var limit = Math.min(1000, Math.max(1, Number(body.limit) || 1000));
      return json_({
        ok: true, summary: summarize(all, month),
        transactions: all.slice().sort(function (a, b) {
          return String(b.occurredAt).localeCompare(String(a.occurredAt));
        }).slice(0, limit),
        review: all.filter(function (tx) { return tx.needsReview; }).slice(-1000),
      });
    }
    if (action === "upsert") {
      // Structured transaction from the PWA form / quick entry.
      var structured = body.transaction || body.tx || body;
      var upserted = upsertTransaction_(structured);
      upserted.action = "upsert";
      return json_(upserted);
    }
    if (action === "delete") {
      return json_(deleteTransaction_(body.id || (body.transaction && body.transaction.id)));
    }
    if (action === "getSettings") return json_(getSettings_());
    if (action === "saveSettings") {
      if (body.settings === undefined && body.value === undefined) {
        return json_({ ok: false, error: "settings required" });
      }
      return json_(saveSettings_(body.settings !== undefined ? body.settings : body.value));
    }
    if (action === "ingest") {
      // iOS Shortcut / SMS automation / share sheet sends notification text here.
      var input = {
        source: body.source || "notification",
        text: body.text || "", title: body.title || "",
        receivedAt: new Date().toISOString(),
        occurredAt: body.occurredAt || new Date().toISOString(),
        externalId: body.externalId || body.idempotencyKey || body.nonce || "",
      };
      return json_({ ok: true, results: ingest_([input]) });
    }
    if (action === "manual") {
      // Structured form payload, same contract as upsert.
      if (body.transaction || body.tx) {
        var manualUpsert = upsertTransaction_(body.transaction || body.tx);
        if (!manualUpsert.ok) return json_(manualUpsert);
        return json_({
          ok: true, transaction: manualUpsert.transaction, created: manualUpsert.created,
          results: [{ action: manualUpsert.created ? "created" : "updated", transaction: manualUpsert.transaction }],
        });
      }
      // One spoken/typed sentence, e.g. "現金雞排85" or "日幣拉麵 1200 JPY 0.21".
      var quick = parseQuickEntry(body.text || "", {
        usualPaymentMethod: body.usualPaymentMethod, cards: body.cards,
      });
      var manual = {
        source: "manual", text: body.text || "",
        receivedAt: new Date().toISOString(),
        occurredAt: body.occurredAt || new Date().toISOString(),
      };
      if (quick.amount != null) {
        manual.amount = quick.amount;
        manual.merchant = quick.merchant;
        manual.category = quick.subCategory;
        manual.mainCategory = quick.mainCategory;
        manual.subCategory = quick.subCategory;
        manual.paymentMethod = quick.paymentMethod;
        manual.currency = quick.currency;
        manual.originalAmount = quick.originalAmount;
        manual.fxRate = quick.fxRate;
        manual.cardId = quick.cardId;
        manual.cardLast4 = quick.cardLast4;
        manual.note = quick.note;
        manual.txType = quick.type;
        manual.kind = quick.type === "fund" ? "transfer" : quick.type;
      } else if (detectPaymentMethod(manual.text) === "unknown") {
        manual.paymentMethod = body.usualPaymentMethod || "cash";
      }
      return json_({ ok: true, results: ingest_([manual]) });
    }
    if (action === "sync") {
      return json_({ ok: true, gmail: scanGmail_(body.days || 3), einvoice: scanEinvoiceApi_() });
    }
    if (action === "confirm") {
      var confirmLock = LockService.getScriptLock();
      confirmLock.waitLock(20000);
      try {
      var txs = readTransactions_();
      for (var i = 0; i < txs.length; i++) {
        if (txs[i].id === String(body.id || "")) {
          var patch = body.transaction || body;
          var confirmed = normalizeTx_(patch, txs[i]);
          confirmed.needsReview = false;
          confirmed.confidence = Math.max(confirmed.confidence || 0, 0.95);
          var row = txs[i].row;
          delete confirmed.row;
          confirmed.id = writeTransaction_(confirmed, row);
          return json_({ ok: true, transaction: confirmed });
        }
      }
      return json_({ ok: false, error: "not found" });
      } finally { confirmLock.releaseLock(); }
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
  return json_({ ok: false, error: "unknown action" });
}
