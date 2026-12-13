import test from 'node:test';
import assert from 'node:assert/strict';

import {
  safeReturnDestination,
} from '../dist/modules/accounts/external-auth/return-destination.js';

test('Permitted application destinations are preserved', () => {
  for (const destination of [
    '/flights',
    '/flights/bookings',
    '/hotels/search?city=Cairo',
    '/checkout?booking=123#payment',
    '/itineraries',
    '/posts/example',
    '/admin',
    '/notifications',
    '/notifications?page=2#unread',
  ]) {
    assert.equal(
      safeReturnDestination(destination),
      destination,
    );
  }
});

test('External destinations are rejected', () => {
  for (const destination of [
    'https://example.invalid',
    '//example.invalid',
    '/\\example.invalid',
    'javascript:void(0)',
  ]) {
    assert.equal(safeReturnDestination(destination), null);
  }
});

test('Non-allowlisted routes are rejected', () => {
  for (const destination of [
    '/',
    '/account',
    '/api/auth/logout',
    '/flightsevil',
    '/notificationsevil',
    '/hotels/../account',
  ]) {
    assert.equal(safeReturnDestination(destination), null);
  }
});

test('Malformed and ambiguous destinations fail closed', () => {
  for (const destination of [
    null,
    undefined,
    123,
    [],
    {},
    '',
    '/flights/\n',
    '/flights/%5c',
    '/hotels/%2f',
    '/notifications/%5c',
    '/hotels/' + 'a'.repeat(2048),
  ]) {
    assert.equal(safeReturnDestination(destination), null);
  }
});
