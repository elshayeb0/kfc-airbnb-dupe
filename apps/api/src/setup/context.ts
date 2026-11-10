import { existsSync } from 'node:fs';
import { Connection, createConnection } from 'mongoose';
import { Logger } from '@nestjs/common';
import { ConfigurationError, readConfig } from '../platform/config';
export async function openSetupConnection(): Promise<Connection> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = readConfig(process.env);
  if (!config.database) throw new ConfigurationError('Set DATABASE_ENABLED=true and configure Atlas before database setup');
  for (let attempt: number = 1; attempt <= 2; attempt += 1) {
    const connection = createConnection(config.database.uri, { dbName: config.database.name, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 5000 });
    try { await connection.asPromise(); return connection; }
    catch (error: unknown) {
      await connection.close();
      if (!(error instanceof Error) || !['MongoServerSelectionError', 'MongooseServerSelectionError', 'MongoNetworkError'].includes(error.name)) throw error;
      Logger.warn({ event: 'setup_connection_retry', database: config.database.name, attempt, errorType: error.name });
      if (attempt === 2) throw new ConfigurationError('Database connection failed after two attempts; check Atlas network access, credentials and database name');
      await new Promise<void>((resolve): void => { setTimeout(resolve, 500); });
    }
  }
  throw new Error('Database connection retry loop exhausted');
}
export function reportSetupFailure(error: unknown): void {
  Logger.error({ event: 'setup_failed', errorType: error instanceof Error ? error.name : 'UnknownError', message: error instanceof ConfigurationError ? error.message : 'Setup failed; check target configuration, existing indexes and source/schema validation' });
  process.exitCode = 1;
}
