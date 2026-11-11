// @ts-check

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/** @typedef {{ name: string, pattern: RegExp }} SecretPattern */

/** @type {string} */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executeFile = promisify(execFile);
const result = await executeFile('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
const deletedResult = await executeFile('git', ['ls-files', '--deleted', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
const deletedFiles = new Set(deletedResult.stdout.split('\0').filter((file) => file.length > 0));
/** @type {string[]} */
const trackedFiles = result.stdout.split('\0').filter((file) => file.length > 0 && !deletedFiles.has(file));
/** @type {ReadonlyArray<SecretPattern>} */
const secretPatterns = [
  { name: 'GitHub credential', pattern: /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/ },
  { name: 'Stripe credential', pattern: /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,}/ },
  { name: 'OpenAI credential', pattern: /sk-proj-[A-Za-z0-9_-]{30,}/ },
  { name: 'private key', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'MongoDB embedded credential', pattern: /mongodb(?:\+srv)?:\/\/[^\s<>:"']+:[^\s<>@"']+@/ },
];

for (const file of trackedFiles) {
  const filename = path.posix.basename(file);
  const isEnvironmentExample = /^\.env(?:\.[A-Za-z0-9_-]+)*\.example$/.test(filename);
  assert.ok(!/^\.env(?:\.|$)/.test(filename) || isEnvironmentExample, `Forbidden tracked environment file: ${file}`);
  assert.ok(!/^(?:docs\/private|docs\/course-material\/labs|Course Slides|secrets|node_modules|tmp)\//.test(file), `Forbidden shared local directory: ${file}`);
  assert.ok(!/(?:^|\/)(?:node_modules|dist|\.next|coverage|playwright-report|test-results)\//.test(file), `Forbidden tracked generated directory: ${file}`);
  if (!/\.(?:md|txt|json|ya?ml|[cm]?[jt]sx?|example)$/.test(file)) continue;
  const content = await readFile(path.join(root, file), 'utf8');
  for (const item of secretPatterns) assert.ok(!item.pattern.test(content), `Possible ${item.name} in ${file}; remove and investigate without logging its value`);
}

console.log(JSON.stringify({ status: 'passed', trackedFiles: trackedFiles.length, scope: 'forbidden tracked files and limited credential patterns', completeSecretDetection: false, applicationBehaviorTested: false }, null, 2));
