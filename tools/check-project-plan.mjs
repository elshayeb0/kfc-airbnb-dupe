// @ts-check

import assert from 'node:assert/strict';
import './check-foundation-contracts.mjs';
import { createHash } from 'node:crypto';
import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {{ schemaVersion: number, sourceFile: string, sourceSha256: string }} Provenance */
/** @typedef {{ id: string, module: string, actors: string[], description: string, dependencies: string[], complexity: string, sourceSheet: string, sourceRow: number }} Requirement */
/** @typedef {Provenance & { mandatory: Requirement[], bonus: Requirement[] }} RequirementSnapshot */
/** @typedef {{ iata_code: string, name: string, city_id: string, country_code: string, time_zone: string }} Airport */
/** @typedef {{ attraction_id: string, name: string, city_id: string }} Attraction */
/** @typedef {{ city_id: string, name: string, country_code: string }} City */
/** @typedef {{ code: string, name: string, currency: string }} Country */
/** @typedef {Provenance & { airports: Airport[], attractions: Attraction[], cities: City[], countries: Country[] }} ReferenceSnapshot */
/** @typedef {{ section: string, sectionTitle: string, method: string, path: string, requirementIds: string[], optional: boolean, sourcePage: number }} ApiOperation */
/** @typedef {Provenance & { operations: ApiOperation[], scopeNote: string }} ApiSnapshot */

/** @type {string} */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {Provenance} snapshot @returns {Promise<void>} */
async function verifyProvenance(snapshot) {
  assert.equal(snapshot.schemaVersion, 1, `Unsupported snapshot schema: ${snapshot.sourceFile}`);
  assert.equal(typeof snapshot.sourceFile, 'string', 'Snapshot sourceFile must be a string');
  assert.match(snapshot.sourceSha256, /^[a-f0-9]{64}$/, `Invalid source hash: ${snapshot.sourceFile}`);
  const source = await readFile(path.join(root, snapshot.sourceFile));
  const actualHash = createHash('sha256').update(source).digest('hex');
  assert.equal(actualHash, snapshot.sourceSha256, `Source changed; regenerate and review snapshot: ${snapshot.sourceFile}`);
}

/** @param {readonly string[]} values @param {string} context @returns {void} */
function verifyUnique(values, context) {
  assert.equal(new Set(values).size, values.length, `Duplicate identifier: ${context}`);
}

/** @param {string} directory @returns {Promise<string[]>} */
async function markdownFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.filter((entry) => entry.name !== 'private').map(async (entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return markdownFiles(entryPath);
    return entry.isFile() && entry.name.endsWith('.md') ? [entryPath] : [];
  }));
  return nested.flat();
}

/** @param {string} file @returns {Promise<number>} */
async function verifyLocalLinks(file) {
  const content = await readFile(file, 'utf8');
  const links = [...content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1]);
  let verified = 0;
  for (const link of links) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const target = decodeURIComponent(link.replace(/^<|>$/g, '').split('#')[0]);
    if (target.length === 0) continue;
    await access(path.resolve(path.dirname(file), target));
    verified += 1;
  }
  return verified;
}

/** @type {RequirementSnapshot} */
const requirements = JSON.parse(await readFile(path.join(root, 'docs/requirements/requirements.json'), 'utf8'));
/** @type {ReferenceSnapshot} */
const reference = JSON.parse(await readFile(path.join(root, 'docs/requirements/reference-data.json'), 'utf8'));
/** @type {ApiSnapshot} */
const api = JSON.parse(await readFile(path.join(root, 'docs/requirements/api-inventory.json'), 'utf8'));

await Promise.all([verifyProvenance(requirements), verifyProvenance(reference), verifyProvenance(api)]);
assert.equal(requirements.mandatory.length, 104, 'Review changed mandatory requirement count');
assert.equal(requirements.bonus.length, 11, 'Review changed bonus requirement count');
const allRequirements = [...requirements.mandatory, ...requirements.bonus];
verifyUnique(allRequirements.map((item) => item.id), 'requirements');
const requirementIds = new Set(allRequirements.map((item) => item.id));
for (const item of allRequirements) {
  assert.ok(item.description.trim().length > 0, `Empty requirement: ${item.id}`);
  assert.ok(['Low', 'Medium', 'High'].includes(item.complexity), `Invalid complexity: ${item.id}`);
  for (const dependency of item.dependencies) assert.ok(requirementIds.has(dependency), `Unknown dependency ${dependency} in ${item.id}`);
}

for (const dataset of [reference.airports, reference.attractions, reference.cities, reference.countries]) {
  assert.equal(dataset.length, 8, 'Review changed reference dataset size');
}
verifyUnique(reference.airports.map((item) => item.iata_code), 'airports');
verifyUnique(reference.attractions.map((item) => item.attraction_id), 'attractions');
verifyUnique(reference.cities.map((item) => item.city_id), 'cities');
verifyUnique(reference.countries.map((item) => item.code), 'countries');
const countries = new Set(reference.countries.map((item) => item.code));
const cities = new Map(reference.cities.map((item) => [item.city_id, item]));
for (const city of reference.cities) assert.ok(countries.has(city.country_code), `Unknown country for city ${city.city_id}`);
for (const airport of reference.airports) {
  assert.ok(countries.has(airport.country_code), `Unknown country for airport ${airport.iata_code}`);
  assert.equal(cities.get(airport.city_id)?.country_code, airport.country_code, `Airport/city country mismatch: ${airport.iata_code}`);
  new Intl.DateTimeFormat('en', { timeZone: airport.time_zone }).format(new Date(0));
}
for (const attraction of reference.attractions) assert.ok(cities.has(attraction.city_id), `Unknown attraction city: ${attraction.attraction_id}`);
assert.equal(new Set(reference.countries.map((item) => item.currency)).size, 7, 'Review changed supported currency set');

assert.equal(api.operations.length, 119, 'Review changed PDF endpoint inventory');
assert.equal(api.operations.filter((item) => !item.optional).length, 110, 'Review mandatory endpoint inventory');
assert.equal(api.operations.filter((item) => item.optional).length, 9, 'Review optional endpoint inventory');
verifyUnique(api.operations.map((item) => `${item.method} ${item.path}`), 'method/path pairs');
for (const operation of api.operations) {
  assert.ok(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(operation.method), `Invalid HTTP method: ${operation.path}`);
  assert.ok(operation.path.startsWith('/api/'), `Invalid API path: ${operation.path}`);
  assert.ok(operation.requirementIds.length > 0, `Missing API requirement: ${operation.path}`);
  for (const id of operation.requirementIds) assert.ok(requirementIds.has(id), `Unknown API requirement ${id}: ${operation.path}`);
}

const documents = [path.join(root, 'README.md'), path.join(root, 'AGENTS.md'), path.join(root, 'CLAUDE.md'), ...await markdownFiles(path.join(root, 'docs')), ...await markdownFiles(path.join(root, '.github'))];
const linkCounts = await Promise.all(documents.map(verifyLocalLinks));
console.log(JSON.stringify({ status: 'passed', scope: 'planning sources, identifiers, API references, and local Markdown file targets', mandatoryRequirements: 104, bonusRequirements: 11, apiOperations: 119, markdownDocuments: documents.length, localFileLinks: linkCounts.reduce((sum, count) => sum + count, 0), applicationBehaviorTested: false }, null, 2));
