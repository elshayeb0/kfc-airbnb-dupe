import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { readConfig } from '../dist/platform/config.js';
import { UserSchema } from '../dist/modules/accounts/persistence/user.schema.js';
import { ExternalIdentitySchema } from '../dist/modules/accounts/persistence/external-identity.schema.js';
import { OAuthTransactionSchema } from '../dist/modules/accounts/persistence/oauth-transaction.schema.js';

const base = {
  NODE_ENV: 'development',
  API_PORT: '4001',
  API_ORIGIN: 'http://localhost:4001',
  WEB_ORIGIN: 'http://localhost:3002',
  DATABASE_ENABLED: 'true',
  DATABASE_NAME: 'giu_airbnb_auth_dev',
  MONGODB_URI: 'mongodb://localhost:27017',
  AUTH_SECRET: 'x'.repeat(48),
};

const enabled = {
  ...base,
  GOOGLE_AUTH_ENABLED: 'true',
  GOOGLE_CLIENT_ID: '123-test.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-secret-not-real',
};

test('Google authentication is disabled by default', () => {
  assert.equal(readConfig(base).googleAuth.enabled, false);
});

test('Disabled Google authentication ignores credentials', () => {
  const config = readConfig({
    ...base,
    GOOGLE_CLIENT_ID: 'invalid',
    GOOGLE_CLIENT_SECRET: 'invalid',
  });
  assert.equal(config.googleAuth.enabled, false);
  assert.equal(config.googleAuth.clientSecret, null);
});

test('Google configuration rejects invalid feature flags', () => {
  assert.throws(
    () => readConfig({ ...base, GOOGLE_AUTH_ENABLED: 'yes' }),
    /GOOGLE_AUTH_ENABLED/,
  );
});

test('Google authentication requires credentials', () => {
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    assert.throws(
      () => readConfig({ ...enabled, [key]: '' }),
      new RegExp(key),
    );
  }
});

test('Google authentication rejects invalid client ID', () => {
  assert.throws(
    () => readConfig({ ...enabled, GOOGLE_CLIENT_ID: 'invalid' }),
    /GOOGLE_CLIENT_ID/,
  );
});

test('Google authentication requires database', () => {
  assert.throws(
    () => readConfig({ ...enabled, DATABASE_ENABLED: 'false' }),
    /GOOGLE_AUTH_ENABLED requires/,
  );
});

test('Google callback derives from trusted web origin', () => {
  assert.equal(
    readConfig(enabled).googleAuth.redirectUri,
    'http://localhost:3002/api/auth/google/callback',
  );
});

test('Google callback follows future web origin changes', () => {
  assert.equal(
    readConfig({ ...enabled, WEB_ORIGIN: 'http://localhost:3000' }).googleAuth.redirectUri,
    'http://localhost:3000/api/auth/google/callback',
  );
});

const User = mongoose.model('ModernAuthUserTest', UserSchema);

function traveller(overrides = {}) {
  const now = new Date();

  return {
    name: 'Test Traveller',
    email: 'traveller@example.com',
    emailNormalized: 'traveller@example.com',
    passwordHash: 'test-schema-value',
    phone: null,
    preferredCurrency: 'USD',
    role: 'RegisteredUser',
    status: 'Active',
    moderatorAssignment: null,
    registrationConsent: {
      acceptedAt: now,
      termsVersion: 'test',
      privacyVersion: 'test',
    },
    mustChangePassword: false,
    failedLoginCount: 0,
    lockedUntil: null,
    emailVerifiedAt: null,
    eligibilityEpoch: 0,
    eligibilityChangedAt: now,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('Existing password-based traveller remains valid', async () => {
  await new User(traveller()).validate();
});

test('Explicitly passwordless traveller passes local schema validation', async () => {
  await new User(traveller({ passwordHash: null })).validate();
});

test('Missing password cannot silently become passwordless', async () => {
  const record = traveller();
  delete record.passwordHash;

  await assert.rejects(
    new User(record).validate(),
    /passwordHash/,
  );
});

test('Empty password hash is rejected', async () => {
  await assert.rejects(
    new User(traveller({ passwordHash: '' })).validate(),
    /passwordHash/,
  );
});

test('Administrator cannot be passwordless', async () => {
  await assert.rejects(
    new User(traveller({
      role: 'Administrator',
      registrationConsent: null,
      passwordHash: null,
    })).validate(),
    /passwordHash/,
  );
});

test('Moderators cannot be passwordless', async () => {
  for (const [role, kind] of [
    ['AirlineModerator', 'Airline'],
    ['HotelModerator', 'Hotel'],
  ]) {
    await assert.rejects(
      new User(traveller({
        role,
        registrationConsent: null,
        moderatorAssignment: {
          kind,
          providerId: new mongoose.Types.ObjectId(),
        },
        passwordHash: null,
      })).validate(),
      /passwordHash/,
    );
  }
});

test('Mandatory password change requires a password', async () => {
  await assert.rejects(
    new User(traveller({
      passwordHash: null,
      mustChangePassword: true,
    })).validate(),
    /passwordHash/,
  );
});

test('External identities enforce a unique provider subject index', () => {
  assert.ok(ExternalIdentitySchema.indexes().some(
    ([keys, options]) =>
      keys.provider === 1 &&
      keys.providerSubject === 1 &&
      options.unique === true,
  ));
});

test('OAuth transaction state has a unique index', () => {
  assert.ok(OAuthTransactionSchema.indexes().some(
    ([keys, options]) =>
      keys.stateDigest === 1 &&
      options.unique === true,
  ));
});

test('OAuth transaction expiry has a TTL index', () => {
  assert.ok(OAuthTransactionSchema.indexes().some(
    ([keys, options]) =>
      keys.expiresAt === 1 &&
      options.expireAfterSeconds === 0,
  ));
});

test('Sensitive OAuth transaction values are excluded by default', () => {
  for (const field of [
    'stateDigest',
    'browserBindingDigest',
    'nonceDigest',
    'codeVerifier',
  ]) {
    assert.equal(OAuthTransactionSchema.path(field).options.select, false);
  }
});
