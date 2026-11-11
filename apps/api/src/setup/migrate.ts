import { Logger } from '@nestjs/common';
import { openSetupConnection, reportSetupFailure } from './context';
import { migrateFoundation } from './migration';

async function main(): Promise<void> {
  const connection = await openSetupConnection();
  try { Logger.log({ event: 'database_migration_completed', ...await migrateFoundation(connection, new Date()) }); }
  finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
