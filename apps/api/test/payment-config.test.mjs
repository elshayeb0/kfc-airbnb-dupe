import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfigurationError, isFlightModificationEnabled, readConfig } from '../dist/platform/config.js';

const base = { NODE_ENV: 'test', API_PORT: '0', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'false' };

test('PAY-01 configuration accepts only Stripe test-mode secret keys and never requires one', () => {
  assert.equal(readConfig(base).stripeSecretKey, null);
  assert.equal(readConfig({ ...base, STRIPE_SECRET_KEY: '  ' }).stripeSecretKey, null);
  assert.equal(readConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_fakeKey01' }).stripeSecretKey, 'sk_test_fakeKey01');
  for (const rejected of ['sk_live_fakeKey01', 'rk_test_fakeKey01', 'pk_test_fakeKey01', 'sk_test_', 'sk_test_has space']) {
    assert.throws(() => readConfig({ ...base, STRIPE_SECRET_KEY: rejected }), error => error instanceof ConfigurationError && /test-mode secret key/.test(error.message)
      && !/fakeKey01|has space/.test(error.message), 'the error explains the rule without echoing the submitted value');
  }
});


test('FLT-27 deployment activation is opt-in, provider-configured, non-test and separate from isolated acceptance', () => {
  const deployment = { NODE_ENV: 'production', API_PORT: '4000', API_ORIGIN: 'https://aero.example', WEB_ORIGIN: 'https://aero.example',
    DATABASE_ENABLED: 'true', DATABASE_NAME: 'aero_eval_egp_activation', MONGODB_URI: 'mongodb://127.0.0.1:27017',
    AUTH_SECRET: 'isolated-activation-config-only-secret', STRIPE_SECRET_KEY: 'sk_test_fakeKey01', STRIPE_WEBHOOK_SECRET: 'whsec_fakeSecret01' };
  assert.equal(isFlightModificationEnabled(readConfig(deployment)), false);
  assert.equal(isFlightModificationEnabled(readConfig({ ...deployment, FLT27_ENABLED: 'true' })), true);
  assert.equal(isFlightModificationEnabled(readConfig({ ...deployment, NODE_ENV: 'development', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', FLT27_ENABLED: 'true' })), true);
  for (const patch of [{ FLT27_ENABLED: 'yes' }, { FLT27_ENABLED: 'true', DATABASE_ENABLED: 'false', NODE_ENV: 'development', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000' },
    { FLT27_ENABLED: 'true', STRIPE_SECRET_KEY: '' }, { FLT27_ENABLED: 'true', STRIPE_WEBHOOK_SECRET: '' },
    { FLT27_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_live_fakeKey01' }, { FLT27_ENABLED: 'true', FLT27_ISOLATED_ACCEPTANCE_ENABLED: 'true' }]) {
    assert.throws(() => readConfig({ ...deployment, ...patch }), ConfigurationError);
  }
  const testDatabase = { ...deployment, NODE_ENV: 'test', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000',
    DATABASE_NAME: 'giu_airbnb_test_activation', TEST_DATABASE_NAME: 'giu_airbnb_test_activation', APP_DATABASE_NAME: 'giu_airbnb_dev' };
  assert.equal(isFlightModificationEnabled(readConfig({ ...testDatabase, FLT27_ISOLATED_ACCEPTANCE_ENABLED: 'true' })), true);
  assert.throws(() => readConfig({ ...testDatabase, FLT27_ENABLED: 'true' }), ConfigurationError);
  assert.throws(() => readConfig({ ...testDatabase, FLT27_ENABLED: 'true', FLT27_ISOLATED_ACCEPTANCE_ENABLED: 'true' }), ConfigurationError);
  assert.throws(() => isFlightModificationEnabled({ ...readConfig(deployment), flightModificationAcceptance: true }), ConfigurationError);
  assert.throws(() => isFlightModificationEnabled({ ...readConfig(base), flightModificationRuntimeEnabled: true }), ConfigurationError);
});
