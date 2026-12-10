import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

import {
  GoogleAuthProvider,
  GoogleIdentityError,
} from '../dist/modules/accounts/external-auth/google-auth.provider.js';

const config = {
  enabled: true,
  clientId: '123-test.apps.googleusercontent.com',
  clientSecret: 'synthetic-test-secret',
  redirectUri: 'http://localhost:3002/api/auth/google/callback',
};

const provider = new GoogleAuthProvider(config);

function request() {
  return {
    state: randomBytes(32).toString('base64url'),
    nonce: randomBytes(32).toString('base64url'),
    codeVerifier: randomBytes(32).toString('base64url'),
  };
}

test('Google authorization uses the expected HTTPS endpoint', () => {
  const url = new URL(provider.authorizationUrl(request()));

  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
});

test('Google authorization uses the configured client and callback', () => {
  const url = new URL(provider.authorizationUrl(request()));

  assert.equal(url.searchParams.get('client_id'), config.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
});

test('Google authorization requests only identity scopes', () => {
  const url = new URL(provider.authorizationUrl(request()));
  const scopes = url.searchParams.get('scope').split(' ').sort();

  assert.deepEqual(scopes, ['email', 'openid', 'profile']);
  assert.equal(url.searchParams.get('response_type'), 'code');
});

test('Google authorization preserves state and nonce', () => {
  const input = request();
  const url = new URL(provider.authorizationUrl(input));

  assert.equal(url.searchParams.get('state'), input.state);
  assert.equal(url.searchParams.get('nonce'), input.nonce);
});

test('Google authorization uses the correct PKCE S256 challenge', () => {
  const input = request();
  const url = new URL(provider.authorizationUrl(input));

  const expected = createHash('sha256')
    .update(input.codeVerifier)
    .digest('base64url');

  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), expected);
  assert.equal(url.searchParams.has('code_verifier'), false);
  assert.equal(url.searchParams.has('client_secret'), false);
});

test('Google authorization does not request offline access', () => {
  const url = new URL(provider.authorizationUrl(request()));

  assert.equal(url.searchParams.get('access_type'), 'online');
});

test('Google authorization rejects invalid transaction parameters', () => {
  for (const field of ['state', 'nonce', 'codeVerifier']) {
    assert.throws(
      () => provider.authorizationUrl({
        ...request(),
        [field]: 'invalid',
      }),
      GoogleIdentityError,
    );
  }
});

test('Google exchange rejects malformed callback inputs before network access', async () => {
  const input = {
    code: 'synthetic-code',
    codeVerifier: request().codeVerifier,
    nonceDigest: 'a'.repeat(64),
  };

  for (const field of ['code', 'codeVerifier', 'nonceDigest']) {
    await assert.rejects(
      provider.exchange({ ...input, [field]: '' }),
      GoogleIdentityError,
    );
  }
});
