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

const SENSITIVE_HEADER = /(caption|comment.?text|post.?text|message.?text|raw.?content|password|passwd|access.?token|api.?key|secret|email|phone|username|user.?id|person.?name)/i;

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

function isBlankRow(row) {
  return row.every(value => String(value ?? "").trim() === "");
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
    sensitiveHeaders: headers.filter(header => SENSITIVE_HEADER.test(header))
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

  const accepted = [];
  const seen = new Set();
  let rejectedRows = 0;
  let duplicateRows = 0;
  let invalidSampleSizeRows = 0;

  for (const record of parsed.records) {
    const entity = mappedValue(record, parsed.headers, mapping, "entity");
    const metric = mappedValue(record, parsed.headers, mapping, "metric");
    const rawValue = mappedValue(record, parsed.headers, mapping, "value");
    const unit = mappedValue(record, parsed.headers, mapping, "unit");
    const periodStart = normalizePeriodDate(mappedValue(record, parsed.headers, mapping, "period_start"));
    const rawPeriodEnd = mappedValue(record, parsed.headers, mapping, "period_end");
    const periodEnd = mapping.period_end === null || mapping.period_end === undefined || rawPeriodEnd === ""
      ? periodStart
      : normalizePeriodDate(rawPeriodEnd);
    const metricValue = parseNumeric(rawValue);

    if (!entity || !metric || !unit || metricValue === null || !periodStart || !periodEnd || periodEnd < periodStart) {
      rejectedRows += 1;
      continue;
    }

    const platform = mappedValue(record, parsed.headers, mapping, "platform") || "unspecified";
    const dataScope = mappedValue(record, parsed.headers, mapping, "data_scope") || "unspecified";
    const collectionMethod = mappedValue(record, parsed.headers, mapping, "collection_method") || "unspecified";
    const sourceReference = mappedValue(record, parsed.headers, mapping, "source_reference");
    const permittedUses = mappedValue(record, parsed.headers, mapping, "permitted_uses");
    const rawSampleSize = mappedValue(record, parsed.headers, mapping, "sample_size");
    let sampleSize = null;
    if (rawSampleSize) {
      const parsedSampleSize = parseNumeric(rawSampleSize);
      if (parsedSampleSize !== null && parsedSampleSize > 0) sampleSize = parsedSampleSize;
      else invalidSampleSizeRows += 1;
    }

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
      collectionMethod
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
    if (seen.has(duplicateKey)) {
      duplicateRows += 1;
      continue;
    }
    seen.add(duplicateKey);
    accepted.push(normalized);
  }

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
  if (duplicateRows) issues.push({ level: "info", label: "Duplicate observations excluded", detail: duplicateRows + " repeated rows were skipped; the first valid occurrence was retained." });
  if (accepted.length && sourceReferenceRows < accepted.length) issues.push({ level: "warning", label: "Source references incomplete", detail: (accepted.length - sourceReferenceRows) + " accepted rows have no source reference. Provenance needs follow-up." });
  if (accepted.length && permittedUseRows < accepted.length) issues.push({ level: "warning", label: "Usage rights need review", detail: (accepted.length - permittedUseRows) + " accepted rows have no permitted-use note. This check does not establish legal permission." });
  if (accepted.length && scopeRows < accepted.length) issues.push({ level: "warning", label: "Data scope unspecified", detail: (accepted.length - scopeRows) + " accepted rows do not identify whether the values represent totals, samples or another scope." });
  if (accepted.length && methodRows < accepted.length) issues.push({ level: "warning", label: "Collection method unspecified", detail: (accepted.length - methodRows) + " accepted rows do not describe how the observations were collected or measured." });
  if (accepted.length && sampleSizeRows < accepted.length) issues.push({ level: "info", label: "Sample size incomplete", detail: (accepted.length - sampleSizeRows) + " accepted rows do not provide a positive sample-size value." });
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
    invalidSampleSizeRows,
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
    "- Duplicate rows excluded: " + result.duplicateRows,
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
