import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

export async function startTestDatabase() {
  const binary = process.env.MONGOMS_SYSTEM_BINARY
    ? { version: '8.0.38', systemBinary: process.env.MONGOMS_SYSTEM_BINARY }
    : { version: '8.0.38' };
  const server = await MongoMemoryReplSet.create({ binary, replSet: { count: 1 } });
  return { server, uri: server.getUri(), databaseName: `giu_airbnb_test_${randomUUID().replaceAll('-', '')}` };
}

/**
 * Spread after inherited process.env in isolated browser runs, so provider credentials exported in a developer's
 * terminal can never switch on the identity email, Stripe or FX integrations. The API reads an empty value as unset.
 */
export const isolatedProviderEnvironment = {
  BONUS_IDENTITY_ENABLED: 'false', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', FX_RATES_API_KEY: '',
};

export function testEnvironment(database) {
  return {
    NODE_ENV: 'test', API_PORT: '0', API_ORIGIN: 'http://localhost:4000',
    WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'true',
    MONGODB_URI: database.uri, DATABASE_NAME: database.databaseName,
    APP_DATABASE_NAME: 'giu_airbnb_dev', TEST_DATABASE_NAME: database.databaseName,
    AUTH_SECRET: 'isolated-test-secret-with-more-than-thirty-two-characters',
  };
}
