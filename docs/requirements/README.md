# Readable course-source snapshots

- `requirements.json`: 104 mandatory and 11 bonus requirement records, retaining worksheet/row provenance, actor text, dependency IDs, and official complexity.
- `api-inventory.json`: the 119 method/path entries in PDF sections 8.1-8.9; 110 mandatory and nine optional. This is expected coverage, not a finalized route contract or a complete list of supporting endpoints.
- `reference-data.json`: original field names and values for the eight airports, attractions, cities, and countries.

Each file names its original source and SHA-256 hash. The workbook/PDF remain authoritative. These are generated reading aids for task-focused AI/human lookup; do not edit descriptions or records here to change requirements. When an original source changes, regenerate its snapshot, review the difference, and update affected contracts/issues.

The requirement dependency column describes functional relationships and contains cycles. It is not an executable blocking-issue graph. See [the project dependency rules](../PROJECT_PLAN.md#issue-readiness-and-dependency-rules).

Run `node tools/check-project-plan.mjs` from the repository root to detect source drift, inconsistent identifiers, invalid API references, and broken local documentation targets.
