import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfigurationError, readConfig } from '../dist/platform/config.js';

const base = { NODE_ENV: 'test', API_PORT: '0', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'false' };

test('PAY-01 configuration accepts only Stripe test-mode secret keys and never requires one', () => {
  assert.equal(readConfig(base).stripeSecretKey, null);
  assert.equal(readConfig({ ...base, STRIPE_SECRET_KEY: '  ' }).stripeSecretKey, null);
  assert.equal(readConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_isolatedPlaceholderKey000' }).stripeSecretKey, 'sk_test_isolatedPlaceholderKey000');
  for (const rejected of ['sk_live_isolatedPlaceholder', 'rk_test_isolatedPlaceholder', 'pk_test_isolatedPlaceholder', 'sk_test_', 'sk_test_has space']) {
    assert.throws(() => readConfig({ ...base, STRIPE_SECRET_KEY: rejected }), error => error instanceof ConfigurationError && /test-mode secret key/.test(error.message)
      && !/isolatedPlaceholder|has space/.test(error.message), 'the error explains the rule without echoing the submitted value');
  }
});
