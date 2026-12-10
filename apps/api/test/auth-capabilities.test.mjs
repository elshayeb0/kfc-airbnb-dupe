import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AuthCapabilitiesController,
} from '../dist/modules/accounts/external-auth/auth-capabilities.controller.js';

test('Google capability is disabled when no provider is configured', () => {
  const controller = new AuthCapabilitiesController(null);

  assert.deepEqual(controller.getCapabilities(), {
    google: false,
  });
});

test('Google capability is enabled when a provider is configured', () => {
  const controller = new AuthCapabilitiesController({});

  assert.deepEqual(controller.getCapabilities(), {
    google: true,
  });
});

test('Public capabilities never expose provider credentials', () => {
  const controller = new AuthCapabilitiesController({
    clientId: 'synthetic-client',
    clientSecret: 'synthetic-secret',
    redirectUri: 'synthetic-callback',
  });

  const result = controller.getCapabilities();

  assert.deepEqual(Object.keys(result), ['google']);
  assert.equal(typeof result.google, 'boolean');

  const serialized = JSON.stringify(result);

  assert.equal(serialized.includes('synthetic-client'), false);
  assert.equal(serialized.includes('synthetic-secret'), false);
  assert.equal(serialized.includes('synthetic-callback'), false);
});
