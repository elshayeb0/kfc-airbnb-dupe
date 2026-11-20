import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';

const env = { NODE_ENV: 'test', API_PORT: '0', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'false' };
test('standalone bootstrap exposes honest health and Swagger, while rejecting hostile mutations', async () => {
  const app = await createApplication(readConfig(env));
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl();
    const live = await fetch(`${base}/api/health/live`);
    assert.equal(live.status, 200);
    assert.equal((await live.json()).database, 'disabled');
    assert.equal((await fetch(`${base}/api/health/ready`)).status, 503);
    const spec = await (await fetch(`${base}/api/openapi.json`)).json();
    assert.ok(spec.paths['/api/health/live']);
    assert.equal((await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: 'https://hostile.example' } })).status, 403);
    const unconfiguredWebhook = await fetch(`${base}/api/payments/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(unconfiguredWebhook.status, 503);
    assert.equal((await unconfiguredWebhook.json()).code, 'STRIPE_WEBHOOK_UNAVAILABLE');
    const missing = await fetch(`${base}/api/missing`);
    assert.equal(missing.status, 404);
    const error = await missing.json();
    assert.equal(error.code, 'HTTP_404');
    assert.equal(typeof error.requestId, 'string');
  } finally { await app.close(); }
});
test('invalid bootstrap settings and unsafe production origins fail explicitly', () => {
  assert.throws(() => readConfig({ ...env, API_PORT: 'not-a-port' }), /API_PORT/);
  assert.throws(() => readConfig({ ...env, NODE_ENV: 'production', API_PORT: '4000' }), /HTTPS/);
  assert.throws(() => readConfig({ ...env, DATABASE_ENABLED: 'true' }), /MONGODB_URI/);
  assert.throws(() => readConfig({ ...env, NODE_ENV: 'development', API_PORT: '4000', DATABASE_ENABLED: 'true', MONGODB_URI: 'mongodb://localhost', DATABASE_NAME: 'giu_airbnb_test_reserved', APP_DATABASE_NAME: 'giu_airbnb_dev' }), /reserved/);
});

test('Milestone 1 Swagger exposes every mandatory course API operation', async () => {
  const inventory = JSON.parse(readFileSync(new URL('../../../docs/requirements/api-inventory.json', import.meta.url), 'utf8'));
  const normalize = path => path.replace(/:[^/]+|\{[^}]+\}/g, '{}');
  const database = await startTestDatabase();
  let app;
  try {
    app = await createApplication(readConfig(testEnvironment(database)));
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    assert.equal((await fetch(`${base}/api/docs`)).status, 200);
    const spec = await (await fetch(`${base}/api/openapi.json`)).json();
    const routes = new Set(Object.entries(spec.paths).flatMap(([path, operations]) =>
      Object.keys(operations).map(method => `${method.toUpperCase()} ${normalize(path)}`)));
    const mandatory = inventory.operations.filter(operation => !operation.optional);
    assert.ok(mandatory.length > 0);
    const missing = mandatory.filter(({ method, path }) => !routes.has(`${method} ${normalize(path)}`));
    assert.deepEqual(missing.map(({ method, path }) => `${method} ${path}`), []);
  } finally {
    if (app) await app.close();
    await database.server.stop();
  }
});
