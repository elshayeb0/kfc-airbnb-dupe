import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeLiteralPattern, makeExcerpt, normalizeKeyword, normalizeRequiredText, normalizeTags } from '../dist/modules/community/post-rules.js';

test('BLG-08 tags are trimmed and lowercased; bad input is reported per field, never silently merged', () => {
  assert.deepEqual(normalizeTags(['  Beach ', 'Food']).tags, ['beach', 'food']);
  assert.equal(normalizeTags([]).problems.length, 0);
  assert.deepEqual(normalizeTags(['Beach', 'beach']).problems.map(problem => problem.field), ['tags.1']);
  assert.deepEqual(normalizeTags(['   ']).problems.map(problem => problem.code), ['empty']);
  assert.deepEqual(normalizeTags(['x'.repeat(31)]).problems.map(problem => problem.code), ['maxLength']);
  assert.deepEqual(normalizeTags(['a', 'b', 'c', 'd', 'e', 'f']).problems.map(problem => problem.code), ['maxSize']);
});

test('BLG-01 title and body are trimmed and blank values are rejected', () => {
  assert.deepEqual(normalizeRequiredText('title', '  Rome  '), { value: 'Rome', problem: null });
  assert.equal(normalizeRequiredText('body', '   ').problem.field, 'body');
});

test('BLG-09 keyword is trimmed, blank means no filter, and special characters are literal', () => {
  assert.equal(normalizeKeyword(undefined).keyword, null);
  assert.equal(normalizeKeyword('   ').keyword, null);
  assert.equal(normalizeKeyword('  Paris ').keyword, 'Paris');
  assert.equal(normalizeKeyword('x'.repeat(101)).problem.field, 'keyword');
  assert.equal(escapeLiteralPattern('a.b*c'), 'a\\.b\\*c');
  assert.equal(new RegExp(escapeLiteralPattern('a.c'), 'i').test('abc'), false);
  assert.equal(new RegExp(escapeLiteralPattern('A.C'), 'i').test('xa.cx'), true);
});

test('BLG-09 excerpt is the first 200 characters and never splits an emoji', () => {
  assert.equal(makeExcerpt('short'), 'short');
  assert.equal(makeExcerpt('x'.repeat(250)).length, 200);
  assert.equal(Array.from(makeExcerpt('😀'.repeat(250))).length, 200);
});