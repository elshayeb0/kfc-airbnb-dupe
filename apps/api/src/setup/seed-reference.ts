import { resolve } from 'node:path';
import { openSetupConnection, reportSetupFailure } from './context';
import { assertSetupReady } from './model-registry';
import { seedReferenceData } from './reference-seed';
async function main(): Promise<void> {
  const connection = await openSetupConnection();
  try { await assertSetupReady(connection); await seedReferenceData(connection, resolve(__dirname, '../../../../docs/requirements/reference-data.json')); console.log('Source reference seed completed without resetting application data'); }
  finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
