import { Logger } from '@nestjs/common';
import { openSetupConnection, reportSetupFailure } from './context';
import { inspectFoundationMigration } from './migration';

async function main(): Promise<void> {
  const connection = await openSetupConnection();
  try {
    const report = await inspectFoundationMigration(connection, new Date());
    Logger.log({ event: 'database_preflight', ...report, mutationsPerformed: false });
    if (report.issues.length > 0) process.exitCode = 1;
  } finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
