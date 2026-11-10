import { openSetupConnection, reportSetupFailure } from './context';
import { setupCollections } from './model-registry';
async function main(): Promise<void> {
  const connection = await openSetupConnection();
  try { await setupCollections(connection); console.log('Explicit collection validation and additive index setup completed'); }
  finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
