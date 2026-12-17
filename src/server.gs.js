// Google Apps Script backend. This file is concatenated after src/core.mjs
// (exports stripped) by scripts/build-apps-script.mjs into apps-script/Code.gs.
// Secrets live ONLY in Script Properties, never in this repo:
//   API_TOKEN            personal token the PWA / iOS Shortcut must send
//   EINVOICE_APP_ID      optional, only if the user obtained one officially
//   CARRIER_ID           optional mobile barcode carrier id
//   CARRIER_VERIFY       optional carrier verification code

var SHEETS = {
  transactions: ["id", "occurred_at", "amount", "signed_amount", "merchant", "items", "category", "payment_method", "card_last4", "invoice_no", "kind", "counts_as_expense", "confidence", "needs_review", "sources", "fingerprint", "created_at", "updated_at"],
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

function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(SHEETS[name]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Run once manually from the Apps Script editor after creating the Sheet.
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

function readTransactions_() {
  var sheet = sheet_("transactions");
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var v = values[r];
    if (!v[0]) continue;
    rows.push({
      row: r + 1, id: v[0], occurredAt: v[1], amount: Number(v[2]) || null,
      signedAmount: Number(v[3]) || null, merchant: v[4],
      items: v[5] ? String(v[5]).split("、") : [], category: v[6],
      paymentMethod: v[7], cardLast4: String(v[8] || ""), invoiceNo: v[9],
      kind: v[10], countsAsExpense: v[11] === true || v[11] === "TRUE",
      confidence: Number(v[12]) || 0, needsReview: v[13] === true || v[13] === "TRUE",
      sources: v[14] ? String(v[14]).split(",") : [], fingerprint: v[15],
      source: (String(v[14] || "").split(",")[0] || ""),
    });
  }
  return rows;
}

function safeCell_(value) {
  var text = String(value == null ? "" : value);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function writeTransaction_(tx, existingRow) {
  var now = new Date().toISOString();
  var row = [
    tx.id || Utilities.getUuid(), tx.occurredAt, tx.amount || "", tx.signedAmount == null ? "" : tx.signedAmount,
    safeCell_(tx.merchant || ""), safeCell_((tx.items || []).join("、")), tx.category || "其他", tx.paymentMethod || "unknown",
    tx.cardLast4 || "", tx.invoiceNo || "", tx.kind || "expense", tx.countsAsExpense ? "TRUE" : "FALSE",
    tx.confidence || 0, tx.needsReview ? "TRUE" : "FALSE", (tx.sources || [tx.source]).join(","),
    tx.fingerprint || fingerprint(tx), tx.createdAt || now, now,
  ];
  var sheet = sheet_("transactions");
  if (existingRow) sheet.getRange(existingRow, 1, 1, row.length).setValues([row]);
  else sheet.appendRow(row);
  return row[0];
}

function rawSeen_(externalId) {
  if (!externalId) return false;
  var values = sheet_("raw_events").getDataRange().getValues();
  for (var r = 1; r < values.length; r++) if (values[r][3] === externalId) return true;
  return false;
}

function ingest_(inputs) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var existing = readTransactions_();
    var fresh = [];
    inputs.forEach(function (input) {
      if (input.externalId && rawSeen_(input.externalId)) return;
      sheet_("raw_events").appendRow([
        Utilities.getUuid(), new Date().toISOString(), input.source || "",
        input.externalId || "", String(input.text || input.body || "").slice(0, 2000), "received",
      ]);
      fresh.push(input);
    });
    var result = processEvents(existing, fresh);
    var rowById = {};
    existing.forEach(function (tx) { rowById[tx.id] = tx.row; });
    result.results.forEach(function (r) {
      var tx = r.transaction;
      var id = writeTransaction_(tx, tx.id && rowById[tx.id] ? rowById[tx.id] : null);
      tx.id = id;
      if (tx.needsReview) {
        sheet_("review_queue").appendRow([Utilities.getUuid(), id, "low confidence or missing amount", new Date().toISOString(), ""]);
      }
    });
    return result.results.map(function (r) {
      return { action: r.action, amount: r.transaction.amount, merchant: r.transaction.merchant, paymentMethod: r.transaction.paymentMethod, needsReview: r.transaction.needsReview };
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
  if (action === "list") {
    var all = readTransactions_();
    var month = body.month || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM");
    return json_({ ok: true, summary: summarize(all, month), transactions: all.slice(-200).reverse(), review: all.filter(function (tx) { return tx.needsReview; }) });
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
    // Low-burden cash fallback: one spoken/typed sentence, e.g. "現金雞排85".
    var manual = { source: "manual", text: body.text || "", receivedAt: new Date().toISOString(), occurredAt: new Date().toISOString() };
    if (!detectPaymentMethod(manual.text) || detectPaymentMethod(manual.text) === "unknown") manual.paymentMethod = "cash";
    return json_({ ok: true, results: ingest_([manual]) });
  }
  if (action === "sync") {
    return json_({ ok: true, gmail: scanGmail_(body.days || 3), einvoice: scanEinvoiceApi_() });
  }
  if (action === "confirm") {
    var txs = readTransactions_();
    for (var i = 0; i < txs.length; i++) {
      if (txs[i].id === body.id) {
        var tx = txs[i];
        if (body.amount) { tx.amount = Number(body.amount); tx.signedAmount = tx.kind === "refund" ? -tx.amount : tx.amount; }
        if (body.merchant) tx.merchant = body.merchant;
        if (body.paymentMethod) tx.paymentMethod = body.paymentMethod;
        if (body.category) tx.category = body.category;
        tx.needsReview = false;
        tx.confidence = Math.max(tx.confidence, 0.95);
        writeTransaction_(tx, tx.row);
        return json_({ ok: true });
      }
    }
    return json_({ ok: false, error: "not found" });
  }
  return json_({ ok: false, error: "unknown action" });
}
