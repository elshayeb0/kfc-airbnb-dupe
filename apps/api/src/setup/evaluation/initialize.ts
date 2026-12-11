import { ConfigurationError } from '../../platform/config';
import { openSetupConnection, reportSetupFailure } from '../context';
import { initializeEvaluationIdentity, readEvaluationIdentity } from './identity';
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--confirm' || !args[1]) throw new ConfigurationError('Use evaluation:identity:init -- --confirm EXACT_DATABASE_NAME only after owner approval and writer isolation');
  const connection = await openSetupConnection(args[1]);
  try {
    const expected = readEvaluationIdentity(connection.name, process.env);
    await initializeEvaluationIdentity(connection, expected);
    console.log('Evaluation identity verified; no business data seeded', JSON.stringify(expected));
  } finally { await connection.close(); }
}
void main().catch(reportSetupFailure);
