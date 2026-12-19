// Google Apps Script backend. This file is concatenated after src/core.mjs
// and src/ledger.mjs (exports stripped) by scripts/build-apps-script.mjs into
// apps-script/Code.gs.
// Secrets live ONLY in Script Properties, never in this repo:
//   API_TOKEN            personal token the PWA / iOS Shortcut must send
//   EINVOICE_APP_ID      optional, only if the user obtained one officially
//   CARRIER_ID           optional mobile barcode carrier id
//   CARRIER_VERIFY       optional carrier verification code

var SHEETS = {
  transactions: ["id", "occurred_at", "amount", "signed_amount", "merchant", "items", "category", "payment_method", "card_last4", "invoice_no", "kind", "counts_as_expense", "confidence", "needs_review", "sources", "fingerprint", "created_at", "updated_at",
    "main_category", "subcategory", "project", "note", "currency", "original_amount",
    "fx_rate", "card_id", "is_fixed", "installment_total", "installment_periods",
    "installment_index", "tx_type", "member"],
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
  var expected = String(prop_("API_TOKEN") || "").trim();
  var actual = String(provided == null ? "" : provided).trim();
  if (!expected || !actual || actual.length !== expected.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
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

var ssCache_ = null;
var sheetCache_ = {};
function sheet_(name, forceHeaderCheck) {
  if (sheetCache_[name]) {
    if (forceHeaderCheck) ensureHeaders_(sheetCache_[name], name);
    return sheetCache_[name];
  }
  if (!ssCache_) ssCache_ = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ssCache_.getSheetByName(name);
  var created = false;
  if (!sheet) {
    sheet = ssCache_.insertSheet(name);
    sheet.setFrozenRows(1);
    created = true;
  }
  // Only run header RPCs when creating a new sheet, running setup(), or if column capacity is short.
  if (created || forceHeaderCheck || sheet.getMaxColumns() < SHEETS[name].length) {
    ensureHeaders_(sheet, name);
  }
  return sheetCache_[name] = sheet;
}

function appendRows_(name, rows) {
  if (!rows || !rows.length) return;
  var sheet = sheet_(name);
  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    ensureHeaders_(sheet, name);
    lastRow = sheet.getLastRow();
  }
  var numCols = rows[0].length;
  if (sheet.getMaxColumns() < numCols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), numCols - sheet.getMaxColumns());
  }
  sheet.getRange(lastRow + 1, 1, rows.length, numCols).setValues(rows);
}

// Run once manually after creating the Sheet, and again after redeploying
// a version with new columns (it only appends missing headers).
function setup() {
  sheetCache_ = {};
  Object.keys(SHEETS).forEach(function (name) { sheet_(name, true); });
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

function safeCell_(value) {
  var text = String(value == null ? "" : value);
  return /^[\s]*[=+\-@]/.test(text) ? "'" + text : text;
}

// Preserve leading zeros on numeric identifier strings such as cardLast4 ("0123").
function textIdCell_(value) {
  var text = String(value == null ? "" : value).trim();
  if (!text) return "";
  if (/^0\d+$/.test(text) || /^[\s]*[=+\-@]/.test(text)) return "'" + text;
  return text;
}

function readCardLast4Cell_(raw) {
  if (raw === "" || raw == null) return "";
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return String(Math.trunc(raw)).padStart(4, "0");
  }
  return String(raw).replace(/^'/, "").trim();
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
    var sources = v[14] ? String(v[14]).split(",").filter(Boolean) : [];
    var paymentMethod = v[7] || "unknown";
    var confidence = Number(v[12]) || 0;
    // Reconstruct paymentInferred so unconfirmed e-invoice cash guesses can still
    // merge with a credit card / mobile-pay notification arriving in a later run.
    var paymentInferred = sources.length === 1 && sources[0] === "einvoice"
      && paymentMethod === "cash" && confidence < 0.99;

    rows.push({
      row: r + 1, id: String(v[0]), occurredAt: isoCell_(v[1]), amount: amount,
      signedAmount: numCell_(v[3]), merchant: merchant, title: merchant,
      items: items, category: subCategory,
      mainCategory: mainCategory, subCategory: subCategory,
      project: v[20] || "", note: v[21] || "",
      currency: v[22] || "TWD",
      originalAmount: numCell_(v[23]) != null ? numCell_(v[23]) : amount,
      fxRate: numCell_(v[24]) != null ? numCell_(v[24]) : 1,
      cardId: v[25] ? String(v[25]).replace(/^'/, "") : "", isFixed: boolCell_(v[26]),
      installmentTotal: numCell_(v[27]), installmentPeriods: numCell_(v[28]),
      installmentIndex: numCell_(v[29]), txType: txType, type: txType,
      member: v[31] ? String(v[31]).trim() : "",
      paymentMethod: paymentMethod, paymentInferred: paymentInferred,
      cardLast4: readCardLast4Cell_(v[8]), invoiceNo: v[9] || "",
      kind: kind,
      countsAsExpense: v[11] === "" || v[11] == null
        ? (txType === "expense" || txType === "refund") : boolCell_(v[11]),
      confidence: confidence, needsReview: boolCell_(v[13]),
      sources: sources, fingerprint: v[15] || "",
      source: sources[0] || "",
      createdAt: isoCell_(v[16]), updatedAt: isoCell_(v[17]),
    });
  }
  return rows;
}

// Read custom keyword rules from the `rules` sheet once per ingest batch.
// Accepts either internal keys ("credit_card") or Chinese labels ("信用卡").
function readCustomRules_() {
  var sheet = sheet_("rules");
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  var labelToPayment = {};
  Object.keys(PAYMENT_METHODS).forEach(function (k) {
    labelToPayment[PAYMENT_METHODS[k].toLowerCase()] = k;
    labelToPayment[k.toLowerCase()] = k;
  });
  var values = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
  var rules = [];
  for (var i = 0; i < values.length; i++) {
    var kw = normalizeText(values[i][0]).toLowerCase();
    if (!kw) continue;
    var cat = normalizeText(values[i][1]);
    var rawPm = normalizeText(values[i][2]).toLowerCase();
    var pm = labelToPayment[rawPm] || (rawPm ? values[i][2] : "");
    rules.push({ keyword: kw, category: cat, paymentMethod: String(pm || "").trim() });
  }
  return rules;
}

function applyCustomRulesToInput_(input, rules) {
  if (!rules || !rules.length) return input;
  var haystack = normalizeText(
    [input.merchant, input.title, input.text, input.body, (input.items || []).join(" ")]
      .filter(Boolean).join(" ")
  ).toLowerCase();
  if (!haystack) return input;
  for (var i = 0; i < rules.length; i++) {
    var rule = rules[i];
    if (haystack.indexOf(rule.keyword) !== -1) {
      var copy = {};
      Object.keys(input).forEach(function (k) { copy[k] = input[k]; });
      if (!copy.category && !copy.subCategory && rule.category) copy.category = rule.category;
      if (!copy.paymentMethod && rule.paymentMethod) copy.paymentMethod = rule.paymentMethod;
      return copy;
    }
  }
  return input;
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
  takeText("member", ["member", "memberId", "member_id", "user"]);
  take("source", ["source"]);
  take("sources", ["sources"]);
  take("confidence", ["confidence"]);
  take("createdAt", ["createdAt", "created_at"]);
  if (src.paymentInferred !== undefined) tx.paymentInferred = !!src.paymentInferred;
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
  tx.occurredAt = toIsoDate(tx.occurredAt, new Date().toISOString());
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
  tx.member = String(tx.member || "").trim();
  tx.project = String(tx.project || "");
  tx.note = String(tx.note || "");
  tx.isFixed = !!tx.isFixed;
  if (tx.confidence == null) tx.confidence = 1;
  if (tx.needsReview === undefined) tx.needsReview = tx.amount == null;
  if (!tx.sources || !tx.sources.length) tx.sources = [tx.source || "manual"];
  tx.fingerprint = fingerprint(tx);
  return tx;
}

function serializeTxRow_(tx, nowIso) {
  var now = nowIso || new Date().toISOString();
  var id = tx.id || Utilities.getUuid();
  tx.id = id;
  return [
    id, tx.occurredAt, tx.amount == null ? "" : tx.amount,
    tx.signedAmount == null ? "" : tx.signedAmount,
    safeCell_(tx.merchant), safeCell_(tx.items.join("、")), tx.category, tx.paymentMethod,
    textIdCell_(tx.cardLast4), tx.invoiceNo || "", tx.kind, tx.countsAsExpense ? "TRUE" : "FALSE",
    tx.confidence, tx.needsReview ? "TRUE" : "FALSE", tx.sources.join(","),
    tx.fingerprint, tx.createdAt || now, now,
    tx.mainCategory, tx.subCategory, safeCell_(tx.project), safeCell_(tx.note),
    tx.currency, tx.originalAmount == null ? "" : tx.originalAmount,
    tx.fxRate == null ? "" : tx.fxRate, textIdCell_(tx.cardId), tx.isFixed ? "TRUE" : "FALSE",
    tx.installmentTotal == null ? "" : tx.installmentTotal,
    tx.installmentPeriods == null ? "" : tx.installmentPeriods,
    tx.installmentIndex == null ? "" : tx.installmentIndex, tx.txType,
    safeCell_(tx.member || ""),
  ];
}

function writeNormalizedTx_(tx, existingRow, nowIso) {
  var row = serializeTxRow_(tx, nowIso);
  var sheet = sheet_("transactions");
  if (sheet.getLastRow() === 0) ensureHeaders_(sheet, "transactions");
  if (existingRow) sheet.getRange(existingRow, 1, 1, row.length).setValues([row]);
  else sheet.appendRow(row);
  return tx.id;
}

function writeTransaction_(input, existingRow) {
  var tx = normalizeTx_(input, null);
  return writeNormalizedTx_(tx, existingRow);
}

var rawSeenCache_ = null;
function ensureRawSeenCache_() {
  if (rawSeenCache_) return rawSeenCache_;
  rawSeenCache_ = {};
  var sheet = sheet_("raw_events");
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    // Only fetch column D (external_id) instead of all 6 columns with 2000-char raw_text.
    var values = sheet.getRange(2, 4, lastRow - 1, 1).getValues();
    for (var i = 0; i < values.length; i++) {
      if (values[i][0]) rawSeenCache_[String(values[i][0])] = true;
    }
  }
  return rawSeenCache_;
}

function rawSeen_(externalId) {
  if (!externalId) return false;
  return !!ensureRawSeenCache_()[String(externalId)];
}

function hashText_(text) {
  var h = 5381;
  for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function resolveReviewQueue_(txIds, nowIso) {
  if (!txIds || !txIds.length) return;
  var target = {};
  txIds.forEach(function (id) { if (id) target[String(id)] = true; });
  var sheet = sheet_("review_queue");
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;
  var range = sheet.getRange(2, 2, lastRow - 1, 4); // cols B..E (transaction_id..resolved_at)
  var values = range.getValues();
  var now = nowIso || new Date().toISOString();
  var dirty = false;
  for (var i = 0; i < values.length; i++) {
    var txId = String(values[i][0] || "");
    if (target[txId] && !values[i][3]) {
      values[i][3] = now;
      dirty = true;
    }
  }
  if (dirty) range.setValues(values);
}

// Build member & card lookup context from saved settings so automatic emails,
// forwarded family mails, supplementary card swipes, and Shortcuts resolve to member IDs.
function loadMemberContext_() {
  var st = getSettings_();
  var s = (st && st.ok && st.settings) ? st.settings : {};
  var members = Array.isArray(s.members) ? s.members : [];
  var byNameOrId = {};
  var byEmail = [];
  members.forEach(function (m) {
    if (!m || !m.id) return;
    byNameOrId[String(m.id).toLowerCase()] = m.id;
    if (m.name) byNameOrId[String(m.name).trim().toLowerCase()] = m.id;
    if (m.email) {
      String(m.email).split(/[,;\s]+/).forEach(function (em) {
        var clean = em.trim().toLowerCase();
        if (clean && clean.indexOf("@") !== -1) byEmail.push({ email: clean, id: m.id });
      });
    }
  });
  var cardOwnerById = {};
  var cardOwnerByLast4 = {};
  (Array.isArray(s.cards) ? s.cards : []).forEach(function (c) {
    if (!c || !c.member || c.member === "shared") return;
    var resolved = byNameOrId[String(c.member).toLowerCase()] || c.member;
    if (c.id) cardOwnerById[String(c.id)] = resolved;
    if (c.last4 && !cardOwnerByLast4[String(c.last4)]) cardOwnerByLast4[String(c.last4)] = resolved;
  });
  var defaultMember = s.defaultMember || (members[0] && members[0].id) || "";
  return {
    byNameOrId: byNameOrId,
    byEmail: byEmail,
    cardOwnerById: cardOwnerById,
    cardOwnerByLast4: cardOwnerByLast4,
    defaultMember: defaultMember,
  };
}

function resolveInputMember_(input, precheck, mctx) {
  if (!mctx) return { member: input.member || "", inferred: false };
  if (input.member) {
    var key = String(input.member).trim().toLowerCase();
    return { member: mctx.byNameOrId[key] || String(input.member).trim(), inferred: false };
  }
  // Check recipient/forwarded email hints for family auto-forwarded Gmail messages.
  var mailHint = String(input.recipientHint || "").toLowerCase();
  for (var i = 0; i < mctx.byEmail.length; i++) {
    if (mailHint && mailHint.indexOf(mctx.byEmail[i].email) !== -1) {
      return { member: mctx.byEmail[i].id, inferred: false };
    }
  }
  // Supplementary card / bound card auto-attribution by cardId or cardLast4.
  var cId = input.cardId || (precheck && precheck.cardId) || "";
  if (cId && mctx.cardOwnerById[cId]) return { member: mctx.cardOwnerById[cId], inferred: false };
  var last4 = input.cardLast4 || (precheck && precheck.cardLast4) || "";
  if (last4 && mctx.cardOwnerByLast4[last4]) return { member: mctx.cardOwnerByLast4[last4], inferred: false };
  return { member: mctx.defaultMember || "", inferred: true };
}

var NON_LEDGER_KINDS_ = { ignore: true, otp: true, failed: true, hold: true };

function ingest_(inputs) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureRawSeenCache_();
    var customRules = readCustomRules_();
    var mctx = loadMemberContext_();
    var now = new Date().toISOString();
    var fresh = [], rawRows = [], skippedResults = [];
    (inputs || []).forEach(function (input) {
      if (!input) return;
      // Shortcut resends carry no id: fall back to a content hash so the
      // same notification text is only ingested once.
      if (!input.externalId && (input.text || input.body)) {
        input.externalId = "hash:" + hashText_(String(input.member || "") + "|" + String(input.text || input.body));
      }
      if (input.externalId && rawSeen_(input.externalId)) return;
      if (input.externalId) rawSeenCache_[String(input.externalId)] = true;

      var ruled = applyCustomRulesToInput_(input, customRules);
      var precheck = parseEvent(ruled);
      // Drop login alerts, OTPs, failed/preauth holds, ads, and amountless Gmail notices
      // so they are remembered in raw_events (never re-scanned) without polluting transactions.
      var isNonTxMail = NON_LEDGER_KINDS_[precheck.kind]
        || (ruled.source === "gmail" && !precheck.amount && !precheck.invoiceNo);

      rawRows.push([
        Utilities.getUuid(), now, input.source || "",
        input.externalId || "", safeCell_(String(input.text || input.body || "").slice(0, 2000)),
        isNonTxMail ? "ignored:" + precheck.kind : "received",
      ]);

      if (isNonTxMail) {
        skippedResults.push({ action: "ignored", kind: precheck.kind, merchant: precheck.merchant || "" });
        return;
      }
      var resolvedInfo = resolveInputMember_(ruled, precheck, mctx);
      if (resolvedInfo.member && (ruled.member !== resolvedInfo.member || ruled.memberInferred !== resolvedInfo.inferred)) {
        var copy = {};
        Object.keys(ruled).forEach(function (k) { copy[k] = ruled[k]; });
        copy.member = resolvedInfo.member;
        copy.memberInferred = resolvedInfo.inferred;
        ruled = copy;
      }
      fresh.push(ruled);
    });
    if (rawRows.length) appendRows_("raw_events", rawRows);
    if (!fresh.length) return skippedResults;

    var existing = readTransactions_();
    var existingById = {};
    existing.forEach(function (tx) { existingById[tx.id] = tx; });

    var result = processEvents(existing, fresh);
    var queued = {};
    sheet_("review_queue").getDataRange().getValues().forEach(function (row) {
      if (row[1] && !row[4]) queued[String(row[1])] = true;
    });

    // Deduplicate writes so multiple inputs merged into one transaction within
    // the same batch only write a single row to Google Sheets.
    var processedRefs = [];
    var normalizedRefs = [];
    var newTxRows = [];
    var reviewRows = [];
    var resolvedIds = [];

    result.results.forEach(function (r) {
      var refIdx = processedRefs.indexOf(r.transaction);
      if (refIdx !== -1) {
        r.transaction = normalizedRefs[refIdx];
        return;
      }
      processedRefs.push(r.transaction);

      var prev = r.transaction.id ? existingById[r.transaction.id] : null;
      var tx = normalizeTx_(r.transaction, prev);
      if (!tx.id) tx.id = Utilities.getUuid();
      var serialized = serializeTxRow_(tx, now);

      if (prev && prev.row) {
        sheet_("transactions").getRange(prev.row, 1, 1, serialized.length).setValues([serialized]);
      } else {
        newTxRows.push(serialized);
      }

      if (tx.needsReview && !queued[tx.id]) {
        queued[tx.id] = true;
        reviewRows.push([
          Utilities.getUuid(), tx.id,
          tx.amount == null ? "missing amount" : "low confidence or missing amount",
          now, "",
        ]);
      } else if (!tx.needsReview && prev && prev.needsReview) {
        resolvedIds.push(tx.id);
      }

      normalizedRefs.push(tx);
      r.transaction = tx;
    });

    if (newTxRows.length) appendRows_("transactions", newTxRows);
    if (reviewRows.length) appendRows_("review_queue", reviewRows);
    if (resolvedIds.length) resolveReviewQueue_(resolvedIds, now);

    return skippedResults.concat(result.results.map(function (r) {
      var t = r.transaction;
      return {
        action: r.action, id: t.id, amount: t.amount, merchant: t.merchant,
        paymentMethod: t.paymentMethod, needsReview: t.needsReview,
        mainCategory: t.mainCategory,
        subCategory: t.subCategory,
        type: t.txType,
        member: t.member || "",
      };
    }));
  } finally {
    lock.releaseLock();
  }
}

// Extract CSV/TXT rows from a direct attachment or an unencrypted ZIP digest.
function extractInvoiceRowsFromAttachment_(att) {
  var name = String(att.getName() || "").toLowerCase();
  if (/\.(csv|txt)$/.test(name)) {
    return parseInvoiceAttachment(att.getDataAsString("UTF-8"));
  }
  if (/\.zip$/.test(name) && typeof Utilities !== "undefined" && typeof Utilities.unzip === "function") {
    try {
      var blobs = Utilities.unzip(att.copyBlob());
      var rows = [];
      blobs.forEach(function (b) {
        if (/\.(csv|txt)$/i.test(String(b.getName() || ""))) {
          rows = rows.concat(parseInvoiceAttachment(b.getDataAsString("UTF-8")));
        }
      });
      return rows;
    } catch (err) {
      // Password-protected or corrupt ZIP: skip silently so mail scan continues.
      return [];
    }
  }
  return [];
}

// Scan recent Gmail for bank/payment mail and Ministry of Finance invoice
// digests ("寄送消費資訊" CSV/TXT/ZIP attachments). Read-only on mail.
// Optimized: batch-fetches thread messages in 1 RPC, skips old messages inside
// long threads, and checks subject/seen BEFORE fetching heavy MIME bodies.
function scanGmail_(days) {
  var lookbackDays = Math.max(1, Number(days) || 3);
  var maxThreads = lookbackDays <= 3 ? 25 : 45;
  var cutoffMs = Date.now() - (lookbackDays + 1) * 86400000;
  var query = "newer_than:" + lookbackDays + "d (消費 OR 扣款 OR 付款 OR 刷卡 OR 轉帳 OR 匯款 OR 發票 OR 載具 OR \"LINE Pay\" OR 街口 OR 全支付) -subject:(\"登入通知\" OR \"登入提醒\" OR \"登入成功\" OR \"驗證碼\" OR \"維護公告\" OR \"電子對帳單\")";
  var threads = GmailApp.search(query, 0, maxThreads);
  if (!threads || !threads.length) return [];

  ensureRawSeenCache_();
  var threadMessages = typeof GmailApp.getMessagesForThreads === "function"
    ? GmailApp.getMessagesForThreads(threads)
    : threads.map(function (t) { return t.getMessages(); });

  var inputs = [];
  threadMessages.forEach(function (messages) {
    (messages || []).forEach(function (message) {
      var externalId = "gmail:" + message.getId();
      if (rawSeen_(externalId)) return;

      var msgDate = message.getDate();
      // Skip historical messages in long bank notification threads.
      if (msgDate && msgDate.getTime() < cutoffMs) return;

      var subject = String(message.getSubject() || "");
      // Fast subject pre-filter before expensive getAttachments() / getPlainBody() RPCs:
      // skip obvious login/statement notices right away (promo ads still check body for receipts unless purely promo).
      if (subject && LOGIN_NOTICE_TITLE_RE.test(subject) && !REAL_TX_TITLE_RE.test(subject)) {
        return;
      }

      var receivedAt = msgDate ? msgDate.toISOString() : new Date().toISOString();
      var toHeader = typeof message.getTo === "function" ? String(message.getTo() || "") : "";
      var fromHeader = typeof message.getFrom === "function" ? String(message.getFrom() || "") : "";
      var attachments = message.getAttachments();
      var handledAttachment = false;
      attachments.forEach(function (att) {
        var rows = extractInvoiceRowsFromAttachment_(att);
        rows.forEach(function (row, i) {
          var rowExtId = externalId + ":" + (row.invoiceNo || i);
          if (rawSeen_(rowExtId)) return;
          row.externalId = rowExtId;
          row.receivedAt = receivedAt;
          row.recipientHint = toHeader + " " + fromHeader;
          inputs.push(row);
        });
        if (rows.length) handledAttachment = true;
      });
      if (!handledAttachment) {
        var plainBody = String(message.getPlainBody() || "").slice(0, 4000);
        inputs.push({
          source: "gmail",
          externalId: externalId,
          receivedAt: receivedAt,
          occurredAt: receivedAt,
          title: subject,
          text: plainBody,
          recipientHint: toHeader + " " + fromHeader + " " + plainBody.slice(0, 400),
        });
      }
    });
  });
  return inputs.length ? ingest_(inputs) : [];
}

// Optional official e-invoice API path. Stays inert until all three Script
// Properties are configured by the user.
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
  var status = typeof response.getResponseCode === "function" ? response.getResponseCode() : 200;
  if (status < 200 || status >= 300) return { ok: false, error: "einvoice http " + status };
  var data = {};
  try { data = JSON.parse(response.getContentText() || "{}"); } catch (err) { return { ok: false, error: "einvoice invalid json" }; }
  if (data.code && String(data.code) !== "200") return { ok: false, error: data.msg || ("einvoice code " + data.code) };
  var details = data.details || [];
  var inputs = [];
  details.forEach(function (d) {
    if (!d || !d.invNum) return;
    var extId = "inv:" + d.invNum;
    if (rawSeen_(extId)) return;
    inputs.push({
      source: "einvoice", externalId: extId, invoiceNo: d.invNum,
      occurredAt: toIsoDate(d.invDate, now.toISOString()),
      amount: Number(d.amount) || null,
      merchant: d.sellerName || "", text: d.invNum + " " + (d.sellerName || ""),
    });
  });
  return inputs.length ? ingest_(inputs) : [];
}

function scheduledScan() {
  try { scanGmail_(3); } catch (err) { console.error("scanGmail_ failed:", err); }
  try { scanEinvoiceApi_(); } catch (err) { console.error("scanEinvoiceApi_ failed:", err); }
}

// Structured insert-or-update by id.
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
    if (!existing && input.confidence === undefined) tx.confidence = 1;
    if (input.needsReview === undefined) tx.needsReview = false;
    var row = existing ? existing.row : null;
    var now = new Date().toISOString();
    delete tx.row;
    tx.id = writeNormalizedTx_(tx, row, now);
    if (!tx.needsReview && existing && existing.needsReview) {
      resolveReviewQueue_([tx.id], now);
    }
    return { ok: true, created: !existing, transaction: tx };
  } finally {
    lock.releaseLock();
  }
}

// Batch upsert in a single lock & single sheet read (10-30x faster than N sequential POSTs).
function batchUpsertTransactions_(items) {
  if (!Array.isArray(items) || !items.length) return { ok: true, count: 0, transactions: [] };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var all = readTransactions_();
    var byId = {};
    all.forEach(function (t) { byId[t.id] = t; });
    var now = new Date().toISOString();
    var sheet = sheet_("transactions");
    var toAppend = [];
    var saved = [];
    var resolved = [];

    items.forEach(function (input) {
      if (!input) return;
      var existing = input.id ? byId[String(input.id)] || null : null;
      var tx = normalizeTx_(input, existing);
      if (tx.amount == null || tx.amount <= 0) return;
      if (!tx.merchant) tx.merchant = tx.subCategory;
      tx.title = tx.merchant;
      if (!existing && input.confidence === undefined) tx.confidence = 1;
      if (input.needsReview === undefined) tx.needsReview = false;
      var rowNo = existing ? existing.row : null;
      delete tx.row;
      var serialized = serializeTxRow_(tx, now);
      if (rowNo) {
        sheet.getRange(rowNo, 1, 1, serialized.length).setValues([serialized]);
      } else {
        toAppend.push(serialized);
      }
      if (!tx.needsReview && existing && existing.needsReview) resolved.push(tx.id);
      byId[tx.id] = Object.assign({ row: rowNo }, tx);
      saved.push(tx);
    });

    if (toAppend.length) appendRows_("transactions", toAppend);
    if (resolved.length) resolveReviewQueue_(resolved, now);
    return { ok: true, count: saved.length, transactions: saved };
  } finally {
    lock.releaseLock();
  }
}

// Batch delete in descending row order within a single lock.
function batchDeleteTransactions_(ids) {
  if (!Array.isArray(ids) || !ids.length) return { ok: true, count: 0, deleted: [] };
  var want = {};
  ids.forEach(function (id) { if (id) want[String(id)] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var all = readTransactions_();
    var hits = all.filter(function (t) { return want[t.id]; })
      .sort(function (a, b) { return b.row - a.row; });
    var sheet = sheet_("transactions");
    var deleted = [];
    hits.forEach(function (t) {
      sheet.deleteRow(t.row);
      deleted.push(t.id);
    });
    if (deleted.length) resolveReviewQueue_(deleted);
    return { ok: true, count: deleted.length, deleted: deleted };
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
        resolveReviewQueue_([String(id)]);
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
    var toAppend = [];
    chunks.forEach(function (pair) {
      keep[pair[0]] = true;
      if (rows[pair[0]]) sheet.getRange(rows[pair[0]].row, 1, 1, 2).setValues([pair]);
      else toAppend.push(pair);
    });
    // Remove the single-key form / stale chunks from a previous save.
    var stale = Object.keys(rows)
      .filter(function (key) {
        return (key === SETTINGS_KEY || key.indexOf(SETTINGS_KEY + "_") === 0) && !keep[key];
      })
      .map(function (key) { return rows[key].row; })
      .sort(function (a, b) { return b - a; });
    stale.forEach(function (row) { sheet.deleteRow(row); });
    if (toAppend.length) appendRows_("settings", toAppend);
    return { ok: true, chars: text.length, chunks: chunks.length };
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  if (e && e.parameter && e.parameter.action) return doPost(e);
  return json_({ ok: true, service: "expense-app", status: "up", version: 6 });
}

function doPost(e) {
  var queryParam = (e && e.parameter) ? e.parameter : {};
  var body = {};
  try {
    var parsedBody = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    body = Array.isArray(parsedBody) ? { action: "ingestBatch", inputs: parsedBody } : (parsedBody || {});
  } catch (err) { body = {}; }

  var queryToken = queryParam.token || queryParam.api_token || queryParam.key || "";
  var bodyToken = body.token || body.api_token || "";
  var providedToken = bodyToken || queryToken;
  if (!tokenOk_(providedToken)) {
    return json_({
      ok: false,
      error: "unauthorized",
      hasQueryToken: !!queryToken,
      hasBodyToken: !!bodyToken,
    });
  }
  if (body.timestamp && Math.abs(Date.now() - Number(body.timestamp)) > 5 * 60 * 1000) {
    return json_({ ok: false, error: "stale request" });
  }
  var action = body.action || queryParam.action || (Array.isArray(body.inputs) ? "ingestBatch" : "ingest");
  var reqMember = body.member || body.user || queryParam.member || queryParam.user || "";
  try {
    if (action === "list") {
      var all = readTransactions_();
      var month = body.month || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM");
      var limit = Math.min(1000, Math.max(1, Number(body.limit) || 1000));
      var resp = {
        ok: true, summary: summarize(all, month),
        transactions: all.slice().sort(function (a, b) {
          return String(b.occurredAt).localeCompare(String(a.occurredAt));
        }).slice(0, limit),
        review: all.filter(function (tx) { return tx.needsReview; }).slice(-1000),
      };
      // Include settings in the same round-trip when requested, cutting 1 full GAS redirect.
      if (body.includeSettings) {
        var st = getSettings_();
        if (st.ok) {
          resp.settings = st.settings;
          resp.hasSettings = true;
        }
      }
      return json_(resp);
    }
    if (action === "upsert") {
      // Structured transaction from the PWA form / quick entry.
      var structured = body.transaction || body.tx || body;
      var upserted = upsertTransaction_(structured);
      upserted.action = "upsert";
      return json_(upserted);
    }
    if (action === "batchUpsert") {
      return json_(batchUpsertTransactions_(body.transactions || []));
    }
    if (action === "delete") {
      return json_(deleteTransaction_(body.id || (body.transaction && body.transaction.id)));
    }
    if (action === "batchDelete") {
      return json_(batchDeleteTransactions_(body.ids || []));
    }
    if (action === "getSettings") return json_(getSettings_());
    if (action === "saveSettings") {
      if (body.settings === undefined && body.value === undefined) {
        return json_({ ok: false, error: "settings required" });
      }
      return json_(saveSettings_(body.settings !== undefined ? body.settings : body.value));
    }
    if (action === "ingest") {
      // iOS Shortcut / SMS automation / share sheet / MUSE webhook sends notification or invoice here.
      var input = {
        source: body.source || queryParam.source || "notification",
        text: body.text || "", title: body.title || "",
        merchant: body.merchant || "",
        amount: body.amount != null ? body.amount : undefined,
        invoiceNo: body.invoiceNo || body.invoice_no || "",
        items: body.items,
        member: reqMember,
        receivedAt: new Date().toISOString(),
        occurredAt: body.occurredAt || body.date || new Date().toISOString(),
        externalId: body.externalId || body.idempotencyKey || body.nonce || "",
      };
      return json_({ ok: true, results: ingest_([input]) });
    }
    if (action === "ingestBatch") {
      // Family member's standalone Gmail sync helper or MUSE pushes multiple parsed/raw items at once.
      var batchMember = reqMember;
      var rawBatch = Array.isArray(body.inputs) ? body.inputs : (Array.isArray(body.transactions) ? body.transactions : []);
      var batchInputs = rawBatch.map(function (item) {
        if (!item) return null;
        var copy = {};
        Object.keys(item).forEach(function (k) { copy[k] = item[k]; });
        if (!copy.member && batchMember) copy.member = batchMember;
        if (!copy.source) copy.source = body.source || queryParam.source || "gmail";
        return copy;
      }).filter(Boolean);
      return json_({ ok: true, results: batchInputs.length ? ingest_(batchInputs) : [] });
    }
    if (action === "manual") {
      // Structured form payload, same contract as upsert.
      if (body.transaction || body.tx) {
        var txPayload = body.transaction || body.tx;
        if (!txPayload.member && reqMember) txPayload.member = reqMember;
        var manualUpsert = upsertTransaction_(txPayload);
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
        member: reqMember,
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
      var gmailRes = scanGmail_(body.days || 3);
      var einvRes = scanEinvoiceApi_();
      var changed = []
        .concat(Array.isArray(gmailRes) ? gmailRes : [])
        .concat(Array.isArray(einvRes) ? einvRes : [])
        .filter(function (r) { return r && r.action && r.action !== "ignored"; }).length;
      var syncResp = { ok: true, gmail: gmailRes, einvoice: einvRes, changed: changed };
      // Return updated transactions directly when new items arrived so client avoids a 2nd request.
      if (body.includeList && changed > 0) {
        var allAfter = readTransactions_();
        var syncLimit = Math.min(1000, Math.max(1, Number(body.limit) || 1000));
        syncResp.transactions = allAfter.slice().sort(function (a, b) {
          return String(b.occurredAt).localeCompare(String(a.occurredAt));
        }).slice(0, syncLimit);
      }
      return json_(syncResp);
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
            if (confirmed.amount == null || confirmed.amount <= 0) {
              return json_({ ok: false, error: "amount required" });
            }
            confirmed.needsReview = false;
            confirmed.paymentInferred = false;
            confirmed.confidence = Math.max(confirmed.confidence || 0, 0.99);
            var row = txs[i].row;
            var now = new Date().toISOString();
            delete confirmed.row;
            confirmed.id = writeNormalizedTx_(confirmed, row, now);
            resolveReviewQueue_([confirmed.id], now);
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
