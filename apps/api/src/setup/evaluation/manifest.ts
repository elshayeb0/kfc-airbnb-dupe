import { createHash } from 'node:crypto';

export interface EvaluationSeedRow {
  readonly row: number;
  readonly id: string;
  readonly group: string;
  readonly entity: string;
  readonly requiredData: string;
  readonly scenarios: string;
  readonly reset: string;
}
export interface EvaluationManifest {
  readonly schemaVersion: 1;
  readonly sourceFile: 'M2_SEED_DATA.xlsx';
  readonly sourceSha256: string;
  readonly sheet: 'Seed List';
  readonly rows: readonly EvaluationSeedRow[];
}

function fields(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Evaluation manifest must contain objects');
  return value as Readonly<Record<string, unknown>>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new TypeError('Evaluation manifest text must be nonempty');
  return value;
}

/** GEN-12, PAY-04: preserve all 81 official seed rows; reject missing, duplicate or reordered provenance. */
export function parseEvaluationManifest(value: unknown): EvaluationManifest {
  const root: Readonly<Record<string, unknown>> = fields(value);
  if (root['schemaVersion'] !== 1 || root['sourceFile'] !== 'M2_SEED_DATA.xlsx' || root['sheet'] !== 'Seed List') throw new TypeError('Unsupported evaluation manifest provenance');
  const sourceSha256: string = text(root['sourceSha256']);
  if (!/^[a-f0-9]{64}$/.test(sourceSha256)) throw new TypeError('Evaluation workbook SHA256 is invalid');
  const input: unknown = root['rows'];
  if (!Array.isArray(input) || input.length !== 81) throw new TypeError('Evaluation manifest must contain every Seed List row 5 through 85');
  const rows: EvaluationSeedRow[] = input.map((value: unknown, index: number): EvaluationSeedRow => {
    const row: Readonly<Record<string, unknown>> = fields(value);
    if (row['row'] !== index + 5) throw new TypeError('Evaluation manifest workbook rows must be ordered and complete');
    return { row: index + 5, id: text(row['id']), group: text(row['group']), entity: text(row['entity']), requiredData: text(row['requiredData']), scenarios: text(row['scenarios']), reset: text(row['reset']) };
  });
  if (new Set(rows.map((row: EvaluationSeedRow): string => row.id)).size !== rows.length) throw new TypeError('Evaluation manifest has duplicate seed IDs');
  return { schemaVersion: 1, sourceFile: 'M2_SEED_DATA.xlsx', sourceSha256, sheet: 'Seed List', rows };
}

/** Stable identity for date-independent fixture requirements; no credentials or application records are included. */
export function evaluationManifestHash(manifest: EvaluationManifest): string {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}
