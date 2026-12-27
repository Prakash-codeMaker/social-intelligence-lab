export const DATASET_EXPORT_SCHEMA = "sil/dataset-portability/1.0";
export const DATASET_EXPORT_PAGE_SIZE = 500;
export const DATASET_EXPORT_MAX_RECORDS = 50000;
const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;

export const DATASET_EXPORT_FIELDS = Object.freeze([
  "record_id", "record_fingerprint", "import_id", "source_connection_id",
  "platform", "entity_type", "entity_name", "entity_key", "topic_key",
  "metric_key", "metric_value", "metric_unit", "period_start", "period_end",
  "observed_at", "collected_at", "sample_size", "data_scope",
  "collection_method", "coverage_note", "quality_score", "quality_flags",
  "rights_status", "permitted_uses", "license_reference", "source_reference",
  "raw_content_retained", "expires_at", "created_at"
]);

const IMPORT_FIELDS = Object.freeze([
  "import_id", "file_name", "file_sha256", "file_format", "import_status",
  "total_rows", "imported_rows", "rejected_rows", "retention_expires_at",
  "created_at", "completed_at"
]);

const SOURCE_FIELDS = Object.freeze([
  "source_connection_id", "platform", "connector_key", "source_mode",
  "connection_status", "permission_status", "permitted_uses",
  "permission_reviewed_at", "retention_days", "created_at"
]);

const METRIC_FIELDS = Object.freeze([
  "metric_key", "display_name", "unit_family", "denominator",
  "formula_description", "scope_definition", "description",
  "cross_platform_comparable"
]);

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function projectFields(value, fields) {
  const result = {};
  for (const field of fields) {
    const item = value?.[field];
    result[field] = item === undefined ? null : item;
  }
  return result;
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value, cryptoProvider) {
  if (!cryptoProvider?.subtle?.digest) {
    throw new Error("This browser does not support SHA-256 export integrity checks. Use a current browser and try again.");
  }
  return hex(await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/**
 * Load every row through an injected, deterministic page reader.
 * The one-row boundary probe prevents an export at the cap from being
 * mislabeled complete when additional records exist.
 */
export async function loadAllDatasetRows({
  fetchPage,
  pageSize = DATASET_EXPORT_PAGE_SIZE,
  maxRecords = DATASET_EXPORT_MAX_RECORDS
} = {}) {
  if (typeof fetchPage !== "function") throw new TypeError("fetchPage must be a function.");
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 5000) {
    throw new RangeError("pageSize must be a whole number from 1 to 5,000.");
  }
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 1000000) {
    throw new RangeError("maxRecords must be a whole number from 1 to 1,000,000.");
  }

  const rows = [];
  for (let offset = 0; offset < maxRecords; offset += pageSize) {
    const requested = Math.min(pageSize, maxRecords - offset);
    const page = await fetchPage(offset, requested);
    if (!Array.isArray(page) || page.length > requested) {
      throw new TypeError("The dataset page reader returned an invalid page.");
    }
    rows.push(...page);
    if (page.length < requested) return rows;
  }

  const boundaryProbe = await fetchPage(maxRecords, 1);
  if (!Array.isArray(boundaryProbe) || boundaryProbe.length > 1) {
    throw new TypeError("The dataset boundary check returned an invalid page.");
  }
  if (boundaryProbe.length) {
    throw new RangeError(
      "This dataset exceeds the 50,000-record self-serve export limit. Split it into smaller datasets before exporting."
    );
  }
  return rows;
}

export function buildDatasetExportCsv(rows) {
  if (!Array.isArray(rows)) throw new TypeError("Dataset export rows must be an array.");
  const cell = value => {
    let normalized = value;
    if (normalized === null || normalized === undefined) normalized = "";
    else if (typeof normalized === "object") normalized = JSON.stringify(normalized);
    // Quoted CSV cells can still be interpreted as formulas by spreadsheet apps.
    // Prefix formula-like text values so exported customer strings remain inert.
    if (typeof normalized === "string" && ["=", "+", "-", "@"].includes(normalized.trimStart()[0])) {
      normalized = "'" + normalized;
    }
    return '"' + String(normalized).replace(/"/g, '""') + '"';
  };
  const lines = [
    DATASET_EXPORT_FIELDS.map(cell).join(","),
    ...rows.map(row => DATASET_EXPORT_FIELDS.map(field => cell(row?.[field])).join(","))
  ];
  return lines.join("\r\n") + "\r\n";
}

export async function buildDatasetExportPackage({
  organization,
  workspace,
  dataset,
  client = null,
  rows,
  importBatches = [],
  sourceConnections = [],
  metricDefinitions = [],
  exportedAt = new Date().toISOString(),
  cryptoProvider = globalThis.crypto,
  maxPackageBytes = MAX_PACKAGE_BYTES
} = {}) {
  if (!isObject(organization) || !organization.org_id) {
    throw new TypeError("An organization identity is required for a portable dataset export.");
  }
  if (!isObject(workspace) || !workspace.workspace_id) {
    throw new TypeError("A workspace identity is required for a portable dataset export.");
  }
  if (!isObject(dataset) || !dataset.dataset_id || !dataset.name) {
    throw new TypeError("A saved dataset identity is required for a portable export.");
  }
  if (!Array.isArray(rows) || rows.length > DATASET_EXPORT_MAX_RECORDS) {
    throw new RangeError("The portable export must contain no more than 50,000 dataset records.");
  }
  if (!Array.isArray(importBatches) || !Array.isArray(sourceConnections) || !Array.isArray(metricDefinitions)) {
    throw new TypeError("Dataset provenance collections must be arrays.");
  }
  if (!Number.isSafeInteger(maxPackageBytes) || maxPackageBytes < 1 || maxPackageBytes > MAX_PACKAGE_BYTES) {
    throw new RangeError("maxPackageBytes must be a whole number from 1 to 100 MB.");
  }

  const recordIds = new Set();
  const records = rows.map((row, index) => {
    if (!isObject(row)) throw new TypeError("Dataset record " + (index + 1) + " must be an object.");
    const recordId = String(row.record_id ?? "");
    if (!recordId || recordIds.has(recordId)) {
      throw new TypeError("Dataset records must have unique, non-empty record IDs.");
    }
    recordIds.add(recordId);
    return projectFields(row, DATASET_EXPORT_FIELDS);
  }).sort((a, b) => String(a.record_id).localeCompare(String(b.record_id)));

  const body = {
    schema_version: DATASET_EXPORT_SCHEMA,
    exported_at: String(exportedAt),
    record_order: "record_id_ascending",
    record_count: records.length,
    organization: projectFields(organization, ["org_id", "name"]),
    workspace: projectFields(workspace, ["workspace_id", "name", "timezone"]),
    dataset: projectFields(dataset, [
      "dataset_id", "name", "dataset_kind", "status", "client_id",
      "description", "created_at", "updated_at"
    ]),
    client: client ? projectFields(client, ["client_id", "name", "industry", "region"]) : null,
    import_batches: importBatches.map(item => projectFields(item, IMPORT_FIELDS))
      .sort((a, b) => String(a.import_id).localeCompare(String(b.import_id))),
    source_connections: sourceConnections.map(item => projectFields(item, SOURCE_FIELDS))
      .sort((a, b) => String(a.source_connection_id).localeCompare(String(b.source_connection_id))),
    metric_definitions: metricDefinitions.map(item => projectFields(item, METRIC_FIELDS))
      .sort((a, b) => String(a.metric_key).localeCompare(String(b.metric_key))),
    records
  };

  const digest = await sha256(JSON.stringify(body), cryptoProvider);
  const pack = {
    ...body,
    integrity: {
      algorithm: "SHA-256",
      digest,
      digest_scope: "UTF-8 compact JSON of all package fields before the integrity object was appended"
    }
  };
  if (new TextEncoder().encode(JSON.stringify(pack)).byteLength > maxPackageBytes) {
    throw new RangeError("The portable dataset archive exceeds the 100 MB offline verification limit. Split the dataset into smaller datasets before exporting.");
  }
  return pack;
}

export async function verifyDatasetExportPackage(input, cryptoProvider = globalThis.crypto) {
  if (typeof input !== "string") throw new TypeError("Select a SIL dataset export JSON file.");
  if (new TextEncoder().encode(input).byteLength > MAX_PACKAGE_BYTES) {
    throw new RangeError("Dataset export files are limited to 100 MB.");
  }
  let pack;
  try {
    pack = JSON.parse(input);
  } catch {
    throw new TypeError("The dataset export is not valid JSON.");
  }
  if (!isObject(pack) || pack.schema_version !== DATASET_EXPORT_SCHEMA) {
    throw new TypeError("This file is not a supported SIL portable dataset export.");
  }
  if (!Array.isArray(pack.records) || !Number.isSafeInteger(pack.record_count) ||
      pack.record_count !== pack.records.length || pack.records.length > DATASET_EXPORT_MAX_RECORDS) {
    throw new TypeError("The dataset export record count is incomplete or invalid.");
  }
  if (!isObject(pack.integrity) || pack.integrity.algorithm !== "SHA-256" ||
      pack.integrity.digest_scope !== "UTF-8 compact JSON of all package fields before the integrity object was appended" ||
      typeof pack.integrity.digest !== "string" || !/^[a-f0-9]{64}$/.test(pack.integrity.digest)) {
    throw new TypeError("The dataset export is missing its supported SHA-256 integrity digest.");
  }
  if (!isObject(pack.organization) || !pack.organization.org_id ||
      !isObject(pack.workspace) || !pack.workspace.workspace_id ||
      !isObject(pack.dataset) || !pack.dataset.dataset_id) {
    throw new TypeError("The dataset export is missing its organization, workspace or dataset identity.");
  }
  const ids = new Set();
  for (const row of pack.records) {
    if (!isObject(row) || typeof row.record_id !== "string" || !row.record_id.trim() || ids.has(row.record_id)) {
      throw new TypeError("The dataset export contains an invalid or repeated record ID.");
    }
    ids.add(row.record_id);
  }

  const { integrity, ...body } = pack;
  const actualDigest = await sha256(JSON.stringify(body), cryptoProvider);
  if (actualDigest !== integrity.digest) {
    throw new Error("The dataset export checksum does not match. The file may have changed after export.");
  }
  return {
    pack,
    digest: actualDigest,
    recordCount: pack.records.length,
    datasetName: String(pack.dataset.name || "Unnamed dataset")
  };
}
