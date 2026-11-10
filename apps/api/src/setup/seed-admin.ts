import { existsSync } from 'node:fs';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { createApplication } from '../bootstrap';
import { ConfigurationError, readConfig } from '../platform/config';
import { AccountsService } from '../modules/accounts/accounts.service';
import { assertSetupReady } from './model-registry';
import { reportSetupFailure } from './context';
async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const email: string | undefined = process.env.ADMIN_EMAIL;
  const password: string | undefined = process.env.ADMIN_PASSWORD;
  if (!email || !password) throw new ConfigurationError('Configure ADMIN_EMAIL and ADMIN_PASSWORD locally before the explicit admin seed');
  const config = readConfig(process.env);
  if (!config.database) throw new ConfigurationError('Admin seed requires DATABASE_ENABLED=true and configured Atlas');
  const app = await createApplication(config);
  try {
    await assertSetupReady(app.get<Connection>(getConnectionToken()));
    await app.get(AccountsService).seedAdministrator(email, password);
    console.log('Admin seed completed; no credentials printed and existing password preserved');
  } finally { await app.close(); }
}
void main().catch(reportSetupFailure);
