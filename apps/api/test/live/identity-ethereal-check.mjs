// Live end-to-end check of ACC-02/ACC-07/GEN-01-B against a real SMTP test inbox (Ethereal). Not part of `npm test`.
// Usage (from apps/api, after `npm run build`): put SMTP_HOST/SMTP_PORT/SMTP_SECURE/SMTP_USER/SMTP_PASS/SMTP_FROM of a
// disposable Ethereal account in the ignored apps/api/.env, then run `node test/live/identity-ethereal-check.mjs`.
// It uses an isolated in-memory MongoDB and a fresh random EMAIL_PAYLOAD_KEY, never the shared database. It prints only
// Ethereal message preview URLs and step results; it never prints credentials or tokens.
import assert from 'node:assert/strict';
import { randomBytes, createDecipheriv } from 'node:crypto';
import { existsSync } from 'node:fs';
import { getConnectionToken } from '@nestjs/mongoose';
import nodemailer from 'nodemailer';
import { createApplication } from '../../dist/bootstrap.js';
import { readConfig } from '../../dist/platform/config.js';
import { EmailOutboxWorker } from '../../dist/modules/shared/email-outbox.worker.js';
import { startTestDatabase, testEnvironment } from '../helpers.mjs';

if (!existsSync('.env')) throw new Error('apps/api/.env with the Ethereal SMTP settings is required');
process.loadEnvFile('.env');
for (const name of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']) if (!process.env[name]) throw new Error(`${name} is missing from apps/api/.env`);

const ORIGIN = 'http://localhost:3000';
const key = randomBytes(32);
const database = await startTestDatabase();
const env = {
  ...testEnvironment(database), BONUS_IDENTITY_ENABLED: 'true', EMAIL_PAYLOAD_KEY: key.toString('base64'),
  SMTP_HOST: process.env.SMTP_HOST, SMTP_PORT: process.env.SMTP_PORT, SMTP_SECURE: process.env.SMTP_SECURE ?? 'false',
  SMTP_USER: process.env.SMTP_USER, SMTP_PASS: process.env.SMTP_PASS, SMTP_FROM: process.env.SMTP_FROM,
};
const app = await createApplication(readConfig(env));
await app.listen(0, '127.0.0.1');
const base = await app.getUrl();
const connection = app.get(getConnectionToken());
for (const model of Object.values(connection.models)) await model.createIndexes();
const worker = app.get(EmailOutboxWorker);
const outbox = connection.collection('emailOutbox');

async function call(method, path, body) {
  const response = await fetch(`${base}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
/** The script owns the payload key, so it may open the queued link before the worker scrubs it after sending. */
function queuedLink(row) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(row.payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.payload.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(row.payload.data, 'base64')), decipher.final()]).toString('utf8')).link;
}
async function sendNext(template) {
  const row = await outbox.findOne({ template, state: 'Pending' });
  assert.ok(row, `a queued ${template} email`);
  const link = queuedLink(row);
  const pass = await worker.runOnce(() => new Date(), 10);
  assert.equal(pass.sent, 1, `${template} email sent through SMTP`);
  const sent = await outbox.findOne({ _id: row._id });
  assert.equal(sent.payload, null, 'payload scrubbed after sending');
  return { token: new URL(link).searchParams.get('token'), previewUrl: nodemailer.getTestMessageUrl({ response: sent.providerResponse }) || '(no preview URL in the provider reply)' };
}

const results = [];
try {
  const email = process.env.SMTP_USER;
  const registered = await call('POST', '/auth/register', { name: 'Live Check', email, password: 'LiveCheck123', consent: true });
  assert.equal(registered.status, 201, 'register');
  const verification = await sendNext('EmailVerification');
  results.push({ step: 'verification email delivered', previewUrl: verification.previewUrl });
  assert.equal((await call('GET', `/auth/verify-email?token=${verification.token}`)).status, 200, 'verify');
  results.push({ step: 'email verified through the emailed link', ok: true });
  assert.equal((await call('POST', '/auth/forgot-password', { email })).status, 202, 'forgot');
  const reset = await sendNext('PasswordReset');
  results.push({ step: 'password reset email delivered', previewUrl: reset.previewUrl });
  assert.equal((await call('POST', '/auth/reset-password', { token: reset.token, newPassword: 'LiveReset456' })).status, 204, 'reset');
  assert.equal((await call('POST', '/auth/login', { email, password: 'LiveReset456' })).status, 200, 'login with the new password');
  results.push({ step: 'password reset through the emailed link, new password signs in', ok: true });
  console.log(JSON.stringify({ status: 'passed', results }, null, 2));
} finally {
  await app.close();
  await database.server.stop();
}
