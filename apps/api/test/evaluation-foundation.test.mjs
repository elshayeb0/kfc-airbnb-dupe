import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluationDate } from '../dist/setup/evaluation/dates.js';
import { parseEvaluationManifest } from '../dist/setup/evaluation/manifest.js';
import { planEvaluation } from '../dist/setup/evaluation/plan.js';
import { assertEvaluationState, assertUnprotectedFinancialTarget, nextFinancialGeneration } from '../dist/setup/evaluation/target.js';
import { readConfig } from '../dist/platform/config.js';

const source = JSON.parse(readFileSync(new URL('../../../docs/requirements/evaluation-seed.json', import.meta.url), 'utf8'));
const reference = JSON.parse(readFileSync(new URL('../../../docs/requirements/reference-data.json', import.meta.url), 'utf8'));
const manifest = parseEvaluationManifest(source);
const plan = planEvaluation(manifest, reference, '2026-12-11', 'aero_eval_egp_course', 1);

test('GEN-12 evaluation plan preserves all 81 workbook rows and refuses absent official Luxor references', () => {
  assert.equal(plan.rows.length, 81);
  assert.deepEqual(plan.rows.map(row => row.row), Array.from({ length: 81 }, (_, index) => index + 5));
  assert.ok(plan.blockers.some(blocker => blocker.includes('Luxor')));
  assert.equal(plan.identity.currency, 'EGP');
  assert.equal(plan.externalOperations, 'None');
  const seen = new Set();
  const ids = new Set(plan.rows.map(row => row.id));
  for (const stage of plan.preparation) {
    assert.ok(stage.dependsOn.every(id => seen.has(id)), 'preparation dependencies must precede their stage');
    assert.ok(stage.seedIds.every(id => ids.has(id)), 'stage IDs must come from the official workbook');
    seen.add(stage.id);
  }
  assert.deepEqual([...new Set(plan.preparation.flatMap(stage => stage.seedIds))].sort(), [...ids].sort());
  assert.deepEqual(plan.justInTime, ['U4', 'S1', 'HOLD-F5']);
  assert.throws(() => parseEvaluationManifest({ ...source, rows: source.rows.slice(1) }), /every Seed List/);
  assert.throws(() => parseEvaluationManifest({ ...source, rows: [source.rows[1], source.rows[0], ...source.rows.slice(2)] }), /ordered and complete/);
  assert.throws(() => planEvaluation(manifest, reference, '2026-12-11', 'giu_airbnb_dev', 1), /isolated/);
});

test('evaluation calendar dates remain calendar labels across Cairo DST and invalid dates fail', () => {
  assert.equal(evaluationDate('2026-04-23', 1), '2026-04-24');
  assert.equal(evaluationDate('2026-10-29', 1), '2026-10-30');
  assert.equal(evaluationDate('2028-02-28', 1), '2028-02-29');
  assert.throws(() => evaluationDate('2026-02-29', 0), /real calendar date/);
});

test('PAY-04 target guard rejects legacy records, identity drift and nonempty unmarked databases', () => {
  const empty = { identity: null, transactionCurrencies: [], monetaryFields: [], recordCount: 0 };
  assertEvaluationState(plan.identity, empty);
  assertEvaluationState(plan.identity, { ...empty, identity: plan.identity, recordCount: 1, transactionCurrencies: ['EGP'], monetaryFields: ['amountMinor'] });
  assert.throws(() => assertEvaluationState(plan.identity, { ...empty, recordCount: 1 }), /must be empty/);
  assert.throws(() => assertEvaluationState(plan.identity, { ...empty, transactionCurrencies: ['USD'] }), /legacy USD/);
  assert.throws(() => assertEvaluationState(plan.identity, { ...empty, monetaryFields: ['totalUsdMinor'] }), /legacy USD/);
  assert.throws(() => assertEvaluationState(plan.identity, { ...empty, identity: { ...plan.identity, generation: 2 } }), /identity drift/);
  assert.throws(() => assertEvaluationState(plan.identity, { ...empty, identity: { ...plan.identity, date: '2026-12-12' } }), /identity drift/);
});

test('PAY-03 financial reset only plans a new generation and preserves provider identities', () => {
  const previous = { logicalId: 'FB3', generation: 1, bookingId: 'booking1', paymentIntentId: 'pi_actual', refundIds: ['re_actual'] };
  const copy = structuredClone(previous);
  assert.deepEqual(nextFinancialGeneration(previous), { logicalId: 'FB3', generation: 2, preserves: previous });
  assert.deepEqual(previous, copy);
  for (const id of ['FB1', 'HB2', 'F4', 'R1']) assert.throws(() => assertUnprotectedFinancialTarget(id), /Protected/);
});

test('PAY-04 ordinary runtime refuses a legacy USD database before any connection', () => {
  const env = { NODE_ENV: 'development', API_PORT: '4000', API_ORIGIN: 'http://localhost:4000', WEB_ORIGIN: 'http://localhost:3000', DATABASE_ENABLED: 'true', MONGODB_URI: 'mongodb://localhost', DATABASE_NAME: 'giu_airbnb_dev', AUTH_SECRET: 'isolated-nonsecret-configuration-fixture' };
  assert.throws(() => readConfig(env), /fresh isolated/);
  assert.equal(readConfig({ ...env, DATABASE_NAME: 'aero_eval_egp_course' }).database.name, 'aero_eval_egp_course');
});
