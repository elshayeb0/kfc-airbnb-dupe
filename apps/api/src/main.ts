import { existsSync } from 'node:fs';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { assertFlightModificationIndexesReady, assertSetupReady } from './setup/model-registry';
import { Logger } from '@nestjs/common';
import { createApplication } from './bootstrap';
import { ConfigurationError, isFlightModificationEnabled, readConfig } from './platform/config';
async function main(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = readConfig(process.env);
  const app = await createApplication(config);
  try {
    if (config.database) {
      const connection = app.get<Connection>(getConnectionToken());
      await assertSetupReady(connection);
      if (isFlightModificationEnabled(config)) await assertFlightModificationIndexesReady(connection);
    }
    await app.listen(config.port, 'localhost');
  } catch (error: unknown) { await app.close(); throw error; }
  Logger.log({ event: 'api_started', port: config.port, databaseEnabled: config.database !== null });
}
void main().catch((error: unknown): void => {
  Logger.error({ event: 'startup_failed', errorType: error instanceof Error ? error.name : 'UnknownError', message: error instanceof ConfigurationError ? error.message : 'Check runtime and database configuration; external credential values are never printed' });
  process.exitCode = 1;
});
