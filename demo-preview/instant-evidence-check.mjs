const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 80;

export const evidenceFields = Object.freeze([
  { key: "entity", label: "Entity / client", required: true, aliases: ["entity", "entity_name", "brand", "client", "account", "profile", "page_name"] },
  { key: "metric", label: "Metric", required: true, aliases: ["metric", "metric_key", "metric_name", "measure", "kpi"] },
  { key: "value", label: "Metric value", required: true, aliases: ["value", "metric_value", "count", "amount", "result"] },
  { key: "unit", label: "Unit", required: true, aliases: ["unit", "metric_unit", "value_unit"] },
  { key: "period_start", label: "Period start / date", required: true, aliases: ["period_start", "start_date", "date", "week_start", "report_start", "from_date"] },
  { key: "period_end", label: "Period end", required: false, aliases: ["period_end", "end_date", "week_end", "report_end", "to_date"] },
  { key: "platform", label: "Platform / channel", required: false, aliases: ["platform", "network", "channel", "source_platform"] },
  { key: "sample_size", label: "Sample size", required: false, aliases: ["sample_size", "sample", "n", "observations"] },
  { key: "source_reference", label: "Source reference", required: false, aliases: ["source_reference", "source_url", "source_link", "export_reference", "reference", "url"] },
  { key: "permitted_uses", label: "Permitted uses / rights note", required: false, aliases: ["permitted_uses", "permitted_use", "usage_rights", "allowed_uses", "rights", "license_note"] },
  { key: "data_scope", label: "Data scope", required: false, aliases: ["data_scope", "scope", "coverage_scope"] },
  { key: "collection_method", label: "Collection method", required: false, aliases: ["collection_method", "method", "measurement_method"] }
]);

const SENSITIVE_HEADERS = new Set(["caption", "captions", "comment", "comment_text", "post_text", "message_text", "raw_content", "password", "passwd", "access_token", "api_key", "secret", "email", "email_address", "phone", "phone_number", "username", "user_id", "person_name"]);

function normalizeHeader(value) {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s./-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function isSensitiveHeader(header) {
  return SENSITIVE_HEADERS.has(normalizeHeader(header));
}

function isBlankRow(row) {
  return row.every(value => String(value ?? "").trim() === "");
}

function hasMeaningfulMetadata(value) {
  const text = String(value ?? "").trim();
  return Boolean(text) && !/^(unknown|n\/?a|na|none|not available|not provided|unavailable|not permitted|no)$/i.test(text);
}

export function parseEvidenceCsv(input, options = {}) {
  if (typeof input !== "string") throw new TypeError("The selected file could not be read as text.");
  const maxBytes = Number.isInteger(options.maxBytes) ? options.maxBytes : MAX_FILE_BYTES;
  const maxRows = Number.isInteger(options.maxRows) ? options.maxRows : MAX_ROWS;
  const maxColumns = Number.isInteger(options.maxColumns) ? options.maxColumns : MAX_COLUMNS;
  if (new TextEncoder().encode(input).byteLength > maxBytes) {
    throw new RangeError("This demo accepts CSV files up to 5 MB. Export a smaller, focused dataset and try again.");
  }
  if (input.includes("\u0000")) throw new TypeError("The file contains binary or unsupported characters. Please choose a plain CSV export.");

  const matrix = [];
  let row = [];
  let field = "";
  let quoted = false;
  let quoteClosed = false;

  const pushField = () => {
    row.push(field);
    field = "";
    quoteClosed = false;
    if (row.length > maxColumns) throw new RangeError("The CSV has more than " + maxColumns + " columns. Reduce the export and try again.");
  };
  const pushRow = () => {
    pushField();
    if (!isBlankRow(row)) {
      matrix.push(row);
      if (matrix.length > maxRows + 1) throw new RangeError("The CSV has more than " + maxRows + " data rows. Split it into smaller files.");
    }
    row = [];
  };

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          quoteClosed = true;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === "," ) {
      pushField();
      continue;
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      pushRow();
      continue;
    }
    if (char === '"' && field.length === 0 && !quoteClosed) {
      quoted = true;
      continue;
    }
    if (quoteClosed && char !== " " && char !== "\t") {
      throw new TypeError("The CSV has characters after a closing quote. Re-export it as a standard comma-separated CSV.");
    }
    if (!quoteClosed) field += char;
  }

  if (quoted) throw new TypeError("The CSV contains an unclosed quoted field. Check the export and try again.");
  if (field.length > 0 || row.length > 0 || quoteClosed) {
    pushRow();
  }
  if (matrix.length < 2) throw new TypeError("The CSV needs a header row and at least one non-empty data row.");

  const headers = matrix[0].map((value, index) => {
    const header = String(value ?? "").replace(/^\uFEFF/, "").trim();
    if (!header) throw new TypeError("Column " + (index + 1) + " has no header. Give each column a name and try again.");
    return header;
  });
  const normalizedHeaders = headers.map(normalizeHeader);
  if (new Set(normalizedHeaders).size !== normalizedHeaders.length) {
    throw new TypeError("The CSV contains duplicate column names after normalization. Rename the duplicate headers and try again.");
  }
  matrix.slice(1).forEach((values, index) => {
    if (values.length !== headers.length) {
      throw new TypeError("Row " + (index + 2) + " has " + values.length + " columns but the header has " + headers.length + ". Check for unquoted commas or missing delimiters, then re-export the CSV.");
    }
  });

  const records = matrix.slice(1).map(values => {
    const record = {};
    headers.forEach((header, index) => { record[header] = String(values[index] ?? "").trim(); });
    return record;
  });
  return {
    headers,
    normalizedHeaders,
    records,
    dataRowCount: records.length,
    sensitiveHeaders: headers.filter(isSensitiveHeader)
  };
}

export function suggestEvidenceMapping(parsed) {
  const mapping = {};
  for (const definition of evidenceFields) {
    const aliases = new Set(definition.aliases.map(normalizeHeader));
    const matchIndex = parsed.normalizedHeaders.findIndex(header => aliases.has(header));
    mapping[definition.key] = matchIndex >= 0 ? matchIndex : null;
  }
  return mapping;
}

function mappedValue(record, headers, mapping, key) {
  const index = mapping[key];
  if (index === null || index === undefined || !headers[index]) return "";
  return String(record[headers[index]] ?? "").trim();
}

function normalizePeriodDate(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})(?:[Tt ].*)?$/);
  if (!match) return null;
  const date = match[1];
  const parsed = new Date(date + "T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  return date;
}

function parseNumeric(value) {
  const text = String(value ?? "").trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function seriesKey(row) {
  return [
    row.entity.toLowerCase(),
    row.platform.toLowerCase(),
    row.metric.toLowerCase(),
    row.unit.toLowerCase(),
    row.dataScope.toLowerCase(),
    row.collectionMethod.toLowerCase()
  ].join("|");
}

export function assessEvidenceCsv(parsed, mapping) {
  if (!parsed || !Array.isArray(parsed.headers) || !Array.isArray(parsed.records)) {
    throw new TypeError("Choose a CSV file before running the evidence check.");
  }
  const missingMappings = evidenceFields
    .filter(field => field.required && (mapping[field.key] === null || mapping[field.key] === undefined))
    .map(field => field.label);
  if (missingMappings.length) {
    return { mappingErrors: missingMappings };
  }

  const acceptedByKey = new Map();
  const conflictedKeys = new Set();
  const duplicateRecordsByKey = new Map();
  let rejectedRows = 0;
  let duplicateRows = 0;
  let conflictingDuplicateRows = 0;
  let conflictingDuplicateGroups = 0;
  let invalidSampleSizeRows = 0;
  const rowDiagnostics = [];
  const diagnosticByRecord = new Map();
  const addDiagnostic = diagnostic => {
    const entry = { ...diagnostic, issues: [...diagnostic.issues] };
    rowDiagnostics.push(entry);
    diagnosticByRecord.set(entry.recordNumber, entry);
    return entry;
  };

  for (let recordIndex = 0; recordIndex < parsed.records.length; recordIndex += 1) {
    const record = parsed.records[recordIndex];
    const recordNumber = recordIndex + 2;
    const entity = mappedValue(record, parsed.headers, mapping, "entity");
    const metric = mappedValue(record, parsed.headers, mapping, "metric");
    const rawValue = mappedValue(record, parsed.headers, mapping, "value");
    const unit = mappedValue(record, parsed.headers, mapping, "unit");
    const periodStartRaw = mappedValue(record, parsed.headers, mapping, "period_start");
    const periodStart = normalizePeriodDate(periodStartRaw);
    const rawPeriodEnd = mappedValue(record, parsed.headers, mapping, "period_end");
    const periodEnd = mapping.period_end === null || mapping.period_end === undefined || rawPeriodEnd === ""
      ? periodStart
      : normalizePeriodDate(rawPeriodEnd);
    const metricValue = parseNumeric(rawValue);
    const rowIssues = [];

    if (!entity) rowIssues.push({ code: "ENTITY_MISSING", level: "error", label: "Entity / client is missing", action: "Map the entity column correctly and provide a value for this record." });
    if (!metric) rowIssues.push({ code: "METRIC_MISSING", level: "error", label: "Metric is missing", action: "Map the metric column correctly or fill in the metric name." });
    if (!unit) rowIssues.push({ code: "UNIT_MISSING", level: "error", label: "Unit is missing", action: "Map the unit column and state the unit separately from the numeric value." });
    if (metricValue === null) rowIssues.push({ code: "VALUE_NOT_NUMERIC", level: "error", label: "Metric value is not numeric", action: "Use a numeric value in the metric-value column; keep units in the unit column." });
    if (!periodStart) rowIssues.push({ code: "PERIOD_START_INVALID", level: "error", label: "Period start is missing or invalid", action: "Use a valid date in YYYY-MM-DD format and verify the period-start mapping." });
    if (rawPeriodEnd && !periodEnd) rowIssues.push({ code: "PERIOD_END_INVALID", level: "error", label: "Period end is invalid", action: "Use a valid date in YYYY-MM-DD format or leave the period-end cell blank." });
    if (periodStart && periodEnd && periodEnd < periodStart) rowIssues.push({ code: "PERIOD_ORDER_INVALID", level: "error", label: "Period end precedes period start", action: "Set the period end to the same date as or a later date than the period start." });

    if (rowIssues.some(issue => issue.level === "error")) {
      rejectedRows += 1;
      addDiagnostic({ recordNumber, status: "rejected", issues: rowIssues });
      continue;
    }

    const platform = mappedValue(record, parsed.headers, mapping, "platform") || "unspecified";
    const rawScope = mappedValue(record, parsed.headers, mapping, "data_scope");
    const rawMethod = mappedValue(record, parsed.headers, mapping, "collection_method");
    const dataScope = hasMeaningfulMetadata(rawScope) ? rawScope : "unspecified";
    const collectionMethod = hasMeaningfulMetadata(rawMethod) ? rawMethod : "unspecified";
    const rawSourceReference = mappedValue(record, parsed.headers, mapping, "source_reference");
    const rawPermittedUses = mappedValue(record, parsed.headers, mapping, "permitted_uses");
    const sourceReference = hasMeaningfulMetadata(rawSourceReference) ? rawSourceReference : "";
    const permittedUses = hasMeaningfulMetadata(rawPermittedUses) ? rawPermittedUses : "";
    const rawSampleSize = mappedValue(record, parsed.headers, mapping, "sample_size");
    let sampleSize = null;
    if (rawSampleSize) {
      const parsedSampleSize = parseNumeric(rawSampleSize);
      if (parsedSampleSize !== null && Number.isInteger(parsedSampleSize) && parsedSampleSize > 0) sampleSize = parsedSampleSize;
      else {
        invalidSampleSizeRows += 1;
        rowIssues.push({ code: "SAMPLE_SIZE_INVALID", level: "warning", label: "Sample size is not a positive integer", action: "Enter a positive whole-number sample size or leave the cell blank; the observation remains accepted." });
      }
    }
    if (!sourceReference) rowIssues.push({ code: "SOURCE_REFERENCE_MISSING", level: "warning", label: "Source reference is missing", action: "Add a traceable source reference for this observation; a reference alone does not authenticate the source." });
    if (!permittedUses) rowIssues.push({ code: "PERMITTED_USE_MISSING", level: "warning", label: "Permitted-use note is missing", action: "Record the customer's permitted use for this data before any client-facing analysis." });
    if (dataScope === "unspecified") rowIssues.push({ code: "DATA_SCOPE_MISSING", level: "warning", label: "Data scope is unspecified", action: "State whether the observation is an account total, a sample, a subset or another defined scope." });
    if (collectionMethod === "unspecified") rowIssues.push({ code: "COLLECTION_METHOD_MISSING", level: "warning", label: "Collection method is unspecified", action: "Describe how this observation was collected or measured." });

    const normalized = {
      entity,
      metric,
      value: metricValue,
      unit,
      periodStart,
      periodEnd,
      platform,
      sampleSize,
      sourceReference,
      permittedUses,
      dataScope,
      collectionMethod,
      recordNumber
    };
    const duplicateKey = [
      normalized.entity.toLowerCase(),
      normalized.platform.toLowerCase(),
      normalized.metric.toLowerCase(),
      normalized.unit.toLowerCase(),
      normalized.periodStart,
      normalized.periodEnd,
      normalized.dataScope.toLowerCase(),
      normalized.collectionMethod.toLowerCase()
    ].join("|");
    const conflictIssue = {
      code: "CONFLICTING_DUPLICATE",
      level: "warning",
      label: "Conflicting duplicate observation",
      action: "Inspect the source export and resolve which observation is authoritative; SIL does not choose a value automatically."
    };
    if (conflictedKeys.has(duplicateKey)) {
      rejectedRows += 1;
      conflictingDuplicateRows += 1;
      addDiagnostic({ recordNumber, status: "conflicting_duplicate", issues: [...rowIssues, conflictIssue] });
      continue;
    }
    if (acceptedByKey.has(duplicateKey)) {
      const previous = acceptedByKey.get(duplicateKey);
      const relatedRecordNumbers = duplicateRecordsByKey.get(duplicateKey) ?? [previous.recordNumber];
      if (previous.value === normalized.value) {
        duplicateRows += 1;
        duplicateRecordsByKey.set(duplicateKey, [...relatedRecordNumbers, recordNumber]);
        addDiagnostic({
          recordNumber,
          status: "duplicate",
          issues: [{ code: "EXACT_DUPLICATE", level: "info", label: "Exact duplicate excluded", action: "Remove this repeated record from the export or confirm why it appears more than once." }]
        });
      } else {
        acceptedByKey.delete(duplicateKey);
        conflictedKeys.add(duplicateKey);
        const conflictCount = relatedRecordNumbers.length + 1;
        rejectedRows += conflictCount;
        conflictingDuplicateRows += conflictCount;
        duplicateRows -= Math.max(0, relatedRecordNumbers.length - 1);
        conflictingDuplicateGroups += 1;
        for (const relatedRecordNumber of relatedRecordNumbers) {
          const relatedDiagnostic = diagnosticByRecord.get(relatedRecordNumber);
          if (relatedDiagnostic) {
            relatedDiagnostic.status = "conflicting_duplicate";
            if (!relatedDiagnostic.issues.some(issue => issue.code === "CONFLICTING_DUPLICATE")) {
              relatedDiagnostic.issues.push(conflictIssue);
            }
          }
        }
        addDiagnostic({ recordNumber, status: "conflicting_duplicate", issues: [...rowIssues, conflictIssue] });
      }
      continue;
    }
    acceptedByKey.set(duplicateKey, normalized);
    addDiagnostic({
      recordNumber,
      status: rowIssues.length ? "accepted_with_warnings" : "accepted",
      issues: rowIssues
    });
  }

  const accepted = [...acceptedByKey.values()];
  const rowCount = parsed.records.length;
  const sourceReferenceRows = accepted.filter(row => row.sourceReference).length;
  const permittedUseRows = accepted.filter(row => row.permittedUses).length;
  const scopeRows = accepted.filter(row => row.dataScope !== "unspecified").length;
  const methodRows = accepted.filter(row => row.collectionMethod !== "unspecified").length;
  const sampleSizeRows = accepted.filter(row => row.sampleSize !== null).length;

  const metricUnits = new Map();
  for (const row of accepted) {
    const key = row.platform.toLowerCase() + "|" + row.metric.toLowerCase();
    if (!metricUnits.has(key)) metricUnits.set(key, new Set());
    metricUnits.get(key).add(row.unit.toLowerCase());
  }
  const unitConflictCount = [...metricUnits.values()].filter(units => units.size > 1).length;

  const seriesGroups = new Map();
  for (const row of accepted) {
    const key = seriesKey(row);
    if (!seriesGroups.has(key)) seriesGroups.set(key, []);
    seriesGroups.get(key).push(row);
  }
  const comparableSeries = [...seriesGroups.entries()]
    .map(([key, rows]) => ({
      key,
      label: rows[0].entity + " · " + rows[0].platform + " · " + rows[0].metric,
      periods: new Set(rows.map(row => row.periodStart + "/" + row.periodEnd)).size,
      unit: rows[0].unit,
      scope: rows[0].dataScope,
      method: rows[0].collectionMethod
    }))
    .filter(series => series.periods >= 2);

  const issues = [];
  if (rejectedRows) issues.push({ level: "warning", label: "Rows need correction", detail: rejectedRows + " rows have missing required values, non-numeric metrics or invalid reporting dates." });
  if (duplicateRows) issues.push({ level: "info", label: "Exact duplicate observations excluded", detail: duplicateRows + " identical repeated rows were skipped." });
  if (conflictingDuplicateGroups) issues.push({ level: "warning", label: "Conflicting duplicate observations rejected", detail: conflictingDuplicateGroups + " observation keys have different values for the same entity, platform, metric, unit, period, scope and method. All rows in those conflicts were excluded instead of choosing a value." });
  if (accepted.length && sourceReferenceRows < accepted.length) issues.push({ level: "warning", label: "Source references incomplete", detail: (accepted.length - sourceReferenceRows) + " accepted rows have no source reference. Provenance needs follow-up." });
  if (accepted.length && permittedUseRows < accepted.length) issues.push({ level: "warning", label: "Usage rights need review", detail: (accepted.length - permittedUseRows) + " accepted rows have no permitted-use note. This check does not establish legal permission." });
  if (accepted.length && scopeRows < accepted.length) issues.push({ level: "warning", label: "Data scope unspecified", detail: (accepted.length - scopeRows) + " accepted rows do not identify whether the values represent totals, samples or another scope." });
  if (accepted.length && methodRows < accepted.length) issues.push({ level: "warning", label: "Collection method unspecified", detail: (accepted.length - methodRows) + " accepted rows do not describe how the observations were collected or measured." });
  if (accepted.length && sampleSizeRows < accepted.length) issues.push({ level: "info", label: "Sample size incomplete", detail: (accepted.length - sampleSizeRows) + " accepted rows do not provide a positive integer sample-size value." });
  if (invalidSampleSizeRows) issues.push({ level: "warning", label: "Invalid sample-size values", detail: invalidSampleSizeRows + " rows contain a sample size that is not a positive integer. The rows remain accepted, but sample size is unavailable for those observations." });
  if (unitConflictCount) issues.push({ level: "warning", label: "Unit conflicts detected", detail: unitConflictCount + " platform/metric groups use more than one unit. Keep them separate until the definitions are reconciled." });
  if (parsed.sensitiveHeaders?.length) issues.push({ level: "info", label: "Non-analysis columns ignored", detail: parsed.sensitiveHeaders.length + " headers look like raw text or personal/credential fields. They are excluded from the assessment and summary." });
  if (!accepted.length) issues.push({ level: "warning", label: "No usable observations", detail: "No rows passed the required-field and date checks. Correct the mapping or export and run the check again." });

  const metadataComplete = accepted.length > 0
    && sourceReferenceRows === accepted.length
    && permittedUseRows === accepted.length
    && scopeRows === accepted.length
    && methodRows === accepted.length
    && rejectedRows === 0;
  const readinessLabel = metadataComplete
    ? "Strong metadata coverage · analyst review still required"
    : accepted.length > 0
      ? "Evidence follow-up required"
      : "No usable evidence yet";

  return {
    rowCount,
    acceptedRows: accepted.length,
    rejectedRows,
    duplicateRows,
    conflictingDuplicateRows,
    conflictingDuplicateGroups,
    invalidSampleSizeRows,
    rowDiagnostics,
    rowIssueCount: rowDiagnostics.filter(entry => entry.status !== "accepted").length,
    acceptedObservations: accepted.map(row => {
      const diagnostic = diagnosticByRecord.get(row.recordNumber);
      return {
        recordNumber: row.recordNumber,
        entity: row.entity,
        metric: row.metric,
        value: row.value,
        unit: row.unit,
        periodStart: row.periodStart,
        periodEnd: row.periodEnd,
        platform: row.platform,
        sampleSize: row.sampleSize,
        sourceReference: row.sourceReference || null,
        permittedUses: row.permittedUses || null,
        dataScope: row.dataScope,
        collectionMethod: row.collectionMethod,
        status: diagnostic?.status ?? "accepted_with_warnings",
        warnings: (diagnostic?.issues ?? []).map(issue => ({
          code: issue.code,
          label: issue.label,
          action: issue.action,
          severity: issue.level
        }))
      };
    }),
    sourceReferenceRows,
    permittedUseRows,
    scopeRows,
    methodRows,
    sampleSizeRows,
    unitConflictCount,
    comparableSeriesCount: comparableSeries.length,
    comparableSeries: comparableSeries.slice(0, 8),
    sensitiveHeaders: parsed.sensitiveHeaders ?? [],
    readinessLabel,
    issues,
    metadataComplete
  };
}

export function formatEvidenceCheckMarkdown(result, fileName = "Local CSV") {
  if (!result || !Number.isFinite(result.rowCount)) throw new TypeError("Run the evidence check before exporting its summary.");
  const lines = [
    "# SIL — Instant Evidence Check",
    "",
    "> LOCAL BROWSER CHECK · NOT AN APPROVAL · NOT A CLIENT REPORT",
    "",
    "- File: " + String(fileName).replace(/[\r\n]/g, " ").slice(0, 120),
    "- Assessment: " + result.readinessLabel,
    "- Rows read: " + result.rowCount,
    "- Accepted unique observations: " + result.acceptedRows,
    "- Rejected rows: " + result.rejectedRows,
    "- Records with row-level follow-up: " + (result.rowIssueCount ?? (result.rowDiagnostics ?? []).filter(entry => entry.status !== "accepted").length),
    "- Exact duplicate rows excluded: " + result.duplicateRows,
    "- Conflicting duplicate rows rejected: " + (result.conflictingDuplicateRows ?? 0),
    "- Potential comparable time series: " + result.comparableSeriesCount,
    "- Rows with source references: " + result.sourceReferenceRows + " / " + result.acceptedRows,
    "- Rows with permitted-use notes: " + result.permittedUseRows + " / " + result.acceptedRows,
    "- Rows with declared scope: " + result.scopeRows + " / " + result.acceptedRows,
    "- Rows with collection method: " + result.methodRows + " / " + result.acceptedRows,
    "",
    "## Checks requiring attention",
    ""
  ];
  if (!result.issues.length) lines.push("- No structural issues were detected in the selected fields.");
  else for (const issue of result.issues) lines.push("- **" + issue.label + ":** " + issue.detail);
  lines.push(
    "",
    "## Evidence boundary",
    "",
    "This check evaluates only the selected normalized aggregate fields in the browser. It does not verify source authenticity, legal rights, representativeness, platform coverage or causality. A source reference is recorded metadata, not proof of authenticity. Any report still requires an authorized analyst to review the underlying dataset and exact reporting scope.",
    "",
    "The selected file was not sent to a server or stored by this public demo. Raw captions, comments, post text, personal identifiers and credentials should not be included in exports."
  );
  return lines.join("\n");
}


export function formatEvidenceDiagnosticsCsv(result) {
  if (!result || !Array.isArray(result.rowDiagnostics)) {
    throw new TypeError("Run the evidence check before exporting row-level diagnostics.");
  }
  const escapeCell = value => '"' + String(value ?? "").replace(/"/g, '""') + '"';
  const rows = [[
    "record_number",
    "record_status",
    "issue_code",
    "issue",
    "recommended_action",
    "severity"
  ]];
  const followUps = result.rowDiagnostics.filter(entry => entry.status !== "accepted");
  for (const entry of followUps) {
    for (const issue of entry.issues) {
      rows.push([
        entry.recordNumber,
        entry.status.replace(/_/g, " "),
        issue.code,
        issue.label,
        issue.action,
        issue.level
      ]);
    }
  }
  if (!followUps.length) {
    rows.push(["", "clean", "NO_ROW_LEVEL_ISSUES", "No row-level corrections indicated", "Continue to analyst review; this check is not an approval.", "info"]);
  }
  return rows.map(row => row.map(escapeCell).join(",")).join("\r\n") + "\r\n";
}

export async function createEvidenceReviewPack(result, options = {}, cryptoProvider = globalThis.crypto) {
  if (!result || !Number.isFinite(result.rowCount) || !Array.isArray(result.acceptedObservations) || !Array.isArray(result.rowDiagnostics)) {
    throw new TypeError("Run the evidence check before preparing an analyst handoff.");
  }
  if (!cryptoProvider?.subtle?.digest) {
    throw new Error("This browser does not support the local integrity check. Use a current browser and try again.");
  }

  const question = String(options.decisionQuestion ?? "").replaceAll(String.fromCharCode(13), " ").replaceAll(String.fromCharCode(10), " ").trim().slice(0, 500);
  const body = {
    schema_version: "sil.evidence-review-pack/1.0",
    generated_at: options.generatedAt ?? new Date().toISOString(),
    workflow_status: "awaiting_analyst_review",
    decision: {
      question: question || null,
      intended_output: "analyst-reviewed client decision brief"
    },
    assessment: {
      readiness: result.readinessLabel,
      rows_read: result.rowCount,
      accepted_unique_observations: result.acceptedRows,
      rejected_rows: result.rejectedRows,
      exact_duplicates_excluded: result.duplicateRows,
      conflicting_duplicate_rows_rejected: result.conflictingDuplicateRows,
      conflicting_duplicate_groups: result.conflictingDuplicateGroups,
      records_with_follow_up: result.rowIssueCount,
      potential_comparable_series: result.comparableSeriesCount,
      metadata_coverage: {
        source_references: { present: result.sourceReferenceRows, total: result.acceptedRows },
        permitted_use_notes: { present: result.permittedUseRows, total: result.acceptedRows },
        data_scope: { present: result.scopeRows, total: result.acceptedRows },
        collection_method: { present: result.methodRows, total: result.acceptedRows },
        positive_sample_size: { present: result.sampleSizeRows, total: result.acceptedRows }
      },
      issues: result.issues.map(issue => ({
        severity: issue.level,
        title: issue.label,
        detail: issue.detail
      }))
    },
    normalized_aggregate_observations: result.acceptedObservations.map(row => ({
      source_record_number: row.recordNumber,
      entity: row.entity,
      metric: row.metric,
      value: row.value,
      unit: row.unit,
      period_start: row.periodStart,
      period_end: row.periodEnd,
      platform: row.platform,
      sample_size: row.sampleSize,
      source_reference: row.sourceReference,
      permitted_uses: row.permittedUses,
      data_scope: row.dataScope,
      collection_method: row.collectionMethod,
      preflight_status: row.status,
      metadata_warnings: row.warnings
    })),
    record_diagnostics: result.rowDiagnostics
      .filter(entry => entry.status !== "accepted")
      .map(entry => ({
        source_record_number: entry.recordNumber,
        status: entry.status,
        issues: entry.issues.map(issue => ({
          code: issue.code,
          severity: issue.level,
          issue: issue.label,
          recommended_action: issue.action
        }))
      })),
    delivery_gate: {
      structural_preflight: "completed",
      analyst_review: "required",
      source_authenticity: "not_verified",
      legal_permission: "not_verified",
      representativeness: "not_assessed",
      client_delivery: "blocked_pending_analyst_review"
    },
    limitations: [
      "This package contains only mapped, accepted aggregate observations and value-free row diagnostics; rejected and duplicate source-cell values are not included.",
      "A source reference is metadata, not proof of source authenticity.",
      "Permitted-use notes are customer-supplied metadata, not legal verification.",
      "Comparability is limited to the selected fields and deterministic checks shown by this preflight.",
      "This local package does not record analyst approval, create an Evidence Passport, or authorize client delivery.",
      "The package is downloaded to this device only. The public demo does not upload it or create a workspace record."
    ]
  };

  const payload = JSON.stringify(body);
  const digestBuffer = await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const digest = Array.from(new Uint8Array(digestBuffer), byte => byte.toString(16).padStart(2, "0")).join("");
  return {
    ...body,
    integrity: {
      algorithm: "SHA-256",
      digest,
      digest_scope: "UTF-8 compact JSON of all package fields before the integrity object was appended"
    }
  };
}

function escapeEvidenceHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

function initializeInstantEvidenceCheck() {
  const byId = id => document.getElementById(id);
  const fileInput = byId("evidenceCsvFile");
  const mappingPanel = byId("evidenceMappingPanel");
  const resultsPanel = byId("evidenceResults");
  const mappingGrid = byId("evidenceMappingGrid");
  const status = byId("evidenceUploadStatus");
  if (!fileInput || !mappingPanel || !resultsPanel || !mappingGrid || fileInput.dataset.initialized === "true") return;
  fileInput.dataset.initialized = "true";

  let parsedFile = null;
  let selectedFileName = "";
  let activeMapping = {};
  let latestAssessment = null;
  let loadSequence = 0;

  const setStatus = (message, state = "default") => {
    status.textContent = message;
    status.dataset.state = state;
  };

  const resetCheck = () => {
    loadSequence += 1;
    parsedFile = null;
    selectedFileName = "";
    activeMapping = {};
    latestAssessment = null;
    fileInput.value = "";
    byId("evidenceFileMeta").textContent = "No file selected yet.";
    mappingPanel.hidden = true;
    resultsPanel.hidden = true;
    mappingGrid.replaceChildren();
    byId("evidenceMappingTag").textContent = "REVIEW MAPPINGS";
    setStatus("Select a CSV to begin. Nothing is imported into a workspace.");
  };

  const renderMappingFields = () => {
    mappingGrid.innerHTML = evidenceFields.map(definition => {
      const options = ['<option value="">Not mapped</option>']
        .concat(parsedFile.headers.map((header, index) =>
          '<option value="' + index + '"' + (activeMapping[definition.key] === index ? " selected" : "") + ">" +
          escapeEvidenceHtml(header) + "</option>"
        )).join("");
      return '<div class="evidence-map-field"><label for="evidence-map-' + definition.key + '">' +
        escapeEvidenceHtml(definition.label) + (definition.required ? ' <span class="required-note">Required</span>' : " · Optional") +
        '</label><select id="evidence-map-' + definition.key + '" data-evidence-field="' + definition.key + '">' +
        options + "</select></div>";
    }).join("");
    mappingGrid.querySelectorAll("[data-evidence-field]").forEach(select => {
      select.addEventListener("change", () => {
        const field = select.dataset.evidenceField;
        activeMapping[field] = select.value === "" ? null : Number(select.value);
      });
    });
  };

  const renderAssessment = result => {
    latestAssessment = result;
    const stats = [
      ["ROWS READ", result.rowCount, "Non-empty CSV rows"],
      ["ACCEPTED", result.acceptedRows, "Unique normalized observations"],
      ["DUPLICATES", result.duplicateRows, "Excluded from counts"],
      ["REJECTED", result.rejectedRows, "Need correction"]
    ];
    byId("evidenceResultStats").innerHTML = stats.map(item =>
      '<div class="evidence-stat"><small>' + item[0] + '</small><b>' + item[1] + '</b><span>' + item[2] + "</span></div>"
    ).join("");

    byId("evidenceReadinessLabel").textContent = result.readinessLabel;
    byId("evidenceStatusTag").textContent = result.acceptedRows > 0
      ? "ANALYST REVIEW REQUIRED"
      : "NO USABLE EVIDENCE";

    const seriesList = byId("evidenceSeriesList");
    if (!result.comparableSeries.length) {
      seriesList.innerHTML = '<div class="evidence-empty">No series with two matching periods were found in the selected fields.</div>';
    } else {
      seriesList.innerHTML = result.comparableSeries.map(series =>
        '<div class="evidence-series-item"><b>' + escapeEvidenceHtml(series.label) + "</b><small>" +
        series.periods + " distinct periods · " + escapeEvidenceHtml(series.unit) +
        " · scope: " + escapeEvidenceHtml(series.scope) +
        " · method: " + escapeEvidenceHtml(series.method) + "</small></div>"
      ).join("");
    }

    const issueList = byId("evidenceIssueList");
    if (!result.issues.length) {
      issueList.innerHTML = '<div class="evidence-empty">No structural issues were detected in the selected fields. Analyst review is still required.</div>';
    } else {
      issueList.innerHTML = result.issues.map(issue =>
        '<div class="evidence-issue-item" data-level="' + escapeEvidenceHtml(issue.level) + '"><b>' +
        escapeEvidenceHtml(issue.label) + "</b><small>" + escapeEvidenceHtml(issue.detail) + "</small></div>"
      ).join("");
    }

    const rowDiagnostics = (result.rowDiagnostics ?? []).filter(entry => entry.status !== "accepted");
    const diagnosticsList = byId("evidenceRowDiagnostics");
    if (!rowDiagnostics.length) {
      diagnosticsList.innerHTML = '<div class="evidence-empty">No row-level corrections are indicated in the selected fields. Analyst review is still required.</div>';
    } else {
      const preview = rowDiagnostics.slice(0, 10);
      const statusLabel = status => ({
        rejected: "Rejected",
        duplicate: "Exact duplicate",
        conflicting_duplicate: "Conflicting duplicate",
        accepted_with_warnings: "Accepted · metadata follow-up"
      }[status] ?? status);
      diagnosticsList.innerHTML = preview.map(entry =>
        '<article class="evidence-row-diagnostic"><div><b>Record ' + entry.recordNumber + '</b><span>' +
        escapeEvidenceHtml(statusLabel(entry.status)) + '</span></div>' +
        entry.issues.map(issue =>
          '<p><strong>' + escapeEvidenceHtml(issue.label) + '</strong><small>Fix: ' + escapeEvidenceHtml(issue.action) + '</small></p>'
        ).join("") +
        '</article>'
      ).join("") + (rowDiagnostics.length > preview.length
        ? '<p class="evidence-row-diagnostics-more">Showing 10 of ' + rowDiagnostics.length + ' records with follow-up. Download the CSV for the full checklist.</p>'
        : "");
    }
    resultsPanel.hidden = false;
    resultsPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const loadFile = async file => {
    resetCheck();
    if (!file) return;
    const sequence = loadSequence;
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") {
      setStatus("Please choose a .csv file. Other spreadsheet formats are not accepted by this preview.", "error");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setStatus("This file is larger than 5 MB. Export a smaller, focused dataset and try again.", "error");
      return;
    }
    if (file.size === 0) {
      setStatus("The selected file is empty. Choose a non-empty CSV export.", "error");
      return;
    }
    try {
      const text = await file.text();
      if (sequence !== loadSequence) return;
      parsedFile = parseEvidenceCsv(text);
      selectedFileName = file.name;
      activeMapping = suggestEvidenceMapping(parsedFile);
      byId("evidenceFileMeta").textContent = file.name + " · " +
        parsedFile.dataRowCount.toLocaleString("en-IN") + " non-empty rows · " +
        (file.size / 1024).toFixed(1) + " KB";
      renderMappingFields();
      mappingPanel.hidden = false;
      setStatus("CSV parsed locally. Confirm the suggested column mapping, then run the evidence check.", "success");
      if (parsedFile.sensitiveHeaders.length) {
        setStatus("CSV parsed locally. Some headers look like raw text or personal/credential fields; those columns will not be used. Remove them from the export before sharing it with anyone.", "error");
      }
    } catch (error) {
      if (sequence !== loadSequence) return;
      parsedFile = null;
      selectedFileName = "";
      byId("evidenceFileMeta").textContent = file.name + " · could not be parsed";
      mappingPanel.hidden = true;
      setStatus(error instanceof Error ? error.message : "The CSV could not be read.", "error");
    }
  };

  byId("downloadEvidenceTemplate").addEventListener("click", () => {
    const headers = [
      "entity_name", "metric_name", "metric_value", "metric_unit", "period_start",
      "period_end", "platform", "sample_size", "source_reference",
      "permitted_uses", "data_scope", "collection_method"
    ];
    const blob = new Blob([headers.join(",") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "SIL-evidence-check-template.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("CSV header template downloaded. Add only authorized aggregate observations and evidence metadata.", "success");
  });

  fileInput.addEventListener("change", event => loadFile(event.target.files?.[0]));
  byId("runEvidenceCheck").addEventListener("click", () => {
    if (!parsedFile) {
      setStatus("Choose a CSV file before running the evidence check.", "error");
      return;
    }
    try {
      const result = assessEvidenceCsv(parsedFile, activeMapping);
      if (result.mappingErrors) {
        setStatus("Map the required fields before continuing: " + result.mappingErrors.join(", ") + ".", "error");
        return;
      }
      renderAssessment(result);
      setStatus("Evidence check complete. The normalized preview remains in this browser only.", "success");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The evidence check could not be completed.", "error");
    }
  });
  byId("clearEvidenceCheck").addEventListener("click", resetCheck);
  byId("exportEvidencePack").addEventListener("click", async event => {
    const button = event.currentTarget;
    if (!latestAssessment) {
      setStatus("Run the evidence check before preparing an analyst handoff.", "error");
      return;
    }
    button.disabled = true;
    const originalLabel = button.textContent;
    button.textContent = "Preparing package…";
    try {
      const pack = await createEvidenceReviewPack(latestAssessment, {
        decisionQuestion: byId("evidenceDecisionQuestion").value
      });
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "SIL-evidence-review-pack.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setStatus("Analyst handoff downloaded locally. Review the included aggregate observations and checksum before sharing; no data was uploaded or approved.", "success");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The analyst handoff could not be prepared.", "error");
    } finally {
      button.disabled = false;
      button.textContent = originalLabel;
    }
  });

  byId("exportEvidenceDiagnostics").addEventListener("click", () => {
    if (!latestAssessment) return;
    const csv = formatEvidenceDiagnosticsCsv(latestAssessment);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "SIL-row-correction-checklist.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("Correction checklist exported. It contains record numbers and recommended fixes, not uploaded cell values.", "success");
  });

  byId("exportEvidenceSummary").addEventListener("click", () => {
    if (!latestAssessment) return;
    const markdown = formatEvidenceCheckMarkdown(latestAssessment, selectedFileName);
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "SIL-instant-evidence-check.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus("Summary exported. It contains assessment counts and limitations, not the original CSV rows.", "success");
  });

  const dropTarget = fileInput.closest(".evidence-file-picker");
  if (dropTarget) {
    ["dragenter", "dragover"].forEach(eventName => dropTarget.addEventListener(eventName, event => {
      event.preventDefault();
      dropTarget.classList.add("is-dragging");
    }));
    ["dragleave", "drop"].forEach(eventName => dropTarget.addEventListener(eventName, event => {
      event.preventDefault();
      dropTarget.classList.remove("is-dragging");
    }));
    dropTarget.addEventListener("drop", event => {
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      fileInput.files = transfer.files;
      loadFile(file);
    });
  }

  resetCheck();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeInstantEvidenceCheck, { once: true });
  } else {
    initializeInstantEvidenceCheck();
  }
}
