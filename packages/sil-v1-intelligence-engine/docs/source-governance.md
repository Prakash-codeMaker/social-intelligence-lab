# Source governance guardrails

- Collect only through documented, permitted, customer-authorized or licensed access.
- Store source identity, endpoint, terms or policy document, review date, collection time and retention rule.
- Stop collection when policy review expires, source permission is unclear or a source is on hold.
- Preserve distinctions between source observations, derived signals, analyst interpretations and validated outcomes.
- Keep personal data out of aggregate trend analysis unless a separately reviewed lawful basis and purpose explicitly permits processing.
- Enforce tenant boundaries and least-privilege access for customer data.
- Apply retention limits and deletion workflows to stored observations.
- Do not infer broad population sentiment, purchase intent or market size from self-selected public posts.
- Keep synthetic demo data separate from customer and production observations.

## Record and geographic metadata

Optional record-governance fields are rights_status, permitted_uses, license_reference and expires_at. rights_status accepts only authorized, restricted, research_only, customer_owned or expired. A blank rights_status defaults to authorized with a quality flag recording that the workspace uploader attested to authorization; this is not independent verification. A blank permitted_uses defaults to workspace_analysis only. Explicit permitted_uses values are separated with semicolons or pipes and may contain workspace_analysis, client_reporting or none. Client reporting is never inferred from a geography permission. A date-only expires_at is interpreted as 00:00 UTC at the start of that date. A record with an explicit expires_at at or before the evaluation time, or a non-empty malformed expiry, is withheld fail-closed. license_reference is a separate optional authorization/license reference and is not substituted by source_reference. Only rows whose raw_content_retained field is explicitly false are eligible; true, missing or malformed raw-content status is withheld fail-closed. Dataset CSV exports encode missing rights_status or raw_content_retained as the explicit value unknown, which the importer rejects until corrected. This prevents an export/import round trip from silently changing unknown rights to authorized or unknown retention to false.

Optional geographic context may be imported only when it is present in the customer's authorized export or licensed source. The accepted CSV fields are geo_country_code, geo_country_name, geo_admin1_name, geo_admin1_code, geo_locality_name, geo_latitude, geo_longitude, geo_precision, geo_source_type, geo_source_reference, geo_observed_at and geo_usage_permission.

- Do not geocode an entity name, brand name, account handle, customer address or other label to fill missing coordinates.
- Coordinates are WGS84 centroids only. The import validator accepts at most three decimal places and requires an explicit country_centroid, region_centroid or locality_centroid declaration.
- Every geographic record requires a two-letter country code, a supported source type (customer_export, platform_export or licensed_dataset), a source reference, a source observation date/time and an explicit usage permission.
- geo_usage_permission must be none, workspace_analysis or client_reporting. Missing permission does not authorize mapping. Client-report maps require both the geography permission and the record's permitted_uses to include client_reporting; restricted, expired and research-only rows are excluded. Independently, a record with expires_at at or before the map evaluation time is excluded; a non-empty invalid expires_at value is also excluded fail-closed. A missing expires_at does not itself grant permission or override any other eligibility check.
- Source-declared geography is not independently verified by SIL. A map marker is an aggregate centroid with record coverage, not an exact location, person, residence, post origin or proof of an entity's physical presence.
- Keep synthetic demo rows out of geographic views. Do not infer geographic coverage, population, audience size, demand or causation from sparse selected records.
- Geographic metadata is stored in the existing tenant-scoped sil.dataset_records.dimensions JSONB field under dimensions.geography, with schema version sil/geography/v1. The full dimensions object is bound into the Evidence Passport review snapshot so changes invalidate previous approval.


## Spreadsheet-safe dataset exports

- CSV export quotes every field and prefixes text values that begin with spreadsheet formula markers (=, +, - or @), including values preceded by ASCII whitespace/control characters. This is a defensive measure against spreadsheet formula execution when exported names or source references are opened in spreadsheet software.
- Finite numeric values and numeric text literals remain unchanged; formula-like text is intentionally prefixed with an apostrophe so spreadsheet software treats it as text.
