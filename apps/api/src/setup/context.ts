import { existsSync } from 'node:fs';
import { Connection, createConnection } from 'mongoose';
import { Logger } from '@nestjs/common';
import { ConfigurationError, readConfig } from '../platform/config';
import { assertEvaluationIdentityReady, readEvaluationIdentity } from './evaluation/identity';

export async function openSetupConnection(initializationTarget?: string): Promise<Connection> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = readConfig(process.env);
  if (!config.database) {
    throw new ConfigurationError('Set DATABASE_ENABLED=true and configure Atlas before database setup');
  }

  if (initializationTarget !== undefined && (config.environment === 'test' || initializationTarget !== config.database.name)) throw new ConfigurationError('Identity initialization requires explicit confirmation of the configured non-test EGP database name');
  const expected = config.environment === 'test' ? null : readEvaluationIdentity(config.database.name, process.env);
  for (let attempt: number = 1; attempt <= 2; attempt += 1) {
    const connection = createConnection(config.database.uri, {
      dbName: config.database.name,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 5000,
    });

    try {
      await connection.asPromise();
      if (expected && initializationTarget === undefined) await assertEvaluationIdentityReady(connection, expected);
      return connection;
    } catch (error: unknown) {
      await connection.close();

      if (
        !(error instanceof Error) ||
        !['MongoServerSelectionError', 'MongooseServerSelectionError', 'MongoNetworkError'].includes(error.name)
      ) {
        throw error;
      }

      Logger.warn({
        event: 'setup_connection_retry',
        database: config.database.name,
        attempt,
        errorType: error.name,
      });

      if (attempt === 2) {
        throw new ConfigurationError(
          'Database connection failed after two attempts; check Atlas network access, credentials and database name',
        );
      }

      await new Promise<void>((resolve): void => {
        setTimeout(resolve, 500);
      });
    }
  }

  throw new Error('Database connection retry loop exhausted');
}

type SetupFailureDetails = {
  databaseErrorCode: number | null;
  databaseErrorCodeName: string | null;
  nestedErrorType: string | null;
  databaseErrorMessage: string | null;
};

function setupFailureDetails(error: unknown): SetupFailureDetails {
  const direct: Readonly<Record<string, unknown>> | null =
    error !== null && typeof error === 'object'
      ? (error as Readonly<Record<string, unknown>>)
      : null;

  const cause: unknown = direct?.['cause'];
  const nested: Readonly<Record<string, unknown>> | null =
    cause !== null && typeof cause === 'object'
      ? (cause as Readonly<Record<string, unknown>>)
      : null;

  const directCode: unknown = direct?.['code'];
  const nestedCode: unknown = nested?.['code'];
  const directCodeName: unknown = direct?.['codeName'];
  const nestedCodeName: unknown = nested?.['codeName'];

  return {
    databaseErrorCode:
      typeof directCode === 'number'
        ? directCode
        : typeof nestedCode === 'number'
          ? nestedCode
          : null,
    databaseErrorCodeName:
      typeof directCodeName === 'string'
        ? directCodeName
        : typeof nestedCodeName === 'string'
          ? nestedCodeName
          : null,
    nestedErrorType: cause instanceof Error ? cause.name : null,
    databaseErrorMessage: safeSetupErrorMessage(error),
  };
}

function safeSetupErrorMessage(error: unknown): string | null {
  if (!(error instanceof Error)) return null;

  return error.message
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'`]+/gi, '[MongoDB URI redacted]')
    .replace(/((?:password|passwd|pwd)\s*[=:]\s*)[^\s&,]+/gi, '$1[redacted]')
    .slice(0, 500);
}

export function reportSetupFailure(error: unknown): void {
  Logger.error({
    event: 'setup_failed',
    errorType: error instanceof Error ? error.name : 'UnknownError',
    message:
      error instanceof ConfigurationError
        ? error.message
        : 'Setup failed; check target configuration, existing indexes and source/schema validation',
    ...setupFailureDetails(error),
  });
  process.exitCode = 1;
}