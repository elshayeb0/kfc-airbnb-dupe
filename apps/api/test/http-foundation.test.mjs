import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { getConnectionToken } from '@nestjs/mongoose';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { IsArray, IsString, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { createApplication } from '../dist/bootstrap.js';
import { readConfig } from '../dist/platform/config.js';
import { startTestDatabase, testEnvironment } from './helpers.mjs';
import { setupCollections } from '../dist/setup/model-registry.js';
import { correlate, createRequestValidationPipe, HttpErrorFilter } from '../dist/platform/http.js';
import { verifyStripeSignature } from '../dist/platform/stripe-signature.js';

const origin = 'http://localhost:3000';
const secret = 'whsec_isolated_signature_test_secret';
const env = { NODE_ENV: 'test', API_PORT: '0', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: origin, DATABASE_ENABLED: 'false', STRIPE_WEBHOOK_SECRET: secret };
function signed(body, timestamp) { return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex')}`; }

test('webhook origin exception accepts only exact-route fresh raw-body signatures and exposes no fake settlement route', async () => {
  const app = await createApplication(readConfig(env));
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl();
    const body = '{ "id": "evt_http_test", "data": {} }';
    const timestamp = Math.floor(Date.now() / 1000);
    const request = (path, payload, signature) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(signature ? { 'Stripe-Signature': signature } : {}) }, body: payload });
    assert.equal((await request('/api/payments/webhook', body, null)).status, 400);
    assert.equal((await request('/api/payments/webhook', body, signed(body, timestamp))).status, 404);
    assert.equal((await request('/api/payments/webhook', JSON.stringify(JSON.parse(body)), signed(body, timestamp))).status, 400);
    assert.equal((await request('/api/payments/webhook', body, signed(body, timestamp - 301))).status, 400);
    assert.equal((await request('/api/payments/webhook', body, signed(body, timestamp + 600))).status, 400);
    assert.equal((await request('/api/payments/webhook', body, `t=${timestamp},${signed(body, timestamp)}`)).status, 400);
    assert.equal((await request('/api/payments/webhook', body, `t=${timestamp},v1=${'a'.repeat(64)},v1=${signed(body, timestamp).split('v1=')[1]}`)).status, 404);
    assert.equal((await request('/api/payments/webhook/', body, signed(body, timestamp))).status, 403);
    assert.equal((await request('/api/auth/login', body, signed(body, timestamp))).status, 403);
    assert.equal((await fetch(`${base}/api/payments/webhook`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signed(body, timestamp) }, body })).status, 403);
    assert.equal((await fetch(`${base}/api/payments/webhook`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'Stripe-Signature': signed(body, timestamp) }, body })).status, 400);
    assert.doesNotThrow(() => verifyStripeSignature(Buffer.from(body), signed(body, 1_893_456_000), secret, 1_893_456_300));
    assert.throws(() => verifyStripeSignature(Buffer.from(body), signed(body, 1_893_456_000), secret, 1_893_456_301), /300 seconds/);
    assert.throws(() => verifyStripeSignature(Buffer.from(body), signed(body, 1_893_456_301), secret, 1_893_456_000), /300 seconds/);
  } finally { await app.close(); }
});

test('HTTP validation retains nested array paths and excludes submitted target values', async () => {
  class PassengerInput {}
  IsString()(PassengerInput.prototype, 'name');
  MinLength(3)(PassengerInput.prototype, 'name');
  class BookingInput {}
  IsArray()(BookingInput.prototype, 'passengers');
  ValidateNested({ each: true })(BookingInput.prototype, 'passengers');
  Type(() => PassengerInput)(BookingInput.prototype, 'passengers');
  class ValidationController { validate(_input) { return { accepted: true }; } }
  Controller('validation')(ValidationController);
  Post()(ValidationController.prototype, 'validate', Object.getOwnPropertyDescriptor(ValidationController.prototype, 'validate'));
  Body()(ValidationController.prototype, 'validate', 0);
  Reflect.defineMetadata('design:paramtypes', [BookingInput], ValidationController.prototype, 'validate');
  class ValidationModule {}
  Module({ controllers: [ValidationController] })(ValidationModule);
  const app = await NestFactory.create(ValidationModule, { logger: false });
  app.use(correlate);
  app.useGlobalPipes(createRequestValidationPipe());
  app.useGlobalFilters(new HttpErrorFilter());
  await app.listen(0, '127.0.0.1');
  try {
    const response = await fetch(`${await app.getUrl()}/validation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passengers: [{ name: 123456 }], extra: 'private-unsubmitted-value' }) });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.ok(body.fieldErrors.some(error => error.field === 'passengers.0.name' && error.code === 'isString'));
    assert.ok(body.fieldErrors.some(error => error.field === 'extra' && error.code === 'whitelistValidation'));
    assert.equal(JSON.stringify(body).includes('123456'), false);
    assert.equal(JSON.stringify(body).includes('private-unsubmitted-value'), false);
    assert.ok(body.fieldErrors.every(error => Object.keys(error).sort().join(',') === 'code,field,message'));
  } finally { await app.close(); }
});

test('registration validation and duplicate email return safe field errors while retaining legacy details', async () => {
  const database = await startTestDatabase();
  const app = await createApplication(readConfig(testEnvironment(database)));
  await setupCollections(app.get(getConnectionToken()));
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl();
    const post = body => fetch(`${base}/api/auth/register`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const response = await post({ name: 'Traveller', email: 'invalid-email', password: 'secret', consent: false });
    assert.equal(response.status, 400);
    const invalid = await response.json();
    assert.ok(Array.isArray(invalid.fieldErrors));
    assert.ok(invalid.fieldErrors.some(error => error.field === 'email' && error.code === 'isEmail'));
    assert.ok(invalid.fieldErrors.some(error => error.field === 'password' && error.code === 'minLength'));
    assert.ok(invalid.fieldErrors.some(error => error.field === 'consent' && error.code === 'equals'));
    assert.ok(invalid.details.every(message => typeof message === 'string'));
    assert.equal(JSON.stringify(invalid).includes('invalid-email'), false);
    assert.equal(JSON.stringify(invalid).includes('secret'), false);
    const user = { name: 'Traveller', email: 'field-errors@example.com', password: 'Travel12345', consent: true };
    assert.equal((await post(user)).status, 201);
    const duplicate = await post({ ...user, email: 'FIELD-ERRORS@example.com' });
    assert.equal(duplicate.status, 409);
    const conflict = await duplicate.json();
    assert.ok(conflict.fieldErrors.some(error => error.field === 'email' && error.code === 'unique'));
  } finally { await app.close(); await database.server.stop(); }
});
