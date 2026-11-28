// @ts-check
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{ $ref: string }} ShapeReference */
/** @typedef {{ id: string, method: string, path: string, source: string, owner: string, requirementIds: string[], status: string, actors: string[], rules: string[], errors: {status: number, code: string, when: string}[], idempotency: string, timeBoundary: string, request: {path: ShapeReference, query: ShapeReference, headers: ShapeReference, body: ShapeReference}, response: {status: number, schema: ShapeReference}, errorResponseSchema: ShapeReference, implementationRefs?: string[], evidenceRefs: string[] }} Operation */
/** @typedef {{ id: string, scope: string, owner: string, contractRefs: string[], operationIds: string[], backendStatus: string, frontendStatus: string, observableAcceptance: string[], evidence: {kind: string, refs: string[], scope: string}[], requiredVerification: {status: string, scenario: string, taskIds: string[]}, sprintTaskIds: string[] }} Coverage */
/** @typedef {{ id: string, owner: string, requirementIds: string[], status: string, blockingPredecessors: string[], integrationDependencies: string[], contractPrerequisites: string[], craft: {context: string, role: string, ask: string, format: string, thresholds: string[]}, verificationPlan: {command: string, scenarios: string[], evidenceStatus: string} }} Task */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** @param {string} file @returns {Promise<string>} */
async function read(file) { return readFile(path.join(root, file), 'utf8'); }
/** @param {string[]} values @param {string} label @returns {void} */
function unique(values, label) { assert.equal(new Set(values).size, values.length, `Duplicate ${label}`); }
/** @param {string} value @param {string} label @returns {void} */
function meaningful(value, label) {
  assert.ok(typeof value === 'string' && value.trim().length >= 8, `Missing concrete ${label}`);
  assert.ok(!/^(?:TODO|TBD|request DTO|response DTO|implement later)$/i.test(value), `Placeholder ${label}`);
}
/** @param {string} file @returns {Promise<void>} */
async function local(file) {
  assert.ok(!path.isAbsolute(file) && !file.split('/').includes('..'), `Nonlocal reference: ${file}`);
  await access(path.join(root, file));
}
/** @type {{mandatory: {id: string}[], bonus: {id: string}[]}} */
const requirements = JSON.parse(await read('docs/requirements/requirements.json'));
/** @type {{operations: {method: string, path: string, requirementIds: string[], optional: boolean}[]}} */
const inventory = JSON.parse(await read('docs/requirements/api-inventory.json'));
/** @type {{schemaVersion: number, $defs: Record<string, unknown>, operations: Operation[]}} */
const catalog = JSON.parse(await read('docs/api/foundation-contracts.json'));
/** @type {{schemaVersion: number, records: Coverage[]}} */
const coverage = JSON.parse(await read('docs/requirements/foundation-coverage.json'));
/** @type {{schemaVersion: number, tasks: Task[]}} */
const sprint = JSON.parse(await read('docs/sprint-tasks.json'));
assert.equal(catalog.schemaVersion, 1); assert.equal(coverage.schemaVersion, 1); assert.equal(sprint.schemaVersion, 1);
const ids = [...requirements.mandatory, ...requirements.bonus].map(item => item.id);
const expectedIds = [...ids, 'PDF-7.3-DEPLOYMENT'];
assert.deepEqual(coverage.records.map(item => item.id).sort(), expectedIds.toSorted(), 'Exact requirement/deployment coverage drift');
unique(catalog.operations.map(item => item.id), 'operation');
unique(sprint.tasks.map(item => item.id), 'sprint task');
const requirementSet = new Set(ids);
const bonuses = new Set(requirements.bonus.map(item => item.id));
const operations = new Map(catalog.operations.map(item => [item.id, item]));
const tasks = new Map(sprint.tasks.map(item => [item.id, item]));
const covered = new Map(coverage.records.map(item => [item.id, item]));
const owners = new Set(['Ziad', 'Ahmed Saadallah', 'Ahmed Dakroury', 'Youssef Koury', 'Renad Osama', 'Hana Ahmed', 'Yaseen Zaki']);
const pdfPairs = inventory.operations.map(item => `${item.method} ${item.path}`).sort();
assert.deepEqual(catalog.operations.filter(item => item.source === 'pdf').map(item => item.id).sort(), pdfPairs, 'Exact PDF method/path coverage drift');
assert.equal(pdfPairs.length, 119);
/** @param {unknown} value @param {string} context @returns {void} */
function schema(value, context) {
  if (Array.isArray(value)) { for (const item of value) schema(item, context); return; }
  if (typeof value !== 'object' || value === null) return;
  const object = /** @type {Record<string, unknown>} */ (value);
  if ('$ref' in object) {
    assert.equal(typeof object.$ref, 'string', `Invalid shape reference ${context}`);
    const reference = /** @type {string} */ (object.$ref);
    assert.ok(reference.startsWith('#/$defs/'), `Nonlocal schema reference ${context}`);
    assert.ok(Object.hasOwn(catalog.$defs, reference.slice('#/$defs/'.length)), `Unresolved shape ${reference} in ${context}`);
  }
  if (object.type === 'object') {
    assert.equal(object.additionalProperties, false, `Open object ${context}`);
    assert.ok(object.properties && typeof object.properties === 'object', `Untyped object ${context}`);
    assert.ok(Array.isArray(object.required), `No explicit required fields ${context}`);
    const properties = /** @type {Record<string, unknown>} */ (object.properties);
    for (const field of /** @type {string[]} */ (object.required)) assert.ok(Object.hasOwn(properties, field), `Unknown required field ${context}.${field}`);
  }
  if (object.type === 'array') assert.ok(object.items, `Untyped array ${context}`);
  for (const [key, child] of Object.entries(object)) schema(child, `${context}.${key}`);
}
for (const [name, value] of Object.entries(catalog.$defs)) schema(value, name);
for (const operation of catalog.operations) {
  assert.equal(operation.id, `${operation.method} ${operation.path}`);
  assert.ok(owners.has(operation.owner), `Unknown owner ${operation.id}`);
  assert.ok(['implemented', 'planned', 'deferred'].includes(operation.status), `Invalid status ${operation.id}`);
  assert.ok(operation.actors.length > 0 && operation.rules.length > 0 && operation.errors.length > 0, `Incomplete operation ${operation.id}`);
  unique(operation.actors, `actors ${operation.id}`);
  for (const id of operation.requirementIds) assert.ok(requirementSet.has(id), `Unknown requirement ${id}`);
  schema(operation.request, operation.id); schema(operation.response, operation.id); schema(operation.errorResponseSchema, operation.id);
  const parameterShape = /** @type {{properties: Record<string, unknown>, required: string[]}} */ (catalog.$defs[operation.request.path.$ref.slice('#/$defs/'.length)]);
  const expectedParameters = [...operation.path.matchAll(/:(\w+)/g)].map(match => match[1]).sort();
  assert.deepEqual(Object.keys(parameterShape.properties).sort(), expectedParameters, `Path field mismatch ${operation.id}`);
  assert.deepEqual(parameterShape.required.toSorted(), expectedParameters, `Optional route parameter ${operation.id}`);
  for (const rule of operation.rules) meaningful(rule, `rule ${operation.id}`);
  meaningful(operation.idempotency, `idempotency ${operation.id}`); meaningful(operation.timeBoundary, `time boundary ${operation.id}`);
  for (const error of operation.errors) { assert.ok(error.status >= 400 && error.status < 600); meaningful(error.when, `error ${operation.id}`); }
  if (operation.status === 'implemented') {
    assert.ok(operation.implementationRefs?.length && operation.evidenceRefs.length, `Implemented operation lacks owning source/test ${operation.id}`);
    for (const file of [...operation.implementationRefs, ...operation.evidenceRefs]) await local(file);
  } else assert.equal(operation.evidenceRefs.length, 0, `Planned operation cannot imply passing feature evidence ${operation.id}`);
  if (operation.requirementIds.every(id => bonuses.has(id))) assert.ok(['deferred', 'implemented'].includes(operation.status), `Bonus needs deferred or evidenced implemented status ${operation.id}`);
}
for (const row of coverage.records) {
  assert.ok(owners.has(row.owner));
  assert.ok(['partial-starter', 'planned', 'deferred', 'implemented', 'not-applicable'].includes(row.backendStatus));
  assert.ok(['partial-starter', 'planned', 'deferred', 'implemented', 'not-applicable'].includes(row.frontendStatus));
  assert.ok(row.contractRefs.length > 0 && row.observableAcceptance.length > 0 && row.sprintTaskIds.length > 0, `Incomplete requirement ${row.id}`);
  for (const reference of row.contractRefs) await local(reference);
  for (const id of row.operationIds) assert.ok(operations.get(id)?.requirementIds.includes(row.id), `Broken operation/requirement ${id}/${row.id}`);
  assert.deepEqual(row.operationIds.toSorted(), catalog.operations.filter(operation => operation.requirementIds.includes(row.id)).map(operation => operation.id).sort(), `Incomplete reverse API trace ${row.id}`);
  for (const taskId of row.sprintTaskIds) assert.ok(tasks.get(taskId)?.requirementIds.includes(row.id), `Broken task/requirement ${taskId}/${row.id}`);
  for (const sentence of row.observableAcceptance) meaningful(sentence, `acceptance ${row.id}`);
  assert.ok(['not-run-full-requirement', 'verified-full-requirement'].includes(row.requiredVerification.status), `Invalid verification status ${row.id}`);
  if (row.requiredVerification.status === 'verified-full-requirement' || row.backendStatus === 'implemented' || row.frontendStatus === 'implemented') {
    assert.equal(row.requiredVerification.status, 'verified-full-requirement', `Implemented requirement lacks full verification ${row.id}`);
    assert.ok(row.evidence.some(item => item.kind === 'requirement-acceptance-passed' && item.refs.length > 0), `Full requirement lacks acceptance evidence reference ${row.id}`);
  }
  if (bonuses.has(row.id) || row.id === 'PDF-7.3-DEPLOYMENT') {
    assert.ok(['bonus', 'bonus-deferred'].includes(row.scope), `Invalid bonus scope ${row.id}`);
    if (row.scope === 'bonus-deferred') {
      assert.equal(row.backendStatus, 'deferred'); assert.equal(row.frontendStatus, 'deferred');
    } else assert.ok(row.backendStatus === 'implemented' || row.frontendStatus === 'implemented', `Active bonus lacks implemented evidence ${row.id}`);
  }
  for (const evidence of row.evidence) { meaningful(evidence.scope, `evidence scope ${row.id}`); for (const reference of evidence.refs) await local(reference); }
}
for (const task of sprint.tasks) {
  assert.ok(owners.has(task.owner));
  assert.ok(task.requirementIds.length > 0 && task.verificationPlan.scenarios.length > 0);
  for (const id of task.requirementIds) assert.ok(covered.has(id), `Unknown task requirement ${id}`);
  for (const id of [...task.blockingPredecessors, ...task.integrationDependencies]) assert.ok(tasks.has(id), `Unknown dependency ${task.id}/${id}`);
  for (const value of [task.craft.context, task.craft.role, task.craft.ask, task.craft.format, task.verificationPlan.command, ...task.craft.thresholds]) meaningful(value, `CRAFT ${task.id}`);
}
/** @param {string} id @param {Set<string>} stack @param {Set<string>} done @returns {void} */
function visit(id, stack, done) {
  assert.ok(!stack.has(id), `Blocking dependency cycle at ${id}`); if (done.has(id)) return;
  const task = tasks.get(id); assert.ok(task); const next = new Set([...stack, id]);
  for (const dependency of task.blockingPredecessors) visit(dependency, next, done);
  done.add(id);
}
/** @type {Set<string>} */
const done = new Set(); for (const task of sprint.tasks) visit(task.id, new Set(), done);
console.log(JSON.stringify({status:'passed',scope:'exact requirement/API coverage, closed field shapes, local references, status consistency and cycle-free CRAFT blockers',mandatory:104,workbookBonus:11,deploymentBonus:1,pdfOperations:pdfPairs.length,supportingOperations:catalog.operations.length-pdfPairs.length,namedShapes:Object.keys(catalog.$defs).length,sprintBriefs:sprint.tasks.length,applicationBehaviorTested:false},null,2));
