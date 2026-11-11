import { openSetupConnection, reportSetupFailure } from './context';
import { setupCollections } from './model-registry';
import { inspectFoundationMigration } from './migration';
import { ConfigurationError } from '../platform/config';
async function main(): Promise<void> {
  const connection = await openSetupConnection();
  try {
    const report = await inspectFoundationMigration(connection, new Date());
    if (report.issues.length > 0 || report.plannedRecords > 0) throw new ConfigurationError('Database adoption is required; run npm run db:preflight, resolve reported issues, then npm run db:migrate');
    await setupCollections(connection);
    console.log('Explicit collection validation and additive index setup completed');
  }
  finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
