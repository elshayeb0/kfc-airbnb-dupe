import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import accountDtos from '../dist/modules/accounts/accounts.dto.js';

function errorsFor(type, value) {
  return validateSync(plainToInstance(type, value), { whitelist: true, forbidNonWhitelisted: true });
}

test('ACC-12/15/16 lifecycle action inputs require confirmation and reject extra fields', () => {
  const { ConfirmedActionDto, AccountStatusActionDto } = accountDtos;
  assert.equal(typeof ConfirmedActionDto, 'function');
  assert.equal(typeof AccountStatusActionDto, 'function');
  assert.equal(errorsFor(ConfirmedActionDto, { confirmed: true }).length, 0);
  assert.ok(errorsFor(ConfirmedActionDto, { confirmed: false }).length > 0);
  assert.ok(errorsFor(ConfirmedActionDto, { confirmed: true, status: 'Active' }).length > 0);
  assert.equal(errorsFor(AccountStatusActionDto, { confirmed: true, reason: 'Policy violation' }).length, 0);
  assert.ok(errorsFor(AccountStatusActionDto, { confirmed: true, reason: '' }).length > 0);
  assert.ok(errorsFor(AccountStatusActionDto, { confirmed: true }).length > 0);
});
